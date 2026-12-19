use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

use crate::onboarding::{
    self, agents_dir_for_home, claude_agents_dir_for_home, codex_agents_file_for_home,
    home_dir_or_fallback, list_agent_profiles_in, load_agent_profile_for_dispatch,
    load_settings, save_settings, validate_agent_slug, validate_preferred_cli, AgentProfile,
    DesktopSettings, EnvironmentReport, InstallToolRequest,
    InstallToolResult, OnboardingSetupRequest, ProvisionContainersRequest,
    ProvisionContainersResult, SaveAgentProfileRequest,
};

const STATUS_PYTHON_SCRIPT: &str = r#"
import json
import os
from lib import fleet_core, fleet_ui

fleet_dir = os.environ["AGY_FLEET_DIR"]
home_dir = os.path.expanduser("~")
snap = fleet_core.collect_status(fleet_dir=fleet_dir, home_dir=home_dir)
snap["explorer_short"] = fleet_ui.short_model_name(str(snap.get("explorer_model") or ""))

for e in snap.get("entries") or []:
    role = str(e.get("role") or "")
    is_host = bool(e.get("is_host") or role == "main")
    if not e.get("name"):
        e["name"] = "main" if is_host else fleet_core.WORKER_NAMES.get(role, role)
    if not e.get("agent"):
        e["agent"] = "main" if is_host else fleet_core.WORKER_AGENTS.get(role, role)
    e["label"] = fleet_core.member_label(role, is_host=is_host)
    state_label, state_sev = fleet_ui.row_state(e)
    e["state_label"] = state_label
    e["state_severity"] = state_sev
    guidance, guidance_sev = fleet_ui._detail_guidance(e, snap)
    e["guidance"] = guidance
    e["guidance_severity"] = guidance_sev
    e["model_short"] = fleet_ui.short_model_name(str(e.get("model") or ""))
    quotas = e.setdefault("quotas", {})
    for qk in ("gemini_weekly", "gemini_5h", "other_weekly", "other_5h"):
        q = quotas.get(qk)
        if not isinstance(q, dict):
            q = {"pct": None, "reset": ""}
            quotas[qk] = q
        q.setdefault("pct", None)
        q.setdefault("reset", "")
        q["reset_formatted"] = fleet_core.format_reset_time(str(q.get("reset") or ""))

snap["alerts"] = fleet_ui._build_alerts(snap)
print(json.dumps(snap))
"#;

#[derive(Default)]
pub struct DispatchState(pub Mutex<Option<u32>>);

/// Concurrency lock + active child PID of tool install / container provisioning jobs.
#[derive(Default)]
pub struct InstallState {
    pub busy: AtomicBool,
    pub pid: Mutex<Option<u32>>,
}

pub struct InstallJobGuard<'a>(&'a InstallState);

impl InstallState {
    pub fn try_claim(&self) -> Result<InstallJobGuard<'_>, String> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| InstallJobGuard(self))
            .map_err(|_| "Another install or container job is already running".to_string())
    }
}

impl Drop for InstallJobGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.0.pid.lock() {
            *guard = None;
        }
        self.0.busy.store(false, Ordering::Release);
    }
}

pub const STATUS_CACHE_TTL: Duration = Duration::from_secs(4);
const STATUS_WAIT_TIMEOUT: Duration = Duration::from_secs(26);

#[derive(Default)]
struct StatusCacheInner {
    in_flight: bool,
    cached: Option<(Instant, serde_json::Value)>,
    generation: u64,
    active_flight_id: u64,
    in_flight_started_gen: u64,
    last_error: Option<(u64, String)>,
}

#[derive(Clone, Default)]
pub struct StatusCacheState {
    inner: Arc<(Mutex<StatusCacheInner>, Condvar)>,
}

struct FlightGuard<'a> {
    inner: &'a (Mutex<StatusCacheInner>, Condvar),
    flight_id: u64,
    completed: bool,
}

impl Drop for FlightGuard<'_> {
    fn drop(&mut self) {
        if !self.completed {
            let (lock, cvar) = self.inner;
            let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            if guard.active_flight_id == self.flight_id {
                guard.in_flight = false;
                guard.last_error = Some((
                    self.flight_id,
                    "fleet_status probe aborted unexpectedly".to_string(),
                ));
            }
            cvar.notify_all();
        }
    }
}

pub fn invalidate_status_cache(cache: &StatusCacheState) {
    let (lock, _cvar) = &*cache.inner;
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    guard.generation = guard.generation.wrapping_add(1);
    guard.cached = None;
}

pub fn get_or_fetch_status<F>(
    cache: &StatusCacheState,
    force_refresh: bool,
    ttl: Duration,
    fetcher: F,
) -> Result<serde_json::Value, String>
where
    F: FnMut() -> Result<serde_json::Value, String>,
{
    get_or_fetch_status_with_timeout(cache, force_refresh, ttl, STATUS_WAIT_TIMEOUT, fetcher)
}

fn get_or_fetch_status_with_timeout<F>(
    cache: &StatusCacheState,
    force_refresh: bool,
    ttl: Duration,
    wait_timeout: Duration,
    mut fetcher: F,
) -> Result<serde_json::Value, String>
where
    F: FnMut() -> Result<serde_json::Value, String>,
{
    let (lock, cvar) = &*cache.inner;
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    loop {
        if !force_refresh {
            if let Some((fetched_at, ref snap)) = guard.cached {
                if fetched_at.elapsed() < ttl {
                    return Ok(snap.clone());
                }
            }
        }

        if guard.in_flight && (!force_refresh || guard.in_flight_started_gen == guard.generation) {
            let observed_flight = guard.active_flight_id;
            let observed_gen = guard.in_flight_started_gen;
            let wait_deadline = Instant::now() + wait_timeout;
            while guard.in_flight {
                let remaining = wait_deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err("Timed out waiting for in-flight fleet_status probe".to_string());
                }
                let (g, wait_res) = cvar
                    .wait_timeout(guard, remaining)
                    .unwrap_or_else(|e| e.into_inner());
                guard = g;
                if guard.in_flight && wait_res.timed_out() {
                    return Err("Timed out waiting for in-flight fleet_status probe".to_string());
                }
            }

            if let Some((fetched_at, ref snap)) = guard.cached {
                if (!force_refresh || guard.generation == observed_gen) && fetched_at.elapsed() < ttl
                {
                    return Ok(snap.clone());
                }
            }
            if let Some((err_flight, ref msg)) = guard.last_error {
                if err_flight == observed_flight {
                    return Err(msg.clone());
                }
            }
            continue;
        }

        if force_refresh {
            guard.generation = guard.generation.wrapping_add(1);
        }
        guard.active_flight_id = guard.active_flight_id.wrapping_add(1);
        let my_flight_id = guard.active_flight_id;
        let start_generation = guard.generation;
        guard.in_flight = true;
        guard.in_flight_started_gen = start_generation;
        guard.last_error = None;
        drop(guard);

        let mut flight_guard = FlightGuard {
            inner: &cache.inner,
            flight_id: my_flight_id,
            completed: false,
        };
        let result = fetcher();

        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        flight_guard.completed = true;
        if guard.active_flight_id == my_flight_id {
            guard.in_flight = false;
        }
        match &result {
            Ok(snap) => {
                if guard.generation == start_generation {
                    guard.cached = Some((Instant::now(), snap.clone()));
                }
            }
            Err(err) => {
                if guard.active_flight_id == my_flight_id {
                    guard.last_error = Some((my_flight_id, err.clone()));
                }
            }
        }
        cvar.notify_all();
        return result;
    }
}

#[derive(Debug, Serialize)]
pub struct ActionResult {
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Deserialize)]
pub struct DispatchRequest {
    pub worker: String,
    pub cwd: String,
    pub brief: String,
    pub conversation: Option<String>,
    pub force_docker: Option<bool>,
    #[serde(default)]
    pub force: Option<bool>,
}

pub fn enriched_path() -> String {
    let home = home_dir_or_fallback();
    let mut candidates = vec![home.join(".local").join("bin"), home.join(".cargo").join("bin")];

    #[cfg(windows)]
    {
        let local = home.join("AppData").join("Local");
        candidates.push(local.join("agy").join("bin"));
        candidates.push(local.join("Programs").join("agy"));
        candidates.push(home.join("AppData").join("Roaming").join("npm"));
        candidates.push(PathBuf::from(r"C:\Program Files\nodejs"));
        candidates.push(local.join("Programs").join("nodejs"));
        candidates.push(PathBuf::from(r"C:\Program Files\Git\cmd"));
        candidates.push(local.join("Programs").join("Git").join("cmd"));
        candidates.push(PathBuf::from(r"C:\Program Files\Docker\Docker\resources\bin"));
    }

    #[cfg(unix)]
    {
        candidates.push(home.join(".npm-global").join("bin"));
        candidates.push(home.join(".volta").join("bin"));
        candidates.push(PathBuf::from("/usr/local/bin"));
        candidates.push(PathBuf::from("/usr/bin"));
        candidates.push(PathBuf::from("/bin"));
    }

    let existing_var = std::env::var_os("PATH").unwrap_or_default();
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut ordered = Vec::new();
    for dir in candidates
        .into_iter()
        .chain(std::env::split_paths(&existing_var))
        .filter(|p| !p.as_os_str().is_empty())
    {
        if seen.insert(dir.clone()) {
            ordered.push(dir);
        }
    }

    std::env::join_paths(&ordered)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|_| existing_var.to_string_lossy().into_owned())
}

pub fn find_executable_in_path(bin: &str, path_env: &str) -> Option<PathBuf> {
    if bin.trim().is_empty() {
        return None;
    }
    for dir in std::env::split_paths(path_env).filter(|p| !p.as_os_str().is_empty()) {
        #[cfg(unix)]
        {
            let candidate = dir.join(bin);
            if let Ok(meta) = fs::metadata(&candidate) {
                if meta.is_file() && (meta.permissions().mode() & 0o111) != 0 {
                    return Some(candidate);
                }
            }
        }
        #[cfg(windows)]
        {
            let has_ext = Path::new(bin).extension().is_some();
            if has_ext {
                let candidate = dir.join(bin);
                if fs::metadata(&candidate).is_ok_and(|m| m.is_file()) {
                    return Some(candidate);
                }
            } else {
                for ext in ["exe", "cmd", "bat", "ps1"] {
                    let candidate = dir.join(format!("{bin}.{ext}"));
                    if fs::metadata(&candidate).is_ok_and(|m| m.is_file()) {
                        return Some(candidate);
                    }
                }
                let raw = dir.join(bin);
                if fs::metadata(&raw).is_ok_and(|m| m.is_file()) {
                    return Some(raw);
                }
            }
        }
    }
    None
}

fn is_trusted_repos_root_for_home(repos_root: &Path, home: &Path) -> bool {
    if repos_root.starts_with(home) {
        return true;
    }
    if let Ok(canon_home) = fs::canonicalize(home) {
        if repos_root.starts_with(&canon_home) {
            return true;
        }
    }
    let home_repos = home.join("repos");
    if let Ok(canon_home_repos) = fs::canonicalize(&home_repos) {
        if repos_root.starts_with(&canon_home_repos) {
            return true;
        }
        if let Ok(canon_repos) = fs::canonicalize(repos_root) {
            if canon_repos.starts_with(&canon_home_repos) {
                return true;
            }
        }
    }
    false
}

fn is_in_temp_dir(path: &Path) -> bool {
    let temp = std::env::temp_dir();
    if path.starts_with(&temp) {
        return true;
    }
    if let Ok(canon_t) = fs::canonicalize(&temp) {
        if path.starts_with(&canon_t) {
            return true;
        }
    }
    if let (Ok(canon_p), Ok(canon_t)) = (fs::canonicalize(path), fs::canonicalize(&temp)) {
        if canon_p.starts_with(&canon_t) {
            return true;
        }
    }
    false
}

fn is_trusted_ntfs_repos_path(
    canon: &Path,
    home: &Path,
    configured_repos_root: Option<&Path>,
) -> bool {
    let home_repos = home.join("repos");
    if canon.starts_with(&home_repos) {
        return true;
    }
    if let Ok(canon_home_repos) = fs::canonicalize(&home_repos) {
        if canon.starts_with(&canon_home_repos) {
            return true;
        }
    }
    if let Some(rr) = configured_repos_root {
        if is_trusted_repos_root_for_home(rr, home) {
            if rr != home && canon.starts_with(rr) {
                return true;
            }
            if let (Ok(cr), Ok(ch)) = (fs::canonicalize(rr), fs::canonicalize(home)) {
                if cr != ch && canon.starts_with(&cr) {
                    return true;
                }
            }
        }
    }
    false
}

fn is_safe_executable_file_for_home(
    path: &Path,
    home: &Path,
    configured_repos_root: Option<&Path>,
    reject_temp_dir: bool,
) -> bool {
    let Ok(canon) = fs::canonicalize(path) else {
        return false;
    };
    let Ok(meta) = fs::metadata(&canon) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    if reject_temp_dir && is_in_temp_dir(&canon) {
        return false;
    }
    #[cfg(unix)]
    {
        let mode = meta.permissions().mode();
        if (mode & 0o111) == 0 {
            return false;
        }
        if (mode & 0o002) != 0 && !is_trusted_ntfs_repos_path(&canon, home, configured_repos_root)
        {
            return false;
        }
    }
    #[cfg(not(unix))]
    let _ = (home, configured_repos_root);
    true
}

#[cfg(test)]
fn is_safe_executable_file_with_temp_policy(path: &Path, reject_temp_dir: bool) -> bool {
    let home = home_dir_or_fallback();
    is_safe_executable_file_for_home(path, &home, None, reject_temp_dir)
}

#[cfg(test)]
pub fn is_safe_executable_file(path: &Path) -> bool {
    is_safe_executable_file_with_temp_policy(path, !cfg!(test))
}

pub fn resolve_fleet_bin_for_home(
    settings: &DesktopSettings,
    path_env: &str,
    home: &Path,
) -> Option<PathBuf> {
    let configured_root = Path::new(&settings.repos_root);
    let trusted_root = if is_trusted_repos_root_for_home(configured_root, home) {
        Some(configured_root)
    } else {
        None
    };

    if let Some(env_bin) = std::env::var_os("AGY_FLEET_BIN") {
        let p = PathBuf::from(env_bin);
        if is_safe_executable_file_for_home(&p, home, trusted_root, !cfg!(test)) {
            return Some(p);
        }
    }
    if let Some(ref custom_bin) = settings.fleet_bin {
        let trimmed = custom_bin.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if is_safe_executable_file_for_home(&p, home, trusted_root, !cfg!(test)) {
                return Some(p);
            }
        }
    }
    if let Some(rr) = trusted_root {
        let configured_candidate = rr.join("agy-fleet").join("bin").join("agy-fleet");
        if is_safe_executable_file_for_home(
            &configured_candidate,
            home,
            trusted_root,
            !cfg!(test),
        ) {
            return Some(configured_candidate);
        }
    }
    let default_candidate = home
        .join("repos")
        .join("agy-fleet")
        .join("bin")
        .join("agy-fleet");
    if is_safe_executable_file_for_home(&default_candidate, home, trusted_root, !cfg!(test)) {
        return Some(default_candidate);
    }
    if let Some(p) = find_executable_in_path("agy-fleet", path_env) {
        if is_safe_executable_file_for_home(&p, home, trusted_root, !cfg!(test)) {
            return Some(p);
        }
    }
    None
}

pub fn resolve_fleet_bin(settings: &DesktopSettings, path_env: &str) -> Option<PathBuf> {
    resolve_fleet_bin_for_home(settings, path_env, &home_dir_or_fallback())
}

fn has_fleet_core(dir: &Path) -> bool {
    dir.join("lib").join("fleet_core.py").is_file()
}

pub fn resolve_fleet_dir_for_bin(
    fleet_bin: &Path,
    settings: &DesktopSettings,
    home: &Path,
) -> PathBuf {
    let canon_dir = fs::canonicalize(fleet_bin)
        .ok()
        .and_then(|p| p.parent().and_then(|b| b.parent()).map(Path::to_path_buf));
    let raw_dir = fleet_bin
        .parent()
        .and_then(|p| p.parent())
        .map(Path::to_path_buf);
    let configured_root = Path::new(&settings.repos_root);
    let trusted_repo_dir = is_trusted_repos_root_for_home(configured_root, home)
        .then(|| configured_root.join("agy-fleet"));
    let default_repo_dir = home.join("repos").join("agy-fleet");

    let candidates = [
        raw_dir,
        canon_dir,
        trusted_repo_dir.clone(),
        Some(default_repo_dir.clone()),
    ];
    for candidate in candidates.into_iter().flatten() {
        if has_fleet_core(&candidate) {
            return candidate;
        }
    }

    trusted_repo_dir.unwrap_or(default_repo_dir)
}

pub fn validate_mode(mode: &str) -> Result<&'static str, String> {
    match mode.trim() {
        "delegate" => Ok("delegate"),
        "magpie" => Ok("magpie"),
        "pro-only" => Ok("pro-only"),
        "main" => Ok("main"),
        other => Err(format!(
            "Invalid mode '{other}': expected one of delegate, magpie, pro-only, main"
        )),
    }
}

pub fn validate_preset(preset: &str) -> Result<&'static str, String> {
    match preset.trim() {
        "pro" => Ok("pro"),
        "ultra" => Ok("ultra"),
        other => Err(format!(
            "Invalid preset '{other}': expected one of pro, ultra"
        )),
    }
}

pub fn validate_warmup_target(target: &str) -> Result<&'static str, String> {
    match target.trim() {
        "all" => Ok("all"),
        "main" => Ok("main"),
        "designer" => Ok("designer"),
        "frontend" => Ok("frontend"),
        "backend" => Ok("backend"),
        "tester" => Ok("tester"),
        "qa" => Ok("qa"),
        "reviewer" => Ok("reviewer"),
        "isagani" => Ok("isagani"),
        "angkatan" => Ok("angkatan"),
        "ricardo" => Ok("ricardo"),
        "danilo" => Ok("danilo"),
        "tala" => Ok("tala"),
        "magat" => Ok("magat"),
        other => Err(format!("Invalid warmup target '{other}'")),
    }
}

pub fn validate_lifecycle_action(action: &str) -> Result<&'static str, String> {
    match action.trim() {
        "up" => Ok("up"),
        "restart" => Ok("restart"),
        "down" => Ok("down"),
        other => Err(format!(
            "Invalid lifecycle action '{other}': expected one of up, restart, down"
        )),
    }
}

pub fn validate_terminal_role(role: &str) -> Result<&'static str, String> {
    match role.trim() {
        "designer" => Ok("designer"),
        "frontend" => Ok("frontend"),
        "backend" => Ok("backend"),
        "tester" => Ok("tester"),
        "qa" => Ok("qa"),
        "reviewer" => Ok("reviewer"),
        other => Err(format!(
            "Invalid terminal role '{other}': expected one of designer, frontend, backend, tester, qa, reviewer"
        )),
    }
}

pub fn validate_terminal_action(action: &str) -> Result<&'static str, String> {
    match action.trim() {
        "login" => Ok("login"),
        "shell" => Ok("shell"),
        other => Err(format!(
            "Invalid terminal action '{other}': expected login or shell"
        )),
    }
}

pub fn validate_dispatch_worker(worker: &str) -> Result<&'static str, String> {
    match worker.trim() {
        "designer" => Ok("designer"),
        "frontend" => Ok("frontend"),
        "backend" => Ok("backend"),
        "tester" => Ok("tester"),
        "qa" => Ok("qa"),
        "reviewer" => Ok("reviewer"),
        "explorer" => Ok("explorer"),
        "isagani" => Ok("isagani"),
        "angkatan" => Ok("angkatan"),
        "ricardo" => Ok("ricardo"),
        "danilo" => Ok("danilo"),
        "tala" => Ok("tala"),
        "magat" => Ok("magat"),
        "bagtas" => Ok("bagtas"),
        other => Err(format!("Invalid worker '{other}'")),
    }
}

fn worker_to_agent_slug(worker: &str) -> &str {
    match worker {
        "designer" => "isagani",
        "frontend" => "angkatan",
        "backend" => "ricardo",
        "tester" => "danilo",
        "qa" => "tala",
        "reviewer" => "magat",
        "explorer" => "bagtas",
        other => other,
    }
}

pub fn validate_conversation_id(conv: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = conv else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let len_ok = (8..=64).contains(&trimmed.len());
    let chars_ok = trimmed
        .chars()
        .all(|c| c.is_ascii_hexdigit() || c == '-');
    if !len_ok || !chars_ok {
        return Err(
            "Invalid conversation ID: expected 8-64 hex/hyphen characters".to_string(),
        );
    }
    Ok(Some(trimmed.to_string()))
}

fn allowed_repo_roots(repos_root: &str) -> Vec<PathBuf> {
    let expanded = onboarding::expand_home_prefix(repos_root, &home_dir_or_fallback());
    let raw = PathBuf::from(&expanded);
    let mut roots = vec![raw.clone()];
    if let Ok(canon) = fs::canonicalize(&raw) {
        if canon != raw {
            roots.push(canon);
        }
    }
    roots
}

pub fn validate_repo_cwd_with_root(cwd: &str, repos_root: &str) -> Result<PathBuf, String> {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return Err("Working directory must not be empty".to_string());
    }
    let expanded = onboarding::expand_home_prefix(trimmed, &home_dir_or_fallback());
    let canon = fs::canonicalize(&expanded)
        .map_err(|e| format!("Invalid working directory '{trimmed}': {e}"))?;
    let roots = allowed_repo_roots(repos_root);
    validate_canonical_repo_path_with_roots(&canon, &roots)
}

#[cfg(test)]
pub fn validate_repo_cwd(cwd: &str) -> Result<PathBuf, String> {
    let settings = load_settings();
    validate_repo_cwd_with_root(cwd, &settings.repos_root)
}

fn validate_canonical_repo_path_with_roots(
    canon: &Path,
    roots: &[PathBuf],
) -> Result<PathBuf, String> {
    if !canon.is_dir() {
        return Err(format!(
            "Working directory is not a directory: {}",
            canon.display()
        ));
    }
    if !roots.iter().any(|root| canon.starts_with(root)) {
        let joined = roots
            .iter()
            .map(|r| r.display().to_string())
            .collect::<Vec<_>>()
            .join(" or ");
        return Err(format!(
            "Working directory must be inside {joined}: {}",
            canon.display()
        ));
    }
    Ok(canon.to_path_buf())
}

#[cfg(test)]
fn validate_canonical_repo_path(canon: &Path) -> Result<PathBuf, String> {
    let settings = load_settings();
    let roots = allowed_repo_roots(&settings.repos_root);
    validate_canonical_repo_path_with_roots(canon, &roots)
}

pub fn clamp_keep_recent(keep_recent: u32) -> u32 {
    keep_recent.clamp(1, 500)
}

#[cfg(unix)]
fn terminal_candidates() -> &'static [(&'static str, &'static [&'static str])] {
    &[
        ("x-terminal-emulator", &["-e"]),
        ("gnome-terminal", &["--"]),
        ("konsole", &["-e"]),
        ("xfce4-terminal", &["-x"]),
        ("kitty", &["-e"]),
        ("alacritty", &["-e"]),
        ("wezterm", &["start", "--"]),
        ("xterm", &["-e"]),
    ]
}

#[cfg(unix)]
fn has_gui_display() -> bool {
    std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty())
        || std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn to_wsl_path_str(raw: &str) -> String {
    if let Some(unc_rest) = raw.strip_prefix(r"\\?\UNC\") {
        return format!("//{}", unc_rest.replace('\\', "/"));
    }
    let trimmed = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = trimmed[2..].replace('\\', "/");
        format!("/mnt/{drive}{rest}")
    } else {
        trimmed.replace('\\', "/")
    }
}

#[cfg(windows)]
fn to_wsl_path(path: &Path) -> String {
    to_wsl_path_str(&path.to_string_lossy())
}

/// Suppress the console window flash for non-interactive children on Windows (no-op elsewhere).
/// Never apply to user-facing terminal launchers: those must open a visible window.
pub(crate) fn configure_background_command(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Masks high-confidence credential substrings (Bearer, Anthropic/OpenAI/GitHub/Google keys).
pub(crate) fn redact_sensitive_tokens(input: &str) -> String {
    const MASK: &str = "[REDACTED]";
    // (prefix, min token chars after prefix, case-insensitive prefix)
    const RULES: &[(&str, usize, bool)] = &[
        ("bearer ", 8, true),
        ("bearer\t", 8, true),
        ("sk-ant-", 8, false),
        ("sk-proj-", 8, false),
        ("sk-svcacct-", 8, false),
        ("github_pat_", 8, false),
        ("ghp_", 8, false),
        ("gho_", 8, false),
        ("ghs_", 8, false),
        ("ghu_", 8, false),
        ("glpat-", 8, false),
        ("xoxb-", 8, false),
        ("xoxp-", 8, false),
        ("xoxa-", 8, false),
        ("xoxr-", 8, false),
        ("xoxs-", 8, false),
        ("AIza", 8, false),
        ("ya29.", 16, false),
        ("1//0", 20, false),
        ("AKIA", 16, false),
        ("ASIA", 16, false),
        ("npm_", 20, false),
        ("pypi-", 20, false),
        ("sk_live_", 16, false),
        ("rk_live_", 16, false),
        ("eyJhbGci", 24, false),
    ];
    let is_tok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '=' | '+' | '/');
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    'outer: while i < input.len() {
        let rest = &input[i..];
        for (prefix, min_len, ci) in RULES {
            let hit = rest.get(..prefix.len()).is_some_and(|h| {
                if *ci { h.eq_ignore_ascii_case(prefix) } else { h == *prefix }
            });
            if !hit {
                continue;
            }
            let tail = &rest[prefix.len()..];
            let n: usize = tail.chars().take_while(|c| is_tok(*c)).map(char::len_utf8).sum();
            if n >= *min_len {
                if *ci {
                    out.push_str(&rest[..prefix.len()]);
                }
                out.push_str(MASK);
                i += prefix.len() + n;
                continue 'outer;
            }
        }
        let ch = rest.chars().next().unwrap_or_default();
        out.push(ch);
        i += ch.len_utf8().max(1);
    }
    out
}

fn build_fleet_command(
    fleet_bin: &Path,
    args: &[&str],
    settings: &DesktopSettings,
    path_env: &str,
) -> Command {
    #[cfg(windows)]
    {
        if settings.windows_use_wsl {
            if let Some(wsl) = find_executable_in_path("wsl.exe", path_env) {
                let wsl_bin = to_wsl_path(fleet_bin);
                let mut cmd = Command::new(wsl);
                configure_background_command(&mut cmd);
                cmd.args(["--", "bash", &wsl_bin]).args(args);
                cmd.env("PATH", path_env);
                return cmd;
            }
        }
        let mut cmd = Command::new("bash");
        configure_background_command(&mut cmd);
        cmd.arg(fleet_bin).args(args);
        cmd.env("PATH", path_env);
        cmd
    }
    #[cfg(unix)]
    {
        let _ = settings;
        let mut cmd = Command::new(fleet_bin);
        cmd.args(args);
        cmd.env("PATH", path_env);
        cmd.process_group(0);
        cmd
    }
}

pub fn kill_process_tree(pid: u32, force: bool) -> Result<(), String> {
    #[cfg(unix)]
    {
        let sig = if force { "KILL" } else { "TERM" };
        let pgid = format!("-{pid}");
        let pg_status = Command::new("kill")
            .args(["-s", sig, "--", &pgid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if pg_status.as_ref().is_ok_and(|s| s.success()) {
            return Ok(());
        }
        let pid_str = pid.to_string();
        let status = Command::new("kill")
            .args(["-s", sig, "--", &pid_str])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Failed to invoke kill for PID {pid}: {e}"))?;
        if !status.success() {
            return Err(format!(
                "Failed to signal process {pid} (status {status})"
            ));
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let _ = force;
        let pid_str = pid.to_string();
        let mut cmd = Command::new("taskkill");
        configure_background_command(&mut cmd);
        let status = cmd
            .args(["/PID", &pid_str, "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Failed to invoke taskkill for PID {pid}: {e}"))?;
        if !status.success() {
            return Err(format!(
                "Failed to terminate process tree {pid} (status {status})"
            ));
        }
        Ok(())
    }
}

struct PidGuard<'a>(Option<&'a Mutex<Option<u32>>>);

impl Drop for PidGuard<'_> {
    fn drop(&mut self) {
        if let Some(lock) = self.0 {
            if let Ok(mut guard) = lock.lock() {
                *guard = None;
            }
        }
    }
}

pub fn wait_with_timeout(
    mut child: Child,
    timeout: Duration,
    tracked_pid: Option<&Mutex<Option<u32>>>,
) -> Result<Output, String> {
    if let Some(lock) = tracked_pid {
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(child.id());
    }
    let _pid_guard = PidGuard(tracked_pid);

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    let _ = kill_process_tree(child.id(), true);
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    let timeout_label = if timeout.as_secs() > 0 {
                        format!("{}s", timeout.as_secs())
                    } else {
                        format!("{}ms", timeout.as_millis())
                    };
                    return Err(format!("Subprocess timed out after {timeout_label}"));
                }
                let remaining = deadline.saturating_duration_since(now);
                std::thread::sleep(remaining.min(Duration::from_millis(40)));
            }
            Err(e) => {
                let _ = kill_process_tree(child.id(), true);
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!("Failed while waiting for subprocess: {e}"));
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn run_fleet_cmd(
    fleet_bin: &Path,
    args: &[&str],
    settings: &DesktopSettings,
    timeout: Duration,
) -> Result<Output, String> {
    let path_env = enriched_path();
    let child = build_fleet_command(fleet_bin, args, settings, &path_env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to execute {}: {e}", fleet_bin.display()))?;
    wait_with_timeout(child, timeout, None)
}

fn run_fleet_cmd_with_stdin(
    fleet_bin: &Path,
    args: &[&str],
    stdin_data: &str,
    settings: &DesktopSettings,
    timeout: Duration,
    tracked_pid: Option<&Mutex<Option<u32>>>,
) -> Result<Output, String> {
    let path_env = enriched_path();
    let mut child = build_fleet_command(fleet_bin, args, settings, &path_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn {}: {e}", fleet_bin.display()))?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(stdin_data.as_bytes());
    }

    wait_with_timeout(child, timeout, tracked_pid)
}

fn output_error(context: &str, out: &Output) -> String {
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let detail = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("exit status {}", out.status)
    };
    format!("{context}: {}", redact_sensitive_tokens(&detail))
}

pub fn list_repo_dirs_in(root: &Path) -> Result<Vec<String>, String> {
    if !root.is_dir() {
        return Ok(vec![root.to_string_lossy().into_owned()]);
    }
    let root_str = root.to_string_lossy().into_owned();
    let mut repos = vec![root_str];

    let entries = fs::read_dir(root)
        .map_err(|e| format!("Failed to read {}: {e}", root.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || name_str == "node_modules" || name_str == "target" {
            continue;
        }
        if path.join(".git").exists() {
            repos.push(path.to_string_lossy().into_owned());
        }
        if let Ok(sub_entries) = fs::read_dir(&path) {
            for sub in sub_entries.flatten() {
                let sub_path = sub.path();
                if !sub_path.is_dir() {
                    continue;
                }
                let sub_name = sub.file_name();
                let sub_name_str = sub_name.to_string_lossy();
                if sub_name_str.starts_with('.')
                    || sub_name_str == "node_modules"
                    || sub_name_str == "target"
                {
                    continue;
                }
                if sub_path.join(".git").exists() {
                    repos.push(sub_path.to_string_lossy().into_owned());
                }
            }
        }
    }

    repos.sort();
    repos.dedup();
    Ok(repos)
}

#[tauri::command]
pub async fn fleet_status(
    force_refresh: Option<bool>,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<serde_json::Value, String> {
    let cache_state = cache.inner().clone();
    let force = force_refresh.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        get_or_fetch_status(&cache_state, force, STATUS_CACHE_TTL, || {
            let settings = load_settings();
            let path_env = enriched_path();
            let home = home_dir_or_fallback();
            let Some(fleet_bin) = resolve_fleet_bin(&settings, &path_env) else {
                return Ok(onboarding::build_standalone_snapshot(
                    &home,
                    &settings,
                    &path_env,
                ));
            };

            let fleet_dir = resolve_fleet_dir_for_bin(&fleet_bin, &settings, &home);
            #[cfg(windows)]
            let use_wsl =
                settings.windows_use_wsl && find_executable_in_path("wsl.exe", &path_env).is_some();
            #[cfg(not(windows))]
            let use_wsl = false;

            let out = if !use_wsl && !has_fleet_core(&fleet_dir) {
                run_fleet_cmd(
                    &fleet_bin,
                    &["status", "--json"],
                    &settings,
                    Duration::from_secs(25),
                )?
            } else {
                #[cfg(windows)]
                let mut cmd = if use_wsl {
                    if let Some(wsl) = find_executable_in_path("wsl.exe", &path_env) {
                        let wsl_dir = to_wsl_path(&fleet_dir);
                        let mut c = Command::new(wsl);
                        c.args([
                            "--",
                            "env",
                            &format!("PYTHONPATH={wsl_dir}"),
                            &format!("AGY_FLEET_DIR={wsl_dir}"),
                            "python3",
                            "-c",
                            STATUS_PYTHON_SCRIPT,
                        ]);
                        c
                    } else {
                        let mut c = Command::new("python3");
                        c.args(["-c", STATUS_PYTHON_SCRIPT])
                            .env("PYTHONPATH", &fleet_dir)
                            .env("AGY_FLEET_DIR", &fleet_dir);
                        c
                    }
                } else {
                    let mut c = Command::new("python3");
                    c.args(["-c", STATUS_PYTHON_SCRIPT])
                        .env("PYTHONPATH", &fleet_dir)
                        .env("AGY_FLEET_DIR", &fleet_dir);
                    c
                };

                #[cfg(unix)]
                let mut cmd = {
                    let mut c = Command::new("python3");
                    c.args(["-c", STATUS_PYTHON_SCRIPT])
                        .env("PYTHONPATH", &fleet_dir)
                        .env("AGY_FLEET_DIR", &fleet_dir);
                    c.process_group(0);
                    c
                };

                configure_background_command(&mut cmd);
                let child = cmd
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .map_err(|e| format!("Failed to run python3 for fleet_status: {e}"))?;

                wait_with_timeout(child, Duration::from_secs(25), None)
                    .map_err(|e| format!("fleet_status failed: {e}"))?
            };

            if !out.status.success() {
                return Err(output_error("fleet_status failed", &out));
            }
            let stdout = String::from_utf8_lossy(&out.stdout);
            let mut snap = serde_json::from_str::<serde_json::Value>(stdout.trim())
                .map_err(|e| format!("Invalid fleet_status JSON: {e}"))?;

            if let Ok(profiles) = list_agent_profiles_in(&agents_dir_for_home(&home)) {
                if let Some(entries) = snap.get_mut("entries").and_then(|v| v.as_array_mut()) {
                    for profile in profiles.into_iter().filter(|p| !p.is_builtin && p.installed) {
                        let already_present = entries.iter().any(|e| {
                            e.get("role").and_then(|v| v.as_str()) == Some(profile.slug.as_str())
                                || e.get("agent").and_then(|v| v.as_str())
                                    == Some(profile.slug.as_str())
                        });
                        if already_present {
                            continue;
                        }
                        let model_short = onboarding::short_model_label(&profile.model);
                        let empty_win = || {
                            serde_json::json!({
                                "pct": null,
                                "reset": "",
                                "reset_formatted": "—"
                            })
                        };
                        entries.push(serde_json::json!({
                            "role": profile.slug,
                            "name": profile.name,
                            "agent": profile.slug,
                            "label": format!("{} ({})", profile.name, profile.slug),
                            "state_label": "READY",
                            "state_severity": "ok",
                            "guidance": format!(
                                "Custom local agent `{}` via `{}`",
                                profile.slug, settings.preferred_cli
                            ),
                            "guidance_severity": "ok",
                            "is_host": false,
                            "container": "local-agent",
                            "mount_mode": "rw",
                            "running": true,
                            "keyring_ok": true,
                            "authed": true,
                            "email": null,
                            "model": profile.model,
                            "model_short": if model_short.is_empty() { "—" } else { &model_short },
                            "runner": "local-cli",
                            "quotas": {
                                "gemini_weekly": empty_win(),
                                "gemini_5h": empty_win(),
                                "other_weekly": empty_win(),
                                "other_5h": empty_win()
                            },
                            "duplicate_with": [],
                            "error": null
                        }));
                    }
                }
            }

            Ok(snap)
        })
    })
    .await
    .map_err(|e| format!("fleet_status task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_set_mode(
    mode: String,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<String, String> {
    let valid_mode = validate_mode(&mode)?;
    let cache_state = cache.inner().clone();
    invalidate_status_cache(&cache_state);
    tauri::async_runtime::spawn_blocking(move || {
        let mut settings = load_settings();
        let path_env = enriched_path();
        if let Some(fleet_bin) = resolve_fleet_bin(&settings, &path_env) {
            let out = run_fleet_cmd(
                &fleet_bin,
                &["mode", valid_mode],
                &settings,
                Duration::from_secs(120),
            )?;
            if !out.status.success() {
                return Err(output_error("fleet_set_mode failed", &out));
            }
            settings.fallback_mode = valid_mode.to_string();
            let _ = save_settings(&settings);
            invalidate_status_cache(&cache_state);
            let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
            return Ok(if msg.is_empty() {
                format!("Mode set to {valid_mode}")
            } else {
                msg
            });
        }

        settings.fallback_mode = valid_mode.to_string();
        save_settings(&settings)?;
        onboarding::write_standalone_delegation_rule(
            &home_dir_or_fallback(),
            &settings.fallback_mode,
            &settings.fallback_preset,
        )?;
        invalidate_status_cache(&cache_state);
        Ok(format!("Mode set to {valid_mode} (standalone)"))
    })
    .await
    .map_err(|e| format!("fleet_set_mode task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_set_preset(
    preset: String,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<String, String> {
    let valid_preset = validate_preset(&preset)?;
    let cache_state = cache.inner().clone();
    invalidate_status_cache(&cache_state);
    tauri::async_runtime::spawn_blocking(move || {
        let mut settings = load_settings();
        let path_env = enriched_path();
        if let Some(fleet_bin) = resolve_fleet_bin(&settings, &path_env) {
            let out = run_fleet_cmd(
                &fleet_bin,
                &["preset", valid_preset],
                &settings,
                Duration::from_secs(120),
            )?;
            if !out.status.success() {
                return Err(output_error("fleet_set_preset failed", &out));
            }
            settings.fallback_preset = valid_preset.to_string();
            let _ = save_settings(&settings);
            invalidate_status_cache(&cache_state);
            let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
            return Ok(if msg.is_empty() {
                format!("Preset set to {valid_preset}")
            } else {
                msg
            });
        }

        settings.fallback_preset = valid_preset.to_string();
        save_settings(&settings)?;
        onboarding::write_standalone_delegation_rule(
            &home_dir_or_fallback(),
            &settings.fallback_mode,
            &settings.fallback_preset,
        )?;
        invalidate_status_cache(&cache_state);
        Ok(format!("Preset set to {valid_preset} (standalone)"))
    })
    .await
    .map_err(|e| format!("fleet_set_preset task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_warmup(
    target: String,
    force: bool,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<serde_json::Value, String> {
    let valid_target = validate_warmup_target(&target)?;
    let cache_state = cache.inner().clone();
    invalidate_status_cache(&cache_state);
    tauri::async_runtime::spawn_blocking(move || {
        let settings = load_settings();
        let path_env = enriched_path();
        let fleet_bin = resolve_fleet_bin(&settings, &path_env).ok_or_else(|| {
            "agy-fleet CLI is not installed on this machine (warmup requires Docker fleet containers)"
                .to_string()
        })?;

        let mut args = vec!["warmup", valid_target];
        if force {
            args.push("--force");
        }
        args.push("--json");

        let out = run_fleet_cmd(&fleet_bin, &args, &settings, Duration::from_secs(180))?;
        invalidate_status_cache(&cache_state);
        let stdout = String::from_utf8_lossy(&out.stdout);
        // `agy-fleet warmup --json` exits 1 when any item failed, while still emitting valid JSON.
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
            return Ok(json);
        }
        Err(output_error("fleet_warmup failed", &out))
    })
    .await
    .map_err(|e| format!("fleet_warmup task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_lifecycle(
    action: String,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<String, String> {
    let valid_action = validate_lifecycle_action(&action)?;
    let cache_state = cache.inner().clone();
    invalidate_status_cache(&cache_state);
    tauri::async_runtime::spawn_blocking(move || {
        let settings = load_settings();
        let path_env = enriched_path();
        let fleet_bin = resolve_fleet_bin(&settings, &path_env).ok_or_else(|| {
            "agy-fleet CLI is not installed on this machine (container lifecycle requires agy-fleet + Docker)"
                .to_string()
        })?;

        let out = run_fleet_cmd(
            &fleet_bin,
            &[valid_action],
            &settings,
            Duration::from_secs(180),
        )?;
        invalidate_status_cache(&cache_state);
        if !out.status.success() {
            return Err(output_error("fleet_lifecycle failed", &out));
        }
        let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(if msg.is_empty() {
            format!("Fleet {valid_action} completed")
        } else {
            msg
        })
    })
    .await
    .map_err(|e| format!("fleet_lifecycle task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_clean(keep_recent: u32, dry_run: bool) -> Result<String, String> {
    let clamped = clamp_keep_recent(keep_recent);
    tauri::async_runtime::spawn_blocking(move || {
        let settings = load_settings();
        let path_env = enriched_path();
        let fleet_bin = resolve_fleet_bin(&settings, &path_env).ok_or_else(|| {
            "agy-fleet CLI is not installed on this machine".to_string()
        })?;

        let keep_str = clamped.to_string();
        let mut args = vec!["clean", "--keep-recent", keep_str.as_str()];
        if dry_run {
            args.push("--dry-run");
        }
        let out = run_fleet_cmd(&fleet_bin, &args, &settings, Duration::from_secs(120))?;
        if !out.status.success() {
            return Err(output_error("fleet_clean failed", &out));
        }
        let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(if msg.is_empty() {
            "Clean completed".to_string()
        } else {
            msg
        })
    })
    .await
    .map_err(|e| format!("fleet_clean task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_open_terminal_action(
    role: String,
    action: String,
    cli: Option<String>,
    use_docker: Option<bool>,
) -> Result<String, String> {
    let valid_role = validate_terminal_role(&role)?;
    let valid_action = validate_terminal_action(&action)?;
    let valid_cli = cli.as_deref().map(validate_preferred_cli).transpose()?;

    tauri::async_runtime::spawn_blocking(move || {
        let settings = load_settings();
        let path_env = enriched_path();
        let fleet_bin = resolve_fleet_bin(&settings, &path_env);

        // Per-container account sign-in: explicit, or implied by a CLI choice / no host fleet CLI.
        let docker_wanted = match use_docker {
            Some(explicit) => explicit,
            None => {
                (valid_cli.is_some() || fleet_bin.is_none())
                    && find_executable_in_path("docker", &path_env).is_some_and(|d| {
                        container_running(&d, &format!("agy-{valid_role}"), &path_env)
                    })
            }
        };
        if docker_wanted {
            let cli_name = valid_cli.unwrap_or(settings.preferred_cli.as_str());
            return open_docker_terminal(valid_role, valid_action, cli_name, &path_env);
        }

        #[cfg(unix)]
        {
            if !has_gui_display() {
                let fallback = match fleet_bin {
                    Some(ref p) => format!("{} {valid_action} {valid_role}", p.display()),
                    None => format!("{} (in {})", settings.preferred_cli, settings.repos_root),
                };
                return Ok(format!(
                    "No X11/Wayland display detected. Run in a terminal:\n  {fallback}"
                ));
            }

            for (term_name, term_flags) in terminal_candidates() {
                let Some(term_bin) = find_executable_in_path(term_name, &path_env) else {
                    continue;
                };
                let mut cmd = Command::new(&term_bin);
                cmd.args(*term_flags);
                if let Some(ref bin_path) = fleet_bin {
                    cmd.arg("bash")
                        .arg(bin_path)
                        .arg(valid_action)
                        .arg(valid_role);
                } else {
                    let cli = &settings.preferred_cli;
                    let cwd = &settings.repos_root;
                    if Path::new(cwd).is_dir() {
                        cmd.current_dir(cwd);
                    }
                    if valid_action == "login" && cli == "agy" {
                        cmd.arg("agy");
                    } else {
                        cmd.arg("bash");
                    }
                }
                let spawn_res = cmd
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();

                if let Ok(mut child) = spawn_res {
                    // Detect immediate wrapper failures (e.g. gnome-terminal D-Bus exit) before reporting success.
                    std::thread::sleep(Duration::from_millis(80));
                    if let Ok(Some(status)) = child.try_wait() {
                        if !status.success() {
                            continue;
                        }
                    } else {
                        std::thread::spawn(move || {
                            let _ = child.wait();
                        });
                    }
                    return Ok(format!(
                        "Opened {term_name} for `{valid_action} {valid_role}`."
                    ));
                }
            }

            let fallback = match fleet_bin {
                Some(ref p) => format!("{} {valid_action} {valid_role}", p.display()),
                None => format!("{} (in {})", settings.preferred_cli, settings.repos_root),
            };
            Ok(format!(
                "No supported GUI terminal binary found. Run in a terminal:\n  {fallback}"
            ))
        }

        #[cfg(windows)]
        {
            let repo_dir = &settings.repos_root;
            if let (Some(ref bin_path), true) = (&fleet_bin, settings.windows_use_wsl) {
                let wsl_bin = to_wsl_path(bin_path);
                if let Some(wt_bin) = find_executable_in_path("wt.exe", &path_env) {
                    let mut cmd = Command::new(&wt_bin);
                    if Path::new(repo_dir).is_dir() {
                        cmd.current_dir(repo_dir);
                    }
                    if let Ok(mut child) = cmd
                        .args([
                            "new-tab",
                            "wsl.exe",
                            "bash",
                            &wsl_bin,
                            valid_action,
                            valid_role,
                        ])
                        .env("PATH", &path_env)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn()
                    {
                        std::thread::sleep(Duration::from_millis(80));
                        if child
                            .try_wait()
                            .ok()
                            .flatten()
                            .is_none_or(|st| st.success())
                        {
                            std::thread::spawn(move || {
                                let _ = child.wait();
                            });
                            return Ok(format!(
                                "Opened wt.exe for `{valid_action} {valid_role}`."
                            ));
                        }
                    }
                }
                let wsl_exe = find_executable_in_path("wsl.exe", &path_env)
                    .unwrap_or_else(|| PathBuf::from("wsl.exe"));
                let mut cmd = Command::new(&wsl_exe);
                if Path::new(repo_dir).is_dir() {
                    cmd.current_dir(repo_dir);
                }
                if let Ok(mut child) = cmd
                    .args(["--", "bash", &wsl_bin, valid_action, valid_role])
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                {
                    std::thread::sleep(Duration::from_millis(80));
                    if child
                        .try_wait()
                        .ok()
                        .flatten()
                        .is_none_or(|st| st.success())
                    {
                        std::thread::spawn(move || {
                            let _ = child.wait();
                        });
                        return Ok(format!(
                            "Opened wsl.exe for `{valid_action} {valid_role}`."
                        ));
                    }
                }
            }

            for term in ["pwsh.exe", "powershell.exe"] {
                let Some(term_bin) = find_executable_in_path(term, &path_env) else {
                    continue;
                };
                let mut cmd = Command::new(&term_bin);
                if Path::new(repo_dir).is_dir() {
                    cmd.current_dir(repo_dir);
                }
                if let Ok(mut child) = cmd
                    .args(["-NoExit"])
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                {
                    std::thread::sleep(Duration::from_millis(80));
                    if let Ok(Some(status)) = child.try_wait() {
                        if !status.success() {
                            continue;
                        }
                    } else {
                        std::thread::spawn(move || {
                            let _ = child.wait();
                        });
                    }
                    return Ok(format!(
                        "Opened {term} in `{repo_dir}` for `{valid_action} {valid_role}`."
                    ));
                }
            }
            Ok(format!(
                "No Windows terminal executable found. Open PowerShell in `{repo_dir}` and run `{}`.",
                settings.preferred_cli
            ))
        }
    })
    .await
    .map_err(|e| format!("fleet_open_terminal_action task failed: {e}"))?
}

pub fn resolve_agy_standalone_model(
    worker: &str,
    profile_model: Option<&str>,
    preset: &str,
    mode: Option<&str>,
) -> Option<String> {
    let raw = profile_model.unwrap_or("").trim();
    if mode == Some("main") {
        if let Some(role_key) = onboarding::builtin_role_key(worker) {
            let is_default = raw.is_empty()
                || matches!(raw, "inherit" | "pro" | "flash" | "flash_lite")
                || onboarding::is_builtin_default_model(role_key, raw);
            if is_default {
                let (runner, model) = onboarding::main_mode_spec_for_role(role_key, preset);
                if runner == "host-agy" && model.starts_with("claude-") {
                    return Some(model.to_string());
                }
            }
        }
    }
    if raw.starts_with("gemini-") {
        return Some(raw.to_string());
    }
    if raw.is_empty() || matches!(raw, "inherit" | "pro" | "flash" | "flash_lite") {
        return onboarding::builtin_role_key(worker)
            .map(|role_key| onboarding::cli_model_for_role(role_key, preset).to_string());
    }
    None
}

fn dispatch_standalone(
    worker: &str,
    canon_cwd: &Path,
    brief: &str,
    valid_conv: Option<&str>,
    settings: &DesktopSettings,
    path_env: &str,
    tracked_pid: &Mutex<Option<u32>>,
) -> Result<serde_json::Value, String> {
    let cli_name = settings.preferred_cli.as_str();
    let cli_bin = find_executable_in_path(cli_name, path_env).ok_or_else(|| {
        format!(
            "Preferred CLI '{cli_name}' is not installed or not on PATH. Open Setup & Agents to configure."
        )
    })?;

    let home = home_dir_or_fallback();
    let agent_slug = worker_to_agent_slug(worker);
    let profile = load_agent_profile_for_dispatch(&home, agent_slug);
    let instructions = profile
        .as_ref()
        .map(|p| p.instructions.as_str())
        .unwrap_or("");

    let mut cmd = Command::new(&cli_bin);
    configure_background_command(&mut cmd);
    cmd.current_dir(canon_cwd)
        .env("PATH", path_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    cmd.process_group(0);

    let stdin_payload = match cli_name {
        "agy" => {
            cmd.args([
                "--agent",
                agent_slug,
                "--dangerously-skip-permissions",
                "--output-format",
                "json",
            ]);
            if let Some(resolved_model) = resolve_agy_standalone_model(
                worker,
                profile.as_ref().map(|p| p.model.as_str()),
                &settings.fallback_preset,
                Some(&settings.fallback_mode),
            ) {
                cmd.args(["--model", &resolved_model]);
            }
            if let Some(conv) = valid_conv {
                cmd.args(["--conversation", conv]);
            }
            brief.to_string()
        }
        "claude" => {
            cmd.args(["-p", "--output-format", "json"]);
            let claude_agent_file =
                claude_agents_dir_for_home(&home).join(format!("{agent_slug}.md"));
            if claude_agent_file.is_file() {
                cmd.args(["--agent", agent_slug]);
            } else if !instructions.trim().is_empty() {
                cmd.args(["--append-system-prompt", instructions]);
            }
            if let Some(conv) = valid_conv {
                cmd.args(["--resume", conv]);
            }
            brief.to_string()
        }
        "codex" => {
            cmd.args(["exec", "-"]);
            if instructions.trim().is_empty() {
                brief.to_string()
            } else {
                format!("Role Instructions:\n{instructions}\n\nTask:\n{brief}")
            }
        }
        other => {
            return Err(format!("Unsupported standalone CLI '{other}'"));
        }
    };

    let started = Instant::now();
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {cli_name}: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(stdin_payload.as_bytes());
    }
    let out = wait_with_timeout(child, Duration::from_secs(315), Some(tracked_pid))?;
    let duration_seconds = started.elapsed().as_secs_f64();

    let stdout = redact_sensitive_tokens(String::from_utf8_lossy(&out.stdout).trim());
    let stderr = redact_sensitive_tokens(String::from_utf8_lossy(&out.stderr).trim());

    if let Ok(mut json) = serde_json::from_str::<serde_json::Value>(&stdout) {
        if let Some(obj) = json.as_object_mut() {
            obj.entry("worker".to_string())
                .or_insert_with(|| serde_json::Value::String(worker.to_string()));
            obj.entry("mode".to_string())
                .or_insert_with(|| serde_json::Value::String(settings.fallback_mode.clone()));
            obj.entry("runner".to_string())
                .or_insert_with(|| serde_json::Value::String(cli_name.to_string()));
            obj.entry("duration_seconds".to_string())
                .or_insert_with(|| serde_json::json!(duration_seconds));
            if !obj.contains_key("status") {
                obj.insert(
                    "status".to_string(),
                    serde_json::Value::String(if out.status.success() {
                        "SUCCESS".to_string()
                    } else {
                        "ERROR".to_string()
                    }),
                );
            }
            if !out.status.success() && !obj.contains_key("error") && !stderr.is_empty() {
                obj.insert("error".to_string(), serde_json::Value::String(stderr.clone()));
            }
            return Ok(json);
        }
    }

    if out.status.success() {
        Ok(serde_json::json!({
            "status": "SUCCESS",
            "worker": worker,
            "mode": settings.fallback_mode,
            "runner": cli_name,
            "duration_seconds": duration_seconds,
            "response": stdout
        }))
    } else {
        let err_msg = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            redact_sensitive_tokens(&stdout)
        } else {
            format!("{cli_name} exited with status {}", out.status)
        };
        Ok(serde_json::json!({
            "status": "ERROR",
            "worker": worker,
            "mode": settings.fallback_mode,
            "runner": cli_name,
            "duration_seconds": duration_seconds,
            "error": err_msg
        }))
    }
}

#[tauri::command]
pub async fn fleet_dispatch_task(
    req: DispatchRequest,
    app: tauri::AppHandle,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<serde_json::Value, String> {
    if req.brief.trim().is_empty() {
        return Err("Brief must not be empty".to_string());
    }
    let valid_conv = validate_conversation_id(req.conversation.as_deref())?;
    let raw_worker = req.worker;
    let raw_cwd = req.cwd;
    let brief = req.brief;
    let force_docker = req.force_docker.unwrap_or(false);
    let force = req.force.unwrap_or(true);
    let cache_state = cache.inner().clone();

    let res = tauri::async_runtime::spawn_blocking(move || {
        let settings = load_settings();
        let path_env = enriched_path();
        let fleet_bin = resolve_fleet_bin(&settings, &path_env);
        let home = home_dir_or_fallback();

        let (valid_worker, is_custom_role): (String, bool) = match validate_dispatch_worker(&raw_worker) {
            Ok(w) => (w.to_string(), false),
            Err(err) => {
                let slug = validate_agent_slug(&raw_worker).map_err(|_| err.clone())?;
                let agent_file = agents_dir_for_home(&home).join(&slug).join("agent.md");
                if agent_file.is_file() {
                    (slug, true)
                } else {
                    return Err(err);
                }
            }
        };

        let canon_cwd = validate_repo_cwd_with_root(&raw_cwd, &settings.repos_root)?;
        let dispatch_state = app.state::<DispatchState>();

        if is_custom_role || fleet_bin.is_none() {
            return dispatch_standalone(
                &valid_worker,
                &canon_cwd,
                &brief,
                valid_conv.as_deref(),
                &settings,
                &path_env,
                &dispatch_state.0,
            );
        }
        let fleet_bin = fleet_bin.expect("checked Some above");

        #[cfg(windows)]
        let cwd_owned = if settings.windows_use_wsl
            && find_executable_in_path("wsl.exe", &path_env).is_some()
        {
            to_wsl_path(&canon_cwd)
        } else {
            canon_cwd
                .to_str()
                .ok_or_else(|| "Working directory path is not valid UTF-8".to_string())?
                .to_string()
        };
        #[cfg(unix)]
        let cwd_owned = canon_cwd
            .to_str()
            .ok_or_else(|| "Working directory path is not valid UTF-8".to_string())?
            .to_string();
        let cwd_str = cwd_owned.as_str();

        let mut args = vec![
            "run",
            valid_worker.as_str(),
            "--cwd",
            cwd_str,
            "--raw-json",
            "--timeout",
            "300",
        ];
        if force {
            args.push("--force");
        }
        if force_docker {
            args.push("--docker");
        }
        if let Some(ref conv) = valid_conv {
            args.push("--conversation");
            args.push(conv.as_str());
        }

        let out = run_fleet_cmd_with_stdin(
            &fleet_bin,
            &args,
            &brief,
            &settings,
            Duration::from_secs(315),
            Some(&dispatch_state.0),
        )?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        // Return structured JSON envelope even on non-zero exit so frontend renders errors cleanly.
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
            return Ok(json);
        }
        if !out.status.success() {
            return Err(output_error("fleet_dispatch_task failed", &out));
        }
        Err("fleet_dispatch_task returned non-JSON output".to_string())
    })
    .await
    .map_err(|e| format!("fleet_dispatch_task task failed: {e}"))?;

    invalidate_status_cache(&cache_state);
    res
}

fn process_tree_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let pgid = format!("-{pid}");
        if Command::new("kill")
            .args(["-s", "0", "--", &pgid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
        {
            return true;
        }
        let pid_str = pid.to_string();
        Command::new("kill")
            .args(["-s", "0", "--", &pid_str])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

#[tauri::command]
pub async fn fleet_cancel_dispatch(
    state: tauri::State<'_, DispatchState>,
) -> Result<ActionResult, String> {
    let pid = {
        let guard = state
            .0
            .lock()
            .map_err(|_| "Dispatch state lock poisoned".to_string())?;
        guard.ok_or_else(|| "No active dispatch to cancel".to_string())?
    };

    tauri::async_runtime::spawn_blocking(move || {
        kill_process_tree(pid, false)?;
        #[cfg(unix)]
        {
            std::thread::sleep(Duration::from_millis(250));
            if process_tree_alive(pid) {
                let _ = kill_process_tree(pid, true);
            }
        }
        Ok(ActionResult {
            ok: true,
            message: format!("Cancelled active dispatch process {pid}"),
        })
    })
    .await
    .map_err(|e| format!("fleet_cancel_dispatch task failed: {e}"))?
}

#[tauri::command]
pub async fn list_repo_dirs() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let settings = load_settings();
        list_repo_dirs_in(Path::new(&settings.repos_root))
    })
    .await
    .map_err(|e| format!("list_repo_dirs task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_detect_environment() -> Result<EnvironmentReport, String> {
    tauri::async_runtime::spawn_blocking(|| Ok(current_environment()))
        .await
        .map_err(|e| format!("fleet_detect_environment task failed: {e}"))?
}

fn current_environment() -> EnvironmentReport {
    let settings = load_settings();
    let path_env = enriched_path();
    let fleet_bin = resolve_fleet_bin(&settings, &path_env);
    onboarding::detect_environment_in(
        &home_dir_or_fallback(),
        &settings,
        fleet_bin.as_deref(),
        &path_env,
    )
}

#[tauri::command]
pub async fn fleet_list_agent_profiles() -> Result<Vec<AgentProfile>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let agents_dir = agents_dir_for_home(&home_dir_or_fallback());
        onboarding::list_agent_profiles_in(&agents_dir)
    })
    .await
    .map_err(|e| format!("fleet_list_agent_profiles task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_save_agent_profile(
    req: SaveAgentProfileRequest,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<AgentProfile, String> {
    let cache_state = cache.inner().clone();
    invalidate_status_cache(&cache_state);
    tauri::async_runtime::spawn_blocking(move || {
        let home = home_dir_or_fallback();
        let res = onboarding::save_agent_profile_with_codex_in(
            &agents_dir_for_home(&home),
            &claude_agents_dir_for_home(&home),
            Some(&codex_agents_file_for_home(&home)),
            &req,
        );
        invalidate_status_cache(&cache_state);
        res
    })
    .await
    .map_err(|e| format!("fleet_save_agent_profile task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_delete_agent_profile(
    slug: String,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<ActionResult, String> {
    let cache_state = cache.inner().clone();
    invalidate_status_cache(&cache_state);
    tauri::async_runtime::spawn_blocking(move || {
        let home = home_dir_or_fallback();
        let res = onboarding::delete_agent_profile_in(
            &agents_dir_for_home(&home),
            &claude_agents_dir_for_home(&home),
            &slug,
        );
        invalidate_status_cache(&cache_state);
        res
    })
    .await
    .map_err(|e| format!("fleet_delete_agent_profile task failed: {e}"))?
}

#[tauri::command]
pub async fn fleet_complete_onboarding(
    req: OnboardingSetupRequest,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<EnvironmentReport, String> {
    let cache_state = cache.inner().clone();
    invalidate_status_cache(&cache_state);
    tauri::async_runtime::spawn_blocking(move || {
        let home = home_dir_or_fallback();
        let settings_path = onboarding::settings_file_path();
        let current = onboarding::load_settings_from(&settings_path);
        let path_env = enriched_path();
        let fleet_bin = resolve_fleet_bin(&current, &path_env);

        let report = onboarding::complete_onboarding_in(
            &home,
            &settings_path,
            &req,
            fleet_bin.as_deref(),
            &path_env,
        )?;

        if let Some(ref bin) = fleet_bin {
            let updated = onboarding::load_settings_from(&settings_path);
            let _ = run_fleet_cmd(
                bin,
                &["mode", &updated.fallback_mode],
                &updated,
                Duration::from_secs(60),
            );
            let _ = run_fleet_cmd(
                bin,
                &["preset", &updated.fallback_preset],
                &updated,
                Duration::from_secs(60),
            );
        }

        invalidate_status_cache(&cache_state);
        Ok(report)
    })
    .await
    .map_err(|e| format!("fleet_complete_onboarding task failed: {e}"))?
}

// ---------------------------------------------------------------------------
// Terminal launching, tool installer and container provisioning
// ---------------------------------------------------------------------------

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// UTF-16LE + base64, the format `powershell -EncodedCommand` expects (immune to quoting/`;` issues in `wt.exe`).
fn powershell_encoded_command(script: &str) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

struct TerminalJob {
    bash: String,
    powershell: String,
    cmd: String,
    cwd: Option<PathBuf>,
}

/// Spawns a detached terminal process; false when it exits non-zero right away
/// (e.g. gnome-terminal D-Bus wrapper failures) so the caller can try the next candidate.
fn spawn_terminal_process(cmd: &mut Command, path_env: &str, cwd: Option<&Path>) -> bool {
    if let Some(dir) = cwd.filter(|d| d.is_dir()) {
        cmd.current_dir(dir);
    }
    let Ok(mut child) = cmd
        .env("PATH", path_env)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    std::thread::sleep(Duration::from_millis(80));
    if let Ok(Some(status)) = child.try_wait() {
        return status.success();
    }
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    true
}

#[cfg(unix)]
fn launch_terminal_unix(job: &TerminalJob, path_env: &str) -> Result<String, String> {
    if !has_gui_display() {
        return Err("No X11/Wayland display detected".to_string());
    }
    for (term_name, term_flags) in terminal_candidates() {
        let Some(term_bin) = find_executable_in_path(term_name, path_env) else {
            continue;
        };
        let mut cmd = Command::new(&term_bin);
        cmd.args(*term_flags).args(["bash", "-lc", &job.bash]);
        if spawn_terminal_process(&mut cmd, path_env, job.cwd.as_deref()) {
            return Ok((*term_name).to_string());
        }
    }
    Err("No supported GUI terminal binary found".to_string())
}

/// `cmd.exe /k` tail passed verbatim (via `raw_arg`) so inner quoted paths survive.
#[cfg_attr(unix, allow(dead_code))]
fn format_cmd_k_raw_arg(cmd_line: &str) -> String {
    format!("/k {cmd_line}")
}

#[cfg_attr(unix, allow(dead_code))]
fn launch_terminal_windows(job: &TerminalJob, path_env: &str) -> Result<String, String> {
    let encoded = powershell_encoded_command(&job.powershell);
    let ps_args = ["-NoExit", "-EncodedCommand", encoded.as_str()];
    let cwd = job.cwd.as_deref();
    if let Some(wt) = find_executable_in_path("wt.exe", path_env) {
        let mut cmd = Command::new(wt);
        cmd.args(["new-tab", "powershell.exe"]).args(ps_args);
        if spawn_terminal_process(&mut cmd, path_env, cwd) {
            return Ok("wt.exe".to_string());
        }
    }
    for term in ["powershell.exe", "pwsh.exe"] {
        if let Some(bin) = find_executable_in_path(term, path_env) {
            let mut cmd = Command::new(bin);
            cmd.args(ps_args);
            if spawn_terminal_process(&mut cmd, path_env, cwd) {
                return Ok(term.to_string());
            }
        }
    }
    if let Some(bin) = find_executable_in_path("cmd.exe", path_env) {
        let mut cmd = Command::new(bin);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(format_cmd_k_raw_arg(&job.cmd));
        }
        #[cfg(not(windows))]
        cmd.args(["/k", job.cmd.as_str()]);
        if spawn_terminal_process(&mut cmd, path_env, cwd) {
            return Ok("cmd.exe".to_string());
        }
    }
    Err("No Windows terminal executable found".to_string())
}

fn launch_terminal_job(job: &TerminalJob, path_env: &str) -> Result<String, String> {
    #[cfg(unix)]
    {
        launch_terminal_unix(job, path_env)
    }
    #[cfg(not(unix))]
    {
        launch_terminal_windows(job, path_env)
    }
}

/// Wraps a bash command so the terminal stays open until the user dismisses it.
fn bash_hold_open(path_env: &str, command: &str) -> String {
    format!(
        "export PATH={}; {command}; echo; read -rp \"Press Enter to close...\" _",
        sh_quote(path_env)
    )
}

fn tail_chars(s: &str, max: usize) -> String {
    let count = s.chars().count();
    if count <= max {
        return s.to_string();
    }
    let tail: String = s.chars().skip(count - max).collect();
    format!("…{tail}")
}

fn output_log(out: &Output) -> String {
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    let joined = format!("{}\n{}", stdout.trim(), stderr.trim());
    tail_chars(&redact_sensitive_tokens(joined.trim()), 4000)
}

/// Non-interactive child tracked in `slot` so `fleet_cancel_install` can kill its process tree.
fn run_tracked(
    program: &str,
    args: &[String],
    path_env: &str,
    cwd: &Path,
    timeout: Duration,
    slot: &Mutex<Option<u32>>,
) -> Result<Output, String> {
    let bin = find_executable_in_path(program, path_env).unwrap_or_else(|| PathBuf::from(program));
    let mut cmd = Command::new(&bin);
    cmd.args(args)
        .env("PATH", path_env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if cwd.is_dir() {
        cmd.current_dir(cwd);
    }
    #[cfg(unix)]
    cmd.process_group(0);
    configure_background_command(&mut cmd);
    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start {}: {e}", bin.display()))?;
    wait_with_timeout(child, timeout, Some(slot))
}

struct InstallOutcome {
    ok: bool,
    launched: bool,
    command_run: String,
    log: String,
}

impl InstallOutcome {
    fn new(ok: bool, launched: bool, command_run: &str, log: impl Into<String>) -> Self {
        Self {
            ok,
            launched,
            command_run: command_run.to_string(),
            log: log.into(),
        }
    }
}

fn run_outcome(
    program: &str,
    args: &[String],
    path_env: &str,
    cwd: &Path,
    timeout: Duration,
    slot: &Mutex<Option<u32>>,
) -> InstallOutcome {
    let display = format!("{program} {}", args.join(" "));
    match run_tracked(program, args, path_env, cwd, timeout, slot) {
        Ok(out) => {
            let mut log = output_log(&out);
            if !out.status.success() {
                log = format!("{log}\n(exit status: {})", out.status);
            }
            InstallOutcome::new(out.status.success(), false, &display, log)
        }
        Err(e) => InstallOutcome::new(false, false, &display, e),
    }
}

fn install_skills(
    home: &Path,
    settings: &DesktopSettings,
    path_env: &str,
    slot: &Mutex<Option<u32>>,
) -> InstallOutcome {
    let npx_cmd = format!("npx {}", onboarding::SKILLS_NPX_ARGS);
    let mut log = match onboarding::install_baseline_skills(home, &settings.model_overrides) {
        Ok(summary) => summary,
        Err(e) => return InstallOutcome::new(false, false, "seed baseline skills", e),
    };
    match find_executable_in_path("npx", path_env) {
        Some(npx) => {
            let args: Vec<String> = npx_cmd.split(' ').skip(1).map(str::to_string).collect();
            let r = run_outcome(
                &npx.to_string_lossy(),
                &args,
                path_env,
                home,
                Duration::from_secs(60),
                slot,
            );
            // Baseline was seeded natively, so an offline/failed npx never fails the install.
            log.push_str(&format!(
                "\nOptional ui-sdk skill via npx ({}):\n{}",
                if r.ok { "ok" } else { "skipped/failed" },
                r.log
            ));
        }
        None => log.push_str("\nnpx not found on PATH; skipped optional ui-sdk skill."),
    }
    InstallOutcome::new(true, false, &npx_cmd, log)
}

fn install_tool_outcome(
    tool: &str,
    prefer_terminal: bool,
    home: &Path,
    settings: &DesktopSettings,
    path_env: &str,
    slot: &Mutex<Option<u32>>,
) -> InstallOutcome {
    if tool == "skills" {
        return install_skills(home, settings, path_env, slot);
    }
    let windows = cfg!(windows);
    let arch = std::env::consts::ARCH;
    let pm = onboarding::detect_package_manager(path_env);
    let cmds = onboarding::tool_install_commands(tool, &pm, arch);
    let active = if windows { cmds.powershell.clone() } else { cmds.bash.clone() };

    let needs_npm = onboarding::npm_package_for_tool(tool).is_some();
    if needs_npm && !prefer_terminal && find_executable_in_path("npm", path_env).is_none() {
        return InstallOutcome::new(false, false, &active, "Node.js & npm must be installed first.");
    }

    let has_winget = windows
        && (find_executable_in_path("winget.exe", path_env).is_some()
            || find_executable_in_path("winget", path_env).is_some());
    let headless = if prefer_terminal {
        None
    } else {
        onboarding::headless_install_command(tool, windows, arch, has_winget)
    };
    if let Some((program, args)) = headless {
        return run_outcome(&program, &args, path_env, home, Duration::from_secs(240), slot);
    }

    let job = TerminalJob {
        bash: bash_hold_open(path_env, &cmds.bash),
        powershell: cmds.powershell.clone(),
        cmd: cmds.cmd.clone(),
        cwd: Some(home.to_path_buf()),
    };
    match launch_terminal_job(&job, path_env) {
        Ok(term) => InstallOutcome::new(
            true,
            true,
            &active,
            format!("Opened {term}. Complete the install there, then refresh the environment check."),
        ),
        Err(reason) => InstallOutcome::new(
            false,
            false,
            &active,
            format!("{reason}. Run this in a terminal:\n  {active}"),
        ),
    }
}

pub fn install_tool_blocking(
    tool: &str,
    prefer_terminal: bool,
    slot: &Mutex<Option<u32>>,
) -> InstallToolResult {
    let home = home_dir_or_fallback();
    let settings = load_settings();
    let path_env = enriched_path();
    let outcome = install_tool_outcome(tool, prefer_terminal, &home, &settings, &path_env, slot);
    InstallToolResult {
        tool: tool.to_string(),
        ok: outcome.ok,
        launched_in_terminal: outcome.launched,
        command_run: outcome.command_run,
        log: outcome.log,
        env: current_environment(),
    }
}

#[tauri::command]
pub async fn fleet_install_tool(
    req: InstallToolRequest,
    app: tauri::AppHandle,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<InstallToolResult, String> {
    let tool = onboarding::validate_install_tool(&req.tool)?;
    let prefer_terminal = req.prefer_terminal;
    let cache_state = cache.inner().clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<InstallState>();
        let _claim = state.try_claim()?;
        Ok(install_tool_blocking(tool, prefer_terminal, &state.pid))
    })
    .await
    .map_err(|e| format!("fleet_install_tool task failed: {e}"))?;
    invalidate_status_cache(&cache_state);
    res
}

#[tauri::command]
pub async fn fleet_cancel_install(
    state: tauri::State<'_, InstallState>,
) -> Result<ActionResult, String> {
    let pid = {
        let guard = state
            .pid
            .lock()
            .map_err(|_| "Install state lock poisoned".to_string())?;
        guard.ok_or_else(|| "No active install to cancel".to_string())?
    };
    tauri::async_runtime::spawn_blocking(move || {
        kill_process_tree(pid, false)?;
        #[cfg(unix)]
        {
            std::thread::sleep(Duration::from_millis(250));
            if process_tree_alive(pid) {
                let _ = kill_process_tree(pid, true);
            }
        }
        Ok(ActionResult {
            ok: true,
            message: format!("Cancelled active install process {pid}"),
        })
    })
    .await
    .map_err(|e| format!("fleet_cancel_install task failed: {e}"))?
}

/// True when `docker inspect` reports the container running (false if docker is unusable).
fn container_running(docker: &Path, container: &str, path_env: &str) -> bool {
    let mut cmd = Command::new(docker);
    configure_background_command(&mut cmd);
    let Ok(child) = cmd
        .args(["inspect", "--format", "{{.State.Running}}", container])
        .env("PATH", path_env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    else {
        return false;
    };
    wait_with_timeout(child, Duration::from_secs(10), None)
        .is_ok_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "true")
}

pub fn provision_containers_blocking(
    req: &ProvisionContainersRequest,
    slot: &Mutex<Option<u32>>,
) -> Result<ProvisionContainersResult, String> {
    let home = home_dir_or_fallback();
    let settings_path = onboarding::settings_file_path();
    let path_env = enriched_path();
    let current = onboarding::load_settings_from(&settings_path);
    let fleet_bin = resolve_fleet_bin(&current, &path_env);

    let plan = onboarding::prepare_container_stack(&home, &settings_path, fleet_bin.as_deref(), req)?;
    let compose = plan.compose_path.to_string_lossy().into_owned();
    let mut log = if plan.adopted {
        format!("Adopted existing agy-fleet stack at {} (files untouched).", plan.fleet_dir.display())
    } else {
        format!("Generated managed Docker stack at {}.", plan.fleet_dir.display())
    };
    let mut ok = true;
    let mut launched = false;
    let mut containers = onboarding::default_container_statuses();

    if req.spawn_now {
        match find_executable_in_path("docker", &path_env) {
            None => {
                ok = false;
                log.push_str("\nDocker CLI not found on PATH. Install Docker first, then re-run.");
            }
            Some(_) if req.prefer_terminal => {
                let up = "docker compose -f {} up -d --build";
                let job = TerminalJob {
                    bash: bash_hold_open(&path_env, &up.replace("{}", &sh_quote(&compose))),
                    powershell: up.replace("{}", &ps_quote(&compose)),
                    cmd: up.replace("{}", &format!("\"{compose}\"")),
                    cwd: Some(plan.fleet_dir.clone()),
                };
                match launch_terminal_job(&job, &path_env) {
                    Ok(term) => {
                        launched = true;
                        log.push_str(&format!("\nOpened {term} running `docker compose up -d --build`."));
                    }
                    Err(reason) => {
                        ok = false;
                        log.push_str(&format!(
                            "\n{reason}. Run in a terminal:\n  docker compose -f {} up -d --build",
                            sh_quote(&compose)
                        ));
                    }
                }
            }
            Some(docker) => {
                let args: Vec<String> = ["compose", "-f", compose.as_str(), "up", "-d", "--build"]
                    .iter()
                    .map(|s| s.to_string())
                    .collect();
                let r = run_outcome(
                    &docker.to_string_lossy(),
                    &args,
                    &path_env,
                    &plan.fleet_dir,
                    Duration::from_secs(300),
                    slot,
                );
                ok = r.ok;
                log.push_str(&format!("\n{}", r.log));
                for c in containers.iter_mut() {
                    c.running = container_running(&docker, &c.container, &path_env);
                }
            }
        }
    }

    let settings = onboarding::load_settings_from(&settings_path);
    let path_env = enriched_path();
    let fleet_bin = resolve_fleet_bin(&settings, &path_env);
    Ok(ProvisionContainersResult {
        ok,
        launched_in_terminal: launched,
        fleet_dir: plan.fleet_dir.to_string_lossy().into_owned(),
        compose_path: compose,
        clis: plan.clis,
        containers,
        log,
        env: onboarding::detect_environment_in(&home, &settings, fleet_bin.as_deref(), &path_env),
    })
}

#[tauri::command]
pub async fn fleet_provision_containers(
    req: ProvisionContainersRequest,
    app: tauri::AppHandle,
    cache: tauri::State<'_, StatusCacheState>,
) -> Result<ProvisionContainersResult, String> {
    onboarding::validate_container_clis(&req.clis)?;
    onboarding::validate_repos_root_candidate(&req.repos_root)?;
    let cache_state = cache.inner().clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<InstallState>();
        let _claim = state.try_claim()?;
        provision_containers_blocking(&req, &state.pid)
    })
    .await
    .map_err(|e| format!("fleet_provision_containers task failed: {e}"))?;
    invalidate_status_cache(&cache_state);
    res
}

/// Opens a terminal running `docker exec -it agy-<role> <cli|/bin/bash>`.
fn open_docker_terminal(
    role: &str,
    action: &str,
    cli: &str,
    path_env: &str,
) -> Result<String, String> {
    if find_executable_in_path("docker", path_env).is_none() {
        return Err("Docker CLI not found on PATH".to_string());
    }
    let cli = validate_preferred_cli(cli)?;
    let inner = if action == "shell" { "/bin/bash" } else { cli };
    let exec = format!("docker exec -it agy-{role} {inner}");
    let job = TerminalJob {
        bash: format!("export PATH={}; {exec}", sh_quote(path_env)),
        powershell: exec.clone(),
        cmd: exec.clone(),
        cwd: None,
    };
    Ok(match launch_terminal_job(&job, path_env) {
        Ok(term) => format!("Opened {term} for `{exec}`."),
        Err(reason) => format!("{reason}. Run in a terminal:\n  {exec}"),
    })
}

#[tauri::command]
pub fn force_quit_app() {
    std::process::exit(0);
}

#[cfg(test)]
mod tests {
    #[test]
    fn cmd_k_raw_arg_preserves_inner_quotes_verbatim() {
        let line = r#"cd /d "C:\Program Files\Repo" && agy login"#;
        assert_eq!(format_cmd_k_raw_arg(line), format!("/k {line}"));
    }

    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "agy_fleet_desktop_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn whitelists_mode_preset_lifecycle_and_terminal_inputs() {
        for m in ["delegate", "magpie", "pro-only", "main"] {
            assert_eq!(validate_mode(m).unwrap(), m);
        }
        assert!(validate_mode("delegate; rm -rf /").is_err());
        assert!(validate_mode("").is_err());

        assert_eq!(validate_preset("pro").unwrap(), "pro");
        assert_eq!(validate_preset("ultra").unwrap(), "ultra");
        assert!(validate_preset("enterprise").is_err());

        for act in ["up", "restart", "down"] {
            assert_eq!(validate_lifecycle_action(act).unwrap(), act);
        }
        assert!(validate_lifecycle_action("down -v").is_err());
        assert!(validate_lifecycle_action("-v").is_err());

        for role in ["designer", "frontend", "backend", "tester", "qa", "reviewer"] {
            assert_eq!(validate_terminal_role(role).unwrap(), role);
        }
        assert!(validate_terminal_role("main").is_err());
        assert!(validate_terminal_role("explorer").is_err());

        assert_eq!(validate_terminal_action("login").unwrap(), "login");
        assert_eq!(validate_terminal_action("shell").unwrap(), "shell");
        assert!(validate_terminal_action("exec").is_err());
    }

    #[test]
    fn whitelists_warmup_targets_and_dispatch_workers() {
        for t in [
            "all", "main", "designer", "frontend", "backend", "tester", "qa", "reviewer",
            "isagani", "angkatan", "ricardo", "danilo", "tala", "magat",
        ] {
            assert_eq!(validate_warmup_target(t).unwrap(), t);
        }
        assert!(validate_warmup_target("explorer").is_err());
        assert!(validate_warmup_target("bagtas").is_err());

        for w in [
            "designer", "frontend", "backend", "tester", "qa", "reviewer", "explorer",
            "isagani", "angkatan", "ricardo", "danilo", "tala", "magat", "bagtas",
        ] {
            assert_eq!(validate_dispatch_worker(w).unwrap(), w);
        }
        assert!(validate_dispatch_worker("main").is_err());
        assert!(validate_dispatch_worker("root").is_err());
    }

    #[test]
    fn rejects_path_traversal_and_outside_repos_cwds() {
        let root = make_temp_dir("allowed_repos");
        let sub = root.join("proj");
        fs::create_dir_all(&sub).unwrap();
        let root_str = root.to_string_lossy().into_owned();

        assert!(validate_repo_cwd_with_root("", &root_str).is_err());
        assert!(validate_repo_cwd_with_root("/etc", &root_str).is_err());
        assert!(validate_repo_cwd_with_root(
            &format!("{root_str}/../../etc"),
            &root_str
        )
        .is_err());
        assert!(validate_canonical_repo_path(Path::new("/tmp")).is_err());

        let fake_sibling = make_temp_dir("sibling");
        assert!(validate_canonical_repo_path_with_roots(
            &fake_sibling,
            &allowed_repo_roots(&root_str)
        )
        .is_err());

        let ok = validate_repo_cwd_with_root(sub.to_str().unwrap(), &root_str)
            .expect("project under configured repos_root should pass");
        assert!(ok.ends_with("proj"));

        let _ = fs::remove_dir_all(&fake_sibling);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn validates_conversation_ids() {
        assert_eq!(validate_conversation_id(None).unwrap(), None);
        assert_eq!(validate_conversation_id(Some("")).unwrap(), None);
        assert_eq!(validate_conversation_id(Some("   ")).unwrap(), None);
        assert_eq!(
            validate_conversation_id(Some("90e54276-0ca7-46a6-a099-918c3c5e3bc3")).unwrap(),
            Some("90e54276-0ca7-46a6-a099-918c3c5e3bc3".to_string())
        );
        assert!(validate_conversation_id(Some("short")).is_err());
        assert!(validate_conversation_id(Some(&"a".repeat(65))).is_err());
        assert!(validate_conversation_id(Some("12345678;id")).is_err());
        assert!(validate_conversation_id(Some("zzzzzzzz")).is_err());
    }

    #[test]
    fn clamps_keep_recent_bounds() {
        assert_eq!(clamp_keep_recent(0), 1);
        assert_eq!(clamp_keep_recent(1), 1);
        assert_eq!(clamp_keep_recent(25), 25);
        assert_eq!(clamp_keep_recent(500), 500);
        assert_eq!(clamp_keep_recent(9999), 500);
    }

    #[test]
    fn discovers_git_repos_up_to_depth_two() {
        let root = make_temp_dir("repos");
        fs::create_dir_all(root.join("alpha/.git")).unwrap();
        fs::create_dir_all(root.join("group/beta/.git")).unwrap();
        fs::create_dir_all(root.join("group/nested/too_deep/.git")).unwrap();
        fs::create_dir_all(root.join("not_a_repo")).unwrap();
        fs::create_dir_all(root.join(".hidden/.git")).unwrap();

        let found = list_repo_dirs_in(&root).unwrap();
        let root_s = root.to_string_lossy().into_owned();
        let alpha_s = root.join("alpha").to_string_lossy().into_owned();
        let beta_s = root.join("group/beta").to_string_lossy().into_owned();
        let deep_s = root
            .join("group/nested/too_deep")
            .to_string_lossy()
            .into_owned();
        let hidden_s = root.join(".hidden").to_string_lossy().into_owned();

        assert!(found.contains(&root_s));
        assert!(found.contains(&alpha_s));
        assert!(found.contains(&beta_s));
        assert!(!found.contains(&deep_s));
        assert!(!found.contains(&hidden_s));
        assert!(!found.contains(&root.join("not_a_repo").to_string_lossy().into_owned()));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn trims_whitespace_and_rejects_case_or_role_mismatches() {
        assert_eq!(validate_mode(" magpie ").unwrap(), "magpie");
        assert!(validate_mode("MAGPIE").is_err());

        assert_eq!(validate_preset(" ultra ").unwrap(), "ultra");
        assert!(validate_preset("PRO").is_err());

        assert_eq!(validate_warmup_target(" isagani ").unwrap(), "isagani");
        assert!(validate_warmup_target("bagtas").is_err());

        assert_eq!(validate_terminal_role(" qa ").unwrap(), "qa");
        assert!(validate_terminal_role("tala").is_err());

        assert_eq!(validate_dispatch_worker(" danilo ").unwrap(), "danilo");
        assert_eq!(validate_dispatch_worker(" bagtas ").unwrap(), "bagtas");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_non_directory_and_symlink_escape_cwds() {
        let dir = make_temp_dir("cwd_edges");
        let file_path = dir.join("not_a_dir.txt");
        fs::write(&file_path, b"hi").unwrap();
        assert!(validate_canonical_repo_path(&file_path).is_err());
        assert!(validate_repo_cwd("/nonexistent_agy_fleet_dir_xyz").is_err());

        let symlink_path = dir.join("escape_etc");
        std::os::unix::fs::symlink("/etc", &symlink_path).unwrap();
        assert!(validate_repo_cwd(symlink_path.to_str().unwrap()).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deserializes_dispatch_request_and_status_json_payload() {
        let minimal: DispatchRequest = serde_json::from_str(
            r#"{"worker":"backend","cwd":"/home/operator/repos","brief":"Check tests"}"#,
        )
        .unwrap();
        assert_eq!(minimal.worker, "backend");
        assert_eq!(minimal.conversation, None);
        assert_eq!(minimal.force_docker, None);

        let full: DispatchRequest = serde_json::from_str(
            r#"{"worker":"reviewer","cwd":"/home/operator/repos","brief":"Review","conversation":"90e54276-0ca7-46a6-a099-918c3c5e3bc3","force_docker":true}"#,
        )
        .unwrap();
        assert_eq!(full.force_docker, Some(true));
        assert!(validate_conversation_id(full.conversation.as_deref())
            .unwrap()
            .is_some());

        let status_json = serde_json::json!({
            "preset": "pro",
            "mode": "magpie",
            "explorer_short": "oc:haiku5.5",
            "summary": {"workers_total": 6, "workers_running": 6, "workers_authed": 6},
            "entries": [{
                "role": "backend",
                "name": "Ricardo",
                "state_label": "ready",
                "runner": "claude",
                "docker_model": "gemini-3-pro-high",
                "magpie_provider": "aws-quick",
                "quotas": {"gemini_5h": {"pct": 98, "reset": "", "reset_formatted": "—"}}
            }],
            "alerts": []
        });
        let parsed: serde_json::Value =
            serde_json::from_str(&status_json.to_string()).expect("valid status JSON");
        assert_eq!(parsed["entries"][0]["magpie_provider"], "aws-quick");
        assert_eq!(parsed["entries"][0]["runner"], "claude");
        assert_eq!(parsed["explorer_short"], "oc:haiku5.5");
    }

    #[cfg(unix)]
    #[test]
    fn enriches_path_and_finds_only_executable_files() {
        let path_val = enriched_path();
        let parts: Vec<&str> = path_val.split(':').collect();
        for required in ["/usr/local/bin", "/usr/bin", "/bin"] {
            assert!(parts.contains(&required), "missing {required} in {path_val}");
        }
        let unique: HashSet<&str> = parts.iter().copied().collect();
        assert_eq!(unique.len(), parts.len(), "duplicate entries in {path_val}");

        let bin_dir = make_temp_dir("bins");
        let non_exec = bin_dir.join("kitty");
        fs::write(&non_exec, b"#!/bin/sh\n").unwrap();
        fs::set_permissions(&non_exec, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            find_executable_in_path("kitty", bin_dir.to_str().unwrap()),
            None
        );

        let exec_file = bin_dir.join("alacritty");
        fs::write(&exec_file, b"#!/bin/sh\n").unwrap();
        fs::set_permissions(&exec_file, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            find_executable_in_path("alacritty", bin_dir.to_str().unwrap()),
            Some(exec_file)
        );

        let _ = fs::remove_dir_all(&bin_dir);
    }

    #[test]
    fn redact_sensitive_tokens_masks_known_credentials_only() {
        // Built at runtime so the repo guardrail scanner doesn't flag the fixtures.
        let ant = format!("sk-ant-{}", "a1".repeat(12));
        let proj = format!("sk-proj-{}", "B2".repeat(12));
        let gh = format!("ghp_{}", "c3".repeat(16));
        let pat = format!("github_pat_{}", "D4".repeat(16));
        let goog = format!("AIza{}", "e5".repeat(18));
        let oauth = format!("ya29.{}", "F6".repeat(12));
        let refresh = format!("1//0g{}", "H7".repeat(14));
        let aws = format!("AKIA{}", "9Z".repeat(8));
        let npm = format!("npm_{}", "k8".repeat(15));
        let jwt = format!("eyJhbGci{}.{}.{}", "OiJIUzI1NiJ9", "e30", "sig1234567890");
        let raw = format!(
            "auth failed: Bearer abc123DEF456ghi, key={ant} {proj} {gh} {pat} {goog} {oauth} {refresh} {aws} {npm} {jwt} end"
        );
        let out = redact_sensitive_tokens(&raw);
        for secret in [
            "abc123DEF456ghi",
            &ant,
            &proj,
            &gh,
            &pat,
            &goog,
            &oauth,
            &refresh,
            &aws,
            &npm,
            &jwt,
        ] {
            assert!(!out.contains(secret), "leaked {secret}: {out}");
        }
        assert!(out.starts_with("auth failed: Bearer [REDACTED], key=[REDACTED]"));
        assert!(out.ends_with(" end"));
        // Short / unrelated strings and non-ASCII text are untouched.
        let benign = "task-skill sk-ant-x ghp_ short Bearer ok héllo ✓";
        assert_eq!(redact_sensitive_tokens(benign), benign);
    }

    #[cfg(unix)]
    #[test]
    fn formats_output_error_with_stderr_stdout_fallback() {
        let err_out = Command::new("sh")
            .args(["-c", "echo out_msg; echo err_msg >&2; exit 2"])
            .output()
            .unwrap();
        assert_eq!(output_error("ctx", &err_out), "ctx: err_msg");

        let stdout_only = Command::new("sh")
            .args(["-c", "echo out_only; exit 3"])
            .output()
            .unwrap();
        assert_eq!(output_error("ctx", &stdout_only), "ctx: out_only");

        let empty_fail = Command::new("sh")
            .args(["-c", "exit 4"])
            .output()
            .unwrap();
        assert!(output_error("ctx", &empty_fail).starts_with("ctx: exit status "));
    }

    #[test]
    fn deserializes_dispatch_request_force_default_and_overrides() {
        let omitted: DispatchRequest = serde_json::from_str(
            r#"{"worker":"backend","cwd":"/home/operator/repos","brief":"Run tests"}"#,
        )
        .unwrap();
        assert_eq!(omitted.force, None);
        assert!(omitted.force.unwrap_or(true));

        let disabled: DispatchRequest = serde_json::from_str(
            r#"{"worker":"backend","cwd":"/home/operator/repos","brief":"Run tests","force":false}"#,
        )
        .unwrap();
        assert_eq!(disabled.force, Some(false));
        assert!(!disabled.force.unwrap_or(true));

        let enabled: DispatchRequest = serde_json::from_str(
            r#"{"worker":"backend","cwd":"/home/operator/repos","brief":"Run tests","force":true}"#,
        )
        .unwrap();
        assert_eq!(enabled.force, Some(true));
        assert!(enabled.force.unwrap_or(true));
    }

    #[cfg(unix)]
    #[test]
    fn wait_with_timeout_succeeds_for_fast_command_and_kills_slow_command() {
        let tracked = Mutex::new(None);

        let fast_child = Command::new("python3")
            .args(["-c", "print('fast-ok')"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let fast_out = wait_with_timeout(fast_child, Duration::from_secs(5), Some(&tracked))
            .expect("fast command should succeed");
        assert!(fast_out.status.success());
        assert_eq!(String::from_utf8_lossy(&fast_out.stdout).trim(), "fast-ok");
        assert_eq!(*tracked.lock().unwrap(), None);

        let slow_child = Command::new("python3")
            .args(["-c", "import time; time.sleep(5)"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let start = Instant::now();
        let err = wait_with_timeout(slow_child, Duration::from_millis(100), Some(&tracked))
            .expect_err("slow command should time out");
        let elapsed = start.elapsed();
        assert!(err.contains("timed out"), "unexpected error: {err}");
        assert!(elapsed < Duration::from_secs(2), "took too long: {elapsed:?}");
        assert_eq!(*tracked.lock().unwrap(), None);
    }

    #[test]
    fn maps_worker_roles_to_agent_slugs_and_resolves_custom_fleet_bin() {
        assert_eq!(worker_to_agent_slug("designer"), "isagani");
        assert_eq!(worker_to_agent_slug("frontend"), "angkatan");
        assert_eq!(worker_to_agent_slug("backend"), "ricardo");
        assert_eq!(worker_to_agent_slug("tester"), "danilo");
        assert_eq!(worker_to_agent_slug("qa"), "tala");
        assert_eq!(worker_to_agent_slug("reviewer"), "magat");
        assert_eq!(worker_to_agent_slug("explorer"), "bagtas");
        assert_eq!(worker_to_agent_slug("sec-audit"), "sec-audit");

        let root = make_temp_dir("resolve_bin");
        let custom_bin = root.join("custom-agy-fleet");
        fs::write(&custom_bin, b"#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        fs::set_permissions(&custom_bin, fs::Permissions::from_mode(0o755)).unwrap();
        let configured_bin = root.join("agy-fleet/bin/agy-fleet");
        fs::create_dir_all(configured_bin.parent().unwrap()).unwrap();
        fs::write(&configured_bin, b"#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        fs::set_permissions(&configured_bin, fs::Permissions::from_mode(0o755)).unwrap();

        if std::env::var_os("AGY_FLEET_BIN").is_none() {
            let fake_home = root.join("home");
            let trusted_repos = fake_home.join("repos");
            let outside_dir = root.join("outside");
            fs::create_dir_all(&trusted_repos).unwrap();
            fs::create_dir_all(&outside_dir).unwrap();

            let with_custom = DesktopSettings {
                fleet_bin: Some(custom_bin.to_string_lossy().into_owned()),
                repos_root: root.to_string_lossy().into_owned(),
                ..DesktopSettings::default()
            };
            assert_eq!(resolve_fleet_bin(&with_custom, ""), Some(custom_bin.clone()));

            #[cfg(unix)]
            {
                // (a) Symlink in a safe dir (~/.local/bin) pointing to a 0755 binary succeeds
                let local_bin_dir = fake_home.join(".local/bin");
                fs::create_dir_all(&local_bin_dir).unwrap();
                let symlink_bin = local_bin_dir.join("agy-fleet");
                std::os::unix::fs::symlink(&custom_bin, &symlink_bin).unwrap();
                let with_symlink = DesktopSettings {
                    fleet_bin: Some(symlink_bin.to_string_lossy().into_owned()),
                    repos_root: trusted_repos.to_string_lossy().into_owned(),
                    ..DesktopSettings::default()
                };
                assert_eq!(
                    resolve_fleet_bin_for_home(&with_symlink, "", &fake_home),
                    Some(symlink_bin.clone())
                );

                // (b) Symlink pointing into /tmp (when temp_dir policy enabled) or world-writable outside home/repos is rejected
                let tmp_target = outside_dir.join("tmp-target");
                fs::write(&tmp_target, b"#!/bin/sh\n").unwrap();
                fs::set_permissions(&tmp_target, fs::Permissions::from_mode(0o755)).unwrap();
                let symlink_to_tmp = local_bin_dir.join("symlink-to-tmp");
                std::os::unix::fs::symlink(&tmp_target, &symlink_to_tmp).unwrap();
                assert!(!is_safe_executable_file_for_home(
                    &symlink_to_tmp,
                    &fake_home,
                    None,
                    true
                ));

                let world_writable_outside = outside_dir.join("ww-agy-fleet");
                fs::write(&world_writable_outside, b"#!/bin/sh\n").unwrap();
                fs::set_permissions(&world_writable_outside, fs::Permissions::from_mode(0o777))
                    .unwrap();
                let with_ww_outside = DesktopSettings {
                    fleet_bin: Some(world_writable_outside.to_string_lossy().into_owned()),
                    repos_root: trusted_repos.to_string_lossy().into_owned(),
                    ..DesktopSettings::default()
                };
                assert_eq!(
                    resolve_fleet_bin_for_home(&with_ww_outside, "", &fake_home),
                    None
                );

                let ww_in_local_bin = local_bin_dir.join("ww-local-bin");
                fs::write(&ww_in_local_bin, b"#!/bin/sh\n").unwrap();
                fs::set_permissions(&ww_in_local_bin, fs::Permissions::from_mode(0o777)).unwrap();
                assert!(!is_safe_executable_file_for_home(
                    &ww_in_local_bin,
                    &fake_home,
                    Some(&trusted_repos),
                    false
                ));

                // (c) 0777 executable inside trusted repos_root under home (NTFS fuseblk mount) succeeds
                let ntfs_fleet_bin = trusted_repos.join("agy-fleet/bin/agy-fleet");
                fs::create_dir_all(ntfs_fleet_bin.parent().unwrap()).unwrap();
                fs::write(&ntfs_fleet_bin, b"#!/bin/sh\n").unwrap();
                fs::set_permissions(&ntfs_fleet_bin, fs::Permissions::from_mode(0o777)).unwrap();
                let with_ntfs = DesktopSettings {
                    fleet_bin: None,
                    repos_root: trusted_repos.to_string_lossy().into_owned(),
                    ..DesktopSettings::default()
                };
                assert_eq!(
                    resolve_fleet_bin_for_home(&with_ntfs, "", &fake_home),
                    Some(ntfs_fleet_bin)
                );

                let non_exec = root.join("noexec-agy-fleet");
                fs::write(&non_exec, b"#!/bin/sh\n").unwrap();
                fs::set_permissions(&non_exec, fs::Permissions::from_mode(0o644)).unwrap();
                assert!(!is_safe_executable_file(&non_exec));
                assert!(!is_safe_executable_file_with_temp_policy(&custom_bin, true));
            }

            let with_configured_root = DesktopSettings {
                fleet_bin: None,
                repos_root: root.to_string_lossy().into_owned(),
                ..DesktopSettings::default()
            };
            // Trusted when repos_root lives inside home (temp_dir as simulated home):
            assert_eq!(
                resolve_fleet_bin_for_home(&with_configured_root, "", &std::env::temp_dir()),
                Some(configured_bin)
            );
            // Untrusted repos_root outside home must NOT auto-execute <repos_root>/agy-fleet/bin/agy-fleet:
            let other_home = make_temp_dir("other_home");
            assert_eq!(
                resolve_fleet_bin_for_home(&with_configured_root, "", &other_home),
                None
            );
            let _ = fs::remove_dir_all(&other_home);
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_fleet_dir_for_bin_falls_back_from_wrapper_script_to_repo_with_fleet_core() {
        let root = make_temp_dir("fleet_dir_wrapper");
        let fake_home = root.join("home");
        let wrapper_bin = fake_home.join(".local/bin/agy-fleet");
        let custom_repos = fake_home.join("workspace");
        let custom_fleet_dir = custom_repos.join("agy-fleet");
        let default_fleet_dir = fake_home.join("repos/agy-fleet");

        fs::create_dir_all(wrapper_bin.parent().unwrap()).unwrap();
        fs::write(
            &wrapper_bin,
            b"#!/usr/bin/env bash\nexec bash /nonexistent/agy-fleet/bin/agy-fleet \"$@\"\n",
        )
        .unwrap();

        // Configured trusted repos_root contains lib/fleet_core.py
        fs::create_dir_all(custom_fleet_dir.join("lib")).unwrap();
        fs::write(custom_fleet_dir.join("lib/fleet_core.py"), b"# core\n").unwrap();

        let settings_with_custom_root = DesktopSettings {
            repos_root: custom_repos.to_string_lossy().into_owned(),
            ..DesktopSettings::default()
        };
        assert_eq!(
            resolve_fleet_dir_for_bin(&wrapper_bin, &settings_with_custom_root, &fake_home),
            custom_fleet_dir
        );

        // If configured repos_root is untrusted or lacks lib/fleet_core.py, fall back to ~/repos/agy-fleet
        fs::create_dir_all(default_fleet_dir.join("lib")).unwrap();
        fs::write(default_fleet_dir.join("lib/fleet_core.py"), b"# default\n").unwrap();
        let outside_repos = root.join("untrusted_repos");
        fs::create_dir_all(outside_repos.join("agy-fleet/lib")).unwrap();
        fs::write(outside_repos.join("agy-fleet/lib/fleet_core.py"), b"# untrusted\n").unwrap();
        let settings_untrusted_root = DesktopSettings {
            repos_root: outside_repos.to_string_lossy().into_owned(),
            ..DesktopSettings::default()
        };
        assert_eq!(
            resolve_fleet_dir_for_bin(&wrapper_bin, &settings_untrusted_root, &fake_home),
            default_fleet_dir
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_fleet_dir_for_bin_prefers_repo_dir_over_local_when_fleet_core_missing() {
        let root = make_temp_dir("fleet_dir_no_core");
        let fake_home = root.join("home");
        let wrapper_bin = fake_home.join(".local/bin/agy-fleet");
        let custom_repos = fake_home.join("workspace");
        let custom_fleet_dir = custom_repos.join("agy-fleet");
        let default_fleet_dir = fake_home.join("repos/agy-fleet");
        let untrusted_repos = root.join("outside_repos");

        fs::create_dir_all(wrapper_bin.parent().unwrap()).unwrap();
        fs::write(&wrapper_bin, b"#!/usr/bin/env bash\nexit 0\n").unwrap();

        let settings_trusted = DesktopSettings {
            repos_root: custom_repos.to_string_lossy().into_owned(),
            ..DesktopSettings::default()
        };
        assert_eq!(
            resolve_fleet_dir_for_bin(&wrapper_bin, &settings_trusted, &fake_home),
            custom_fleet_dir
        );

        let settings_untrusted = DesktopSettings {
            repos_root: untrusted_repos.to_string_lossy().into_owned(),
            ..DesktopSettings::default()
        };
        assert_eq!(
            resolve_fleet_dir_for_bin(&wrapper_bin, &settings_untrusted, &fake_home),
            default_fleet_dir
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_fleet_dir_for_bin_preserves_symlinked_repos_dir() {
        let root = make_temp_dir("fleet_dir_symlink_repos");
        let fake_home = root.join("home");
        let mnt_data_repos = root.join("mnt_data_repos");
        let real_fleet_dir = mnt_data_repos.join("agy-fleet");
        let real_bin = real_fleet_dir.join("bin/agy-fleet");

        fs::create_dir_all(&fake_home).unwrap();
        fs::create_dir_all(real_bin.parent().unwrap()).unwrap();
        fs::create_dir_all(real_fleet_dir.join("lib")).unwrap();
        fs::write(&real_bin, b"#!/usr/bin/env bash\nexit 0\n").unwrap();
        fs::write(real_fleet_dir.join("lib/fleet_core.py"), b"# core\n").unwrap();

        let symlinked_repos = fake_home.join("repos");
        std::os::unix::fs::symlink(&mnt_data_repos, &symlinked_repos).unwrap();

        let settings = DesktopSettings {
            repos_root: symlinked_repos.to_string_lossy().into_owned(),
            ..DesktopSettings::default()
        };
        let symlinked_bin = fake_home.join("repos/agy-fleet/bin/agy-fleet");
        assert_eq!(
            resolve_fleet_dir_for_bin(&symlinked_bin, &settings, &fake_home),
            fake_home.join("repos/agy-fleet")
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn status_cache_hits_ttl_coalesces_inflight_respects_invalidation_and_force_refresh() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let cache = StatusCacheState::default();
        let calls = Arc::new(AtomicUsize::new(0));

        // 1. Cold fetch populates cache; second call within TTL hits cache without invoking fetcher
        let c1 = calls.clone();
        let first = get_or_fetch_status(&cache, false, Duration::from_secs(10), || {
            let n = c1.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(serde_json::json!({ "seq": n }))
        })
        .unwrap();
        assert_eq!(first["seq"], 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        let c2 = calls.clone();
        let second = get_or_fetch_status(&cache, false, Duration::from_secs(10), || {
            let n = c2.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(serde_json::json!({ "seq": n }))
        })
        .unwrap();
        assert_eq!(second["seq"], 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // 2. force_refresh bypasses cache
        let c3 = calls.clone();
        let forced = get_or_fetch_status(&cache, true, Duration::from_secs(10), || {
            let n = c3.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(serde_json::json!({ "seq": n }))
        })
        .unwrap();
        assert_eq!(forced["seq"], 2);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // 3. Invalidation mid-flight prevents stale snapshot from committing to cache
        invalidate_status_cache(&cache);
        let cache_for_mut = cache.clone();
        let c4 = calls.clone();
        let mid_flight = get_or_fetch_status(&cache, false, Duration::from_secs(10), || {
            let n = c4.fetch_add(1, Ordering::SeqCst) + 1;
            invalidate_status_cache(&cache_for_mut);
            Ok(serde_json::json!({ "seq": n }))
        })
        .unwrap();
        assert_eq!(mid_flight["seq"], 3);
        let c5 = calls.clone();
        let post_invalidation = get_or_fetch_status(&cache, false, Duration::from_secs(10), || {
            let n = c5.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(serde_json::json!({ "seq": n }))
        })
        .unwrap();
        assert_eq!(post_invalidation["seq"], 4);

        // 4. Concurrent in-flight calls (including force_refresh = true at same generation) coalesce into one probe
        invalidate_status_cache(&cache);
        let concurrent_calls = Arc::new(AtomicUsize::new(0));
        let mut handles = Vec::new();
        for idx in 0..4 {
            let c_state = cache.clone();
            let counter = concurrent_calls.clone();
            let force_flag = idx % 2 == 1;
            handles.push(std::thread::spawn(move || {
                get_or_fetch_status(&c_state, force_flag, Duration::from_secs(10), || {
                    std::thread::sleep(Duration::from_millis(80));
                    let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
                    Ok(serde_json::json!({ "seq": n }))
                })
            }));
        }
        for h in handles {
            let v = h.join().unwrap().unwrap();
            assert_eq!(v["seq"], 1);
        }
        assert_eq!(concurrent_calls.load(Ordering::SeqCst), 1);

        // 5. Concurrent force_refresh = true after mid-flight invalidation spawns a fresh probe
        let force_calls = Arc::new(AtomicUsize::new(0));
        let c_first = cache.clone();
        let f_first = force_calls.clone();
        let h1 = std::thread::spawn(move || {
            get_or_fetch_status(&c_first, true, Duration::from_secs(10), || {
                std::thread::sleep(Duration::from_millis(120));
                let n = f_first.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(serde_json::json!({ "seq": n }))
            })
        });
        std::thread::sleep(Duration::from_millis(25));
        invalidate_status_cache(&cache);
        let c_second = cache.clone();
        let f_second = force_calls.clone();
        let h2 = std::thread::spawn(move || {
            get_or_fetch_status(&c_second, true, Duration::from_secs(10), || {
                let n = f_second.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(serde_json::json!({ "seq": n }))
            })
        });
        let _ = h1.join().unwrap().unwrap();
        let _ = h2.join().unwrap().unwrap();
        assert_eq!(force_calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn resolves_agy_standalone_model_for_builtin_and_custom_roles() {
        assert_eq!(
            resolve_agy_standalone_model("backend", Some("inherit"), "pro", None).as_deref(),
            Some("gemini-helium-medium")
        );
        assert_eq!(
            resolve_agy_standalone_model("frontend", Some("pro"), "ultra", None).as_deref(),
            Some("gemini-4-neon-high")
        );
        assert_eq!(
            resolve_agy_standalone_model("ricardo", Some("gemini-helium-xhigh"), "pro", None)
                .as_deref(),
            Some("gemini-helium-xhigh")
        );
        assert_eq!(
            resolve_agy_standalone_model("sec-audit", Some("inherit"), "pro", None),
            None
        );
        assert_eq!(
            resolve_agy_standalone_model("sec-audit", Some("gemini-helium-low"), "pro", None)
                .as_deref(),
            Some("gemini-helium-low")
        );
        assert_eq!(
            resolve_agy_standalone_model("backend", Some("inherit"), "pro", Some("main")).as_deref(),
            Some("claude-sonnet-5-5-low")
        );
        assert_eq!(
            resolve_agy_standalone_model(
                "backend",
                Some("gemini-helium-high"),
                "ultra",
                Some("main")
            )
            .as_deref(),
            Some("claude-sonnet-5-5-high")
        );
        assert_eq!(
            resolve_agy_standalone_model(
                "reviewer",
                Some("gemini-helium-xhigh"),
                "pro",
                Some("main")
            )
            .as_deref(),
            Some("claude-opus-5-5-low")
        );
        assert_eq!(
            resolve_agy_standalone_model(
                "ricardo",
                Some("gemini-helium-low"),
                "pro",
                Some("main")
            )
            .as_deref(),
            Some("gemini-helium-low")
        );
        assert_eq!(
            resolve_agy_standalone_model("frontend", Some("inherit"), "pro", Some("main"))
                .as_deref(),
            Some("gemini-4-neon-medium")
        );
        assert_eq!(
            resolve_agy_standalone_model("backend", Some("inherit"), "pro", Some("delegate"))
                .as_deref(),
            Some("gemini-helium-medium")
        );
        assert_eq!(
            resolve_agy_standalone_model("sec-audit", Some("inherit"), "pro", Some("main")),
            None
        );
    }

    #[cfg(unix)]
    #[test]
    fn wait_with_timeout_kills_process_group_when_grandchild_holds_stdout_open() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 30 & wait"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd.process_group(0);
        let child = cmd.spawn().unwrap();

        let start = Instant::now();
        let err = wait_with_timeout(child, Duration::from_millis(120), None)
            .expect_err("grandchild holding stdout should not hang wait_with_timeout");
        let elapsed = start.elapsed();
        assert!(err.contains("timed out"), "unexpected error: {err}");
        assert!(
            elapsed < Duration::from_secs(2),
            "wait_with_timeout hung waiting on grandchild stdout: {elapsed:?}"
        );
    }

    #[test]
    fn translates_windows_and_unc_paths_to_wsl_paths() {
        assert_eq!(
            to_wsl_path_str(r"\\?\C:\Users\O'Connor\repos\app"),
            "/mnt/c/Users/O'Connor/repos/app"
        );
        assert_eq!(to_wsl_path_str(r"D:\work\agy-fleet"), "/mnt/d/work/agy-fleet");
        assert_eq!(
            to_wsl_path_str(r"\\?\UNC\server\share\dir"),
            "//server/share/dir"
        );
        assert_eq!(to_wsl_path_str("/home/operator/repos"), "/home/operator/repos");
    }

    #[test]
    fn encodes_powershell_commands_and_quotes_shell_arguments() {
        assert_eq!(powershell_encoded_command("hi"), "aABpAA==");
        assert_eq!(powershell_encoded_command("a"), "YQA=");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(ps_quote("it's"), "'it''s'");
        let held = bash_hold_open("/a:/b", "echo hi");
        assert!(held.starts_with("export PATH='/a:/b'; echo hi;"));
        assert!(held.contains("Press Enter to close..."));
        assert_eq!(tail_chars("abcdef", 3), "…def");
        assert_eq!(tail_chars("ab", 3), "ab");
    }

    #[cfg(unix)]
    #[test]
    fn enriched_path_includes_user_space_node_and_volta_dirs() {
        let path = enriched_path();
        let home = home_dir_or_fallback();
        for dir in [
            home.join(".local/bin"),
            home.join(".npm-global/bin"),
            home.join(".volta/bin"),
        ] {
            assert!(
                std::env::split_paths(&path).any(|p| p == dir),
                "{} missing",
                dir.display()
            );
        }
    }

    #[test]
    fn accepts_opencode_as_terminal_cli_and_rejects_unknown_ones() {
        assert_eq!(validate_preferred_cli("opencode").unwrap(), "opencode");
        for ok in ["agy", "claude", "codex"] {
            assert_eq!(validate_preferred_cli(ok).unwrap(), ok);
        }
        assert!(validate_preferred_cli("bash").is_err());
        assert!(validate_preferred_cli("agy; id").is_err());
        assert!(open_docker_terminal("designer", "login", "bash", "").is_err());
    }

    #[test]
    fn install_state_claims_exclusively_and_rejects_unknown_tools_before_spawning() {
        let state = InstallState::default();
        assert!(!state.busy.load(Ordering::Acquire));
        assert!(state.pid.lock().unwrap().is_none());
        {
            let _guard = state.try_claim().expect("first claim succeeds");
            assert!(state.try_claim().is_err(), "concurrent claim must fail");
        }
        assert!(
            state.try_claim().is_ok(),
            "claim must release automatically on drop"
        );
        assert!(onboarding::validate_install_tool("magpie").is_err());
        assert!(onboarding::validate_install_tool("rm -rf /").is_err());
        let req = ProvisionContainersRequest {
            clis: vec!["agy".into(), "gemini".into()],
            agent_browser: true,
            repos_root: "/tmp/ok-root".into(),
            spawn_now: false,
            prefer_terminal: false,
        };
        assert!(onboarding::validate_container_clis(&req.clis).is_err());
    }
}
