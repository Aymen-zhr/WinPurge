#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod catalog;

use backend::{
    is_elevated, is_valid_task_id, load_theme_is_light, local_time_hms, now_millis,
    save_theme_is_light, Backend, ExecuteRequest, JobEvent, APP_VERSION, MAX_PRESET_BYTES,
};
use catalog::{
    append_history, build_quick_find_matches, compute_goal_selections, compute_impact_preview,
    detect_preset_tier, find_catalog_entry, first_non_empty, format_bytes, format_clock_ghz,
    format_mb, format_rate_kbps, format_rate_mbps, format_uptime, get_beginner_meta,
    get_eligible_preset_ids, get_hardware_context, get_selection_stats, j_arr, j_bool, j_f64,
    j_str, j_u64, merge_telemetry_frame, nice_scale_max, prune_completed_selections,
    resolve_gpu_metrics, score_tone, GroupKey, HealthDeviceId, HealthHistory, HistoryPoint,
    HomeGoal, PresetIntent, QuickFindMatch, ScoreTone, SelectionState, StatusKind, TabId,
};
use serde_json::{json, Value};
use slint::{ComponentHandle, ModelRc, Timer, TimerMode, VecModel};
use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::rc::Rc;
use std::sync::{mpsc, Arc};
use std::time::Duration;

enum UiMsg {
    ScanDone(Result<Value, String>),
    FlushDone(Result<Value, String>),
}

slint::include_modules!();

struct UiState {
    backend: Arc<Backend>,
    scan: Option<Value>,
    live_scan: Value,
    scanning: bool,
    scan_started_ms: Option<u128>,
    scan_error: String,
    last_scan_label: String,
    is_light: bool,
    active_tab: TabId,
    active_device: HealthDeviceId,
    inspector_metric: i32,
    active_goal: Option<HomeGoal>,
    sel: SelectionState,
    intent: PresetIntent,
    history: HealthHistory,
    expanded_ids: HashSet<String>,
    search_queries: [String; 5],
    installed_only: bool,
    pending_only: bool,
    opt_restore_point: bool,
    opt_dry_run: bool,
    opt_show_terminal: bool,
    flushing_ram: bool,
    flush_note: String,
    settings_note: String,
    active_job_id: Option<String>,
    job_title: String,
    job_running: bool,
    job_started_ms: Option<u128>,
    job_elapsed_ms: u128,
    job_progress: f32,
    job_freed_bytes: u64,
    log_events: Vec<JobEvent>,
    qf_matches: Vec<QuickFindMatch>,
    qf_query: String,
}

impl UiState {
    fn new(backend: Arc<Backend>) -> Self {
        Self {
            backend,
            scan: None,
            live_scan: json!({ "health": {} }),
            scanning: true,
            scan_started_ms: Some(now_millis()),
            scan_error: String::new(),
            last_scan_label: String::new(),
            is_light: load_theme_is_light(),
            active_tab: TabId::Home,
            active_device: HealthDeviceId::Cpu,
            inspector_metric: 0,
            active_goal: None,
            sel: SelectionState::new(),
            intent: PresetIntent::default(),
            history: HealthHistory::default(),
            expanded_ids: HashSet::new(),
            search_queries: Default::default(),
            installed_only: true,
            pending_only: false,
            opt_restore_point: true,
            opt_dry_run: false,
            opt_show_terminal: false,
            flushing_ram: false,
            flush_note: String::new(),
            settings_note: String::new(),
            active_job_id: None,
            job_title: "Activity log".to_string(),
            job_running: false,
            job_started_ms: None,
            job_elapsed_ms: 0,
            job_progress: 0.0,
            job_freed_bytes: 0,
            log_events: Vec::new(),
            qf_matches: Vec::new(),
            qf_query: String::new(),
        }
    }
}

fn tab_to_index(tab: TabId) -> i32 {
    match tab {
        TabId::Home => 0,
        TabId::Health => 1,
        TabId::Perf => 2,
        TabId::Tweaks => 3,
        TabId::Bloat => 4,
        TabId::Edge => 5,
        TabId::Space => 6,
        TabId::Settings => 7,
    }
}

fn index_to_tab(idx: i32) -> TabId {
    match idx {
        1 => TabId::Health,
        2 => TabId::Perf,
        3 => TabId::Tweaks,
        4 => TabId::Bloat,
        5 => TabId::Edge,
        6 => TabId::Space,
        7 => TabId::Settings,
        _ => TabId::Home,
    }
}

fn tab_meta(tab: TabId) -> (&'static str, &'static str) {
    match tab {
        TabId::Home => ("Command Center", "System overview & live optimization profiles"),
        TabId::Health => ("Live Sensors", "Real-time 60-second hardware telemetry & processes"),
        TabId::Perf => ("Performance", "Speed presets and hardware-matched tuning"),
        TabId::Tweaks => ("Privacy & AI", "Ads, Recall AI snapshots, Copilot & tracking"),
        TabId::Bloat => ("Apps", "Remove preinstalled Windows apps safely"),
        TabId::Edge => ("Edge & WebView2", "Browser, updaters, cache & unlocked WebView2"),
        TabId::Space => ("Storage", "Clear shader caches, temp files & logs"),
        TabId::Settings => ("Settings", "Theme, safety options, presets & recovery"),
    }
}

fn group_for_tab(tab: TabId) -> Option<GroupKey> {
    match tab {
        TabId::Perf => Some(GroupKey::Performance),
        TabId::Tweaks => Some(GroupKey::Tweaks),
        TabId::Bloat => Some(GroupKey::Bloat),
        TabId::Edge => Some(GroupKey::Edge),
        TabId::Space => Some(GroupKey::Space),
        _ => None,
    }
}

fn group_slot(group: GroupKey) -> usize {
    match group {
        GroupKey::Performance => 0,
        GroupKey::Tweaks => 1,
        GroupKey::Bloat => 2,
        GroupKey::Edge => 3,
        GroupKey::Space => 4,
    }
}

fn device_to_index(dev: HealthDeviceId) -> i32 {
    match dev {
        HealthDeviceId::Cpu => 0,
        HealthDeviceId::Memory => 1,
        HealthDeviceId::Disk => 2,
        HealthDeviceId::Network => 3,
        HealthDeviceId::Gpu => 4,
        HealthDeviceId::Battery => 5,
    }
}

fn index_to_device(idx: i32) -> HealthDeviceId {
    match idx {
        1 => HealthDeviceId::Memory,
        2 => HealthDeviceId::Disk,
        3 => HealthDeviceId::Network,
        4 => HealthDeviceId::Gpu,
        5 => HealthDeviceId::Battery,
        _ => HealthDeviceId::Cpu,
    }
}

fn goal_to_index(goal: Option<HomeGoal>) -> i32 {
    match goal {
        Some(HomeGoal::Balanced) => 0,
        Some(HomeGoal::Gaming) => 1,
        Some(HomeGoal::Privacy) => 2,
        Some(HomeGoal::Cleanup) => 3,
        None => -1,
    }
}

fn index_to_goal(idx: i32) -> Option<HomeGoal> {
    match idx {
        0 => Some(HomeGoal::Balanced),
        1 => Some(HomeGoal::Gaming),
        2 => Some(HomeGoal::Privacy),
        3 => Some(HomeGoal::Cleanup),
        _ => None,
    }
}

fn tone_to_int(tone: ScoreTone) -> i32 {
    match tone {
        ScoreTone::Ok => 0,
        ScoreTone::Warn => 1,
        ScoreTone::Danger => 2,
    }
}

fn status_kind_to_int(kind: StatusKind) -> i32 {
    match kind {
        StatusKind::Neutral => 0,
        StatusKind::Done => 1,
        StatusKind::Warn => 2,
        StatusKind::Advanced => 3,
    }
}

#[cfg(windows)]
fn apply_dwm_theme(is_light: bool) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: windows_sys::Win32::Foundation::HWND,
            dw_attribute: u32,
            pv_attribute: *const core::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }
    let title: Vec<u16> = "WinPurge\0".encode_utf16().collect();
    unsafe {
        let hwnd = windows_sys::Win32::UI::WindowsAndMessaging::FindWindowW(
            std::ptr::null(),
            title.as_ptr(),
        );
        if hwnd.is_null() {
            return;
        }
        let dark: i32 = if is_light { 0 } else { 1 };
        let corners: i32 = 2; // DWMWCP_ROUND
        // COLORREF = 0x00BBGGRR (Authentic Win11 Mica charcoal #202020 / light #F3F3F3)
        let caption: u32 = if is_light { 0x00F3_F3F3 } else { 0x0020_2020 };
        let border: u32 = if is_light { 0x00D8_D8D8 } else { 0x0033_3333 };
        let text: u32 = if is_light { 0x001B_1B1B } else { 0x00FF_FFFF };
        let backdrop: i32 = 2; // DWMSBT_MAINWINDOW (Windows 11 Mica)
        let _ = DwmSetWindowAttribute(hwnd, 20, (&dark as *const i32).cast(), 4);
        let _ = DwmSetWindowAttribute(hwnd, 33, (&corners as *const i32).cast(), 4);
        let _ = DwmSetWindowAttribute(hwnd, 34, (&border as *const u32).cast(), 4);
        let _ = DwmSetWindowAttribute(hwnd, 35, (&caption as *const u32).cast(), 4);
        let _ = DwmSetWindowAttribute(hwnd, 36, (&text as *const u32).cast(), 4);
        let _ = DwmSetWindowAttribute(hwnd, 38, (&backdrop as *const i32).cast(), 4);
    }
}

#[cfg(not(windows))]
fn apply_dwm_theme(_is_light: bool) {}

fn sensor_source(state: &UiState) -> &Value {
    state.scan.as_ref().unwrap_or(&state.live_scan)
}

fn series_paths(points: &[HistoryPoint], w: f64, h: f64, pad_y: f64, max_val: f64) -> (String, String, f32, f32) {
    if points.is_empty() || max_val <= 0.0 {
        return (String::new(), String::new(), -1.0, 0.5);
    }
    let usable_h = (h - pad_y * 2.0).max(1.0);
    let n = points.len();
    let mut line = String::with_capacity(n * 18);
    let mut first_x = 0.0;
    let mut last_x = w;
    let mut last_y = h - pad_y;

    for (i, pt) in points.iter().enumerate() {
        let x = if n == 1 {
            w
        } else {
            (i as f64 / (n - 1) as f64) * w
        };
        let norm = (pt.val / max_val).clamp(0.0, 1.0);
        let y = (h - pad_y) - norm * usable_h;
        if i == 0 {
            first_x = x;
            line.push_str(&format!("M {x:.1} {y:.1}"));
        } else {
            line.push_str(&format!(" L {x:.1} {y:.1}"));
        }
        last_x = x;
        last_y = y;
    }

    if n == 1 {
        let norm = (points[0].val / max_val).clamp(0.0, 1.0);
        let y = (h - pad_y) - norm * usable_h;
        line = format!("M 0.0 {y:.1} L {w:.1} {y:.1}");
        first_x = 0.0;
        last_x = w;
        last_y = y;
    }

    let area = format!("{line} L {last_x:.1} {h:.1} L {first_x:.1} {h:.1} Z");
    let dot_x = (last_x / w).clamp(0.0, 1.0) as f32;
    let dot_y = (last_y / h).clamp(0.0, 1.0) as f32;
    (line, area, dot_x, dot_y)
}

fn series_avg_peak(points: &[HistoryPoint]) -> Option<(f64, f64)> {
    if points.is_empty() {
        return None;
    }
    let mut sum = 0.0f64;
    let mut peak = 0.0f64;
    for pt in points {
        sum += pt.val;
        peak = peak.max(pt.val);
    }
    Some((sum / points.len() as f64, peak))
}

fn record_telemetry_history(state: &mut UiState, ts_ms: f64) {
    let scan = state.scan.as_ref().unwrap_or(&state.live_scan);
    let cpu_load = j_f64(scan, &["health", "cpu", "loadPct"]);
    let ram_pct = j_f64(scan, &["health", "memory", "usedPct"]);
    let disk_read = j_f64(scan, &["health", "storage", "readMBps"]);
    let disk_write = j_f64(scan, &["health", "storage", "writeMBps"]);
    let net_rx = j_f64(scan, &["health", "network", "rxKBps"]);
    let net_tx = j_f64(scan, &["health", "network", "txKBps"]);
    let gm = resolve_gpu_metrics(scan);
    let bat_pct = j_f64(scan, &["health", "battery", "chargePct"]);

    append_history(&mut state.history.cpu, cpu_load, ts_ms, Some(100.0));
    append_history(&mut state.history.ram, ram_pct, ts_ms, Some(100.0));
    append_history(&mut state.history.disk_read, disk_read, ts_ms, None);
    append_history(&mut state.history.disk_write, disk_write, ts_ms, None);
    append_history(&mut state.history.net_rx, net_rx, ts_ms, None);
    append_history(&mut state.history.net_tx, net_tx, ts_ms, None);
    append_history(&mut state.history.gpu_load, gm.load_pct, ts_ms, Some(100.0));
    append_history(&mut state.history.gpu_temp, gm.temp_c, ts_ms, Some(120.0));
    append_history(&mut state.history.bat, bat_pct, ts_ms, Some(100.0));
}

fn build_job_params(scan: Option<&Value>) -> Value {
    let Some(scan) = scan else {
        return json!({});
    };
    let hw = get_hardware_context(scan);
    let ram_gb = hw.ram_total_gb;
    let svc_split_kb = if ram_gb >= 32 {
        33_554_432i64
    } else if ram_gb >= 16 {
        16_777_216i64
    } else if ram_gb >= 8 {
        8_388_608i64
    } else {
        3_670_016i64
    };
    let is_laptop = j_str(scan, &["hardware", "formFactor"]) == "Laptop";
    let power_plan_mode = if is_laptop { "ac-balanced" } else { "ultimate" };
    let tray_names: Vec<Value> = j_arr(scan, &["hardware", "detectedTrayBloat"])
        .iter()
        .filter_map(|v| {
            v.as_str()
                .or_else(|| v.get("name").and_then(Value::as_str))
                .map(|s| Value::String(s.to_string()))
        })
        .collect();

    json!({
        "svcHostSplitKB": svc_split_kb,
        "powerPlanMode": power_plan_mode,
        "startupBloatNames": tray_names,
        "hwLabels": {
            "cpuShort": hw.cpu_short,
            "gpuShort": hw.gpu_short,
            "ramLabel": hw.ram_label,
            "diskName": hw.disk_short,
            "nicName": hw.net_adapter,
        }
    })
}

fn items_for_group<'a>(scan: &'a Value, group: GroupKey) -> &'a [Value] {
    match group {
        GroupKey::Performance => j_arr(scan, &["performance"]),
        GroupKey::Tweaks => j_arr(scan, &["tweaks"]),
        GroupKey::Bloat => j_arr(scan, &["bloat"]),
        GroupKey::Edge => j_arr(scan, &["edge", "components"]),
        GroupKey::Space => j_arr(scan, &["space"]),
    }
}

fn sync_atlas_theme(win: &MainWindow, is_light: bool) {
    win.set_is_light(is_light);
}

fn refresh_shell_and_home(win: &MainWindow, st: &UiState) {
    sync_atlas_theme(win, st.is_light);
    win.set_active_tab(tab_to_index(st.active_tab));
    let (title, sub) = tab_meta(st.active_tab);
    win.set_page_title(title.into());
    win.set_page_subtitle(sub.into());
    win.set_scanning(st.scanning);
    let elapsed_txt = if st.scanning {
        st.scan_started_ms
            .map(|t0| format!("{}s", ((now_millis().saturating_sub(t0)) / 1000).max(1)))
            .unwrap_or_default()
    } else {
        String::new()
    };
    win.set_scan_elapsed_text(elapsed_txt.into());
    win.set_scan_error(st.scan_error.as_str().into());
    win.set_has_scan(st.scan.is_some());
    win.set_last_scan_label(st.last_scan_label.as_str().into());
    win.set_is_elevated(is_elevated());
    win.set_app_version(APP_VERSION.into());

    win.set_badge_perf(st.sel.performance.len() as i32);
    win.set_badge_privacy(st.sel.tweaks.len() as i32);
    win.set_badge_apps(st.sel.bloat.len() as i32);
    win.set_badge_edge(st.sel.edge.len() as i32);
    win.set_badge_storage(st.sel.space.len() as i32);

    let impact = compute_impact_preview(st.scan.as_ref(), &st.sel);
    win.set_total_selected(impact.total_count as i32);
    win.set_staged_disk_text(format_bytes(impact.total_bytes).into());
    win.set_staged_ram_text(
        if impact.est_ram_mb > 0 {
            format!("~{}", format_mb(impact.est_ram_mb as f64))
        } else {
            "0 MB".to_string()
        }
        .into(),
    );
    let score_delta = impact.projected_score - impact.current_score;
    win.set_staged_score_text(
        if st.scan.is_some() && score_delta > 0 {
            format!("{} -> {} (+{score_delta})", impact.current_score, impact.projected_score)
        } else {
            String::new()
        }
        .into(),
    );

    win.set_job_running(st.job_running);
    win.set_job_title(st.job_title.as_str().into());
    win.set_job_progress(st.job_progress);
    win.set_job_freed_text(
        if st.job_freed_bytes > 0 {
            format_bytes(st.job_freed_bytes)
        } else {
            String::new()
        }
        .into(),
    );

    win.set_flushing_ram(st.flushing_ram);
    win.set_flush_note(st.flush_note.as_str().into());
    win.set_active_goal(goal_to_index(st.active_goal));
    win.set_opt_restore_point(st.opt_restore_point);
    win.set_opt_dry_run(st.opt_dry_run);
    win.set_opt_show_terminal(st.opt_show_terminal);
    win.set_settings_note(st.settings_note.as_str().into());

    // Hero verdict & tick-scale meter values
    if st.scan.is_some() {
        let cur = impact.current_score as f64;
        win.set_score_text(impact.current_score.to_string().into());
        win.set_score_num(impact.current_score as f32);
        win.set_score_projected_num(impact.projected_score as f32);
        win.set_score_tone(tone_to_int(score_tone(cur)));
        if impact.projected_score > impact.current_score {
            win.set_score_delta_text(format!("+{score_delta} PTS").into());
        } else {
            win.set_score_delta_text(String::new().into());
        }

        let (lead, accent, vs) = if impact.current_score >= 85 {
            ("Your PC is running ", "smoothly.", "Recommended optimizations are applied and temporary files are minimal.")
        } else if impact.current_score >= 65 {
            ("Ready to optimize ", "your PC.", "Pick a profile below to disable background clutter and free up disk space.")
        } else {
            ("Cleanup ", "recommended.", "WinPurge found safe tweaks, preinstalled apps, and temporary caches ready to clear.")
        };
        win.set_verdict_lead(lead.into());
        win.set_verdict_accent(accent.into());
        win.set_verdict_sub(vs.into());
    } else {
        win.set_score_text("--".into());
        win.set_score_num(0.0);
        win.set_score_projected_num(0.0);
        win.set_score_delta_text(String::new().into());
        win.set_score_tone(0);
        win.set_verdict_lead("Checking ".into());
        win.set_verdict_accent("your PC...".into());
        win.set_verdict_sub("Live hardware numbers appear while the system scan completes.".into());
    }

    // Live sensors from full scan OR live startup telemetry buffer (fixes startup '--' drop bug!)
    let src = sensor_source(st);
    let cpu_load = j_f64(src, &["health", "cpu", "loadPct"]);
    let cpu_mhz = j_f64(src, &["health", "cpu", "clockMHz"]).unwrap_or(0.0);
    let ram_pct = j_f64(src, &["health", "memory", "usedPct"]);
    let ram_used = j_f64(src, &["health", "memory", "usedMB"]).unwrap_or(0.0);
    let ram_total = j_f64(src, &["health", "memory", "totalMB"]).unwrap_or(0.0);
    let disk_read = j_f64(src, &["health", "storage", "readMBps"]);
    let disk_write = j_f64(src, &["health", "storage", "writeMBps"]);
    let has_disk_live = disk_read.is_some() || disk_write.is_some();
    let dr = disk_read.unwrap_or(0.0);
    let dw = disk_write.unwrap_or(0.0);
    let gm = resolve_gpu_metrics(src);

    let cpu_str = cpu_load.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into());
    let ram_str = ram_pct.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into());
    let gpu_str = gm.load_pct.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into());
    let total_disk_io = dr + dw;
    let disk_str = if has_disk_live { format_rate_mbps(total_disk_io) } else { "--".into() };

    win.set_cpu_val(cpu_str.as_str().into());
    win.set_cpu_pct(cpu_load.unwrap_or(0.0) as f32);
    win.set_cpu_detail(if cpu_mhz > 0.0 { format_clock_ghz(cpu_mhz) } else { "LIVE".into() }.into());
    win.set_ram_val(ram_str.as_str().into());
    win.set_ram_pct(ram_pct.unwrap_or(0.0) as f32);
    win.set_ram_detail(if ram_used > 0.0 { format!("{} used", format_mb(ram_used)) } else { "--".into() }.into());
    win.set_disk_val(disk_str.as_str().into());
    win.set_disk_pct(((total_disk_io / 200.0) * 100.0).clamp(0.0, 100.0) as f32);
    win.set_disk_detail(
        if has_disk_live {
            format!("R {} / W {}", format_rate_mbps(dr), format_rate_mbps(dw))
        } else {
            "Waiting...".into()
        }
        .into(),
    );
    win.set_gpu_val(gpu_str.as_str().into());
    win.set_gpu_pct(gm.load_pct.unwrap_or(0.0) as f32);
    let gpu_detail = if let Some(t) = gm.temp_c {
        format!("{:.0} C", t.round())
    } else if gm.is_pdh {
        "PDH feed".to_string()
    } else if gm.load_pct.is_some() {
        "Live".to_string()
    } else {
        "Monitoring".to_string()
    };
    win.set_gpu_detail(gpu_detail.into());

    // Hardware labels & mission metadata
    if let Some(scan) = st.scan.as_ref() {
        let hw = get_hardware_context(scan);
        win.set_rig_cpu(hw.cpu_short.into());
        win.set_rig_gpu(hw.gpu_short.into());
        win.set_rig_ram(hw.ram_label.into());
        win.set_rig_disk(hw.disk_short.into());
        win.set_rig_os(hw.os_name.into());

        let up_m = j_u64(scan, &["health", "os", "uptimeMinutes"]);
        let uptime_txt = if up_m > 0 { format_uptime(up_m) } else { String::new() };
        win.set_rig_uptime(uptime_txt.as_str().into());
        let pp = first_non_empty(&[
            j_str(scan, &["health", "os", "powerPlan"]),
            j_str(scan, &["system", "powerPlan"]),
        ]);
        let mut parts = vec!["MISSION STATUS".to_string()];
        if !uptime_txt.is_empty() {
            parts.push(format!("{} UPTIME", uptime_txt.to_uppercase()));
        }
        if !pp.is_empty() {
            parts.push(pp.to_uppercase());
        }
        win.set_hero_meta_line(parts.join("  /  ").into());

        let total_cache_bytes: u64 = j_arr(scan, &["space"]).iter().map(|s| j_u64(s, &["size"])).sum();
        let selected_cache_bytes: u64 = j_arr(scan, &["space"])
            .iter()
            .filter(|s| st.sel.space.contains(j_str(s, &["id"])))
            .map(|s| j_u64(s, &["size"]))
            .sum();
        win.set_storage_reclaim_total(
            if total_cache_bytes > 0 {
                format_bytes(total_cache_bytes)
            } else {
                String::new()
            }
            .into(),
        );
        if st.active_tab == TabId::Home {
            let ratio = if total_cache_bytes > 0 {
                (selected_cache_bytes as f64 / total_cache_bytes as f64).clamp(0.0, 1.0) as f32
            } else {
                0.0
            };
            win.set_storage_selected_ratio(ratio);
        }
    } else {
        if ram_total > 0.0 {
            win.set_rig_ram(format!("{:.0} GB RAM", (ram_total / 1024.0).round()).into());
        }
        win.set_hero_meta_line("MISSION STATUS  /  INITIALIZING".into());
        win.set_storage_reclaim_total(String::new().into());
    }

    let (cl, ca, cx, cy) = series_paths(&st.history.cpu, 100.0, 36.0, 3.0, 100.0);
    let (rl, ra, rx, ry) = series_paths(&st.history.ram, 100.0, 36.0, 3.0, 100.0);
    let d_max = nice_scale_max(&st.history.disk_read, Some(&st.history.disk_write), 10.0);
    let (dl, da, dx, dy) = series_paths(&st.history.disk_read, 100.0, 36.0, 3.0, d_max);
    let (gl, ga, gx, gy) = series_paths(&st.history.gpu_load, 100.0, 36.0, 3.0, 100.0);
    win.set_cpu_spark_line(cl.as_str().into());
    win.set_cpu_spark_area(ca.as_str().into());
    win.set_cpu_dot_x(cx);
    win.set_cpu_dot_y(cy);
    win.set_ram_spark_line(rl.as_str().into());
    win.set_ram_spark_area(ra.as_str().into());
    win.set_ram_dot_x(rx);
    win.set_ram_dot_y(ry);
    win.set_disk_spark_line(dl.as_str().into());
    win.set_disk_spark_area(da.as_str().into());
    win.set_disk_dot_x(dx);
    win.set_disk_dot_y(dy);
    win.set_gpu_spark_line(gl.as_str().into());
    win.set_gpu_spark_area(ga.as_str().into());
    win.set_gpu_dot_x(gx);
    win.set_gpu_dot_y(gy);

    // Home right-hand Fleet Live Telemetry Inspector
    win.set_inspector_metric(st.inspector_metric);
    match st.inspector_metric {
        1 => {
            win.set_inspector_val(ram_str.into());
            let (avg, peak) = series_avg_peak(&st.history.ram)
                .map(|(a, p)| (format!("{:.0}%", a.round()), format!("{:.0}%", p.round())))
                .unwrap_or_else(|| ("--".into(), "--".into()));
            win.set_inspector_avg(avg.into());
            win.set_inspector_peak(peak.into());
            win.set_inspector_line(rl.into());
            win.set_inspector_area(ra.into());
            win.set_inspector_dot_x(rx);
            win.set_inspector_dot_y(ry);
            win.set_inspector_y_max("100%".into());
            win.set_inspector_y_mid("50%".into());
            win.set_inspector_y_min("0%".into());
        }
        2 => {
            win.set_inspector_val(disk_str.into());
            let (avg, peak) = series_avg_peak(&st.history.disk_read)
                .map(|(a, p)| (format_rate_mbps(a), format_rate_mbps(p)))
                .unwrap_or_else(|| ("--".into(), "--".into()));
            win.set_inspector_avg(avg.into());
            win.set_inspector_peak(peak.into());
            win.set_inspector_line(dl.into());
            win.set_inspector_area(da.into());
            win.set_inspector_dot_x(dx);
            win.set_inspector_dot_y(dy);
            win.set_inspector_y_max(format_rate_mbps(d_max).into());
            win.set_inspector_y_mid(format_rate_mbps(d_max * 0.5).into());
            win.set_inspector_y_min("0".into());
        }
        3 => {
            win.set_inspector_val(gpu_str.into());
            let (avg, peak) = series_avg_peak(&st.history.gpu_load)
                .map(|(a, p)| (format!("{:.0}%", a.round()), format!("{:.0}%", p.round())))
                .unwrap_or_else(|| ("--".into(), "--".into()));
            win.set_inspector_avg(avg.into());
            win.set_inspector_peak(peak.into());
            win.set_inspector_line(gl.into());
            win.set_inspector_area(ga.into());
            win.set_inspector_dot_x(gx);
            win.set_inspector_dot_y(gy);
            win.set_inspector_y_max("100%".into());
            win.set_inspector_y_mid("50%".into());
            win.set_inspector_y_min("0%".into());
        }
        _ => {
            win.set_inspector_val(cpu_str.into());
            let (avg, peak) = series_avg_peak(&st.history.cpu)
                .map(|(a, p)| (format!("{:.0}%", a.round()), format!("{:.0}%", p.round())))
                .unwrap_or_else(|| ("--".into(), "--".into()));
            win.set_inspector_avg(avg.into());
            win.set_inspector_peak(peak.into());
            win.set_inspector_line(cl.into());
            win.set_inspector_area(ca.into());
            win.set_inspector_dot_x(cx);
            win.set_inspector_dot_y(cy);
            win.set_inspector_y_max("100%".into());
            win.set_inspector_y_mid("50%".into());
            win.set_inspector_y_min("0%".into());
        }
    }
}

fn refresh_health_view(win: &MainWindow, st: &UiState) {
    win.set_active_device(device_to_index(st.active_device));
    let scan = sensor_source(st);

    // Subsystems
    let overall = j_f64(scan, &["health", "overallScore"]).unwrap_or(0.0).round() as i32;
    let subs_src = [
        ("Overall", overall),
        ("CPU", j_f64(scan, &["health", "subsystems", "cpu"]).unwrap_or(0.0).round() as i32),
        ("GPU", j_f64(scan, &["health", "subsystems", "gpu"]).unwrap_or(0.0).round() as i32),
        ("Memory", j_f64(scan, &["health", "subsystems", "memory"]).unwrap_or(0.0).round() as i32),
        ("Storage", j_f64(scan, &["health", "subsystems", "storage"]).unwrap_or(0.0).round() as i32),
        ("Privacy", j_f64(scan, &["health", "subsystems", "privacy"]).unwrap_or(0.0).round() as i32),
    ];
    let subs: Vec<SubsystemData> = subs_src
        .into_iter()
        .map(|(label, score)| SubsystemData {
            label: label.into(),
            score,
            tone: tone_to_int(score_tone(score as f64)),
        })
        .collect();
    win.set_subsystems(ModelRc::new(VecModel::from(subs)));

    let hw = get_hardware_context(scan);
    let gm = resolve_gpu_metrics(scan);
    let cpu_load = j_f64(scan, &["health", "cpu", "loadPct"]);
    let ram_pct = j_f64(scan, &["health", "memory", "usedPct"]);
    let d_read = j_f64(scan, &["health", "storage", "readMBps"]).unwrap_or(0.0);
    let d_write = j_f64(scan, &["health", "storage", "writeMBps"]).unwrap_or(0.0);
    let n_rx = j_f64(scan, &["health", "network", "rxKBps"]).unwrap_or(0.0);
    let n_tx = j_f64(scan, &["health", "network", "txKBps"]).unwrap_or(0.0);
    let has_bat = j_bool(scan, &["health", "battery", "present"])
        || j_f64(scan, &["health", "battery", "chargePct"]).is_some();
    let bat_pct = j_f64(scan, &["health", "battery", "chargePct"]).unwrap_or(0.0);

    win.set_tab_cpu_val(cpu_load.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into()).into());
    win.set_tab_ram_val(ram_pct.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into()).into());
    win.set_tab_disk_val(format_rate_mbps(d_read + d_write).into());
    win.set_tab_net_val(format_rate_kbps(n_rx + n_tx).into());
    win.set_tab_gpu_val(gm.load_pct.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into()).into());
    win.set_tab_bat_val(if has_bat { format!("{:.0}%", bat_pct.round()) } else { "AC".into() }.into());
    win.set_has_battery(has_bat);
    win.set_bat_pct(bat_pct as f32);

    // Clear defaults
    win.set_chart_legend_b(String::new().into());
    win.set_chart_line_b(String::new().into());
    win.set_chart_area_b(String::new().into());
    win.set_chart_dot_x(-1.0);
    win.set_chart_avg_text(String::new().into());
    win.set_chart_peak_text(String::new().into());
    win.set_chart_empty("Waiting for telemetry samples...".into());
    win.set_detail_note(String::new().into());
    win.set_vram_used_ratio(-1.0);

    match st.active_device {
        HealthDeviceId::Cpu => {
            let (la, aa, dx, dy) = series_paths(&st.history.cpu, 600.0, 180.0, 6.0, 100.0);
            win.set_chart_dot_x(dx);
            win.set_chart_dot_y(dy);
            if let Some((avg, peak)) = series_avg_peak(&st.history.cpu) {
                win.set_chart_avg_text(format!("{:.0}%", avg.round()).into());
                win.set_chart_peak_text(format!("{:.0}%", peak.round()).into());
            }
            let mhz = j_f64(scan, &["health", "cpu", "clockMHz"]).unwrap_or(0.0);
            let procs = j_u64(scan, &["health", "cpu", "processCount"]);
            let threads = j_u64(scan, &["health", "cpu", "threadCount"]);
            let up_m = j_u64(scan, &["health", "os", "uptimeMinutes"]);
            win.set_chart_title("CPU utilization".into());
            win.set_chart_subtitle(hw.cpu_short.into());
            win.set_chart_primary_val(cpu_load.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into()).into());
            win.set_chart_legend_a("Total load".into());
            win.set_chart_line_a(la.into());
            win.set_chart_area_a(aa.into());
            win.set_chart_y_max("100%".into());
            win.set_chart_y_mid("50%".into());
            win.set_chart_y_min("0%".into());
            win.set_detail_1_label("Clock speed".into());
            win.set_detail_1_val(format_clock_ghz(mhz).into());
            win.set_detail_2_label("Processes".into());
            win.set_detail_2_val(if procs > 0 { procs.to_string() } else { "--".into() }.into());
            win.set_detail_3_label("Threads".into());
            win.set_detail_3_val(if threads > 0 { threads.to_string() } else { "--".into() }.into());
            win.set_detail_4_label("Uptime".into());
            win.set_detail_4_val(if up_m > 0 { format_uptime(up_m) } else { "--".into() }.into());

            let cores: Vec<CoreMetricData> = j_arr(scan, &["health", "cpu", "perCorePct"])
                .iter()
                .take(24)
                .enumerate()
                .filter_map(|(i, v)| {
                    v.as_f64().map(|pct| CoreMetricData {
                        label: format!("{i}").into(),
                        pct: pct.clamp(0.0, 100.0) as f32,
                    })
                })
                .collect();
            win.set_cpu_cores(ModelRc::new(VecModel::from(cores)));
        }
        HealthDeviceId::Memory => {
            let (la, aa, dx, dy) = series_paths(&st.history.ram, 600.0, 180.0, 6.0, 100.0);
            win.set_chart_dot_x(dx);
            win.set_chart_dot_y(dy);
            if let Some((avg, peak)) = series_avg_peak(&st.history.ram) {
                win.set_chart_avg_text(format!("{:.0}%", avg.round()).into());
                win.set_chart_peak_text(format!("{:.0}%", peak.round()).into());
            }
            let used = j_f64(scan, &["health", "memory", "usedMB"]).unwrap_or(0.0);
            let total = j_f64(scan, &["health", "memory", "totalMB"]).unwrap_or(hw.ram_total_mb);
            let free = j_f64(scan, &["health", "memory", "freeMB"]).unwrap_or((total - used).max(0.0));
            let npool = j_f64(scan, &["health", "memory", "nonPagedPoolMB"]).unwrap_or(0.0);
            win.set_mem_used_ratio(if total > 0.0 { (used / total) as f32 } else { 0.0 });
            win.set_chart_title("Memory usage".into());
            win.set_chart_subtitle(hw.ram_label.into());
            win.set_chart_primary_val(ram_pct.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into()).into());
            win.set_chart_legend_a("In use".into());
            win.set_chart_line_a(la.into());
            win.set_chart_area_a(aa.into());
            win.set_chart_y_max("100%".into());
            win.set_chart_y_mid("50%".into());
            win.set_chart_y_min("0%".into());
            win.set_detail_1_label("In use".into());
            win.set_detail_1_val(format_mb(used).into());
            win.set_detail_2_label("Available".into());
            win.set_detail_2_val(format_mb(free).into());
            win.set_detail_3_label("Total".into());
            win.set_detail_3_val(format_mb(total).into());
            win.set_detail_4_label("Non-paged pool".into());
            win.set_detail_4_val(if npool > 0.0 { format_mb(npool) } else { "--".into() }.into());
            win.set_cpu_cores(ModelRc::default());
        }
        HealthDeviceId::Disk => {
            let max_io = nice_scale_max(&st.history.disk_read, Some(&st.history.disk_write), 10.0);
            let (la, aa, dx, dy) = series_paths(&st.history.disk_read, 600.0, 180.0, 6.0, max_io);
            let (lb, ab, _, _) = series_paths(&st.history.disk_write, 600.0, 180.0, 6.0, max_io);
            win.set_chart_dot_x(dx);
            win.set_chart_dot_y(dy);
            if let Some((avg, peak)) = series_avg_peak(&st.history.disk_read) {
                win.set_chart_avg_text(format_rate_mbps(avg).into());
                win.set_chart_peak_text(format_rate_mbps(peak).into());
            }
            let active_pct = j_f64(scan, &["health", "storage", "activePct"]).unwrap_or(0.0);
            let health_status = first_non_empty(&[
                j_str(scan, &["health", "storage", "healthStatus"]),
                "Healthy",
            ]);
            win.set_chart_title("Disk throughput".into());
            win.set_chart_subtitle(hw.disk_short.into());
            win.set_chart_primary_val(format_rate_mbps(d_read + d_write).into());
            win.set_chart_legend_a("Read".into());
            win.set_chart_legend_b("Write".into());
            win.set_chart_line_a(la.into());
            win.set_chart_area_a(aa.into());
            win.set_chart_line_b(lb.into());
            win.set_chart_area_b(ab.into());
            win.set_chart_y_max(format_rate_mbps(max_io).into());
            win.set_chart_y_mid(format_rate_mbps(max_io * 0.5).into());
            win.set_chart_y_min("0".into());
            win.set_detail_1_label("Read speed".into());
            win.set_detail_1_val(format_rate_mbps(d_read).into());
            win.set_detail_2_label("Write speed".into());
            win.set_detail_2_val(format_rate_mbps(d_write).into());
            win.set_detail_3_label("Active time".into());
            win.set_detail_3_val(format!("{:.0}%", active_pct.round()).into());
            win.set_detail_4_label("SMART health".into());
            win.set_detail_4_val(health_status.into());
            win.set_cpu_cores(ModelRc::default());
        }
        HealthDeviceId::Network => {
            let max_net = nice_scale_max(&st.history.net_rx, Some(&st.history.net_tx), 100.0);
            let (la, aa, dx, dy) = series_paths(&st.history.net_rx, 600.0, 180.0, 6.0, max_net);
            let (lb, ab, _, _) = series_paths(&st.history.net_tx, 600.0, 180.0, 6.0, max_net);
            win.set_chart_dot_x(dx);
            win.set_chart_dot_y(dy);
            if let Some((avg, peak)) = series_avg_peak(&st.history.net_rx) {
                win.set_chart_avg_text(format_rate_kbps(avg).into());
                win.set_chart_peak_text(format_rate_kbps(peak).into());
            }
            let conn = first_non_empty(&[j_str(scan, &["hardware", "network", "connectionType"]), "Unknown"]);
            let link = first_non_empty(&[j_str(scan, &["health", "network", "linkSpeed"]), "--"]);
            win.set_chart_title("Network activity".into());
            win.set_chart_subtitle(hw.net_adapter.into());
            win.set_chart_primary_val(format_rate_kbps(n_rx + n_tx).into());
            win.set_chart_legend_a("Download".into());
            win.set_chart_legend_b("Upload".into());
            win.set_chart_line_a(la.into());
            win.set_chart_area_a(aa.into());
            win.set_chart_line_b(lb.into());
            win.set_chart_area_b(ab.into());
            win.set_chart_y_max(format_rate_kbps(max_net).into());
            win.set_chart_y_mid(format_rate_kbps(max_net * 0.5).into());
            win.set_chart_y_min("0".into());
            win.set_detail_1_label("Download".into());
            win.set_detail_1_val(format_rate_kbps(n_rx).into());
            win.set_detail_2_label("Upload".into());
            win.set_detail_2_val(format_rate_kbps(n_tx).into());
            win.set_detail_3_label("Connection".into());
            win.set_detail_3_val(conn.into());
            win.set_detail_4_label("Link speed".into());
            win.set_detail_4_val(link.into());
            win.set_cpu_cores(ModelRc::default());
        }
        HealthDeviceId::Gpu => {
            let (la, aa, dx, dy) = series_paths(&st.history.gpu_load, 600.0, 180.0, 6.0, 100.0);
            win.set_chart_dot_x(dx);
            win.set_chart_dot_y(dy);
            if let Some((avg, peak)) = series_avg_peak(&st.history.gpu_load) {
                win.set_chart_avg_text(format!("{:.0}%", avg.round()).into());
                win.set_chart_peak_text(format!("{:.0}%", peak.round()).into());
            }
            let g = scan.pointer("/health/gpu").unwrap_or(&Value::Null);
            let pwr = j_f64(g, &["powerDrawW"]);
            let clk = j_f64(g, &["clockCoreMHz"]);
            if let (Some(u), Some(t)) = (gm.vram_used_mb, gm.vram_total_mb) {
                if t > 0.0 {
                    win.set_vram_used_ratio((u / t) as f32);
                }
            }
            win.set_chart_title("GPU utilization".into());
            win.set_chart_subtitle(hw.gpu_short.into());
            win.set_chart_primary_val(gm.load_pct.map(|v| format!("{:.0}%", v.round())).unwrap_or_else(|| "--".into()).into());
            win.set_chart_legend_a("Core load".into());
            win.set_chart_line_a(la.into());
            win.set_chart_area_a(aa.into());
            win.set_chart_y_max("100%".into());
            win.set_chart_y_mid("50%".into());
            win.set_chart_y_min("0%".into());
            win.set_detail_1_label("Temperature".into());
            win.set_detail_1_val(gm.temp_c.map(|t| format!("{:.0} C", t.round())).unwrap_or_else(|| "N/A".into()).into());
            win.set_detail_2_label("VRAM".into());
            win.set_detail_2_val(
                match (gm.vram_used_mb, gm.vram_total_mb) {
                    (Some(u), Some(t)) => format!("{} / {}", format_mb(u), format_mb(t)),
                    (None, Some(t)) => format_mb(t),
                    _ => "N/A".to_string(),
                }
                .into(),
            );
            win.set_detail_3_label("Power draw".into());
            win.set_detail_3_val(pwr.map(|w| format!("{w:.1} W")).unwrap_or_else(|| "N/A".into()).into());
            win.set_detail_4_label("Core clock".into());
            win.set_detail_4_val(clk.map(|c| format!("{:.0} MHz", c.round())).unwrap_or_else(|| "N/A".into()).into());
            if !gm.has_live_smi {
                win.set_detail_note(if gm.is_pdh {
                    "Showing Windows PDH GPU counters (nvidia-smi not detected). Temperature, power, and clock metrics require NVIDIA SMI."
                } else {
                    "Detailed GPU sensors unavailable on this adapter."
                }.into());
            }
            win.set_cpu_cores(ModelRc::default());
        }
        HealthDeviceId::Battery => {
            let (la, aa, dx, dy) = series_paths(&st.history.bat, 600.0, 180.0, 6.0, 100.0);
            win.set_chart_dot_x(dx);
            win.set_chart_dot_y(dy);
            let status = first_non_empty(&[j_str(scan, &["health", "battery", "status"]), if has_bat { "Unknown" } else { "Desktop / AC" }]);
            let wear = j_f64(scan, &["health", "battery", "wearPct"]);
            win.set_chart_title("Battery level".into());
            win.set_chart_subtitle(if has_bat { "Power & battery health" } else { "No battery detected on this system" }.into());
            win.set_chart_primary_val(if has_bat { format!("{:.0}%", bat_pct.round()) } else { "AC".into() }.into());
            win.set_chart_legend_a("Charge %".into());
            win.set_chart_line_a(la.into());
            win.set_chart_area_a(aa.into());
            win.set_chart_y_max("100%".into());
            win.set_chart_y_mid("50%".into());
            win.set_chart_y_min("0%".into());
            win.set_chart_empty(if has_bat { "Waiting for battery readings..." } else { "No battery detected (desktop PC)." }.into());
            win.set_detail_1_label("Status".into());
            win.set_detail_1_val(status.into());
            win.set_detail_2_label("Charge".into());
            win.set_detail_2_val(if has_bat { format!("{:.0}%", bat_pct.round()) } else { "N/A".into() }.into());
            win.set_detail_3_label("Wear".into());
            win.set_detail_3_val(wear.map(|w| format!("{:.0}%", w.round())).unwrap_or_else(|| "N/A".into()).into());
            win.set_detail_4_label("Power plan".into());
            win.set_detail_4_val(first_non_empty(&[j_str(scan, &["health", "os", "powerPlan"]), "--"]).into());
            win.set_cpu_cores(ModelRc::default());
        }
    }

    // Drives
    let drives: Vec<DriveItemData> = j_arr(scan, &["health", "storage", "drives"])
        .iter()
        .map(|d| {
            let total_gb = j_f64(d, &["totalGB"]).unwrap_or(0.0);
            let free_gb = j_f64(d, &["freeGB"]).unwrap_or(0.0);
            let used_pct = j_f64(d, &["usedPct"]).unwrap_or_else(|| {
                if total_gb > 0.0 {
                    ((total_gb - free_gb) / total_gb) * 100.0
                } else {
                    0.0
                }
            });
            let health = first_non_empty(&[j_str(d, &["healthStatus"]), "Healthy"]);
            DriveItemData {
                letter: first_non_empty(&[j_str(d, &["letter"]), j_str(d, &["deviceId"]), "C:"]).into(),
                model: first_non_empty(&[j_str(d, &["model"]), "Drive"]).into(),
                bus_type: first_non_empty(&[j_str(d, &["busType"]), j_str(d, &["mediaType"]), "Disk"]).into(),
                used_pct: used_pct as f32,
                free_label: format!("{free_gb:.1} GB").into(),
                total_label: format!("{total_gb:.0} GB").into(),
                health_label: health.into(),
                healthy: health == "Healthy",
            }
        })
        .collect();
    win.set_drives(ModelRc::new(VecModel::from(drives)));

    // Top processes
    let proc_src = {
        let a = j_arr(scan, &["health", "topProcesses"]);
        if !a.is_empty() {
            a
        } else {
            j_arr(scan, &["system", "topRamProcs"])
        }
    };
    let max_mb = proc_src
        .iter()
        .filter_map(|p| j_f64(p, &["ramMB"]).or_else(|| j_f64(p, &["memMB"])))
        .fold(1.0f64, f64::max);
    let processes: Vec<ProcessItemData> = proc_src
        .iter()
        .take(10)
        .map(|p| {
            let mb = j_f64(p, &["ramMB"]).or_else(|| j_f64(p, &["memMB"])).unwrap_or(0.0);
            ProcessItemData {
                name: first_non_empty(&[j_str(p, &["name"]), "process"]).into(),
                pid: j_u64(p, &["pid"]).to_string().into(),
                cpu_label: j_f64(p, &["cpuPct"]).map(|v| format!("{v:.1}%")).unwrap_or_default().into(),
                ram_label: format_mb(mb).into(),
                ram_pct: (mb / max_mb).clamp(0.02, 1.0) as f32,
            }
        })
        .collect();
    win.set_processes(ModelRc::new(VecModel::from(processes)));
}

fn refresh_module_view(win: &MainWindow, st: &UiState) {
    let Some(group) = group_for_tab(st.active_tab) else {
        return;
    };
    let slot = group_slot(group);
    let query = st.search_queries[slot].trim().to_ascii_lowercase();
    win.set_module_search(st.search_queries[slot].as_str().into());
    win.set_installed_only(st.installed_only);
    win.set_pending_only(st.pending_only);
    win.set_active_preset(detect_preset_tier(st.scan.as_ref(), &st.sel, &st.intent, group).into());

    let Some(scan) = st.scan.as_ref() else {
        win.set_module_summary(String::new().into());
        win.set_module_row_pairs(ModelRc::default());
        return;
    };

    let mut raw_items: Vec<&Value> = items_for_group(scan, group).iter().collect();
    if group == GroupKey::Space {
        raw_items.sort_by(|a, b| j_u64(b, &["size"]).cmp(&j_u64(a, &["size"])));
    }

    let sel_set = st.sel.set_ref(group);
    let max_group_size = raw_items
        .iter()
        .map(|it| j_u64(it, &["size"]))
        .max()
        .unwrap_or(0);
    let mut rows = Vec::new();
    let mut total_group_bytes = 0u64;
    let mut selected_group_bytes = 0u64;

    for item in raw_items {
        let id = j_str(item, &["id"]);
        let installed = j_bool(item, &["installed"]);
        let applied = j_bool(item, &["applied"]);
        let size = j_u64(item, &["size"]);

        if group == GroupKey::Bloat && st.installed_only && !installed {
            continue;
        }
        if matches!(group, GroupKey::Performance | GroupKey::Tweaks) && st.pending_only && applied {
            continue;
        }

        let meta = get_beginner_meta(item, group, scan);
        if !query.is_empty() {
            let hay = format!(
                "{} {} {} {} {}",
                meta.title.to_ascii_lowercase(),
                meta.subtitle.to_ascii_lowercase(),
                meta.why.to_ascii_lowercase(),
                meta.keywords.join(" "),
                id.to_ascii_lowercase()
            );
            if !query.split_whitespace().all(|tok| hay.contains(tok)) {
                continue;
            }
        }

        if matches!(group, GroupKey::Bloat | GroupKey::Edge | GroupKey::Space) {
            total_group_bytes += size;
            if sel_set.contains(id) {
                selected_group_bytes += size;
            }
        }

        let is_checkbox = matches!(group, GroupKey::Bloat | GroupKey::Edge | GroupKey::Space);
        let disabled = match group {
            GroupKey::Performance | GroupKey::Tweaks => applied,
            GroupKey::Bloat | GroupKey::Edge => !installed,
            GroupKey::Space => size == 0,
        };
        let size_ratio = if is_checkbox && size > 0 && max_group_size > 0 {
            (size as f64 / max_group_size as f64) as f32
        } else {
            0.0
        };

        rows.push(ActionItemData {
            id: id.into(),
            title: meta.title.into(),
            subtitle: meta.subtitle.into(),
            why: meta.why.into(),
            status_label: meta.status_label.into(),
            status_kind: status_kind_to_int(meta.status_kind),
            size_label: if size > 0 { format_bytes(size).into() } else { String::new().into() },
            size_ratio,
            is_selected: sel_set.contains(id),
            is_applied: applied && !is_checkbox,
            is_checkbox,
            expanded: st.expanded_ids.contains(id),
            disabled,
        });
    }

    if group == GroupKey::Space && total_group_bytes > 0 {
        let ratio = (selected_group_bytes as f64 / total_group_bytes as f64) as f32;
        win.set_storage_selected_ratio(ratio);
        win.set_storage_bar_label(
            format!(
                "{} / {} staged ({:.0}%)",
                format_bytes(selected_group_bytes),
                format_bytes(total_group_bytes),
                ratio * 100.0
            )
            .into(),
        );
    } else {
        win.set_storage_selected_ratio(0.0);
        win.set_storage_bar_label(String::new().into());
    }

    let summary = if matches!(group, GroupKey::Space | GroupKey::Edge | GroupKey::Bloat) {
        format!("{} shown • {}", rows.len(), format_bytes(total_group_bytes))
    } else {
        format!("{} shown • {} selected", rows.len(), sel_set.len())
    };
    win.set_module_summary(summary.into());

    let empty_item = || ActionItemData {
        id: String::new().into(),
        title: String::new().into(),
        subtitle: String::new().into(),
        why: String::new().into(),
        status_label: String::new().into(),
        status_kind: 0,
        size_label: String::new().into(),
        size_ratio: 0.0,
        is_selected: false,
        is_applied: false,
        is_checkbox: false,
        expanded: false,
        disabled: true,
    };
    let mut pairs = Vec::with_capacity(rows.len().div_ceil(2));
    let mut iter = rows.into_iter();
    while let Some(left) = iter.next() {
        let right_opt = iter.next();
        pairs.push(ActionRowPair {
            has_left: true,
            left,
            has_right: right_opt.is_some(),
            right: right_opt.unwrap_or_else(empty_item),
        });
    }
    win.set_module_row_pairs(ModelRc::new(VecModel::from(pairs)));
}

fn refresh_review_items(win: &MainWindow, st: &UiState) {
    let mut rows = Vec::new();
    let scan = st.scan.as_ref();
    for (group, set) in [
        (GroupKey::Performance, &st.sel.performance),
        (GroupKey::Tweaks, &st.sel.tweaks),
        (GroupKey::Bloat, &st.sel.bloat),
        (GroupKey::Edge, &st.sel.edge),
        (GroupKey::Space, &st.sel.space),
    ] {
        for id in set {
            let title = find_catalog_entry(id)
                .map(|e| e.title.to_string())
                .unwrap_or_else(|| id.clone());
            let size_bytes = scan
                .and_then(|s| items_for_group(s, group).iter().find(|v| j_str(v, &["id"]) == id))
                .map(|v| j_u64(v, &["size"]))
                .unwrap_or(0);
            rows.push(ReviewItemData {
                group_label: group.label().into(),
                title: title.into(),
                size_label: if size_bytes > 0 { format_bytes(size_bytes).into() } else { String::new().into() },
            });
        }
    }
    win.set_review_items(ModelRc::new(VecModel::from(rows)));
}

fn refresh_quick_find(win: &MainWindow, st: &mut UiState) {
    st.qf_matches = build_quick_find_matches(st.scan.as_ref(), &st.qf_query);
    let rows: Vec<QuickFindData> = st
        .qf_matches
        .iter()
        .map(|m| match m {
            QuickFindMatch::Page { tab_id, title, subtitle } => QuickFindData {
                is_page: true,
                page_index: tab_to_index(*tab_id),
                group_key: -1,
                id: String::new().into(),
                title: (*title).into(),
                subtitle: (*subtitle).into(),
                meta_label: "Page".into(),
                is_warn: false,
                is_selected: false,
                is_applied: false,
            },
            QuickFindMatch::Item {
                group_key,
                tab_id: _,
                id,
                title,
                subtitle,
                meta_label,
                is_warn,
                is_applied,
                is_checkbox: _,
            } => QuickFindData {
                is_page: false,
                page_index: tab_to_index(group_key.tab_id()),
                group_key: group_slot(*group_key) as i32,
                id: id.as_str().into(),
                title: title.as_str().into(),
                subtitle: subtitle.as_str().into(),
                meta_label: meta_label.as_str().into(),
                is_warn: *is_warn,
                is_selected: st.sel.set_ref(*group_key).contains(id),
                is_applied: *is_applied,
            },
        })
        .collect();
    win.set_qf_results(ModelRc::new(VecModel::from(rows)));
}

#[cfg(windows)]
fn copy_text_to_clipboard(text: &str) -> bool {
    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;
    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd: windows_sys::Win32::Foundation::HWND) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(u_format: u32, h_mem: *mut core::ffi::c_void) -> *mut core::ffi::c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> *mut core::ffi::c_void;
        fn GlobalLock(h_mem: *mut core::ffi::c_void) -> *mut core::ffi::c_void;
        fn GlobalUnlock(h_mem: *mut core::ffi::c_void) -> i32;
    }
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let byte_len = wide.len() * 2;
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return false;
        }
        let _ = EmptyClipboard();
        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if hmem.is_null() {
            let _ = CloseClipboard();
            return false;
        }
        let ptr = GlobalLock(hmem).cast::<u16>();
        if ptr.is_null() {
            let _ = CloseClipboard();
            return false;
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        let _ = GlobalUnlock(hmem);
        let ok = !SetClipboardData(CF_UNICODETEXT, hmem).is_null();
        let _ = CloseClipboard();
        ok
    }
}

#[cfg(not(windows))]
fn copy_text_to_clipboard(_text: &str) -> bool {
    false
}

fn format_elapsed_mmss(ms: u128) -> String {
    let secs = ms / 1000;
    format!("{:02}:{:02}", secs / 60, secs % 60)
}

fn refresh_log_events(win: &MainWindow, st: &UiState) {
    let mut ok_count = 0i32;
    let mut warn_count = 0i32;
    let mut err_count = 0i32;
    let mut latest_step = String::new();
    let rows: Vec<LogEventData> = st
        .log_events
        .iter()
        .map(|e| {
            let level = match e.event_type.as_str() {
                "ok" | "success" => {
                    ok_count += 1;
                    1
                }
                "warn" | "warning" => {
                    warn_count += 1;
                    2
                }
                "error" | "err" | "fail" => {
                    err_count += 1;
                    3
                }
                "done" => 4,
                "step" => 5,
                _ => 0,
            };
            if level == 5 || (st.job_running && !e.msg.trim().is_empty()) {
                latest_step = e.msg.clone();
            }
            LogEventData {
                ts: e.ts.as_str().into(),
                event_type: e.event_type.as_str().into(),
                msg: e.msg.as_str().into(),
                level,
            }
        })
        .collect();
    if !st.job_running && !st.log_events.is_empty() {
        latest_step = if err_count > 0 {
            format!("Finished with {err_count} error(s) and {warn_count} warning(s).")
        } else if warn_count > 0 {
            format!("Completed with {warn_count} warning(s).")
        } else {
            format!("All tasks completed cleanly ({ok_count} succeeded).")
        };
    }
    let elapsed_ms = if st.job_running {
        st.job_started_ms
            .map(|t0| now_millis().saturating_sub(t0))
            .unwrap_or(st.job_elapsed_ms)
    } else {
        st.job_elapsed_ms
    };
    win.set_job_ok_count(ok_count);
    win.set_job_warn_count(warn_count);
    win.set_job_err_count(err_count);
    win.set_job_current_step(latest_step.into());
    win.set_job_elapsed_text(format_elapsed_mmss(elapsed_ms).into());
    win.set_log_events(ModelRc::new(VecModel::from(rows)));
}

fn refresh_all(win: &MainWindow, st: &UiState) {
    refresh_shell_and_home(win, st);
    if st.active_tab == TabId::Health {
        refresh_health_view(win, st);
    }
    if group_for_tab(st.active_tab).is_some() {
        refresh_module_view(win, st);
    }
}

fn start_scan(
    win_weak: slint::Weak<MainWindow>,
    state: Rc<RefCell<UiState>>,
    msg_tx: mpsc::Sender<UiMsg>,
    force: bool,
) {
    let backend = {
        let mut st = state.borrow_mut();
        st.scanning = true;
        st.scan_started_ms = Some(now_millis());
        st.scan_error.clear();
        if let Some(win) = win_weak.upgrade() {
            refresh_shell_and_home(&win, &st);
        }
        Arc::clone(&st.backend)
    };

    std::thread::spawn(move || {
        let res = backend.run_scan(force);
        let _ = msg_tx.send(UiMsg::ScanDone(res));
        let _ = slint::invoke_from_event_loop(|| {});
    });
}

fn main() -> Result<(), slint::PlatformError> {
    let win = MainWindow::new()?;
    let win_weak = win.as_weak();
    let backend = Backend::new();
    let state = Rc::new(RefCell::new(UiState::new(Arc::clone(&backend))));
    let (msg_tx, msg_rx) = mpsc::channel::<UiMsg>();
    let msg_rx = Rc::new(RefCell::new(msg_rx));

    // Initial render
    refresh_all(&win, &state.borrow());

    // Start 1 Hz telemetry stream
    let (tx, rx) = mpsc::channel::<Value>();
    let rx = Rc::new(RefCell::new(rx));
    let rx_cb = Rc::clone(&rx);
    let msg_rx_cb = Rc::clone(&msg_rx);
    let msg_tx_timer = msg_tx.clone();
    let state_tel = Rc::clone(&state);
    let weak_tel = win_weak.clone();
    let _ = backend.start_telemetry_stream(tx, move || {
        // Wake the UI event loop quickly when a frame arrives
        let _ = slint::invoke_from_event_loop(|| {});
    });

    // Lightweight timer drains telemetry frames, background messages & polls active job logs
    let poll_timer = Timer::default();
    poll_timer.start(TimerMode::Repeated, Duration::from_millis(200), move || {
        let mut got_frame = false;
        let mut got_msg = false;
        let mut st = state_tel.borrow_mut();

        while let Ok(msg) = msg_rx_cb.borrow().try_recv() {
            match msg {
                UiMsg::ScanDone(res) => {
                    st.scanning = false;
                    st.scan_started_ms = None;
                    match res {
                        Ok(mut val) => {
                            // Merge any live readings collected while scan.ps1 was running
                            let live_snapshot = st.live_scan.clone();
                            let prev_gpu = st
                                .scan
                                .as_ref()
                                .and_then(|p| {
                                    if j_bool(p, &["health", "gpu", "hasLiveSmi"]) {
                                        p.pointer("/health/gpu").cloned()
                                    } else {
                                        None
                                    }
                                });
                            if let Some(lh) = live_snapshot.get("health") {
                                if lh.as_object().is_some_and(|m| !m.is_empty()) {
                                    merge_telemetry_frame(&mut val, lh);
                                }
                            }
                            if let Some(pg) = prev_gpu {
                                if !j_bool(&val, &["health", "gpu", "hasLiveSmi"]) {
                                    if let Some(h) = val.get_mut("health").and_then(Value::as_object_mut) {
                                        h.insert("gpu".to_string(), pg);
                                    }
                                }
                            }
                            prune_completed_selections(&val, &mut st.sel);
                            st.scan = Some(val);
                            st.last_scan_label = format!("Scanned {}", local_time_hms());
                            let ts = now_millis() as f64;
                            record_telemetry_history(&mut st, ts);
                        }
                        Err(err) => {
                            st.scan_error = err;
                        }
                    }
                    got_msg = true;
                }
                UiMsg::FlushDone(res) => {
                    st.flushing_ram = false;
                    match res {
                        Ok(val) => {
                            let freed = j_f64(&val, &["freedMB"]).unwrap_or(0.0);
                            st.flush_note = if freed > 0.0 {
                                format!("Freed {} of standby memory", format_mb(freed))
                            } else {
                                "Standby memory trimmed".to_string()
                            };
                        }
                        Err(err) => {
                            st.flush_note = format!("Flush failed: {err}");
                        }
                    }
                    got_msg = true;
                }
            }
        }

        while let Ok(frame) = rx_cb.borrow().try_recv() {
            if let Some(scan) = st.scan.as_mut() {
                merge_telemetry_frame(scan, &frame);
            } else {
                merge_telemetry_frame(&mut st.live_scan, &frame);
            }
            let ts = now_millis() as f64;
            record_telemetry_history(&mut st, ts);
            got_frame = true;
        }
        let scan_tick = st.scanning;

        let mut job_updated = false;
        let mut job_just_finished = false;
        if st.job_running {
            if let Some(job_id) = st.active_job_id.clone() {
                if let Ok(snap) = st.backend.get_job_status(&job_id) {
                    if snap.events.len() != st.log_events.len() || snap.finished {
                        let mut max_prog = st.job_progress;
                        let mut freed = 0u64;
                        for e in &snap.events {
                            if let Some(p) = e.progress {
                                max_prog = max_prog.max((p as f32 / 100.0).clamp(0.0, 1.0));
                            }
                            if let Some(fb) = e.freed_bytes {
                                freed = freed.max(fb);
                            }
                        }
                        st.job_progress = if snap.finished { 1.0 } else { max_prog };
                        if freed > 0 {
                            st.job_freed_bytes = freed;
                        }
                        st.log_events = snap.events;
                        job_updated = true;
                        if snap.finished {
                            if let Some(t0) = st.job_started_ms.take() {
                                st.job_elapsed_ms = now_millis().saturating_sub(t0);
                            }
                            st.job_running = false;
                            job_just_finished = true;
                        }
                    }
                }
            }
        }
        let job_tick = st.job_running;

        if let Some(win) = weak_tel.upgrade() {
            if got_msg {
                refresh_all(&win, &st);
            } else if got_frame {
                refresh_shell_and_home(&win, &st);
                if st.active_tab == TabId::Health {
                    refresh_health_view(&win, &st);
                }
            } else if scan_tick {
                let elapsed_txt = st
                    .scan_started_ms
                    .map(|t0| format!("{}s", ((now_millis().saturating_sub(t0)) / 1000).max(1)))
                    .unwrap_or_default();
                win.set_scan_elapsed_text(elapsed_txt.into());
            }
            if job_updated {
                refresh_shell_and_home(&win, &st);
                refresh_log_events(&win, &st);
            } else if job_tick {
                if let Some(t0) = st.job_started_ms {
                    win.set_job_elapsed_text(format_elapsed_mmss(now_millis().saturating_sub(t0)).into());
                }
            }
        }

        drop(st);
        if job_just_finished {
            start_scan(weak_tel.clone(), Rc::clone(&state_tel), msg_tx_timer.clone(), true);
        }
    });

    // Wire UI callbacks
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_tab_changed(move |idx| {
            let mut st = state.borrow_mut();
            st.active_tab = index_to_tab(idx);
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        let tx_scan = msg_tx.clone();
        win.on_rescan_clicked(move || {
            start_scan(weak.clone(), Rc::clone(&state), tx_scan.clone(), true);
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_theme_toggled(move |is_light| {
            save_theme_is_light(is_light);
            let mut st = state.borrow_mut();
            st.is_light = is_light;
            if let Some(win) = weak.upgrade() {
                sync_atlas_theme(&win, is_light);
            }
            apply_dwm_theme(is_light);
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_inspector_metric_changed(move |m| {
            let mut st = state.borrow_mut();
            st.inspector_metric = m.clamp(0, 3);
            if let Some(win) = weak.upgrade() {
                refresh_shell_and_home(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        let tx_flush = msg_tx.clone();
        win.on_flush_ram_clicked(move || {
            let backend = {
                let mut st = state.borrow_mut();
                if st.flushing_ram {
                    return;
                }
                st.flushing_ram = true;
                st.flush_note.clear();
                if let Some(win) = weak.upgrade() {
                    refresh_shell_and_home(&win, &st);
                }
                Arc::clone(&st.backend)
            };
            let tx_done = tx_flush.clone();
            std::thread::spawn(move || {
                let res = backend.flush_ram();
                let _ = tx_done.send(UiMsg::FlushDone(res));
                let _ = slint::invoke_from_event_loop(|| {});
            });
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_goal_clicked(move |idx| {
            let mut st = state.borrow_mut();
            let Some(goal) = index_to_goal(idx) else { return };
            let Some(scan) = st.scan.as_ref() else { return };
            let (next_sel, next_intent) = compute_goal_selections(scan, goal);
            st.sel = next_sel;
            st.intent = next_intent;
            st.active_goal = Some(goal);
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_device_selected(move |idx| {
            let mut st = state.borrow_mut();
            st.active_device = index_to_device(idx);
            if let Some(win) = weak.upgrade() {
                refresh_health_view(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_preset_clicked(move |tier| {
            let mut st = state.borrow_mut();
            let Some(group) = group_for_tab(st.active_tab) else { return };
            let Some(scan) = st.scan.as_ref() else { return };
            let ids = get_eligible_preset_ids(scan, group, tier.as_str());
            let set = st.sel.set_mut(group);
            set.clear();
            for id in ids {
                set.insert(id);
            }
            let tier_static = match tier.as_str() {
                "safe" => Some("safe"),
                "basic" => Some("basic"),
                "recommended" => Some("recommended"),
                "gaming" => Some("gaming"),
                "advanced" => Some("advanced"),
                "off" => Some("off"),
                _ => None,
            };
            st.intent.set(group, tier_static);
            st.active_goal = None;
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_module_search_edited(move |q| {
            let mut st = state.borrow_mut();
            if let Some(group) = group_for_tab(st.active_tab) {
                st.search_queries[group_slot(group)] = q.to_string();
                if let Some(win) = weak.upgrade() {
                    refresh_module_view(&win, &st);
                }
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_installed_only_toggled(move |v| {
            let mut st = state.borrow_mut();
            st.installed_only = v;
            if let Some(win) = weak.upgrade() {
                refresh_module_view(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_pending_only_toggled(move |v| {
            let mut st = state.borrow_mut();
            st.pending_only = v;
            if let Some(win) = weak.upgrade() {
                refresh_module_view(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_select_all_clicked(move || {
            let mut st = state.borrow_mut();
            let Some(group) = group_for_tab(st.active_tab) else { return };
            let Some(scan) = st.scan.as_ref() else { return };
            let ids: Vec<String> = items_for_group(scan, group)
                .iter()
                .filter(|v| {
                    if group == GroupKey::Space {
                        j_u64(v, &["size"]) > 0
                    } else {
                        j_bool(v, &["installed"])
                    }
                })
                .map(|v| j_str(v, &["id"]).to_string())
                .collect();
            let set = st.sel.set_mut(group);
            set.clear();
            for id in ids {
                set.insert(id);
            }
            st.active_goal = None;
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_select_recommended_clicked(move || {
            let mut st = state.borrow_mut();
            let Some(group) = group_for_tab(st.active_tab) else { return };
            let Some(scan) = st.scan.as_ref() else { return };
            let ids: Vec<String> = items_for_group(scan, group)
                .iter()
                .filter(|v| {
                    let id = j_str(v, &["id"]);
                    let rec = j_bool(v, &["recommended"]);
                    match group {
                        GroupKey::Edge => rec && j_bool(v, &["installed"]) && id != "edge-webview2",
                        GroupKey::Space => rec && j_u64(v, &["size"]) > 0,
                        _ => rec,
                    }
                })
                .map(|v| j_str(v, &["id"]).to_string())
                .collect();
            let set = st.sel.set_mut(group);
            set.clear();
            for id in ids {
                set.insert(id);
            }
            st.active_goal = None;
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_clear_group_clicked(move || {
            let mut st = state.borrow_mut();
            if let Some(group) = group_for_tab(st.active_tab) {
                st.sel.set_mut(group).clear();
                st.intent.set(group, Some("off"));
                st.active_goal = None;
                if let Some(win) = weak.upgrade() {
                    refresh_all(&win, &st);
                }
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_clear_all_clicked(move || {
            let mut st = state.borrow_mut();
            st.sel.clear();
            st.intent.clear();
            st.active_goal = None;
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_item_toggled(move |id| {
            let mut st = state.borrow_mut();
            let Some(group) = group_for_tab(st.active_tab) else { return };
            let id_s = id.to_string();
            let set = st.sel.set_mut(group);
            if !set.remove(&id_s) {
                set.insert(id_s);
            }
            st.intent.set(group, None);
            st.active_goal = None;
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_item_expand_toggled(move |id| {
            let mut st = state.borrow_mut();
            let id_s = id.to_string();
            if !st.expanded_ids.remove(&id_s) {
                st.expanded_ids.insert(id_s);
            }
            if let Some(win) = weak.upgrade() {
                refresh_module_view(&win, &st);
            }
        });
    }

    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_restore_point_toggled(move |v| {
            state.borrow_mut().opt_restore_point = v;
            if let Some(win) = weak.upgrade() {
                win.set_opt_restore_point(v);
            }
        });
    }
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_dry_run_toggled(move |v| {
            state.borrow_mut().opt_dry_run = v;
            if let Some(win) = weak.upgrade() {
                win.set_opt_dry_run(v);
            }
        });
    }
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_show_terminal_toggled(move |v| {
            state.borrow_mut().opt_show_terminal = v;
            if let Some(win) = weak.upgrade() {
                win.set_opt_show_terminal(v);
            }
        });
    }

    // Export preset
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_export_preset(move || {
            let Some(path) = rfd::FileDialog::new()
                .add_filter("WinPurge Preset", &["json"])
                .set_file_name("winpurge-preset.json")
                .save_file()
            else {
                return;
            };
            let mut st = state.borrow_mut();
            let payload = json!({
                "version": APP_VERSION,
                "performance": st.sel.performance.iter().collect::<Vec<_>>(),
                "tweaks": st.sel.tweaks.iter().collect::<Vec<_>>(),
                "bloat": st.sel.bloat.iter().collect::<Vec<_>>(),
                "edge": st.sel.edge.iter().collect::<Vec<_>>(),
                "space": st.sel.space.iter().collect::<Vec<_>>(),
            });
            match serde_json::to_string_pretty(&payload)
                .map_err(|e| e.to_string())
                .and_then(|s| fs::write(&path, s).map_err(|e| e.to_string()))
            {
                Ok(_) => {
                    st.settings_note = format!("Exported preset to {}", path.display());
                }
                Err(e) => {
                    st.settings_note = format!("Export failed: {e}");
                }
            }
            if let Some(win) = weak.upgrade() {
                win.set_settings_note(st.settings_note.as_str().into());
            }
        });
    }

    // Import preset
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_import_preset(move || {
            let Some(path) = rfd::FileDialog::new()
                .add_filter("WinPurge Preset", &["json"])
                .pick_file()
            else {
                return;
            };
            let mut st = state.borrow_mut();
            let meta = match fs::metadata(&path) {
                Ok(m) => m,
                Err(e) => {
                    st.settings_note = format!("Import failed: {e}");
                    if let Some(win) = weak.upgrade() {
                        win.set_settings_note(st.settings_note.as_str().into());
                    }
                    return;
                }
            };
            if meta.len() > MAX_PRESET_BYTES {
                st.settings_note = "Import rejected: preset file exceeds 1 MB limit.".to_string();
                if let Some(win) = weak.upgrade() {
                    win.set_settings_note(st.settings_note.as_str().into());
                }
                return;
            }
            let raw = match fs::read_to_string(&path) {
                Ok(r) => r,
                Err(e) => {
                    st.settings_note = format!("Import failed: {e}");
                    if let Some(win) = weak.upgrade() {
                        win.set_settings_note(st.settings_note.as_str().into());
                    }
                    return;
                }
            };
            let parsed: Value = match serde_json::from_str(&raw) {
                Ok(v) => v,
                Err(e) => {
                    st.settings_note = format!("Invalid JSON preset: {e}");
                    if let Some(win) = weak.upgrade() {
                        win.set_settings_note(st.settings_note.as_str().into());
                    }
                    return;
                }
            };
            let mut next = SelectionState::new();
            let mut skipped = 0usize;
            for (key, group) in [
                ("performance", GroupKey::Performance),
                ("tweaks", GroupKey::Tweaks),
                ("bloat", GroupKey::Bloat),
                ("edge", GroupKey::Edge),
                ("space", GroupKey::Space),
            ] {
                if let Some(arr) = parsed.get(key).and_then(Value::as_array) {
                    for v in arr {
                        let Some(id) = v.as_str() else { continue };
                        if !is_valid_task_id(id) {
                            skipped += 1;
                            continue;
                        }
                        let allowed = match st.scan.as_ref() {
                            Some(scan) => items_for_group(scan, group).iter().any(|it| j_str(it, &["id"]) == id),
                            None => find_catalog_entry(id).is_some(),
                        };
                        if allowed {
                            next.set_mut(group).insert(id.to_string());
                        } else {
                            skipped += 1;
                        }
                    }
                }
            }
            if let Some(scan) = st.scan.as_ref() {
                prune_completed_selections(scan, &mut next);
            }
            let count = next.total_count();
            st.sel = next;
            st.intent.clear();
            st.active_goal = None;
            st.settings_note = if skipped > 0 {
                format!("Loaded {count} items ({skipped} unavailable/invalid skipped).")
            } else {
                format!("Loaded {count} items from preset.")
            };
            if let Some(win) = weak.upgrade() {
                refresh_all(&win, &st);
            }
        });
    }

    // Elevate
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_elevate_clicked(move || {
            let res = state.borrow().backend.relaunch_admin();
            match res {
                Ok(_) => {
                    let _ = slint::quit_event_loop();
                }
                Err(err) => {
                    let mut st = state.borrow_mut();
                    st.settings_note = err;
                    if let Some(win) = weak.upgrade() {
                        win.set_settings_note(st.settings_note.as_str().into());
                    }
                }
            }
        });
    }

    // Quick Find
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_open_quick_find(move || {
            let mut st = state.borrow_mut();
            st.qf_query.clear();
            if let Some(win) = weak.upgrade() {
                win.set_qf_query(String::new().into());
                refresh_quick_find(&win, &mut st);
                win.set_show_quick_find(true);
            }
        });
    }
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_qf_query_edited(move |q| {
            let mut st = state.borrow_mut();
            st.qf_query = q.to_string();
            if let Some(win) = weak.upgrade() {
                refresh_quick_find(&win, &mut st);
            }
        });
    }
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_qf_result_clicked(move |idx| {
            let mut st = state.borrow_mut();
            let picked = st.qf_matches.get(idx as usize).map(|m| match m {
                QuickFindMatch::Page { tab_id, .. } => (*tab_id, None, None),
                QuickFindMatch::Item { group_key, tab_id, id, .. } => {
                    (*tab_id, Some(*group_key), Some(id.clone()))
                }
            });
            let Some((tab_id, group_opt, id_opt)) = picked else { return };
            st.active_tab = tab_id;
            if let Some(group_key) = group_opt {
                st.search_queries[group_slot(group_key)].clear();
            }
            if let Some(id) = id_opt {
                st.expanded_ids.insert(id);
            }
            if let Some(win) = weak.upgrade() {
                win.set_show_quick_find(false);
                refresh_all(&win, &st);
            }
        });
    }

    // Review
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_open_review(move || {
            let st = state.borrow();
            if let Some(win) = weak.upgrade() {
                refresh_review_items(&win, &st);
                win.set_show_review(true);
            }
        });
    }

    // Apply changes
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_apply_changes(move || {
            let mut st = state.borrow_mut();
            let stats = get_selection_stats(st.scan.as_ref(), &st.sel);
            if stats.total_count == 0 || st.job_running {
                return;
            }
            let req = ExecuteRequest {
                dry_run: st.opt_dry_run,
                create_restore_point: st.opt_restore_point,
                show_terminal: st.opt_show_terminal,
                elevate: !st.opt_dry_run && !is_elevated(),
                params: build_job_params(st.scan.as_ref()),
                edge: st.sel.edge.iter().cloned().collect(),
                space: st.sel.space.iter().cloned().collect(),
                bloat: st.sel.bloat.iter().cloned().collect(),
                performance: st.sel.performance.iter().cloned().collect(),
                tweaks: st.sel.tweaks.iter().cloned().collect(),
            };
            st.job_title = if req.dry_run {
                "Dry run preview".to_string()
            } else {
                format!("Applying {} changes", stats.total_count)
            };
            st.job_progress = 0.02;
            st.job_freed_bytes = 0;
            st.job_started_ms = Some(now_millis());
            st.job_elapsed_ms = 0;
            st.log_events.clear();
            match st.backend.execute_changes(req) {
                Ok(job_id) => {
                    st.active_job_id = Some(job_id);
                    st.job_running = true;
                }
                Err(err) => {
                    st.job_running = false;
                    st.log_events.push(JobEvent {
                        ts: local_time_hms(),
                        event_type: "error".to_string(),
                        msg: err,
                        progress: Some(100.0),
                        freed_bytes: None,
                    });
                }
            }
            if let Some(win) = weak.upgrade() {
                refresh_shell_and_home(&win, &st);
                refresh_log_events(&win, &st);
                win.set_show_log(true);
            }
        });
    }

    // Open log & copy log
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_open_log(move || {
            let st = state.borrow();
            if let Some(win) = weak.upgrade() {
                win.set_log_copied(false);
                refresh_log_events(&win, &st);
                win.set_show_log(true);
            }
        });
    }
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_copy_log_clicked(move || {
            let txt = {
                let st = state.borrow();
                st.log_events
                    .iter()
                    .map(|e| format!("{} [{}] {}", e.ts, e.event_type.to_ascii_uppercase(), e.msg))
                    .collect::<Vec<_>>()
                    .join("\r\n")
            };
            if copy_text_to_clipboard(&txt) {
                if let Some(win) = weak.upgrade() {
                    win.set_log_copied(true);
                    let w2 = weak.clone();
                    Timer::single_shot(Duration::from_millis(1600), move || {
                        if let Some(w) = w2.upgrade() {
                            w.set_log_copied(false);
                        }
                    });
                }
            }
        });
    }

    // Revert defaults
    {
        let state = Rc::clone(&state);
        let weak = win_weak.clone();
        win.on_revert_confirmed(move |dry_run| {
            let mut st = state.borrow_mut();
            if st.job_running {
                return;
            }
            let show_terminal = !dry_run && st.opt_show_terminal;
            let elevate = !dry_run && !is_elevated();
            st.job_title = if dry_run {
                "Restore defaults (dry run)".to_string()
            } else {
                "Restoring Windows defaults".to_string()
            };
            st.job_progress = 0.02;
            st.job_freed_bytes = 0;
            st.job_started_ms = Some(now_millis());
            st.job_elapsed_ms = 0;
            st.log_events.clear();
            match st.backend.revert_defaults(dry_run, show_terminal, elevate) {
                Ok(job_id) => {
                    st.active_job_id = Some(job_id);
                    st.job_running = true;
                }
                Err(err) => {
                    st.job_running = false;
                    st.log_events.push(JobEvent {
                        ts: local_time_hms(),
                        event_type: "error".to_string(),
                        msg: err,
                        progress: Some(100.0),
                        freed_bytes: None,
                    });
                }
            }
            if let Some(win) = weak.upgrade() {
                refresh_shell_and_home(&win, &st);
                refresh_log_events(&win, &st);
                win.set_show_log(true);
            }
        });
    }

    // Launch initial background scan & match Windows 11 DWM titlebar to theme
    let init_light = state.borrow().is_light;
    Timer::single_shot(Duration::from_millis(80), move || {
        apply_dwm_theme(init_light);
    });
    start_scan(win_weak, state, msg_tx, false);

    let res = win.run();
    backend.stop_daemon();
    res
}
