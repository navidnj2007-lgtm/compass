//! Settings and the last fetched state, in %APPDATA%\app.compass.widgets.
//!
//! The passphrase is never stored in the clear: `secret` holds it encrypted with
//! Windows DPAPI for this Windows user (see secret.rs), and nothing ever sends it
//! anywhere except the worker URL it was entered with.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default)]
pub struct Pos {
    /// Physical pixels, as Windows reports them.
    pub x: i32,
    pub y: i32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Config {
    /// The Compass worker URL, e.g. https://compass.<name>.workers.dev
    pub url: String,
    /// DPAPI-encrypted passphrase, base64. Empty when not connected.
    pub secret: String,
    /// Widgets the user switched off from the tray.
    pub hidden: Vec<String>,
    /// When true, widgets cannot be dragged.
    pub locked: bool,
    /// Where each widget was last dropped.
    pub pos: HashMap<String, Pos>,
    /// Seconds between fetches.
    pub interval_secs: u64,
    /// Set once the first-run setup has been offered.
    pub welcomed: bool,
    /// Which layout the saved positions belong to. Version 2 put every widget
    /// on a grid with new sizes, so positions saved before it are dropped once.
    pub layout: u32,
    /// Answer the Compass assistant with Claude Code on this PC (see claude.rs).
    pub claude: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            url: String::new(),
            secret: String::new(),
            hidden: Vec::new(),
            locked: false,
            pos: HashMap::new(),
            interval_secs: 120,
            welcomed: false,
            layout: 0,
            claude: true,
        }
    }
}

impl Config {
    pub fn connected(&self) -> bool {
        !self.url.is_empty() && !self.secret.is_empty()
    }
}

/// What the widgets were last shown, kept so they have something to draw before
/// the first fetch of a session (or while offline).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Cache {
    pub state: Option<Value>,
    pub rev: Option<u64>,
    pub updated_at: Option<String>,
    pub device: Option<String>,
    pub fetched_at: Option<u64>,
}

pub fn dir() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir());
    base.join("app.compass.widgets")
}

fn write_atomic(name: &str, bytes: &[u8]) -> io::Result<()> {
    let d = dir();
    fs::create_dir_all(&d)?;
    let tmp = d.join(format!("{name}.tmp"));
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, d.join(name))
}

/// Notepad and PowerShell 5 like to start UTF-8 files with a byte-order mark,
/// which JSON parsers reject.
fn parse<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    let b = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    serde_json::from_slice(b).ok()
}

pub fn load() -> Config {
    let path = dir().join("config.json");
    match fs::read(&path) {
        Err(_) => Config::default(),
        Ok(bytes) => parse(&bytes).unwrap_or_else(|| {
            // Unreadable: keep it for inspection rather than overwrite it.
            let _ = fs::rename(&path, dir().join("config.bad.json"));
            Config::default()
        }),
    }
}

pub fn save(cfg: &Config) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(cfg).map_err(io::Error::other)?;
    write_atomic("config.json", &bytes)
}

pub fn load_cache() -> Cache {
    fs::read(dir().join("cache.json"))
        .ok()
        .and_then(|b| parse(&b))
        .unwrap_or_default()
}

pub fn save_cache(c: &Cache) -> io::Result<()> {
    let bytes = serde_json::to_vec(c).map_err(io::Error::other)?;
    write_atomic("cache.json", &bytes)
}

pub fn clear_cache() {
    let _ = fs::remove_file(dir().join("cache.json"));
}
