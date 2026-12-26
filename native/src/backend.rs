use serde_json::{json, Map, Value};
use std::collections::hash_map::RandomState;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const APP_VERSION: &str = "2.1.0";
pub const MAX_PRESET_BYTES: u64 = 1024 * 1024;
const MIN_SVCHOST_SPLIT_KB: i64 = 3_670_016;
const MAX_SVCHOST_SPLIT_KB: i64 = 134_217_728;
const MAX_TASK_ID_LEN: usize = 64;
const MAX_HW_LABEL_CHARS: usize = 200;
const JOB_TTL_MS: u128 = 60 * 60 * 1000;
const MAX_JOBS_ENTRIES: usize = 100;
const STALE_JOB_FILE_MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

const ALLOWED_STARTUP_BLOAT_NAMES: &[&str] = &[
    "RobloxPlayerBeta",
    "Free Download Manager",
    "OneDrive",
    "Teams",
    "ms-teams",
    "CCXProcess",
    "AdobeGCInvoker-1.0",
    "EpicGamesLauncher",
    "Spotify",
    "Skype",
    "Cortana",
    "BingWallpaperApp",
    "Opera Browser Assistant",
    "CCleaner Smart Cleaning",
];

const ALLOWED_HW_LABEL_KEYS: &[&str] = &[
    "cpuShort",
    "gpuShort",
    "ramLabel",
    "diskName",
    "nicName",
];

static JOB_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug)]
pub struct JobEvent {
    pub ts: String,
    pub event_type: String,
    pub msg: String,
    pub progress: Option<f64>,
    pub freed_bytes: Option<u64>,
}

impl JobEvent {
    pub fn from_value(val: &Value) -> Self {
        Self {
            ts: val
                .get("ts")
                .and_then(Value::as_str)
                .unwrap_or("--:--:--")
                .to_string(),
            event_type: val
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("info")
                .to_ascii_lowercase(),
            msg: val
                .get("msg")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            progress: val.get("progress").and_then(Value::as_f64),
            freed_bytes: val
                .get("freedBytes")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite() && *n >= 0.0)
                .map(|n| n as u64),
        }
    }
}

#[derive(Clone, Debug)]
pub struct JobStatusSnapshot {
    pub finished: bool,
    pub events: Vec<JobEvent>,
}

#[derive(Clone, Debug)]
pub struct ExecuteRequest {
    pub dry_run: bool,
    pub create_restore_point: bool,
    pub show_terminal: bool,
    pub elevate: bool,
    pub params: Value,
    pub edge: Vec<String>,
    pub space: Vec<String>,
    pub bloat: Vec<String>,
    pub performance: Vec<String>,
    pub tweaks: Vec<String>,
}

struct TelemetryDaemon {
    generation: u64,
    child: Child,
    smi_child: Option<Child>,
}

struct JobRecord {
    log_file: PathBuf,
    finished: bool,
    started_at_ms: u128,
    finished_at_ms: Option<u128>,
    last_offset: u64,
    cached_events: Vec<Value>,
}

pub struct Backend {
    cached_scan: Mutex<Option<Value>>,
    scan_epoch: AtomicU64,
    daemon: Mutex<Option<TelemetryDaemon>>,
    daemon_start_lock: Mutex<()>,
    daemon_gen: AtomicU64,
    latest_gpu: Mutex<Option<Value>>,
    jobs: Mutex<HashMap<String, JobRecord>>,
}

impl Backend {
    pub fn new() -> Arc<Self> {
        if let Ok(jobs_dir) = resolve_jobs_dir() {
            cleanup_stale_job_files(&jobs_dir);
        }
        Arc::new(Self {
            cached_scan: Mutex::new(None),
            scan_epoch: AtomicU64::new(0),
            daemon: Mutex::new(None),
            daemon_start_lock: Mutex::new(()),
            daemon_gen: AtomicU64::new(0),
            latest_gpu: Mutex::new(None),
            jobs: Mutex::new(HashMap::new()),
        })
    }

    pub fn invalidate_scan_cache(&self) {
        self.scan_epoch.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = self.cached_scan.lock() {
            *guard = None;
        }
    }

    pub fn stop_daemon(&self) {
        self.daemon_gen.fetch_add(1, Ordering::SeqCst);
        let taken = self.daemon.lock().ok().and_then(|mut guard| guard.take());
        if let Some(mut daemon) = taken {
            let _ = daemon.child.kill();
            let _ = daemon.child.wait();
            if let Some(mut smi) = daemon.smi_child.take() {
                let _ = smi.kill();
                let _ = smi.wait();
            }
        }
    }

    pub fn run_scan(&self, force: bool) -> Result<Value, String> {
        if !force {
            if let Ok(guard) = self.cached_scan.lock() {
                if let Some(cached) = guard.as_ref() {
                    return Ok(cached.clone());
                }
            }
        }

        let engine_dir = resolve_engine_dir()?;
        let scan_script = engine_dir.join("scan.ps1");
        let start_epoch = self.scan_epoch.load(Ordering::SeqCst);

        let mut result = run_json_script(&scan_script, "scan.ps1")?;
        force_native_host_flags(&mut result);

        if self.scan_epoch.load(Ordering::SeqCst) == start_epoch {
            if let Ok(mut guard) = self.cached_scan.lock() {
                *guard = Some(result.clone());
            }
        }
        Ok(result)
    }

    pub fn start_telemetry_stream(
        self: &Arc<Self>,
        tx: mpsc::Sender<Value>,
        on_tick: impl Fn() + Send + Sync + 'static,
    ) -> Result<(), String> {
        let _start_guard = self
            .daemon_start_lock
            .lock()
            .map_err(|_| "Failed to acquire telemetry startup lock".to_string())?;

        {
            let mut guard = self
                .daemon
                .lock()
                .map_err(|_| "Failed to lock telemetry state".to_string())?;
            if let Some(daemon) = guard.as_mut() {
                match daemon.child.try_wait() {
                    Ok(None) => return Ok(()),
                    _ => {
                        let _ = daemon.child.wait();
                        if let Some(mut smi) = daemon.smi_child.take() {
                            let _ = smi.kill();
                            let _ = smi.wait();
                        }
                        *guard = None;
                    }
                }
            }
        }

        let engine_dir = resolve_engine_dir()?;
        let daemon_script = engine_dir.join("live-daemon.ps1");
        if !daemon_script.is_file() {
            return Err("Missing engine/live-daemon.ps1".to_string());
        }

        let nvidia_smi = find_nvidia_smi_path();
        let mut daemon_cmd = build_powershell_command(&daemon_script);
        if nvidia_smi.is_none() {
            daemon_cmd.arg("-IncludePdhGpu");
        }
        let mut child = daemon_cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Failed to start telemetry daemon: {err}"))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to capture telemetry daemon stdout".to_string())?;

        let gen = self.daemon_gen.fetch_add(1, Ordering::SeqCst) + 1;

        let mut smi_child: Option<Child> = None;
        if let Some(smi_path) = nvidia_smi {
            let mut smi_cmd = Command::new(smi_path);
            apply_no_window(&mut smi_cmd);
            smi_cmd
                .args([
                    "--query-gpu=name,temperature.gpu,utilization.gpu,utilization.memory,memory.used,memory.total,power.draw,power.limit,clocks.gr,clocks.mem,fan.speed,driver_version",
                    "--format=csv,noheader,nounits",
                    "-l",
                    "1",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            if let Ok(mut spawned_smi) = smi_cmd.spawn() {
                if let Some(smi_out) = spawned_smi.stdout.take() {
                    let smi_shared = Arc::clone(self);
                    std::thread::spawn(move || {
                        let reader = BufReader::new(smi_out);
                        for line in reader.lines() {
                            let Ok(line) = line else { break };
                            if smi_shared.daemon_gen.load(Ordering::SeqCst) != gen {
                                break;
                            }
                            if let Some(gpu_val) = parse_nvidia_smi_csv_line(&line) {
                                if let Ok(mut g) = smi_shared.latest_gpu.lock() {
                                    *g = Some(gpu_val);
                                }
                            }
                        }
                    });
                }
                smi_child = Some(spawned_smi);
            }
        }

        let stale_daemon = {
            let mut guard = self
                .daemon
                .lock()
                .map_err(|_| "Failed to lock telemetry state".to_string())?;
            if self.daemon_gen.load(Ordering::SeqCst) != gen {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(mut smi) = smi_child.take() {
                    let _ = smi.kill();
                    let _ = smi.wait();
                }
                return Ok(());
            }
            guard.replace(TelemetryDaemon {
                generation: gen,
                child,
                smi_child,
            })
        };
        if let Some(mut prev) = stale_daemon {
            let _ = prev.child.kill();
            let _ = prev.child.wait();
            if let Some(mut prev_smi) = prev.smi_child.take() {
                let _ = prev_smi.kill();
                let _ = prev_smi.wait();
            }
        }

        let reader_shared = Arc::clone(self);
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                if reader_shared.daemon_gen.load(Ordering::SeqCst) != gen {
                    break;
                }
                if let Some(mut frame) = parse_telemetry_line(&line) {
                    if let Ok(gpu_guard) = reader_shared.latest_gpu.lock() {
                        if let Some(gpu_val) = gpu_guard.as_ref() {
                            if let Some(obj) = frame.as_object_mut() {
                                obj.insert("gpu".to_string(), gpu_val.clone());
                            }
                        }
                    }
                    if tx.send(frame).is_err() {
                        break;
                    }
                    on_tick();
                }
            }

            let exited = reader_shared.daemon.lock().ok().and_then(|mut guard| {
                if guard.as_ref().map(|d| d.generation) == Some(gen) {
                    guard.take()
                } else {
                    None
                }
            });
            if let Some(mut daemon) = exited {
                let _ = daemon.child.kill();
                let _ = daemon.child.wait();
                if let Some(mut smi) = daemon.smi_child.take() {
                    let _ = smi.kill();
                    let _ = smi.wait();
                }
            }
        });

        Ok(())
    }

    pub fn execute_changes(self: &Arc<Self>, req: ExecuteRequest) -> Result<String, String> {
        let engine_dir = resolve_engine_dir()?;
        let jobs_dir = resolve_jobs_dir()?;
        let job_id = generate_job_id("job");
        let job_file = jobs_dir.join(format!("{job_id}.json"));
        let log_file = jobs_dir.join(format!("{job_id}.log"));

        // Native pure-Rust UI does NOT depend on WebView2: pass hostedInWebView2=false
        // and preserve edge-webview2 when the user explicitly selects it.
        let job_config = json!({
            "dryRun": req.dry_run,
            "createRestorePoint": req.create_restore_point,
            "hostedInWebView2": false,
            "edge": sanitize_string_id_list(&req.edge, None),
            "space": sanitize_string_id_list(&req.space, None),
            "bloat": sanitize_string_id_list(&req.bloat, None),
            "performance": sanitize_string_id_list(&req.performance, None),
            "tweaks": sanitize_string_id_list(&req.tweaks, None),
            "params": Value::Object(sanitize_job_params(Some(&req.params))),
        });

        let serialized = serde_json::to_string_pretty(&job_config)
            .map_err(|err| format!("Failed to serialize job config: {err}"))?;
        fs::write(&job_file, serialized)
            .map_err(|err| format!("Failed to write job config file: {err}"))?;

        self.spawn_job_launcher(
            &engine_dir,
            job_id,
            "execute.ps1",
            Some(job_file),
            log_file,
            req.dry_run,
            req.show_terminal,
            req.elevate,
        )
    }

    pub fn revert_defaults(
        self: &Arc<Self>,
        dry_run: bool,
        show_terminal: bool,
        elevate: bool,
    ) -> Result<String, String> {
        let engine_dir = resolve_engine_dir()?;
        let jobs_dir = resolve_jobs_dir()?;
        let job_id = generate_job_id("revert");
        let log_file = jobs_dir.join(format!("{job_id}.log"));

        self.spawn_job_launcher(
            &engine_dir,
            job_id,
            "revert.ps1",
            None,
            log_file,
            dry_run,
            show_terminal,
            elevate,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_job_launcher(
        self: &Arc<Self>,
        engine_dir: &Path,
        job_id: String,
        target_script_name: &str,
        job_file: Option<PathBuf>,
        log_file: PathBuf,
        dry_run: bool,
        show_terminal: bool,
        elevate: bool,
    ) -> Result<String, String> {
        let launcher_script = engine_dir.join("job-launcher.ps1");
        let target_script = engine_dir.join(target_script_name);
        if !launcher_script.is_file() {
            return Err("Missing engine/job-launcher.ps1".to_string());
        }
        if !target_script.is_file() {
            return Err(format!("Missing engine/{target_script_name}"));
        }

        fs::write(&log_file, "").map_err(|err| format!("Failed to create job log file: {err}"))?;

        let effective_show_terminal = !dry_run && show_terminal;
        let needs_admin = !dry_run && !is_elevated() && elevate;

        let mut cmd = build_powershell_command(&launcher_script);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .env("WINPURGE_LAUNCH_KIND", "job")
            .env("WINPURGE_TARGET_SCRIPT", &target_script)
            .env(
                "WINPURGE_JOB_FILE",
                job_file.as_deref().unwrap_or_else(|| Path::new("")),
            )
            .env("WINPURGE_LOG_FILE", &log_file)
            .env("WINPURGE_DRY_RUN", if dry_run { "1" } else { "0" })
            .env(
                "WINPURGE_SHOW_TERMINAL",
                if effective_show_terminal { "1" } else { "0" },
            )
            .env("WINPURGE_NEEDS_ADMIN", if needs_admin { "1" } else { "0" })
            .env("WINPURGE_DETACH", "0")
            .env("WINPURGE_HOST_WEBVIEW2", "0");

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("Failed to launch job runner: {err}"))?;

        {
            let mut jobs = self
                .jobs
                .lock()
                .map_err(|_| "Failed to lock jobs state".to_string())?;
            jobs.insert(
                job_id.clone(),
                JobRecord {
                    log_file,
                    finished: false,
                    started_at_ms: now_millis(),
                    finished_at_ms: None,
                    last_offset: 0,
                    cached_events: Vec::new(),
                },
            );
            prune_jobs_map(&mut jobs);
        }

        let shared = Arc::clone(self);
        let waiter_job_id = job_id.clone();
        std::thread::spawn(move || {
            let _ = child.wait();
            if let Ok(mut jobs) = shared.jobs.lock() {
                if let Some(record) = jobs.get_mut(&waiter_job_id) {
                    record.finished = true;
                    record.finished_at_ms = Some(now_millis());
                }
                prune_jobs_map(&mut jobs);
            }
            shared.invalidate_scan_cache();
        });

        Ok(job_id)
    }

    pub fn get_job_status(&self, job_id: &str) -> Result<JobStatusSnapshot, String> {
        if !is_valid_job_id(job_id) {
            return Err("Invalid job id".to_string());
        }

        let (log_file, start_offset) = {
            let jobs = self
                .jobs
                .lock()
                .map_err(|_| "Failed to lock jobs state".to_string())?;
            let record = jobs
                .get(job_id)
                .ok_or_else(|| "Job not found".to_string())?;
            (record.log_file.clone(), record.last_offset)
        };

        let mut reset = false;
        let mut new_offset = start_offset;
        let mut new_events = Vec::new();
        if let Ok(mut file) = File::open(&log_file) {
            let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
            if file_len < start_offset {
                reset = true;
                new_offset = 0;
            }
            if file.seek(SeekFrom::Start(new_offset)).is_ok() {
                let mut reader = BufReader::new(file);
                let mut byte_buf = Vec::new();
                while let Ok(bytes_read) = reader.read_until(b'\n', &mut byte_buf) {
                    if bytes_read == 0 {
                        break;
                    }
                    if !byte_buf.ends_with(b"\n") {
                        break;
                    }
                    new_offset += bytes_read as u64;
                    let line = String::from_utf8_lossy(&byte_buf);
                    if let Some(evt) = parse_job_log_line(&line) {
                        new_events.push(evt);
                    }
                    byte_buf.clear();
                }
            }
        }

        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| "Failed to lock jobs state".to_string())?;
        let record = jobs
            .get_mut(job_id)
            .ok_or_else(|| "Job not found".to_string())?;

        if reset && record.last_offset == start_offset {
            record.cached_events = new_events;
            record.last_offset = new_offset;
        } else if !reset && record.last_offset == start_offset {
            if !new_events.is_empty() {
                record.cached_events.extend(new_events);
            }
            if new_offset > record.last_offset {
                record.last_offset = new_offset;
            }
        }

        let has_done = record
            .cached_events
            .iter()
            .any(|e| e.get("type").and_then(Value::as_str) == Some("done"));
        let finished = has_done || record.finished;
        let events = record
            .cached_events
            .iter()
            .map(JobEvent::from_value)
            .collect();

        Ok(JobStatusSnapshot { finished, events })
    }

    pub fn flush_ram(&self) -> Result<Value, String> {
        let engine_dir = resolve_engine_dir()?;
        let flush_script = engine_dir.join("flush-ram.ps1");
        let res = run_json_script(&flush_script, "flush-ram.ps1");
        self.invalidate_scan_cache();
        res
    }

    pub fn relaunch_admin(&self) -> Result<(), String> {
        let exe_path = std::env::current_exe()
            .map_err(|err| format!("Failed to resolve current executable path: {err}"))?;
        shell_execute_runas(&exe_path)?;
        self.stop_daemon();
        Ok(())
    }
}

pub fn local_time_hms() -> String {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::GetLocalTime;
        use windows_sys::Win32::Foundation::SYSTEMTIME;
        let mut st = SYSTEMTIME {
            wYear: 0,
            wMonth: 0,
            wDayOfWeek: 0,
            wDay: 0,
            wHour: 0,
            wMinute: 0,
            wSecond: 0,
            wMilliseconds: 0,
        };
        unsafe { GetLocalTime(&mut st) };
        format!("{:02}:{:02}:{:02}", st.wHour, st.wMinute, st.wSecond)
    }
    #[cfg(not(windows))]
    {
        let secs = now_millis() / 1000;
        format!(
            "{:02}:{:02}:{:02}",
            (secs / 3600) % 24,
            (secs / 60) % 60,
            secs % 60
        )
    }
}

pub fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn now_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

pub fn settings_file_path() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("WinPurge").join("settings.json")
}

pub fn load_theme_is_light() -> bool {
    let path = settings_file_path();
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|v| v.get("theme").and_then(Value::as_str).map(|s| s == "light"))
        .unwrap_or(false)
}

pub fn save_theme_is_light(is_light: bool) {
    let path = settings_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let payload = json!({
        "theme": if is_light { "light" } else { "dark" }
    });
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        let _ = fs::write(path, text);
    }
}

fn find_nvidia_smi_path() -> Option<PathBuf> {
    let known = [
        r"C:\Windows\System32\nvidia-smi.exe",
        r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe",
    ];
    for p in known {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let cand = dir.join("nvidia-smi.exe");
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn parse_smi_num(raw: &str) -> Option<f64> {
    let clean = raw.trim();
    if clean.is_empty() {
        return None;
    }
    let lower = clean.to_ascii_lowercase();
    if lower.contains("n/a") || lower.contains("not supported") || lower.contains("err") {
        return None;
    }
    clean.parse::<f64>().ok().filter(|n| n.is_finite())
}

pub fn parse_nvidia_smi_csv_line(line: &str) -> Option<Value> {
    let parts: Vec<&str> = line.split(',').map(str::trim).collect();
    if parts.len() < 12 {
        return None;
    }
    let temp = parse_smi_num(parts[1]).map(|v| (v * 10.0).round() / 10.0);
    let load = parse_smi_num(parts[2]).map(|v| v.round() as i64);
    let mem_ctrl = parse_smi_num(parts[3]).map(|v| v.round() as i64);
    let vram_used = parse_smi_num(parts[4]).map(|v| v.round() as i64);
    let vram_total = parse_smi_num(parts[5]).map(|v| v.round() as i64);
    let pwr_draw = parse_smi_num(parts[6]).map(|v| (v * 10.0).round() / 10.0);
    let pwr_limit = parse_smi_num(parts[7]).map(|v| (v * 10.0).round() / 10.0);
    let clk_gr = parse_smi_num(parts[8]).map(|v| v.round() as i64);
    let clk_mem = parse_smi_num(parts[9]).map(|v| v.round() as i64);
    let fan = parse_smi_num(parts[10]).map(|v| v.round() as i64);
    let driver = parts[11];

    Some(json!({
        "hasLiveSmi": true,
        "name": parts[0],
        "tempC": temp,
        "loadPct": load,
        "memCtrlPct": mem_ctrl,
        "vramUsedMB": vram_used,
        "vramTotalMB": vram_total,
        "powerDrawW": pwr_draw,
        "powerLimitW": pwr_limit,
        "clockCoreMHz": clk_gr,
        "clockMemMHz": clk_mem,
        "fanPct": fan,
        "driverVersion": if driver.is_empty() { Value::Null } else { Value::String(driver.to_string()) }
    }))
}

fn apply_no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

fn build_powershell_command(script_path: &Path) -> Command {
    let mut cmd = Command::new("powershell.exe");
    apply_no_window(&mut cmd);
    cmd.arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-File")
        .arg(script_path)
        .env("WINPURGE_HOST_WEBVIEW2", "0");
    cmd
}

#[cfg(windows)]
pub fn is_elevated() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut return_len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            (&mut elevation as *mut TOKEN_ELEVATION).cast(),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut return_len,
        );
        CloseHandle(token);
        ok != 0 && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
pub fn is_elevated() -> bool {
    false
}

fn resolve_engine_dir() -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("engine"));
            if let Some(parent) = exe_dir.parent() {
                candidates.push(parent.join("engine"));
                if let Some(grandparent) = parent.parent() {
                    candidates.push(grandparent.join("engine"));
                    if let Some(great_grandparent) = grandparent.parent() {
                        candidates.push(great_grandparent.join("engine"));
                    }
                }
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("engine"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("engine"));
        }
    }

    for candidate in &candidates {
        if candidate.join("scan.ps1").is_file() {
            return Ok(candidate.clone());
        }
    }

    Err("Could not locate WinPurge engine directory containing scan.ps1".to_string())
}

fn resolve_jobs_dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let jobs_dir = base.join("WinPurge").join("jobs");
    fs::create_dir_all(&jobs_dir)
        .map_err(|err| format!("Failed to create jobs directory: {err}"))?;
    Ok(jobs_dir)
}

fn cleanup_stale_job_files(jobs_dir: &Path) {
    let Ok(entries) = fs::read_dir(jobs_dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let is_managed = (name.starts_with("job_") || name.starts_with("revert_"))
            && (name.ends_with(".json") || name.ends_with(".log"));
        if !is_managed {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if let Ok(modified) = meta.modified() {
            if now.duration_since(modified).unwrap_or_default() > STALE_JOB_FILE_MAX_AGE {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

pub fn is_valid_task_id(id: &str) -> bool {
    let len = id.len();
    if len == 0 || len > MAX_TASK_ID_LEN {
        return false;
    }
    id.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn is_valid_job_id(job_id: &str) -> bool {
    let rest = if let Some(s) = job_id.strip_prefix("job_") {
        s
    } else if let Some(s) = job_id.strip_prefix("revert_") {
        s
    } else {
        return false;
    };

    let Some((digits, suffix)) = rest.split_once('_') else {
        return false;
    };

    !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
        && suffix.len() == 5
        && suffix
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn generate_job_id(prefix: &str) -> String {
    let ms = now_millis();
    let seq = JOB_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u128(now_nanos());
    hasher.write_u64(seq);
    hasher.write_u32(std::process::id());
    let rand5 = format!("{:05x}", hasher.finish() & 0xFFFFF);
    format!("{prefix}_{ms}_{rand5}")
}

fn sanitize_string_id_list(items: &[String], strip_id: Option<&str>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for s in items {
        if !is_valid_task_id(s) {
            continue;
        }
        if strip_id == Some(s.as_str()) {
            continue;
        }
        if seen.insert(s.clone()) {
            out.push(s.clone());
        }
    }
    out
}

fn parse_finite_number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                trimmed.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        _ => None,
    }
}

pub fn sanitize_job_params(value: Option<&Value>) -> Map<String, Value> {
    let mut clean = Map::new();
    let Some(obj) = value.and_then(Value::as_object) else {
        return clean;
    };

    if let Some(raw_split) = obj.get("svcHostSplitKB") {
        if let Some(num) = parse_finite_number(raw_split) {
            let clamped = (num.trunc() as i64).clamp(MIN_SVCHOST_SPLIT_KB, MAX_SVCHOST_SPLIT_KB);
            clean.insert("svcHostSplitKB".to_string(), json!(clamped));
        }
    }

    if let Some(mode) = obj.get("powerPlanMode").and_then(Value::as_str) {
        let trimmed = mode.trim();
        if trimmed == "ultimate" || trimmed == "ac-balanced" {
            clean.insert("powerPlanMode".to_string(), json!(trimmed));
        }
    }

    if let Some(names) = obj.get("startupBloatNames").and_then(Value::as_array) {
        let mut seen = HashSet::new();
        let mut filtered = Vec::new();
        for name in names {
            let Some(s) = name.as_str() else {
                continue;
            };
            if ALLOWED_STARTUP_BLOAT_NAMES.contains(&s) && seen.insert(s) {
                filtered.push(Value::String(s.to_string()));
            }
        }
        clean.insert("startupBloatNames".to_string(), Value::Array(filtered));
    }

    if let Some(raw_labels) = obj.get("hwLabels").and_then(Value::as_object) {
        let mut hw_labels = Map::new();
        for &key in ALLOWED_HW_LABEL_KEYS {
            if let Some(s) = raw_labels.get(key).and_then(Value::as_str) {
                let truncated: String = s.chars().take(MAX_HW_LABEL_CHARS).collect();
                hw_labels.insert(key.to_string(), Value::String(truncated));
            }
        }
        clean.insert("hwLabels".to_string(), Value::Object(hw_labels));
    }

    clean
}

fn strip_bom_and_trim(raw: &str) -> String {
    raw.replace('\u{feff}', "").trim().to_string()
}

pub fn extract_json_object(raw: &str) -> Result<Value, String> {
    let clean = strip_bom_and_trim(raw);
    let start = clean
        .find('{')
        .ok_or_else(|| "Output did not contain a JSON object".to_string())?;
    let end = clean
        .rfind('}')
        .ok_or_else(|| "Output did not contain a closing JSON brace".to_string())?;
    if end < start {
        return Err("Malformed JSON object boundaries".to_string());
    }
    serde_json::from_str::<Value>(&clean[start..=end])
        .map_err(|err| format!("Failed to parse JSON output: {err}"))
}

pub fn parse_telemetry_line(line: &str) -> Option<Value> {
    let clean = strip_bom_and_trim(line);
    if !clean.starts_with('{') {
        return None;
    }
    serde_json::from_str::<Value>(&clean).ok()
}

pub fn parse_job_log_line(line: &str) -> Option<Value> {
    let clean = strip_bom_and_trim(line);
    let start = clean.find('{')?;
    serde_json::from_str::<Value>(&clean[start..]).ok()
}

fn prune_jobs_map(jobs: &mut HashMap<String, JobRecord>) {
    let now = now_millis();
    jobs.retain(|_, record| {
        if !record.finished {
            return true;
        }
        let finished_at = record.finished_at_ms.unwrap_or(record.started_at_ms);
        now.saturating_sub(finished_at) <= JOB_TTL_MS
    });

    while jobs.len() > MAX_JOBS_ENTRIES {
        let evict_key = jobs
            .iter()
            .filter(|(_, r)| r.finished)
            .min_by_key(|(_, r)| r.finished_at_ms.unwrap_or(r.started_at_ms))
            .or_else(|| jobs.iter().min_by_key(|(_, r)| r.started_at_ms))
            .map(|(k, _)| k.clone());
        match evict_key {
            Some(key) => {
                jobs.remove(&key);
            }
            None => break,
        }
    }
}

pub fn force_native_host_flags(val: &mut Value) {
    if !val.is_object() {
        *val = json!({});
    }
    if let Some(root) = val.as_object_mut() {
        let system_entry = root.entry("system".to_string()).or_insert_with(|| json!({}));
        if !system_entry.is_object() {
            *system_entry = json!({});
        }
        if let Some(system) = system_entry.as_object_mut() {
            system.insert("hostedInWebView2".to_string(), Value::Bool(false));
            system.insert("hostedInEdge".to_string(), Value::Bool(false));
        }
    }
}

fn run_json_script(script_path: &Path, label: &str) -> Result<Value, String> {
    let output = build_powershell_command(script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| format!("Failed to spawn {label}: {err}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    if !output.status.success() {
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            format!("{label} exited with status {}", output.status)
        } else {
            detail.to_string()
        });
    }

    extract_json_object(&stdout).map_err(|err| format!("Failed to parse {label} output: {err}"))
}

#[cfg(windows)]
fn shell_execute_runas(exe_path: &Path) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb: Vec<u16> = OsStr::new("runas").encode_wide().chain(Some(0)).collect();
    let file: Vec<u16> = exe_path.as_os_str().encode_wide().chain(Some(0)).collect();
    let rc = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as isize;

    if rc <= 32 {
        return Err(format!(
            "Failed to relaunch with Administrator privileges (ShellExecuteW code {rc})"
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn shell_execute_runas(_exe_path: &Path) -> Result<(), String> {
    Err("Administrator relaunch is only supported on Windows".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_task_ids() {
        assert!(is_valid_task_id("perf-hags"));
        assert!(is_valid_task_id("edge_browser_1"));
        assert!(is_valid_task_id(&"a".repeat(64)));
        assert!(!is_valid_task_id(""));
        assert!(!is_valid_task_id(&"a".repeat(65)));
        assert!(!is_valid_task_id("../evil"));
        assert!(!is_valid_task_id("foo bar"));
        assert!(!is_valid_task_id("foo;whoami"));
    }

    #[test]
    fn native_mode_keeps_edge_webview2() {
        let input = vec![
            "edge-browser".to_string(),
            "edge-webview2".to_string(),
            "edge-browser".to_string(),
            "../bad".to_string(),
            "edge-core".to_string(),
        ];
        let clean = sanitize_string_id_list(&input, None);
        assert_eq!(clean, vec!["edge-browser", "edge-webview2", "edge-core"]);
    }

    #[test]
    fn sanitizes_job_params_allowlists_and_clamps() {
        let long_label = "x".repeat(250);
        let raw = json!({
            "svcHostSplitKB": 999,
            "powerPlanMode": " ultimate ",
            "startupBloatNames": ["OneDrive", "NotAllowed", "OneDrive", "Spotify"],
            "hwLabels": {
                "cpuShort": long_label,
                "gpuShort": "RTX 4070",
                "ignored": "drop-me"
            },
            "extra": true
        });
        let clean = sanitize_job_params(Some(&raw));
        assert_eq!(clean.get("svcHostSplitKB"), Some(&json!(MIN_SVCHOST_SPLIT_KB)));
        assert_eq!(clean.get("powerPlanMode"), Some(&json!("ultimate")));
        assert_eq!(
            clean.get("startupBloatNames"),
            Some(&json!(["OneDrive", "Spotify"]))
        );
        let labels = clean.get("hwLabels").and_then(Value::as_object).unwrap();
        assert_eq!(labels.get("cpuShort").unwrap().as_str().unwrap().len(), 200);
        assert_eq!(labels.get("gpuShort"), Some(&json!("RTX 4070")));
        assert!(!labels.contains_key("ignored"));
        assert!(!clean.contains_key("extra"));

        let over = json!({ "svcHostSplitKB": "999999999", "powerPlanMode": "invalid" });
        let clean_over = sanitize_job_params(Some(&over));
        assert_eq!(
            clean_over.get("svcHostSplitKB"),
            Some(&json!(MAX_SVCHOST_SPLIT_KB))
        );
        assert!(!clean_over.contains_key("powerPlanMode"));
    }

    #[test]
    fn validates_and_generates_job_ids() {
        let job_id = generate_job_id("job");
        let revert_id = generate_job_id("revert");
        assert!(is_valid_job_id(&job_id));
        assert!(is_valid_job_id(&revert_id));
        assert!(is_valid_job_id("job_1700000000000_a1b2c"));
        assert!(!is_valid_job_id("other_1700000000000_a1b2c"));
        assert!(!is_valid_job_id("job_abc_a1b2c"));
        assert!(!is_valid_job_id("job_123_A1B2C"));
        assert!(!is_valid_job_id("job_123_a1b2"));
        assert!(!is_valid_job_id("../job_123_a1b2c"));
    }

    #[test]
    fn extracts_json_with_bom_and_preamble() {
        let raw = "\u{feff}WARNING: something\n{\"ok\":true,\"val\":1}\ntrailing";
        let parsed = extract_json_object(raw).unwrap();
        assert_eq!(parsed, json!({ "ok": true, "val": 1 }));

        assert_eq!(
            parse_telemetry_line("\u{feff} {\"cpu\":12} "),
            Some(json!({ "cpu": 12 }))
        );
        assert_eq!(parse_telemetry_line("warning {\"cpu\":12}"), None);
        assert_eq!(
            parse_job_log_line("\u{feff}prefix {\"type\":\"done\"}"),
            Some(json!({ "type": "done" }))
        );
    }

    #[test]
    fn forces_native_host_flags_false() {
        let mut scan = json!({ "system": { "hostedInEdge": true, "hostedInWebView2": true, "isAdmin": true } });
        force_native_host_flags(&mut scan);
        assert_eq!(scan["system"]["hostedInWebView2"], json!(false));
        assert_eq!(scan["system"]["hostedInEdge"], json!(false));
        assert_eq!(scan["system"]["isAdmin"], json!(true));
    }

    #[test]
    fn parses_nvidia_smi_csv_with_aligned_keys() {
        let line = "NVIDIA GeForce RTX 4070, 48, 12, 5, 1024, 12288, 22.4, 200.0, 2100, 10501, 30, 566.03";
        let parsed = parse_nvidia_smi_csv_line(line).unwrap();
        assert_eq!(parsed["hasLiveSmi"], json!(true));
        assert_eq!(parsed["tempC"], json!(48.0));
        assert_eq!(parsed["loadPct"], json!(12));
        assert_eq!(parsed["clockCoreMHz"], json!(2100));
        assert_eq!(parsed["clockMemMHz"], json!(10501));
        assert_eq!(parsed["fanPct"], json!(30));
        assert_eq!(parsed["powerDrawW"], json!(22.4));
        assert_eq!(parsed["driverVersion"], json!("566.03"));
    }
}
