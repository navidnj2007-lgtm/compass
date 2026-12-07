//! Compass Widgets: small read-only windows that live on the Windows desktop and
//! show what Compass knows: what's on now, today's plan, hand-ins, nutrition,
//! to-dos and habits.
//!
//! Data comes from the same Cloudflare worker Compass syncs through, with the
//! `sync.get` action only. The widgets never write, so they can't clash with or
//! overwrite anything; Compass stays the only thing that changes your data.

mod config;
mod desk;
mod secret;
mod sync;

use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry,
};

pub struct Widget {
    pub id: &'static str,
    pub title: &'static str,
    /// Window size in logical px. The height is a maximum: each widget shrinks
    /// the window to fit what it draws.
    pub w: f64,
    pub h: f64,
}

pub const WIDGETS: [Widget; 5] = [
    Widget { id: "now", title: "Now & next", w: 356.0, h: 300.0 },
    Widget { id: "today", title: "Today's plan", w: 356.0, h: 560.0 },
    Widget { id: "deadlines", title: "Hand-ins & countdowns", w: 356.0, h: 380.0 },
    Widget { id: "fuel", title: "Nutrition", w: 356.0, h: 230.0 },
    Widget { id: "habits", title: "To-dos & habits", w: 356.0, h: 460.0 },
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
    /// Widgets the user has placed by hand. The rest are stacked automatically.
    placed: Mutex<HashSet<String>>,
}

struct Tray {
    widgets: Vec<(&'static str, CheckMenuItem<Wry>)>,
    lock: CheckMenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    status: MenuItem<Wry>,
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

#[tauri::command]
fn fit(app: AppHandle, window: WebviewWindow, height: f64) -> Result<(), String> {
    let Some(w) = id_of(window.label()).and_then(widget) else { return Ok(()) };
    let h = height.clamp(96.0, w.h).round();
    let sf = window.scale_factor().unwrap_or(1.0);
    let now = window.inner_size().map(|s| s.height as f64 / sf).unwrap_or(0.0);
    if (now - h).abs() >= 1.0 {
        window.set_size(LogicalSize::new(w.w, h)).map_err(|e| e.to_string())?;
        restack(&app);
    }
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
        .inner_size(w.w, w.h)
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
        }
        WindowEvent::ScaleFactorChanged { .. } => restack(&app2),
        _ => {}
    });
    Ok(())
}

/// Stack every widget the user hasn't placed by hand down the right-hand edge of
/// the main screen, starting a new column to the left when one fills up.
fn restack(app: &AppHandle) {
    let st = shared(app);
    let placed = st.placed.lock().unwrap().clone();
    let (left, top, right, bottom) = desk::work_area().unwrap_or((0, 0, 1920, 1040));
    let sf = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let margin = (6.0 * sf) as i32;
    let mut x_right = right - margin;
    let mut y = top + margin;
    let mut col_w = 0;
    let mut first = true;
    for w in WIDGETS.iter() {
        if placed.contains(w.id) {
            continue;
        }
        let Some(win) = app.get_webview_window(&label_of(w.id)) else { continue };
        if !win.is_visible().unwrap_or(false) {
            continue;
        }
        let size = win
            .outer_size()
            .unwrap_or(PhysicalSize::new((w.w * sf) as u32, (w.h * sf) as u32));
        let (ww, hh) = (size.width as i32, size.height as i32);
        if !first && y + hh > bottom - margin {
            x_right -= col_w;
            y = top + margin;
        }
        let x = (x_right - ww).max(left);
        let _ = win.set_position(PhysicalPosition::new(x, y));
        y += hh;
        col_w = ww;
        first = false;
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
    let tidy = MenuItem::with_id(app, "tidy", "Tidy up (stack on the right)", true, None::<&str>)?;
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
    app.manage(Tray { widgets, lock, autostart, status });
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

/* ── start ───────────────────────────────────────────────────────────── */

pub fn run() {
    let mut cfg = config::load();
    let cache = config::load_cache();
    let first_run = !cfg.welcomed;
    if first_run {
        cfg.welcomed = true;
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
