//! Compass Widgets: small read-only windows that live on the Windows desktop and
//! show what Compass knows: what's on now, today, this week, the road to the
//! exams, study time, past papers, revision, to-dos and habits, hand-ins and
//! nutrition. Every widget is a whole number of cells on one grid, so they line
//! up like a dashboard, and a dragged widget snaps back onto the grid.
//!
//! Data comes from the same Cloudflare worker Compass syncs through, with the
//! `sync.get` action only. The widgets never write, so they can't clash with or
//! overwrite anything; Compass stays the only thing that changes your data.

mod claude;
mod config;
mod desk;
mod secret;
mod sync;

use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry,
};

pub struct Widget {
    pub id: &'static str,
    pub title: &'static str,
    /// Size in grid cells.
    pub cols: i32,
    pub rows: i32,
    /// Its place in the default layout: cells between it and the right-hand
    /// edge, and its row. Used when that spot is on the screen and free.
    pub home: (i32, i32),
}

/// One grid cell in logical px: a 150 px card plus the 12 px gutter, which is
/// the 6 px of transparent window around every card.
pub const CELL: f64 = 162.0;

/// The default layout, eight cells wide against the right-hand edge, with
/// hand-ins and nutrition in a ninth and tenth column where the screen has one:
///
/// ```text
///   [hand-][ this week  ][papers][ now ]
///   [ins  ][            ][      ][today]
///   [fuel ][ road       ][to-dos][     ]
///          [ study time ][habits][     ]
///          [ syllabus   ][      ][revi-]
///          [            ]        [sion ]
/// ```
///
/// A widget whose spot is off a smaller screen, or taken by one placed by hand,
/// takes the right-most free spot instead (top first), in this order.
pub const WIDGETS: [Widget; 11] = [
    Widget { id: "now", title: "Now & next", cols: 2, rows: 1, home: (0, 0) },
    Widget { id: "today", title: "Today", cols: 2, rows: 3, home: (0, 1) },
    Widget { id: "revise", title: "Revision", cols: 2, rows: 2, home: (0, 4) },
    Widget { id: "papers", title: "Past papers", cols: 2, rows: 2, home: (2, 0) },
    Widget { id: "habits", title: "To-dos & habits", cols: 2, rows: 3, home: (2, 2) },
    Widget { id: "week", title: "This week", cols: 4, rows: 2, home: (4, 0) },
    Widget { id: "road", title: "Road to the exams", cols: 4, rows: 1, home: (4, 2) },
    Widget { id: "focus", title: "Study time", cols: 4, rows: 1, home: (4, 3) },
    Widget { id: "syllabus", title: "Syllabus (Notion)", cols: 4, rows: 2, home: (4, 4) },
    Widget { id: "deadlines", title: "Hand-ins & countdowns", cols: 2, rows: 2, home: (8, 0) },
    Widget { id: "fuel", title: "Nutrition", cols: 2, rows: 1, home: (8, 2) },
];

const COMPASS_URL: &str = "https://navidnj2007-lgtm.github.io/compass/";

fn widget(id: &str) -> Option<&'static Widget> {
    WIDGETS.iter().find(|w| w.id == id)
}

fn label_of(id: &str) -> String {
    format!("w-{id}")
}

fn id_of(label: &str) -> Option<&str> {
    label.strip_prefix("w-")
}

/// Everything a widget needs to draw itself.
#[derive(Clone, Serialize, Default)]
pub struct Snapshot {
    pub connected: bool,
    pub state: Option<Value>,
    pub rev: Option<u64>,
    /// When Compass last saved (from the worker record).
    pub updated_at: Option<String>,
    /// Which device saved it.
    pub device: Option<String>,
    /// When this app last fetched successfully, ms since 1970.
    pub fetched_at: Option<u64>,
    pub error: Option<String>,
    pub locked: bool,
}

struct Shared {
    cfg: Mutex<config::Config>,
    snap: Mutex<Snapshot>,
    kick: Mutex<Sender<()>>,
    cfg_dirty: Mutex<bool>,
    /// Widgets the user has placed by hand. The rest are laid out automatically.
    placed: Mutex<HashSet<String>>,
    /// Widgets being dragged, with when they last moved; they snap to the grid
    /// once the mouse button is up.
    moving: Mutex<HashMap<String, Instant>>,
}

struct Tray {
    widgets: Vec<(&'static str, CheckMenuItem<Wry>)>,
    lock: CheckMenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    status: MenuItem<Wry>,
    claude: CheckMenuItem<Wry>,
    claude_status: MenuItem<Wry>,
}

fn shared(app: &AppHandle) -> Arc<Shared> {
    app.state::<Arc<Shared>>().inner().clone()
}

/* ── commands the pages call ─────────────────────────────────────────── */

#[tauri::command]
fn snapshot(app: AppHandle) -> Snapshot {
    shared(&app).snap.lock().unwrap().clone()
}

#[tauri::command]
fn refresh(app: AppHandle) {
    let _ = shared(&app).kick.lock().unwrap().send(());
}

#[tauri::command]
fn drag(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let st = shared(&app);
    if st.cfg.lock().unwrap().locked {
        return Ok(());
    }
    if let Some(id) = id_of(window.label()) {
        st.placed.lock().unwrap().insert(id.to_string());
    }
    window.start_dragging().map_err(|e| e.to_string())
}

/// Called once a widget has drawn: the page loading can make Windows re-apply
/// the window's own styles, so pin it to the desktop again. Sizes are fixed by
/// the grid now, so the height is ignored.
#[tauri::command]
fn fit(window: WebviewWindow, height: f64) -> Result<(), String> {
    let _ = height;
    if let Ok(hw) = window.hwnd() {
        desk::pin_to_desktop(hw.0 as _);
    }
    Ok(())
}

#[tauri::command]
fn open_compass() {
    launch_compass();
}

#[derive(Serialize)]
struct Info {
    connected: bool,
    url: String,
    host: String,
    fetched_at: Option<u64>,
    updated_at: Option<String>,
    device: Option<String>,
    error: Option<String>,
    autostart: bool,
    locked: bool,
    version: String,
}

#[tauri::command]
fn settings_info(app: AppHandle) -> Info {
    let st = shared(&app);
    let (connected, url, locked) = {
        let c = st.cfg.lock().unwrap();
        (c.connected(), c.url.clone(), c.locked)
    };
    let s = st.snap.lock().unwrap().clone();
    Info {
        connected,
        host: sync::host_of(&url),
        url,
        fetched_at: s.fetched_at,
        updated_at: s.updated_at,
        device: s.device,
        error: s.error,
        autostart: desk::autostart_enabled(),
        locked,
        version: app.package_info().version.to_string(),
    }
}

/// Check the URL and passphrase against the worker, and only save them if the
/// worker accepts them. The passphrase is stored DPAPI-encrypted, never in clear.
#[tauri::command]
async fn connect(app: AppHandle, url: String, passphrase: String) -> Result<String, String> {
    let url = sync::check_url(&url)?;
    let pass = passphrase.trim().to_string();
    if pass.is_empty() {
        return Err("Type the passphrase.".into());
    }
    let (u, p) = (url.clone(), pass.clone());
    let fetched = tauri::async_runtime::spawn_blocking(move || sync::fetch(&u, &p))
        .await
        .map_err(|_| "Something went wrong. Try again.".to_string())??;
    let enc = secret::protect(&pass)?;
    drop(pass);
    let st = shared(&app);
    {
        let mut c = st.cfg.lock().unwrap();
        c.url = url;
        c.secret = enc;
        c.welcomed = true;
        config::save(&c).map_err(|e| format!("Couldn't save the settings: {e}"))?;
    }
    apply_fetch(&app, Ok(fetched));
    let s = st.snap.lock().unwrap().clone();
    let who = s.device.clone().unwrap_or_else(|| "a device".into());
    Ok(match s.rev {
        Some(r) if s.state.is_some() => format!("Connected. Showing Compass as {who} last saved it (save #{r})."),
        _ => "Connected, but the worker has no Compass data yet. Press Sync now in Compass once.".into(),
    })
}

#[tauri::command]
fn disconnect(app: AppHandle) {
    let st = shared(&app);
    {
        let mut c = st.cfg.lock().unwrap();
        c.url.clear();
        c.secret.clear();
        let _ = config::save(&c);
    }
    config::clear_cache();
    {
        let mut s = st.snap.lock().unwrap();
        *s = Snapshot { locked: s.locked, ..Snapshot::default() };
    }
    publish(&app);
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> bool {
    desk::set_autostart(on);
    let now = desk::autostart_enabled();
    if let Some(t) = app.try_state::<Tray>() {
        let _ = t.autostart.set_checked(now);
    }
    now
}

#[tauri::command]
fn set_locked(app: AppHandle, on: bool) {
    set_lock(&app, on);
}

/* ── data ────────────────────────────────────────────────────────────── */

fn publish(app: &AppHandle) {
    let st = shared(app);
    let (connected, locked) = {
        let c = st.cfg.lock().unwrap();
        (c.connected(), c.locked)
    };
    let snap = {
        let mut s = st.snap.lock().unwrap();
        s.connected = connected;
        s.locked = locked;
        s.clone()
    };
    let _ = app.emit("snapshot", &snap);
    update_status(app, &snap);
}

fn apply_fetch(app: &AppHandle, res: Result<sync::Fetched, String>) {
    let st = shared(app);
    {
        let mut s = st.snap.lock().unwrap();
        match res {
            Ok(f) => {
                s.state = f.state;
                s.rev = f.rev;
                s.updated_at = f.updated_at;
                s.device = f.device;
                s.fetched_at = Some(sync::now_ms());
                s.error = None;
                let _ = config::save_cache(&config::Cache {
                    state: s.state.clone(),
                    rev: s.rev,
                    updated_at: s.updated_at.clone(),
                    device: s.device.clone(),
                    fetched_at: s.fetched_at,
                });
            }
            Err(e) => s.error = Some(e),
        }
    }
    publish(app);
}

fn poller(app: AppHandle, rx: Receiver<()>) {
    loop {
        let st = shared(&app);
        let (url, enc, every) = {
            let c = st.cfg.lock().unwrap();
            (c.url.clone(), c.secret.clone(), c.interval_secs.clamp(30, 3600))
        };
        let mut wait = every;
        if !url.is_empty() && !enc.is_empty() {
            let res = secret::unprotect(&enc).and_then(|p| sync::fetch(&url, &p));
            if res.is_err() {
                wait = wait.min(45);
            }
            apply_fetch(&app, res);
        } else {
            publish(&app);
        }
        match rx.recv_timeout(Duration::from_secs(wait)) {
            Ok(()) => while rx.try_recv().is_ok() {},
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
}

/// Saves widget positions a moment after a drag, instead of on every pixel.
fn saver(app: AppHandle) {
    loop {
        std::thread::sleep(Duration::from_millis(1500));
        let st = shared(&app);
        let dirty = std::mem::replace(&mut *st.cfg_dirty.lock().unwrap(), false);
        if dirty {
            let c = st.cfg.lock().unwrap().clone();
            let _ = config::save(&c);
        }
    }
}

/* ── windows ─────────────────────────────────────────────────────────── */

fn open_widget(app: &AppHandle, w: &'static Widget) -> tauri::Result<()> {
    let label = label_of(w.id);
    if let Some(win) = app.get_webview_window(&label) {
        win.show()?;
        if let Ok(h) = win.hwnd() {
            desk::pin_to_desktop(h.0 as _);
        }
        return Ok(());
    }
    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("widget.html".into()))
        .title(format!("Compass · {}", w.title))
        .inner_size(w.cols as f64 * CELL, w.rows as f64 * CELL)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_bottom(true)
        .focused(false)
        .visible(false)
        .build()?;

    // Whole physical pixels per cell, so neighbours meet exactly at any scaling.
    let _ = win.set_size(size_of(w, grid(app).pitch));
    let st = shared(app);
    let saved = st.cfg.lock().unwrap().pos.get(w.id).copied();
    if let Some(p) = saved {
        win.set_position(PhysicalPosition::new(p.x, p.y))?;
    }
    // Showing the window makes Windows re-apply its own styles, so pin it after.
    win.show()?;
    if let Ok(h) = win.hwnd() {
        desk::pin_to_desktop(h.0 as _);
    }

    let app2 = app.clone();
    let id = w.id;
    win.on_window_event(move |e| match e {
        WindowEvent::Moved(p) => {
            let st = shared(&app2);
            if !st.placed.lock().unwrap().contains(id) {
                return;
            }
            st.cfg.lock().unwrap().pos.insert(id.to_string(), config::Pos { x: p.x, y: p.y });
            *st.cfg_dirty.lock().unwrap() = true;
            st.moving.lock().unwrap().insert(id.to_string(), Instant::now());
        }
        WindowEvent::ScaleFactorChanged { .. } => {
            let pitch = grid(&app2).pitch;
            for w in WIDGETS.iter() {
                if let Some(win) = app2.get_webview_window(&label_of(w.id)) {
                    let _ = win.set_size(size_of(w, pitch));
                }
            }
            restack(&app2);
        }
        _ => {}
    });
    Ok(())
}

/// The desktop grid on the main screen, in physical pixels: as many whole cells
/// as fit the work area, hugging its right-hand edge.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Grid {
    x0: i32,
    y0: i32,
    pitch: i32,
    cols: i32,
    rows: i32,
}

fn grid(app: &AppHandle) -> Grid {
    let area = desk::work_area().unwrap_or((0, 0, 1920, 1040));
    let sf = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    grid_for(area, sf)
}

fn grid_for((left, top, right, bottom): (i32, i32, i32, i32), sf: f64) -> Grid {
    let pitch = ((CELL * sf).round() as i32).max(40);
    let (w, h) = ((right - left).max(pitch), (bottom - top).max(pitch));
    let rows = (h / pitch).max(1);
    let spare = h - rows * pitch;
    let margin = (spare / 2).clamp(0, (8.0 * sf) as i32);
    let cols = ((w - margin) / pitch).max(1);
    Grid { x0: right - margin - cols * pitch, y0: top + spare / 2, pitch, cols, rows }
}

fn size_of(w: &Widget, pitch: i32) -> PhysicalSize<u32> {
    PhysicalSize::new((w.cols * pitch) as u32, (w.rows * pitch) as u32)
}

fn fits(occ: &[Vec<bool>], g: &Grid, c: i32, r: i32, cols: i32, rows: i32) -> bool {
    c >= 0
        && r >= 0
        && c + cols <= g.cols
        && r + rows <= g.rows
        && (r..r + rows).all(|rr| (c..c + cols).all(|cc| !occ[rr as usize][cc as usize]))
}

/// The right-most free spot for a widget (top first), or None when it doesn't fit.
fn find_spot(occ: &[Vec<bool>], g: &Grid, cols: i32, rows: i32) -> Option<(i32, i32)> {
    let mut c = g.cols - cols;
    while c >= 0 {
        for r in 0..=(g.rows - rows) {
            if fits(occ, g, c, r, cols, rows) {
                return Some((c, r));
            }
        }
        c -= 1;
    }
    None
}

/// Where each widget goes: its home spot when that is free, otherwise the
/// right-most free spot, otherwise the top-right corner (overlapping).
fn plan(g: &Grid, occ: &mut [Vec<bool>], ws: &[&'static Widget]) -> Vec<(&'static str, i32, i32)> {
    let mut out = Vec::new();
    let mut rest = Vec::new();
    for w in ws {
        let (c, r) = (g.cols - w.home.0 - w.cols, w.home.1);
        if fits(occ, g, c, r, w.cols, w.rows) {
            occupy(occ, g, c, r, w.cols, w.rows);
            out.push((w.id, c, r));
        } else {
            rest.push(*w);
        }
    }
    for w in rest {
        let (c, r) = find_spot(occ, g, w.cols.min(g.cols), w.rows.min(g.rows))
            .unwrap_or(((g.cols - w.cols).max(0), 0));
        occupy(occ, g, c, r, w.cols, w.rows);
        out.push((w.id, c, r));
    }
    out
}

fn occupy(occ: &mut [Vec<bool>], g: &Grid, c: i32, r: i32, cols: i32, rows: i32) {
    for rr in r.max(0)..(r + rows).min(g.rows) {
        for cc in c.max(0)..(c + cols).min(g.cols) {
            occ[rr as usize][cc as usize] = true;
        }
    }
}

/// Lay every widget the user hasn't placed by hand onto the grid, around the
/// ones they have.
fn restack(app: &AppHandle) {
    let st = shared(app);
    let placed = st.placed.lock().unwrap().clone();
    let g = grid(app);
    let mut occ = vec![vec![false; g.cols as usize]; g.rows as usize];
    let visible = |w: &Widget| {
        app.get_webview_window(&label_of(w.id))
            .filter(|win| win.is_visible().unwrap_or(false))
    };
    for w in WIDGETS.iter().filter(|w| placed.contains(w.id)) {
        let Some(win) = visible(w) else { continue };
        if let Ok(p) = win.outer_position() {
            let c = ((p.x - g.x0) as f64 / g.pitch as f64).round() as i32;
            let r = ((p.y - g.y0) as f64 / g.pitch as f64).round() as i32;
            occupy(&mut occ, &g, c, r, w.cols, w.rows);
        }
    }
    let todo: Vec<&'static Widget> = WIDGETS
        .iter()
        .filter(|w| !placed.contains(w.id) && visible(w).is_some())
        .collect();
    for (id, c, r) in plan(&g, &mut occ, &todo) {
        if let Some(win) = app.get_webview_window(&label_of(id)) {
            let _ = win.set_position(PhysicalPosition::new(g.x0 + c * g.pitch, g.y0 + r * g.pitch));
        }
    }
}

/// Put a dropped widget on the nearest grid cell (only on the main screen's grid).
fn snap(app: &AppHandle, w: &Widget) {
    let Some(win) = app.get_webview_window(&label_of(w.id)) else { return };
    let Ok(p) = win.outer_position() else { return };
    let g = grid(app);
    let (fx, fy) = ((p.x - g.x0) as f64 / g.pitch as f64, (p.y - g.y0) as f64 / g.pitch as f64);
    if fx < -1.0 || fy < -1.0 || fx > g.cols as f64 || fy > g.rows as f64 {
        return;
    }
    let c = (fx.round() as i32).clamp(0, (g.cols - w.cols).max(0));
    let r = (fy.round() as i32).clamp(0, (g.rows - w.rows).max(0));
    let (x, y) = (g.x0 + c * g.pitch, g.y0 + r * g.pitch);
    if (x, y) != (p.x, p.y) {
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
    let st = shared(app);
    st.cfg.lock().unwrap().pos.insert(w.id.to_string(), config::Pos { x, y });
    *st.cfg_dirty.lock().unwrap() = true;
}

/// Snaps widgets onto the grid once a drag has ended (the button is up and the
/// window has been still for a moment).
fn snapper(app: AppHandle) {
    loop {
        std::thread::sleep(Duration::from_millis(120));
        let st = shared(&app);
        let due: Vec<String> = {
            let m = st.moving.lock().unwrap();
            m.iter()
                .filter(|(_, t)| t.elapsed() > Duration::from_millis(180))
                .map(|(k, _)| k.clone())
                .collect()
        };
        if due.is_empty() || desk::mouse_down() {
            continue;
        }
        for id in due {
            st.moving.lock().unwrap().remove(&id);
            if let Some(w) = widget(&id) {
                snap(&app, w);
            }
        }
    }
}

fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Compass widgets")
        .inner_size(460.0, 680.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .focused(true)
        .build();
}

fn launch_compass() {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let exe = PathBuf::from(local).join("Compass").join("compass-desktop.exe");
        if exe.exists() && std::process::Command::new(&exe).spawn().is_ok() {
            return;
        }
    }
    let _ = std::process::Command::new("explorer.exe").arg(COMPASS_URL).spawn();
}

/* ── tray ────────────────────────────────────────────────────────────── */

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let cfg = shared(app).cfg.lock().unwrap().clone();
    let status = MenuItem::with_id(app, "status", "Compass widgets", false, None::<&str>)?;
    let mut widgets = Vec::new();
    for w in WIDGETS.iter() {
        let on = !cfg.hidden.iter().any(|h| h == w.id);
        let item = CheckMenuItem::with_id(app, format!("w:{}", w.id), w.title, true, on, None::<&str>)?;
        widgets.push((w.id, item));
    }
    let lock = CheckMenuItem::with_id(app, "lock", "Lock positions", true, cfg.locked, None::<&str>)?;
    let tidy = MenuItem::with_id(app, "tidy", "Tidy up (back to the grid layout)", true, None::<&str>)?;
    let refresh = MenuItem::with_id(app, "refresh", "Refresh now", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Compass", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Connect and settings…", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start with Windows",
        true,
        desk::autostart_enabled(),
        None::<&str>,
    )?;
    let has_claude = claude::exe().is_some();
    let claude_item = CheckMenuItem::with_id(app, "claude", "Answer the Compass assistant with Claude", has_claude, has_claude && cfg.claude, None::<&str>)?;
    let claude_status = MenuItem::with_id(app, "claude_status", if has_claude { "Claude: starting…" } else { "Claude Code isn't installed" }, false, None::<&str>)?;
    let s5 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit widgets", true, None::<&str>)?;
    let s1 = PredefinedMenuItem::separator(app)?;
    let s2 = PredefinedMenuItem::separator(app)?;
    let s3 = PredefinedMenuItem::separator(app)?;
    let s4 = PredefinedMenuItem::separator(app)?;

    let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&status, &s1];
    for (_, it) in &widgets {
        items.push(it);
    }
    items.extend([
        &s2 as &dyn IsMenuItem<Wry>,
        &lock,
        &tidy,
        &refresh,
        &s3,
        &open,
        &settings,
        &autostart,
        &s5,
        &claude_item,
        &claude_status,
        &s4,
        &quit,
    ]);
    let menu = Menu::with_items(app, &items)?;

    let mut tb = TrayIconBuilder::with_id("compass-widgets")
        .tooltip("Compass widgets")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(on_menu);
    if let Some(icon) = app.default_window_icon() {
        tb = tb.icon(icon.clone());
    }
    tb.build(app)?;
    app.manage(Tray { widgets, lock, autostart, status, claude: claude_item, claude_status });
    Ok(())
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref().to_string();
    match id.as_str() {
        "lock" => {
            let on = !shared(app).cfg.lock().unwrap().locked;
            set_lock(app, on);
        }
        "tidy" => {
            let st = shared(app);
            st.placed.lock().unwrap().clear();
            {
                let mut c = st.cfg.lock().unwrap();
                c.pos.clear();
                let _ = config::save(&c);
            }
            restack(app);
        }
        "refresh" => refresh(app.clone()),
        "open" => launch_compass(),
        "settings" => open_settings(app),
        "autostart" => {
            let on = !desk::autostart_enabled();
            set_autostart(app.clone(), on);
        }
        "claude" => {
            let st = shared(app);
            let on = {
                let mut c = st.cfg.lock().unwrap();
                c.claude = !c.claude;
                let _ = config::save(&c);
                c.claude
            };
            if let Some(t) = app.try_state::<Tray>() {
                let _ = t.claude.set_checked(on);
            }
            claude_status(app, if on { "Claude: waiting for questions" } else { "Claude: off (the assistant can't answer)" });
        }
        "quit" => app.exit(0),
        other => {
            if let Some(wid) = other.strip_prefix("w:") {
                toggle_widget(app, wid);
            }
        }
    }
}

fn set_lock(app: &AppHandle, on: bool) {
    {
        let st = shared(app);
        let mut c = st.cfg.lock().unwrap();
        c.locked = on;
        let _ = config::save(&c);
    }
    if let Some(t) = app.try_state::<Tray>() {
        let _ = t.lock.set_checked(on);
    }
    publish(app);
}

fn toggle_widget(app: &AppHandle, id: &str) {
    let Some(w) = widget(id) else { return };
    let st = shared(app);
    let now_hidden = {
        let mut c = st.cfg.lock().unwrap();
        let hidden = if c.hidden.iter().any(|h| h == id) {
            c.hidden.retain(|h| h != id);
            false
        } else {
            c.hidden.push(id.to_string());
            true
        };
        let _ = config::save(&c);
        hidden
    };
    if now_hidden {
        if let Some(win) = app.get_webview_window(&label_of(id)) {
            let _ = win.hide();
        }
    } else {
        let _ = open_widget(app, w);
    }
    if let Some(t) = app.try_state::<Tray>() {
        if let Some((_, item)) = t.widgets.iter().find(|(wid, _)| *wid == id) {
            let _ = item.set_checked(!now_hidden);
        }
    }
    restack(app);
}

fn update_status(app: &AppHandle, s: &Snapshot) {
    let Some(t) = app.try_state::<Tray>() else { return };
    let text = if !s.connected {
        "Not connected (showing demo data)".to_string()
    } else if let Some(e) = &s.error {
        format!("Last fetch failed: {e}")
    } else if let Some(r) = s.rev {
        format!("Up to date (save #{r})")
    } else {
        "Connected".to_string()
    };
    let _ = t.status.set_text(text);
}

fn claude_status(app: &AppHandle, text: &str) {
    if let Some(t) = app.try_state::<Tray>() {
        let _ = t.claude_status.set_text(text);
    }
}

/// Answers the Compass assistant: long-polls the worker for chat turns and runs
/// Claude Code on each (claude.rs). Idle when switched off or not connected.
fn bridge(app: AppHandle) {
    let work = config::dir().join("claude");
    let version = env!("CARGO_PKG_VERSION");
    let mut last = String::new();
    let mut say = |app: &AppHandle, s: &str| {
        if s != last {
            claude_status(app, s);
            last = s.to_string();
        }
    };
    loop {
        let (url, enc, on) = {
            let st = shared(&app);
            let c = st.cfg.lock().unwrap();
            (c.url.clone(), c.secret.clone(), c.claude)
        };
        if claude::exe().is_none() {
            say(&app, "Claude Code isn't installed");
            std::thread::sleep(Duration::from_secs(120));
            continue;
        }
        if !on || url.is_empty() || enc.is_empty() {
            if on {
                say(&app, "Claude: connect Compass first");
            }
            std::thread::sleep(Duration::from_secs(15));
            continue;
        }
        let secret = match secret::unprotect(&enc) {
            Ok(s) => s,
            Err(_) => {
                std::thread::sleep(Duration::from_secs(60));
                continue;
            }
        };
        let h = app.clone();
        match claude::serve_once(&url, &secret, &work, version, move |busy| {
            claude_status(&h, if busy { "Claude: answering…" } else { "Claude: waiting for questions" });
        }) {
            Ok(_) => say(&app, "Claude: waiting for questions"),
            Err(e) => {
                let short: String = e.chars().take(70).collect();
                say(&app, &format!("Claude: can't reach the worker ({short})"));
                std::thread::sleep(Duration::from_secs(20));
            }
        }
    }
}

/* ── start ───────────────────────────────────────────────────────────── */

pub fn run() {
    let mut cfg = config::load();
    let cache = config::load_cache();
    let first_run = !cfg.welcomed;
    // Positions saved for the old free-size widgets don't fit the grid: start
    // from the grid layout once.
    if first_run || cfg.layout < 2 {
        cfg.welcomed = true;
        if cfg.layout < 2 {
            cfg.pos.clear();
            cfg.layout = 2;
        }
        let _ = config::save(&cfg);
    }

    let snap = Snapshot {
        connected: cfg.connected(),
        state: if cfg.connected() { cache.state } else { None },
        rev: cache.rev,
        updated_at: cache.updated_at,
        device: cache.device,
        fetched_at: cache.fetched_at,
        error: None,
        locked: cfg.locked,
    };
    let (tx, rx) = channel::<()>();
    let placed: HashSet<String> = cfg.pos.keys().cloned().collect();
    let needs_setup = !cfg.connected();
    let st = Arc::new(Shared {
        cfg: Mutex::new(cfg),
        snap: Mutex::new(snap),
        kick: Mutex::new(tx),
        cfg_dirty: Mutex::new(false),
        placed: Mutex::new(placed),
        moving: Mutex::new(HashMap::new()),
    });

    let app = tauri::Builder::default()
        // Starting it again (Start menu, desktop shortcut) opens the settings
        // window of the copy that's already running.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| open_settings(app)))
        .manage(st)
        .invoke_handler(tauri::generate_handler![
            snapshot,
            refresh,
            drag,
            fit,
            open_compass,
            settings_info,
            connect,
            disconnect,
            set_autostart,
            set_locked
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            forget_offscreen(&handle);
            build_tray(&handle)?;
            let hidden = shared(&handle).cfg.lock().unwrap().hidden.clone();
            for w in WIDGETS.iter() {
                if !hidden.iter().any(|h| h == w.id) {
                    open_widget(&handle, w)?;
                }
            }
            restack(&handle);
            let h2 = handle.clone();
            std::thread::spawn(move || poller(h2, rx));
            let h3 = handle.clone();
            std::thread::spawn(move || saver(h3));
            let h4 = handle.clone();
            std::thread::spawn(move || snapper(h4));
            let h5 = handle.clone();
            std::thread::spawn(move || bridge(h5));
            if first_run && needs_setup {
                open_settings(&handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Compass widgets failed to start");

    app.run(|_app, event| {
        // Closing the settings window must not quit: the widgets live in the tray.
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            api.prevent_exit();
        }
    });
}

/// A widget saved on a monitor that is no longer connected goes back to the stack.
fn forget_offscreen(app: &AppHandle) {
    let monitors = app.available_monitors().unwrap_or_default();
    if monitors.is_empty() {
        return;
    }
    let st = shared(app);
    let mut c = st.cfg.lock().unwrap();
    let before = c.pos.len();
    c.pos.retain(|_, p| {
        monitors.iter().any(|m| {
            let (mp, ms) = (m.position(), m.size());
            let (x, y) = (p.x + 40, p.y + 20);
            x >= mp.x && y >= mp.y && x < mp.x + ms.width as i32 && y < mp.y + ms.height as i32
        })
    });
    if c.pos.len() != before {
        let keep: HashSet<String> = c.pos.keys().cloned().collect();
        st.placed.lock().unwrap().retain(|k| keep.contains(k));
        let _ = config::save(&c);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_fills_the_work_area() {
        // 2880 x 1800 at 175 %, taskbar 84 px.
        let g = grid_for((0, 0, 2880, 1716), 1.75);
        assert_eq!(g.pitch, 284);
        assert_eq!((g.cols, g.rows), (10, 6));
        assert!(g.x0 >= 0 && g.x0 + g.cols * g.pitch <= 2880);
        assert!(g.y0 >= 0 && g.y0 + g.rows * g.pitch <= 1716);
        let g1 = grid_for((0, 0, 1920, 1040), 1.0);
        assert_eq!((g1.pitch, g1.cols, g1.rows), (162, 11, 6));
    }

    fn cells(g: &Grid, spots: &[(&str, i32, i32)]) -> usize {
        let mut occ = vec![vec![0u8; g.cols as usize]; g.rows as usize];
        for (id, c, r) in spots {
            let w = widget(id).unwrap();
            for rr in *r..r + w.rows {
                for cc in *c..c + w.cols {
                    occ[rr as usize][cc as usize] += 1;
                }
            }
        }
        assert!(occ.iter().flatten().all(|n| *n <= 1), "widgets overlap");
        occ.iter().flatten().filter(|n| **n == 1).count()
    }

    #[test]
    fn default_layout_is_the_designed_one() {
        let g = grid_for((0, 0, 2880, 1716), 1.75);
        let all: Vec<&'static Widget> = WIDGETS.iter().collect();
        let mut occ = vec![vec![false; g.cols as usize]; g.rows as usize];
        let spots = plan(&g, &mut occ, &all);
        for want in [("now", 8, 0), ("today", 8, 1), ("revise", 8, 4), ("papers", 6, 0), ("habits", 6, 2),
            ("week", 2, 0), ("road", 2, 2), ("focus", 2, 3), ("syllabus", 2, 4), ("deadlines", 0, 0), ("fuel", 0, 2)] {
            assert!(spots.contains(&want), "{want:?} not in {spots:?}");
        }
        assert_eq!(cells(&g, &spots), WIDGETS.iter().map(|w| (w.cols * w.rows) as usize).sum::<usize>());
    }

    #[test]
    fn small_screens_still_place_everything_without_overlap() {
        // 1366 x 728 at 100 %: fewer cells than the default layout needs.
        let g = grid_for((0, 0, 1366, 728), 1.0);
        let few: Vec<&'static Widget> = WIDGETS.iter().filter(|w| w.id != "deadlines" && w.id != "fuel").collect();
        let mut occ = vec![vec![false; g.cols as usize]; g.rows as usize];
        let spots = plan(&g, &mut occ, &few);
        assert_eq!(spots.len(), few.len());
        assert!(spots.iter().all(|(_, c, r)| *c >= 0 && *r >= 0));
    }
}
