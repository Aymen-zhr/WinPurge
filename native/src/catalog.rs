use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};

pub const MAX_HISTORY: usize = 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TabId {
    Home,
    Health,
    Perf,
    Tweaks,
    Bloat,
    Edge,
    Space,
    Settings,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum GroupKey {
    Performance,
    Tweaks,
    Bloat,
    Edge,
    Space,
}

impl GroupKey {
    pub fn label(self) -> &'static str {
        match self {
            GroupKey::Performance => "Performance",
            GroupKey::Tweaks => "Privacy",
            GroupKey::Bloat => "Apps",
            GroupKey::Edge => "Microsoft Edge",
            GroupKey::Space => "Storage",
        }
    }

    pub fn tab_id(self) -> TabId {
        match self {
            GroupKey::Performance => TabId::Perf,
            GroupKey::Tweaks => TabId::Tweaks,
            GroupKey::Bloat => TabId::Bloat,
            GroupKey::Edge => TabId::Edge,
            GroupKey::Space => TabId::Space,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HomeGoal {
    Balanced,
    Gaming,
    Privacy,
    Cleanup,
}

impl HomeGoal {
    pub fn label(self) -> &'static str {
        match self {
            HomeGoal::Balanced => "Balanced",
            HomeGoal::Gaming => "Gaming Boost",
            HomeGoal::Privacy => "Privacy & No AI",
            HomeGoal::Cleanup => "Disk Cleanup Only",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            HomeGoal::Balanced => "balanced",
            HomeGoal::Gaming => "gaming",
            HomeGoal::Privacy => "privacy",
            HomeGoal::Cleanup => "cleanup",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HealthDeviceId {
    Cpu,
    Memory,
    Disk,
    Network,
    Gpu,
    Battery,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StatusKind {
    Done,
    Warn,
    Advanced,
    Neutral,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScoreTone {
    Ok,
    Warn,
    Danger,
}

pub struct CatalogEntry {
    pub id: &'static str,
    pub title: &'static str,
    pub subtitle: &'static str,
    pub why: &'static str,
    pub tier: &'static str,
    pub heads_up: bool,
    pub keywords: &'static [&'static str],
}

pub struct BeginnerMeta {
    pub title: String,
    pub subtitle: String,
    pub why: String,
    pub status_label: &'static str,
    pub status_kind: StatusKind,
    pub keywords: Vec<&'static str>,
}

pub struct SelectionState {
    pub performance: BTreeSet<String>,
    pub tweaks: BTreeSet<String>,
    pub bloat: BTreeSet<String>,
    pub edge: BTreeSet<String>,
    pub space: BTreeSet<String>,
}

impl Default for SelectionState {
    fn default() -> Self {
        Self::new()
    }
}

impl SelectionState {
    pub fn new() -> Self {
        Self {
            performance: BTreeSet::new(),
            tweaks: BTreeSet::new(),
            bloat: BTreeSet::new(),
            edge: BTreeSet::new(),
            space: BTreeSet::new(),
        }
    }

    pub fn set_mut(&mut self, group: GroupKey) -> &mut BTreeSet<String> {
        match group {
            GroupKey::Performance => &mut self.performance,
            GroupKey::Tweaks => &mut self.tweaks,
            GroupKey::Bloat => &mut self.bloat,
            GroupKey::Edge => &mut self.edge,
            GroupKey::Space => &mut self.space,
        }
    }

    pub fn set_ref(&self, group: GroupKey) -> &BTreeSet<String> {
        match group {
            GroupKey::Performance => &self.performance,
            GroupKey::Tweaks => &self.tweaks,
            GroupKey::Bloat => &self.bloat,
            GroupKey::Edge => &self.edge,
            GroupKey::Space => &self.space,
        }
    }

    pub fn total_count(&self) -> usize {
        self.performance.len()
            + self.tweaks.len()
            + self.bloat.len()
            + self.edge.len()
            + self.space.len()
    }

    pub fn clear(&mut self) {
        self.performance.clear();
        self.tweaks.clear();
        self.bloat.clear();
        self.edge.clear();
        self.space.clear();
    }
}

#[derive(Default, Clone)]
pub struct PresetIntent {
    pub performance: Option<&'static str>,
    pub tweaks: Option<&'static str>,
    pub bloat: Option<&'static str>,
}

impl PresetIntent {
    pub fn clear(&mut self) {
        self.performance = None;
        self.tweaks = None;
        self.bloat = None;
    }

    pub fn get(&self, group: GroupKey) -> Option<&'static str> {
        match group {
            GroupKey::Performance => self.performance,
            GroupKey::Tweaks => self.tweaks,
            GroupKey::Bloat => self.bloat,
            _ => None,
        }
    }

    pub fn set(&mut self, group: GroupKey, val: Option<&'static str>) {
        match group {
            GroupKey::Performance => self.performance = val,
            GroupKey::Tweaks => self.tweaks = val,
            GroupKey::Bloat => self.bloat = val,
            _ => {}
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct HistoryPoint {
    pub ts_ms: f64,
    pub val: f64,
}

#[derive(Default)]
pub struct HealthHistory {
    pub cpu: Vec<HistoryPoint>,
    pub gpu_load: Vec<HistoryPoint>,
    pub gpu_temp: Vec<HistoryPoint>,
    pub ram: Vec<HistoryPoint>,
    pub disk_read: Vec<HistoryPoint>,
    pub disk_write: Vec<HistoryPoint>,
    pub net_rx: Vec<HistoryPoint>,
    pub net_tx: Vec<HistoryPoint>,
    pub bat: Vec<HistoryPoint>,
}

pub fn append_history(arr: &mut Vec<HistoryPoint>, val: Option<f64>, ts_ms: f64, clamp_max: Option<f64>) {
    let Some(v) = val else { return };
    if !v.is_finite() {
        return;
    }
    let mut clamped = v.max(0.0);
    if let Some(max) = clamp_max {
        clamped = clamped.min(max);
    }
    let rounded = (clamped * 100.0).round() / 100.0;
    if arr.is_empty() {
        arr.push(HistoryPoint {
            ts_ms: ts_ms - 1000.0,
            val: rounded,
        });
    }
    arr.push(HistoryPoint { ts_ms, val: rounded });
    if arr.len() > MAX_HISTORY {
        let excess = arr.len() - MAX_HISTORY;
        arr.drain(0..excess);
    }
}

pub struct SelectionStats {
    pub total_count: usize,
    pub total_bytes: u64,
}

pub struct ImpactPreview {
    pub total_count: usize,
    pub total_bytes: u64,
    pub est_ram_mb: u64,
    pub current_score: i32,
    pub projected_score: i32,
}

pub struct ResolvedGpuMetrics {
    pub has_live_smi: bool,
    pub is_pdh: bool,
    pub temp_c: Option<f64>,
    pub load_pct: Option<f64>,
    pub vram_used_mb: Option<f64>,
    pub vram_total_mb: Option<f64>,
}

pub struct HardwareContext {
    pub cpu_short: String,
    pub gpu_short: String,
    pub disk_short: String,
    pub board_short: String,
    pub ram_total_mb: f64,
    pub ram_total_gb: u64,
    pub ram_speed: u64,
    pub ddr_type: String,
    pub ram_label: String,
    pub net_adapter: String,
    pub os_name: String,
}

pub struct QuickFindPage {
    pub tab_id: TabId,
    pub title: &'static str,
    pub subtitle: &'static str,
    pub keywords: &'static [&'static str],
}

pub enum QuickFindMatch {
    Page {
        tab_id: TabId,
        title: &'static str,
        subtitle: &'static str,
    },
    Item {
        group_key: GroupKey,
        tab_id: TabId,
        id: String,
        title: String,
        subtitle: String,
        meta_label: String,
        is_warn: bool,
        is_applied: bool,
        is_checkbox: bool,
    },
}

pub const PERF_PRESET_SAFE: &[&str] = &[
    "perf-hags",
    "perf-gpu-prio",
    "perf-svchost",
    "perf-ndu",
    "perf-startup-edge",
    "perf-startup-bloat",
    "perf-ntfs",
];

pub const PERF_PRESET_GAMING_EXTRA: &[&str] = &[
    "perf-transparency",
    "perf-throttling",
    "perf-win32prio",
    "perf-timer",
    "perf-network-nagle",
    "perf-mouse-raw",
];

pub const PERF_PRESET_ADVANCED_EXTRA: &[&str] = &["perf-wsearch", "perf-mpo", "perf-fso"];

pub const PRIVACY_PRESET_BASIC: &[&str] = &[
    "tweak-consumer-ads",
    "tweak-ad-id",
    "tweak-bing-start",
    "tweak-file-ext",
];

pub const PRIVACY_PRESET_RECOMMENDED: &[&str] = &[
    "tweak-consumer-ads",
    "tweak-ad-id",
    "tweak-bing-start",
    "tweak-telemetry",
    "tweak-recall",
    "tweak-copilot",
    "tweak-bg-apps",
    "tweak-file-ext",
];

pub const PRIVACY_PRESET_ADVANCED_EXTRA: &[&str] = &[
    "tweak-widgets",
    "tweak-gamedvr",
    "tweak-classic-menu",
    "tweak-hibernation",
];

pub const PRIVACY_GOAL_APPS: &[&str] = &[
    "copilot-app",
    "core-ai",
    "widgets-web",
    "bing-news",
    "bing-weather",
];

pub const RAM_SAVING_ESTIMATES_MB: &[(&str, u64)] = &[
    ("perf-startup-edge", 350),
    ("perf-sysmain", 220),
    ("perf-wsearch", 120),
    ("tweak-widgets", 180),
    ("tweak-bg-apps", 160),
    ("tweak-copilot", 90),
    ("edge-update", 60),
    ("your-phone", 60),
    ("teams-personal", 180),
    ("onedrive-win32", 110),
];

pub const QUICK_FIND_PAGES: &[QuickFindPage] = &[
    QuickFindPage { tab_id: TabId::Home, title: "Home", subtitle: "Guided setup, goal picker, and impact preview", keywords: &["home", "overview", "start", "goal", "balanced", "gaming"] },
    QuickFindPage { tab_id: TabId::Health, title: "Health monitor", subtitle: "Live CPU, Memory, Disk, Network & GPU charts", keywords: &["health", "monitor", "cpu", "gpu", "ram", "temp", "temperature", "task manager", "charts"] },
    QuickFindPage { tab_id: TabId::Perf, title: "Performance", subtitle: "Presets and hardware-matched speed tuning", keywords: &["performance", "fps", "speed", "presets", "gaming", "safe", "advanced", "lag"] },
    QuickFindPage { tab_id: TabId::Tweaks, title: "Privacy", subtitle: "Stop ads, Recall AI snapshots, Copilot & tracking", keywords: &["privacy", "ads", "ai", "copilot", "recall", "telemetry", "tracking", "bing"] },
    QuickFindPage { tab_id: TabId::Bloat, title: "Apps", subtitle: "Remove preinstalled Windows apps safely", keywords: &["apps", "bloat", "uninstall", "onedrive", "xbox", "widgets", "copilot"] },
    QuickFindPage { tab_id: TabId::Edge, title: "Microsoft Edge", subtitle: "Remove Edge browser, WebView2 runtime, updaters & lock policy", keywords: &["edge", "browser", "webview2", "microsoft edge"] },
    QuickFindPage { tab_id: TabId::Space, title: "Storage", subtitle: "Clean shader caches, temp files, Recycle Bin & logs", keywords: &["storage", "space", "disk", "clean", "cache", "temp", "gb"] },
    QuickFindPage { tab_id: TabId::Settings, title: "Settings", subtitle: "Theme, restore point, dry run, export/import preset & undo", keywords: &["settings", "theme", "light", "dark", "export", "import", "preset", "json", "restore", "undo", "log"] },
];

pub const BEGINNER_CATALOG: &[CatalogEntry] = &[
    // Performance (18)
    CatalogEntry { id: "perf-hags", title: "Let your GPU manage its own memory (Hardware GPU Scheduling)", subtitle: "Reduces stutter in modern games · Safe for all PCs", why: "Lets your graphics card schedule its own video memory instead of waiting on the CPU. Helps smooth out modern DirectX 12 games and unlocks DLSS Frame Generation on RTX cards.", tier: "Recommended", heads_up: false, keywords: &["fps", "stutter", "gpu", "graphics", "hags", "smooth", "dlss", "vram", "lag"] },
    CatalogEntry { id: "perf-mpo", title: "Fix screen flicker & alt-tab black screens (Disable MPO)", subtitle: "Troubleshooting fix only · May add tiny latency in borderless games", why: "Multi-Plane Overlay helps borderless games stay responsive, so keep this off unless you see flickering browsers, driver crashes, or slow alt-tabbing.", tier: "Heads up", heads_up: true, keywords: &["flicker", "black screen", "alt tab", "mpo", "dwm", "stutter", "gpu", "troubleshoot"] },
    CatalogEntry { id: "perf-gpu-prio", title: "Prioritize games for smoother frame rates", subtitle: "Gives active games higher CPU and GPU priority · Safe for all PCs", why: "Tells Windows to give games top scheduling priority over background tasks, which helps prevent random frame drops during intense moments.", tier: "Recommended", heads_up: false, keywords: &["fps", "gaming", "priority", "mmcss", "frame drops", "1% lows", "stutter", "lag"] },
    CatalogEntry { id: "perf-transparency", title: "Turn off taskbar & window blur effects", subtitle: "Frees a little GPU & video memory · Windows look becomes solid", why: "Stops Windows from constantly drawing frosted glass blur behind menus and windows. Great on older GPUs or laptops; skip if you love the translucent look.", tier: "Recommended", heads_up: false, keywords: &["blur", "acrylic", "mica", "transparency", "dwm", "vram", "gpu", "fps", "visuals"] },
    CatalogEntry { id: "perf-fso", title: "Turn off Windows Fullscreen Optimizations", subtitle: "Older DX9/DX11 games only · Modern games run better with it on", why: "Windows 11 uses Fullscreen Optimizations for fast alt-tabbing and variable refresh rate (G-Sync/FreeSync). Only flip this on if an older game stutters in fullscreen.", tier: "Heads up", heads_up: true, keywords: &["fullscreen", "fso", "dx9", "dx11", "old games", "gsync", "vrr", "stutter", "fps"] },
    CatalogEntry { id: "perf-svchost", title: "Combine background Windows services to save RAM", subtitle: "Merges dozens of tiny helper processes · Safe for PCs with 8 GB+ RAM", why: "By default Windows splits background services into 80+ separate processes. Merging them cuts wasted idle memory without removing any features.", tier: "Recommended", heads_up: false, keywords: &["ram", "memory", "svchost", "background", "processes", "idle", "slow"] },
    CatalogEntry { id: "perf-ndu", title: "Stop the Windows network usage memory leak (Ndu)", subtitle: "Prevents RAM slowly filling up over long sessions · Safe for all PCs", why: "Disables an old network-data tracking driver known to slowly leak kernel memory when your PC stays on for days. Your internet keeps working normally.", tier: "Recommended", heads_up: false, keywords: &["ram", "memory leak", "ndu", "pool", "slow", "uptime", "network"] },
    CatalogEntry { id: "perf-sysmain", title: "Stop Windows preloading unused apps into RAM (SysMain)", subtitle: "Frees RAM & cuts SSD background reads · Keep on for mechanical HDDs", why: "SysMain guesses what apps you might open and keeps them in memory. On fast SSDs it just eats RAM and writes to disk; on older spinning hard drives it actually helps.", tier: "Recommended", heads_up: false, keywords: &["ram", "ssd", "sysmain", "superfetch", "disk", "100%", "background", "memory"] },
    CatalogEntry { id: "perf-startup-edge", title: "Stop Edge & Chrome from preloading at startup", subtitle: "Frees ~350–500 MB of boot RAM · Browsers still open normally", why: "Removes hidden auto-launch entries that silently start browsers in the background every time you sign in. Clicking the browser icon still works just as fast.", tier: "Recommended", heads_up: false, keywords: &["ram", "boot", "startup", "edge", "chrome", "brave", "slow startup", "background"] },
    CatalogEntry { id: "perf-startup-bloat", title: "Remove unnecessary background tray updaters at startup", subtitle: "Faster login & less background clutter · Apps still work when opened", why: "Stops detected third-party tray helpers from running automatically at Windows login. You can still launch those apps normally whenever you need them.", tier: "Recommended", heads_up: false, keywords: &["boot", "startup", "tray", "slow", "ram", "background", "login"] },
    CatalogEntry { id: "perf-wsearch", title: "Pause background file search indexing (WSearch)", subtitle: "Stops constant disk activity & saves ~120 MB RAM · File search gets slower", why: "Turns off background content indexing. Searching by filename still works, though finding text inside lots of documents or emails will be noticeably slower.", tier: "Advanced", heads_up: false, keywords: &["search", "indexer", "wsearch", "disk", "100%", "ram", "ssd", "cpu"] },
    CatalogEntry { id: "perf-powerplan", title: "Tune Windows power plan for faster CPU response", subtitle: "Ultimate Performance on desktops · Battery-safe AC tweak on laptops", why: "Keeps your processor ready to boost instantly instead of sleeping aggressively. On laptops WinPurge automatically keeps Balanced mode on battery so you do not drain it.", tier: "Recommended", heads_up: false, keywords: &["cpu", "power", "ultimate", "fps", "boost", "lag", "battery", "laptop", "speed"] },
    CatalogEntry { id: "perf-throttling", title: "Remove Windows background network & CPU throttling", subtitle: "Lower ping spikes & smoother gaming · Safe for voice chat and audio", why: "Lowers the CPU slice Windows reserves for background tasks from 20% to 10% and turns off multimedia network throttling so online games stay responsive.", tier: "Recommended", heads_up: false, keywords: &["ping", "lag", "network", "cpu", "throttling", "fps", "gaming", "latency", "online"] },
    CatalogEntry { id: "perf-win32prio", title: "Give your active window extra CPU responsiveness", subtitle: "Snappier foreground apps & tighter frame pacing · Safe for all PCs", why: "Adjusts how Windows divides CPU time so the game or app currently in front gets faster bursts of attention over apps sitting behind it.", tier: "Recommended", heads_up: false, keywords: &["cpu", "fps", "frametime", "lag", "stutter", "responsive", "gaming", "latency"] },
    CatalogEntry { id: "perf-timer", title: "Enable high-precision Windows game timer", subtitle: "Steadier frame times in games · Slightly higher idle power draw on laptops", why: "Lets Windows honor 0.5 ms precision timer requests across all threads so frame pacing stays smoother in fast-paced games. Desktop PCs benefit most.", tier: "Recommended", heads_up: false, keywords: &["timer", "fps", "latency", "stutter", "frametime", "gaming", "battery", "input lag"] },
    CatalogEntry { id: "perf-ntfs", title: "Reduce unnecessary drive timestamp writes (NTFS)", subtitle: "Less background SSD wear & slightly faster file access · Safe for all PCs", why: "Stops Windows from updating a \"last accessed\" timestamp every time a file is read and turns off old 1990s MS-DOS short filenames.", tier: "Recommended", heads_up: false, keywords: &["ssd", "disk", "storage", "ntfs", "speed", "wear", "fast", "space"] },
    CatalogEntry { id: "perf-network-nagle", title: "Send online game packets immediately (Disable Nagle)", subtitle: "Reduces ping spikes on wired Ethernet · Skipped automatically on Wi-Fi", why: "Normally Windows waits briefly to bundle tiny network packets together. Turning that delay off helps wired online games feel snappier without hurting downloads.", tier: "Recommended", heads_up: false, keywords: &["ping", "lag", "network", "nagle", "ethernet", "tcp", "latency", "gaming", "online"] },
    CatalogEntry { id: "perf-mouse-raw", title: "Turn off mouse acceleration (1:1 Raw Aim)", subtitle: "Predictable aim for FPS games · Changes how fast your cursor feels", why: "Disables \"Enhance pointer precision\" so moving your mouse the same distance always moves the cursor the same amount. Great for muscle memory, though it feels different at first.", tier: "Heads up", heads_up: true, keywords: &["mouse", "aim", "fps", "acceleration", "cursor", "pointer", "raw", "gaming", "sensitivity"] },

    // Privacy (12)
    CatalogEntry { id: "tweak-copilot", title: "Turn off Windows Copilot & hide taskbar AI button", subtitle: "Removes Copilot sidebar & background AI prompts · Safe for all PCs", why: "Hides the Copilot AI button and disables its policy hooks across Windows. You can still use AI websites in your browser whenever you want.", tier: "Recommended", heads_up: false, keywords: &["ai", "copilot", "taskbar", "privacy", "sidebar", "clutter", "ram"] },
    CatalogEntry { id: "tweak-recall", title: "Stop Windows from recording AI screen snapshots (Recall)", subtitle: "Blocks automatic desktop screenshot history · Best for privacy", why: "Prevents Windows 11 from saving periodic AI screenshots of what is on your screen. Keeps your passwords, chats, and work strictly off the snapshot timeline.", tier: "Recommended", heads_up: false, keywords: &["ai", "recall", "screenshots", "snapshots", "privacy", "spying", "tracking"] },
    CatalogEntry { id: "tweak-telemetry", title: "Turn off Windows diagnostic tracking & telemetry", subtitle: "Stops background usage reports to Microsoft · Safe for all PCs", why: "Sets diagnostic data collection to its lowest allowed level and stops the DiagTrack background service from phoning home while you use your PC.", tier: "Recommended", heads_up: false, keywords: &["privacy", "telemetry", "tracking", "spying", "diagtrack", "data", "cpu", "network"] },
    CatalogEntry { id: "tweak-bing-start", title: "Make Start menu search fast & local (No Bing web results)", subtitle: "Stops web search clutter & typing lag in Start · Safe for all PCs", why: "Keeps Start menu searches strictly on your PC so pressing the Windows key finds your apps and files instantly instead of sending every keystroke to Bing.", tier: "Recommended", heads_up: false, keywords: &["bing", "search", "start menu", "ads", "privacy", "lag", "slow", "web"] },
    CatalogEntry { id: "tweak-consumer-ads", title: "Block Start menu ads & silent promo app installs", subtitle: "Stops Candy Crush/TikTok-style auto-installs & tips · Safe for all PCs", why: "Prevents Windows from quietly installing sponsored games, showing lock-screen promotions, or adding \"Suggested\" ads inside the Start menu.", tier: "Recommended", heads_up: false, keywords: &["ads", "promo", "candy crush", "start menu", "lock screen", "tips", "bloat", "privacy"] },
    CatalogEntry { id: "tweak-widgets", title: "Turn off taskbar Widgets & MSN news feed", subtitle: "Stops clickbait news & saves ~180 MB RAM · Removes taskbar weather icon", why: "Disables the taskbar Widgets panel that runs hidden WebView2 browser processes in the background just to show MSN headlines and ads.", tier: "Advanced", heads_up: false, keywords: &["widgets", "news", "msn", "ads", "ram", "taskbar", "weather", "background"] },
    CatalogEntry { id: "tweak-ad-id", title: "Turn off your Windows Advertising ID", subtitle: "Stops apps tracking you for targeted ads · Safe for all PCs", why: "Disables the unique tracking code Windows gives apps so they cannot build a profile of what you use across programs.", tier: "Recommended", heads_up: false, keywords: &["ads", "tracking", "privacy", "advertising id", "targeted"] },
    CatalogEntry { id: "tweak-bg-apps", title: "Stop Microsoft Store apps running in the background", subtitle: "Saves RAM & battery from idle background apps · Open apps still work", why: "Prevents unused UWP/Store apps from waking up silently to sync or refresh data. Note: alarms or store app notifications may pause when closed.", tier: "Recommended", heads_up: false, keywords: &["ram", "battery", "background", "store", "apps", "cpu", "slow"] },
    CatalogEntry { id: "tweak-gamedvr", title: "Turn off background GameDVR clip recording", subtitle: "Reduces game stutter & GPU overhead · Skip if you record clips with Win+G", why: "Turns off Windows always-on background screen recording buffer. Great for smooth FPS, unless you actively rely on Xbox Game Bar \"Record what happened\" clips.", tier: "Heads up", heads_up: true, keywords: &["gamedvr", "recording", "clips", "xbox", "fps", "stutter", "gpu", "win+g", "gaming"] },
    CatalogEntry { id: "tweak-classic-menu", title: "Restore the classic full right-click menu", subtitle: "Skips \"Show more options\" for faster right-clicks · Safe to undo", why: "Brings back the instant full Windows 10 right-click menu so Cut, Copy, Paste, and app actions appear immediately without an extra click.", tier: "Advanced", heads_up: false, keywords: &["right click", "context menu", "explorer", "classic", "slow", "ui", "show more options"] },
    CatalogEntry { id: "tweak-file-ext", title: "Always show file extensions (.exe, .pdf, .jpg)", subtitle: "Helps spot fake/unsafe files easily · Safe for all PCs", why: "Shows the real ending of every filename so a disguised program like \"invoice.pdf.exe\" can never trick you by looking like a document.", tier: "Recommended", heads_up: false, keywords: &["file", "extension", "explorer", "security", "safety", "exe", "pdf"] },
    CatalogEntry { id: "tweak-hibernation", title: "Turn off Hibernation to reclaim disk space", subtitle: "Frees several GB of hiberfil.sys · Skip on laptops if you rely on Hibernate", why: "Deletes the hidden hiberfil.sys file that reserves gigabytes on your OS drive. Fast Startup also turns off, though SSD boots stay very fast.", tier: "Advanced", heads_up: false, keywords: &["space", "disk", "storage", "hibernation", "hiberfil", "gb", "laptop", "battery"] },

    // Microsoft Edge (6)
    CatalogEntry { id: "edge-browser", title: "Uninstall Microsoft Edge browser", subtitle: "Removes the main Edge browser & taskbar pins · Your other browsers stay safe", why: "Removes the Edge browser application and shortcuts. Make sure you already have Chrome, Firefox, or Brave installed before removing it.", tier: "Recommended", heads_up: false, keywords: &["edge", "browser", "uninstall", "space", "bloat", "microsoft"] },
    CatalogEntry { id: "edge-core", title: "Delete leftover EdgeCore duplicate engine files", subtitle: "Frees duplicate Chromium files normal uninstallers leave behind", why: "Cleans up the hidden EdgeCore folder in Program Files (x86) that often sits there wasting hundreds of MB even after Edge is uninstalled.", tier: "Recommended", heads_up: false, keywords: &["edge", "edgecore", "space", "disk", "storage", "leftover", "mb", "gb"] },
    CatalogEntry { id: "edge-update", title: "Stop Edge auto-update services & scheduled tasks", subtitle: "Stops background updater daemons from quietly returning Edge", why: "Disables the 3 Edge updater services and scheduled tasks so they stop checking in the background and reinstalling the browser.", tier: "Recommended", heads_up: false, keywords: &["edge", "update", "service", "ram", "background", "startup"] },
    CatalogEntry { id: "edge-userdata", title: "Clean Edge profile cache & shopping telemetry data", subtitle: "Removes cached MSN/Shopping files · Deletes saved Edge browsing data", why: "Purges local Edge cache folders, preloaded MSN cards, and crash reports. Skip if you have bookmarks or passwords stored only in Edge.", tier: "Recommended", heads_up: false, keywords: &["edge", "cache", "space", "userdata", "shopping", "bing", "msn", "privacy"] },
    CatalogEntry { id: "edge-lock", title: "Block Windows Update from reinstalling Edge", subtitle: "Adds safe registry policy locks · Reversible anytime", why: "Tells Windows Update not to silently push Microsoft Edge back onto your PC during future monthly updates.", tier: "Recommended", heads_up: false, keywords: &["edge", "lock", "reinstall", "windows update", "block", "policy"] },
    CatalogEntry { id: "edge-webview2", title: "Remove Edge WebView2 shared runtime", subtitle: "Unlocked in native WinPurge · Warning: some other apps (Xbox, Widgets, Office add-ins) use it", why: "WinPurge itself no longer uses WebView2, so you can now remove it to free space. Note: some other desktop apps (Xbox app, Widgets, Office add-ins, Discord login helpers) rely on WebView2 for embedded web screens.", tier: "Heads up", heads_up: true, keywords: &["edge", "webview2", "space", "warning", "login", "xbox", "widgets", "risky"] },

    // Storage Caches (10)
    CatalogEntry { id: "space-d3dscache", title: "DirectX game shader cache", subtitle: "Safe to clear · Active games automatically rebuild needed shaders", why: "Clears old compiled graphics shaders left behind by games you may no longer play. Your games will quietly rebuild only the ones they still use.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "shader", "directx", "games", "cache", "clean"] },
    CatalogEntry { id: "space-nvidia", title: "GPU driver & shader cache", subtitle: "Clears leftover GPU installer packs & stale shaders · Safe to clear", why: "Removes accumulated NVIDIA, AMD, or Intel shader caches and downloaded driver installers that sit idle after updates.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "gpu", "nvidia", "amd", "intel", "shader", "cache"] },
    CatalogEntry { id: "space-recyclebin", title: "Empty the Recycle Bin", subtitle: "Permanently removes files you already deleted", why: "Frees up space taken by files sitting in the Recycle Bin across drives. Double-check you do not need to restore anything first.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "recycle bin", "trash", "deleted", "clean"] },
    CatalogEntry { id: "space-winupdate", title: "Leftover Windows Update downloads", subtitle: "Clears old update installers · Requires Administrator", why: "Deletes downloaded update packages sitting inside SoftwareDistribution\\Download after updates have already finished installing.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "windows update", "cache", "admin", "gb"] },
    CatalogEntry { id: "space-devcaches", title: "Developer & installer caches (npm, pip, NuGet, Squirrel)", subtitle: "Clears downloaded package archives · Safe to clear", why: "Deletes cached installer tarballs and Python/Node package downloads. Future installs simply re-download whatever they actually need.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "npm", "pip", "nuget", "dev", "cache"] },
    CatalogEntry { id: "space-temp", title: "Temporary system & app files", subtitle: "Deletes stale temp folders · Personal files are untouched", why: "Cleans out forgotten temporary unpack folders in %TEMP% and C:\\Windows\\Temp while skipping any files currently in use.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "temp", "junk", "clean", "cache"] },
    CatalogEntry { id: "space-logs", title: "Old Windows setup & servicing logs", subtitle: "Clears CBS/Panther text logs · Optional (keep if troubleshooting updates)", why: "Removes old Windows upgrade and servicing log files that are only useful for troubleshooting past install errors.", tier: "Advanced", heads_up: false, keywords: &["space", "disk", "storage", "logs", "cbs", "panther", "admin"] },
    CatalogEntry { id: "space-dumps", title: "Crash dumps & error reports", subtitle: "Removes old app crash snapshots · Safe to clear", why: "Deletes queued Windows Error Reporting files and memory dump files left over from past app crashes.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "crash", "dumps", "wer", "error", "minidump"] },
    CatalogEntry { id: "space-thumbs", title: "File Explorer thumbnail cache", subtitle: "Rebuilds automatically as you browse folders · Safe to clear", why: "Clears bloated preview thumbnail databases. Windows smoothly recreates fresh thumbnails for the folders you actually open.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "thumbnails", "explorer", "cache", "images"] },
    CatalogEntry { id: "space-prefetch", title: "Windows Prefetch & update sharing cache", subtitle: "Clears old launch traces & peer-to-peer update cache · Needs Admin", why: "Removes stale prefetch traces and Delivery Optimization update chunks saved for sharing updates on your network.", tier: "Recommended", heads_up: false, keywords: &["space", "disk", "storage", "prefetch", "delivery optimization", "admin", "cache"] },

    // Preinstalled Apps (25)
    CatalogEntry { id: "onedrive-win32", title: "Microsoft OneDrive", subtitle: "Removes cloud sync app & sidebar pin · Keep if you use OneDrive backup", why: "Uninstalls the OneDrive client and frees ~660 MB of binaries. Skip this if your Desktop or Documents automatically sync to OneDrive.", tier: "Recommended", heads_up: false, keywords: &["onedrive", "cloud", "sync", "space", "ram", "bloat", "backup"] },
    CatalogEntry { id: "outlook-new", title: "New Outlook for Windows", subtitle: "Removes the ad-supported web-wrapper email app", why: "Uninstalls Microsoft's newer WebView2 Outlook app that displays inbox ads. Webmail or classic Outlook stay unaffected.", tier: "Recommended", heads_up: false, keywords: &["outlook", "mail", "email", "ads", "bloat", "microsoft"] },
    CatalogEntry { id: "mail-calendar", title: "Legacy Windows Mail & Calendar", subtitle: "Removes the retired built-in Mail & Calendar apps", why: "Clears out the older Mail and Calendar packages that Microsoft deprecated in favor of webmail.", tier: "Recommended", heads_up: false, keywords: &["mail", "calendar", "email", "bloat", "legacy"] },
    CatalogEntry { id: "get-help", title: "Microsoft Get Help", subtitle: "Removes the built-in support chatbot window", why: "Removes the Get Help helper app that mostly links out to Bing support articles.", tier: "Recommended", heads_up: false, keywords: &["help", "support", "chatbot", "bing", "bloat"] },
    CatalogEntry { id: "people-app", title: "Microsoft People", subtitle: "Removes the legacy contacts app", why: "Removes the old Windows contacts integration that most users never open.", tier: "Recommended", heads_up: false, keywords: &["people", "contacts", "bloat", "legacy"] },
    CatalogEntry { id: "your-phone", title: "Phone Link", subtitle: "Stops background phone sync · Keep if you text from your PC", why: "Uninstalls Phone Link and stops its always-on background service. Skip if you pair your Android or iPhone to Windows.", tier: "Recommended", heads_up: false, keywords: &["phone", "link", "android", "iphone", "ram", "background", "bloat"] },
    CatalogEntry { id: "cross-device", title: "Cross-Device Experience Host", subtitle: "Removes companion mobile continuity background service", why: "Companion package used for phone popups and sharing prompts. Safe to remove if you do not link mobile devices to Windows.", tier: "Recommended", heads_up: false, keywords: &["phone", "cross device", "mobile", "background", "bloat"] },
    CatalogEntry { id: "copilot-app", title: "Microsoft Copilot app", subtitle: "Removes the standalone Copilot AI app from Start & taskbar", why: "Uninstalls the preinstalled Copilot AI web wrapper. You can still use Copilot or other AI tools in your browser anytime.", tier: "Recommended", heads_up: false, keywords: &["ai", "copilot", "assistant", "bloat", "taskbar", "privacy"] },
    CatalogEntry { id: "core-ai", title: "Windows 11 CoreAI & Recall components", subtitle: "Removes built-in system AI & Recall background packages", why: "Removes Windows 11 24H2 CoreAI workload components associated with Recall and local AI features.", tier: "Recommended", heads_up: false, keywords: &["ai", "coreai", "recall", "privacy", "bloat", "24h2"] },
    CatalogEntry { id: "widgets-web", title: "Windows Widgets & MSN News feed", subtitle: "Removes the taskbar news/weather feed that uses background RAM", why: "Removes the WebExperience package powering the MSN news feed and taskbar Widgets board.", tier: "Recommended", heads_up: false, keywords: &["widgets", "news", "msn", "ads", "ram", "weather", "bloat"] },
    CatalogEntry { id: "clipchamp", title: "Clipchamp video editor", subtitle: "Removes the preinstalled freemium cloud video editor", why: "Clears out Microsoft's bundled video editor. Reinstall from the Store anytime if you ever want it.", tier: "Recommended", heads_up: false, keywords: &["clipchamp", "video", "editor", "bloat", "space"] },
    CatalogEntry { id: "bing-news", title: "MSN News / Microsoft Start", subtitle: "Removes the preinstalled news feed app", why: "Removes the bundled MSN news app filled with clickbait headlines and ads.", tier: "Recommended", heads_up: false, keywords: &["news", "msn", "bing", "ads", "bloat", "start"] },
    CatalogEntry { id: "bing-weather", title: "MSN Weather", subtitle: "Removes the ad-supported preinstalled weather app", why: "Clears out Microsoft's bundled weather app. Skip if you check forecasts inside it regularly.", tier: "Recommended", heads_up: false, keywords: &["weather", "msn", "bing", "ads", "bloat"] },
    CatalogEntry { id: "office-hub", title: "Microsoft 365 (Office) promo hub", subtitle: "Removes the subscription nag portal · Does not remove Word/Excel", why: "Only removes the Microsoft 365 launcher/promo app. Installed desktop Word, Excel, and PowerPoint stay completely intact.", tier: "Recommended", heads_up: false, keywords: &["office", "365", "ads", "nag", "promo", "bloat"] },
    CatalogEntry { id: "solitaire", title: "Microsoft Solitaire Collection", subtitle: "Removes the preinstalled ad-supported card game", why: "Uninstalls the bundled Solitaire game with ads and subscription prompts.", tier: "Recommended", heads_up: false, keywords: &["solitaire", "game", "ads", "bloat"] },
    CatalogEntry { id: "feedback-hub", title: "Windows Feedback Hub", subtitle: "Removes Microsoft's diagnostic feedback reporter app", why: "Uninstalls the Feedback Hub app used to submit logs and bug reports to Microsoft.", tier: "Recommended", heads_up: false, keywords: &["feedback", "telemetry", "privacy", "bloat"] },
    CatalogEntry { id: "maps-app", title: "Windows Maps", subtitle: "Removes the deprecated built-in Bing Maps app", why: "Removes the retired Windows Maps client. Most users rely on web maps instead.", tier: "Recommended", heads_up: false, keywords: &["maps", "bing", "bloat", "legacy"] },
    CatalogEntry { id: "teams-personal", title: "Microsoft Teams (personal chat)", subtitle: "Removes consumer Teams that auto-starts at login", why: "Removes the personal Teams chat app bundled with Windows. Work/School Teams installed separately is untouched.", tier: "Recommended", heads_up: false, keywords: &["teams", "chat", "startup", "ram", "bloat"] },
    CatalogEntry { id: "zune-music", title: "Windows Media Player", subtitle: "Optional · Keep if you use it to play local music or videos", why: "Removes the built-in Windows Media Player app. Safe to skip if you do not have another player like VLC.", tier: "Advanced", heads_up: false, keywords: &["media", "player", "music", "video", "zune", "optional"] },
    CatalogEntry { id: "xbox-gaming-overlay", title: "Xbox Game Bar (Win+G overlay)", subtitle: "Keep if you use PC Game Pass, Xbox party chat, or clips", why: "Controls the Win+G gaming overlay and capture bar. Skip if you play Xbox or Game Pass games on PC.", tier: "Heads up", heads_up: true, keywords: &["xbox", "game bar", "win+g", "gaming", "game pass", "overlay"] },
    CatalogEntry { id: "xbox-game-overlay", title: "Xbox Game Overlay helper", subtitle: "Keep if you play Microsoft Store or Xbox games", why: "Helper service used by Xbox UWP titles and overlays. Leave unchecked if you use Game Pass.", tier: "Heads up", heads_up: true, keywords: &["xbox", "overlay", "gaming", "game pass"] },
    CatalogEntry { id: "xbox-tcui", title: "Xbox Live in-game experience (TCUI)", subtitle: "Keep if you play Microsoft Store or Game Pass titles", why: "Provides Xbox Live popups and friend invites inside PC games from the Microsoft Store.", tier: "Heads up", heads_up: true, keywords: &["xbox", "live", "gaming", "game pass", "tcui"] },
    CatalogEntry { id: "xbox-identity", title: "Xbox Identity Provider (sign-in)", subtitle: "Do not remove if you play any Xbox or Game Pass games", why: "Handles Xbox Live sign-in for Game Pass, Forza, Halo, Minecraft, and Store games. Removing it can block games from signing in.", tier: "Heads up", heads_up: true, keywords: &["xbox", "login", "sign in", "minecraft", "game pass", "gaming"] },
    CatalogEntry { id: "xbox-speech", title: "Xbox speech-to-text overlay", subtitle: "Keep if you use voice transcription in Xbox party chat", why: "Accessibility speech-to-text helper for Xbox party chat overlays.", tier: "Heads up", heads_up: true, keywords: &["xbox", "speech", "voice", "gaming", "game pass"] },
    CatalogEntry { id: "win-camera", title: "Windows Camera", subtitle: "Optional · Keep if you use your laptop webcam app", why: "Built-in Windows webcam viewer. Skip if you ever take quick photos or test your webcam.", tier: "Advanced", heads_up: false, keywords: &["camera", "webcam", "optional", "photo"] },
];

pub fn find_catalog_entry(id: &str) -> Option<&'static CatalogEntry> {
    BEGINNER_CATALOG.iter().find(|e| e.id == id)
}

// JSON helpers
pub fn j_str<'a>(v: &'a Value, path: &[&str]) -> &'a str {
    j_get(v, path).and_then(Value::as_str).unwrap_or("")
}

pub fn j_f64(v: &Value, path: &[&str]) -> Option<f64> {
    j_get(v, path).and_then(Value::as_f64).filter(|n| n.is_finite())
}

pub fn j_u64(v: &Value, path: &[&str]) -> u64 {
    j_f64(v, path).filter(|n| *n > 0.0).map(|n| n.round() as u64).unwrap_or(0)
}

pub fn j_bool(v: &Value, path: &[&str]) -> bool {
    j_get(v, path).and_then(Value::as_bool).unwrap_or(false)
}

pub fn j_get<'a>(mut v: &'a Value, path: &[&str]) -> Option<&'a Value> {
    for seg in path {
        v = v.get(*seg)?;
    }
    Some(v)
}

pub fn j_arr<'a>(v: &'a Value, path: &[&str]) -> &'a [Value] {
    j_get(v, path)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

pub fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return "0 MB".to_string();
    }
    let gb = bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    if gb >= 1.0 {
        return if gb >= 10.0 {
            format!("{gb:.1} GB")
        } else {
            format!("{gb:.2} GB")
        };
    }
    let mb = bytes as f64 / (1024.0 * 1024.0);
    if mb >= 1.0 {
        return if mb >= 10.0 {
            format!("{} MB", mb.round() as u64)
        } else {
            format!("{mb:.1} MB")
        };
    }
    let kb = bytes as f64 / 1024.0;
    format!("{} KB", kb.round() as u64)
}

pub fn format_mb(mb: f64) -> String {
    if !mb.is_finite() || mb <= 0.0 {
        return "0 MB".to_string();
    }
    if mb >= 1024.0 {
        format!("{:.1} GB", mb / 1024.0)
    } else {
        format!("{} MB", mb.round() as u64)
    }
}

pub fn format_uptime(mins: u64) -> String {
    let days = mins / 1440;
    let hours = (mins % 1440) / 60;
    let rem = mins % 60;
    if days > 0 {
        format!("{days}d {hours}h")
    } else if hours > 0 {
        format!("{hours}h {rem}m")
    } else {
        format!("{rem}m")
    }
}

pub fn format_rate_kbps(kbps: f64) -> String {
    let k = kbps.max(0.0);
    if k >= 1024.0 {
        format!("{:.1} MB/s", k / 1024.0)
    } else {
        format!("{} KB/s", k.round() as u64)
    }
}

pub fn format_rate_mbps(mbps: f64) -> String {
    let m = mbps.max(0.0);
    if m >= 100.0 {
        format!("{} MB/s", m.round() as u64)
    } else if m >= 10.0 {
        format!("{m:.1} MB/s")
    } else {
        format!("{m:.2} MB/s")
    }
}

pub fn format_clock_ghz(mhz: f64) -> String {
    if !mhz.is_finite() || mhz <= 0.0 {
        return "--".to_string();
    }
    format!("{:.2} GHz", mhz / 1000.0)
}

pub fn score_tone(score: f64) -> ScoreTone {
    if score >= 80.0 {
        ScoreTone::Ok
    } else if score >= 60.0 {
        ScoreTone::Warn
    } else {
        ScoreTone::Danger
    }
}

pub fn short_cpu_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return "Processor".to_string();
    }
    for pat in ["(R)", "(TM)", "Intel Core ", "Intel ", "AMD ", "Processor"] {
        s = s.replace(pat, "");
    }
    if let Some(idx) = s.find(" CPU @") {
        s.truncate(idx);
    }
    if let Some(idx) = s.find(" with Radeon") {
        s.truncate(idx);
    }
    let cleaned = collapse_ws(&s);
    if cleaned.is_empty() { "Processor".to_string() } else { cleaned }
}

pub fn short_gpu_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return "Graphics".to_string();
    }
    for pat in ["NVIDIA GeForce ", "AMD Radeon(TM) ", "AMD Radeon ", "(R)", "(TM)"] {
        s = s.replace(pat, "");
    }
    let cleaned = collapse_ws(&s);
    if cleaned.is_empty() { "Graphics".to_string() } else { cleaned }
}

pub fn short_disk_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return "System drive".to_string();
    }
    for pat in [" (NVMe)", " (SATA)", " (SSD)", " (HDD)", " (M.2)"] {
        s = s.replace(pat, "");
    }
    let cleaned = collapse_ws(&s);
    if cleaned.is_empty() { "System drive".to_string() } else { cleaned }
}

pub fn short_nic_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return "Network".to_string();
    }
    for pat in ["(R)", "(TM)", "Family Controller", "Gigabit Network Connection", "Network Connection"] {
        s = s.replace(pat, "");
    }
    let cleaned = collapse_ws(&s);
    if cleaned.is_empty() { "Network".to_string() } else { cleaned }
}

pub fn short_board_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return "System board".to_string();
    }
    if let Some(idx) = s.find(" (MS-") {
        s.truncate(idx);
    }
    let cleaned = s.trim();
    if cleaned.is_empty() { "System board".to_string() } else { cleaned.to_string() }
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn get_hardware_context(scan: &Value) -> HardwareContext {
    let cpu_raw = first_non_empty(&[
        j_str(scan, &["hardware", "cpu", "shortName"]),
        j_str(scan, &["hardware", "cpu", "name"]),
        j_str(scan, &["health", "cpu", "name"]),
        j_str(scan, &["system", "cpuName"]),
    ]);
    let gpu_raw = first_non_empty(&[
        j_str(scan, &["hardware", "gpu", "shortName"]),
        j_str(scan, &["hardware", "gpu", "name"]),
        j_str(scan, &["health", "gpu", "name"]),
        j_str(scan, &["system", "gpuName"]),
    ]);
    let disk_raw = first_non_empty(&[
        j_str(scan, &["hardware", "storage", "osDriveModel"]),
        j_str(scan, &["health", "storage", "model"]),
        j_str(scan, &["system", "diskModel"]),
    ]);
    let board_raw = first_non_empty(&[
        j_str(scan, &["hardware", "boardName"]),
        j_str(scan, &["system", "boardName"]),
    ]);

    let ram_total_mb = j_f64(scan, &["hardware", "ram", "totalMB"])
        .or_else(|| j_f64(scan, &["health", "memory", "totalMB"]))
        .or_else(|| j_f64(scan, &["system", "ramTotalMB"]))
        .unwrap_or(0.0);
    let ram_total_gb = j_f64(scan, &["hardware", "ram", "totalGB"])
        .map(|g| g.round() as u64)
        .unwrap_or_else(|| if ram_total_mb > 0.0 { (ram_total_mb / 1024.0).round().max(1.0) as u64 } else { 0 });
    let ram_speed = j_f64(scan, &["hardware", "ram", "speedMHz"])
        .or_else(|| j_f64(scan, &["health", "memory", "speedMHz"]))
        .or_else(|| j_f64(scan, &["system", "ramSpeedMHz"]))
        .unwrap_or(0.0)
        .round() as u64;
    let ddr_type = j_str(scan, &["hardware", "ram", "ddrType"]).to_string();

    let cfg_label = j_str(scan, &["hardware", "ram", "configLabel"]);
    let ram_label = if !cfg_label.is_empty() {
        cfg_label.to_string()
    } else if ram_total_gb > 0 {
        let named = !ddr_type.is_empty() && ddr_type != "RAM";
        let speed_part = if named && ram_speed > 0 {
            format!("{ddr_type}-{ram_speed}")
        } else if named {
            ddr_type.clone()
        } else if ram_speed > 0 {
            format!("{ram_speed} MHz")
        } else {
            "RAM".to_string()
        };
        format!("{ram_total_gb} GB {speed_part}")
    } else {
        "--".to_string()
    };

    let cpu_short_raw = j_str(scan, &["hardware", "cpu", "shortName"]);
    let gpu_short_raw = j_str(scan, &["hardware", "gpu", "shortName"]);

    HardwareContext {
        cpu_short: if !cpu_short_raw.is_empty() { cpu_short_raw.to_string() } else { short_cpu_name(cpu_raw) },
        gpu_short: if !gpu_short_raw.is_empty() { gpu_short_raw.to_string() } else { short_gpu_name(gpu_raw) },
        disk_short: short_disk_name(disk_raw),
        board_short: short_board_name(board_raw),
        ram_total_mb,
        ram_total_gb,
        ram_speed,
        ddr_type,
        ram_label,
        net_adapter: first_non_empty(&[
            j_str(scan, &["hardware", "network", "adapterName"]),
            j_str(scan, &["health", "network", "adapterName"]),
            j_str(scan, &["health", "network", "name"]),
            "Network",
        ])
        .to_string(),
        os_name: first_non_empty(&[
            j_str(scan, &["hardware", "os", "name"]),
            j_str(scan, &["system", "osName"]),
            "Windows",
        ])
        .to_string(),
    }
}

pub fn first_non_empty<'a>(items: &[&'a str]) -> &'a str {
    items.iter().copied().find(|s| !s.is_empty()).unwrap_or("")
}

pub fn resolve_gpu_metrics(scan: &Value) -> ResolvedGpuMetrics {
    let g = j_get(scan, &["health", "gpu"]).unwrap_or(&Value::Null);
    let hw_vram = j_f64(scan, &["hardware", "gpu", "vramMB"]).filter(|n| *n > 0.0);
    let has_live_smi = j_bool(g, &["hasLiveSmi"]);
    let temp_c = if has_live_smi { j_f64(g, &["tempC"]) } else { None };
    let load_pct = j_f64(g, &["loadPct"]).or_else(|| j_f64(g, &["pdhLoadPct"]));
    let vram_used_mb = j_f64(g, &["vramUsedMB"]).or_else(|| j_f64(g, &["pdhVramUsedMB"]));
    let vram_total_mb = j_f64(g, &["vramTotalMB"]).filter(|n| *n > 0.0).or(hw_vram);
    let is_pdh = !has_live_smi && (j_f64(g, &["pdhLoadPct"]).is_some() || j_f64(g, &["pdhVramUsedMB"]).is_some());
    ResolvedGpuMetrics {
        has_live_smi,
        is_pdh,
        temp_c,
        load_pct,
        vram_used_mb,
        vram_total_mb,
    }
}

pub fn get_beginner_meta(item: &Value, group: GroupKey, scan: &Value) -> BeginnerMeta {
    let id = j_str(item, &["id"]);
    let entry = find_catalog_entry(id);
    let is_laptop = j_str(scan, &["hardware", "formFactor"]) == "Laptop";
    let is_hdd = j_str(scan, &["hardware", "storage", "osMediaType"]) == "HDD";
    let conn = j_str(scan, &["hardware", "network", "connectionType"]);
    let is_wifi = !conn.is_empty() && conn != "Ethernet";

    let title = entry
        .map(|e| e.title.to_string())
        .unwrap_or_else(|| first_non_empty(&[j_str(item, &["name"]), id]).to_string());
    let mut subtitle = entry
        .map(|e| e.subtitle.to_string())
        .unwrap_or_else(|| j_str(item, &["description"]).to_string());
    let why = entry
        .map(|e| e.why.to_string())
        .unwrap_or_else(|| first_non_empty(&[j_str(item, &["reason"]), j_str(item, &["description"])]).to_string());
    let keywords = entry.map(|e| e.keywords.to_vec()).unwrap_or_default();

    let mut is_heads_up = entry.map(|e| e.heads_up).unwrap_or(false);
    if id == "tweak-hibernation" && is_laptop {
        is_heads_up = true;
        subtitle = "Frees disk space · Skip on laptops if you use Hibernate with unsaved work".to_string();
    } else if id == "perf-sysmain" && is_hdd {
        is_heads_up = true;
        subtitle = "HDD detected · Keeping SysMain on is safer for spinning hard drives".to_string();
    } else if id == "perf-network-nagle" && is_wifi {
        subtitle = "Ethernet tweak · Minimal effect on Wi-Fi connections".to_string();
    }

    let done = match group {
        GroupKey::Bloat | GroupKey::Edge => !j_bool(item, &["installed"]),
        _ => j_bool(item, &["applied"]),
    };

    let (status_label, status_kind) = if done {
        (
            match group {
                GroupKey::Bloat | GroupKey::Edge => "Removed",
                _ => "Active",
            },
            StatusKind::Done,
        )
    } else if is_heads_up {
        ("Heads up", StatusKind::Warn)
    } else if group == GroupKey::Space {
        if j_bool(item, &["requiresAdmin"]) {
            ("Needs admin", StatusKind::Warn)
        } else {
            ("Recommended", StatusKind::Neutral)
        }
    } else if j_bool(item, &["recommended"]) || entry.map(|e| e.tier) == Some("Recommended") {
        ("Recommended", StatusKind::Neutral)
    } else {
        ("Advanced", StatusKind::Advanced)
    };

    BeginnerMeta {
        title,
        subtitle,
        why,
        status_label,
        status_kind,
        keywords,
    }
}

pub fn get_selection_stats(scan: Option<&Value>, sel: &SelectionState) -> SelectionStats {
    let mut edge_bytes = 0u64;
    let mut space_bytes = 0u64;
    let mut bloat_bytes = 0u64;

    if let Some(s) = scan {
        for c in j_arr(s, &["edge", "components"]) {
            if sel.edge.contains(j_str(c, &["id"])) {
                edge_bytes += j_u64(c, &["size"]);
            }
        }
        for sp in j_arr(s, &["space"]) {
            if sel.space.contains(j_str(sp, &["id"])) {
                space_bytes += j_u64(sp, &["size"]);
            }
        }
        for b in j_arr(s, &["bloat"]) {
            if sel.bloat.contains(j_str(b, &["id"])) {
                bloat_bytes += j_u64(b, &["size"]);
            }
        }
    }

    SelectionStats {
        total_count: sel.total_count(),
        total_bytes: edge_bytes + space_bytes + bloat_bytes,
    }
}

pub fn compute_impact_preview(scan: Option<&Value>, sel: &SelectionState) -> ImpactPreview {
    let Some(scan) = scan else {
        return ImpactPreview {
            total_count: sel.total_count(),
            total_bytes: 0,
            est_ram_mb: 0,
            current_score: 0,
            projected_score: 0,
        };
    };

    let stats = get_selection_stats(Some(scan), sel);
    let perf_items = j_arr(scan, &["performance"]);
    let tweak_items = j_arr(scan, &["tweaks"]);
    let edge_items = j_arr(scan, &["edge", "components"]);
    let space_items = j_arr(scan, &["space"]);
    let bloat_items = j_arr(scan, &["bloat"]);

    // Exact scan.ps1 weights: Perf 45%, Privacy 30%, Edge 15%, Cache 10%
    let rec_perf: Vec<&Value> = perf_items.iter().filter(|p| j_bool(p, &["recommended"])).collect();
    let cur_perf_ok = rec_perf.iter().filter(|p| j_bool(p, &["applied"])).count();
    let proj_perf_ok = rec_perf.iter().filter(|p| j_bool(p, &["applied"]) || sel.performance.contains(j_str(p, &["id"]))).count();
    let cur_perf_score = if !rec_perf.is_empty() { (cur_perf_ok as f64 / rec_perf.len() as f64) * 45.0 } else { 45.0 };
    let proj_perf_score = if !rec_perf.is_empty() { (proj_perf_ok as f64 / rec_perf.len() as f64) * 45.0 } else { 45.0 };

    let rec_tweaks: Vec<&Value> = tweak_items.iter().filter(|t| j_bool(t, &["recommended"])).collect();
    let cur_tw_ok = rec_tweaks.iter().filter(|t| j_bool(t, &["applied"])).count();
    let proj_tw_ok = rec_tweaks.iter().filter(|t| j_bool(t, &["applied"]) || sel.tweaks.contains(j_str(t, &["id"]))).count();
    let cur_tw_score = if !rec_tweaks.is_empty() { (cur_tw_ok as f64 / rec_tweaks.len() as f64) * 30.0 } else { 30.0 };
    let proj_tw_score = if !rec_tweaks.is_empty() { (proj_tw_ok as f64 / rec_tweaks.len() as f64) * 30.0 } else { 30.0 };

    let rec_edge: Vec<&Value> = edge_items.iter().filter(|c| j_bool(c, &["recommended"]) && j_bool(c, &["installed"])).collect();
    let cur_edge_rem = rec_edge.len();
    let proj_edge_rem = rec_edge.iter().filter(|c| !sel.edge.contains(j_str(c, &["id"]))).count();
    let cur_edge_score = if cur_edge_rem == 0 { 15.0 } else { (15.0 - cur_edge_rem as f64 * 3.0).max(0.0) };
    let proj_edge_score = if proj_edge_rem == 0 { 15.0 } else { (15.0 - proj_edge_rem as f64 * 3.0).max(0.0) };

    let calc_cache = |bytes: u64| -> f64 {
        let gb = bytes as f64 / (1024.0 * 1024.0 * 1024.0);
        if gb <= 0.25 {
            10.0
        } else if gb >= 4.0 {
            0.0
        } else {
            (10.0 * (1.0 - gb / 4.0)).max(0.0)
        }
    };
    let rec_space: Vec<&Value> = space_items.iter().filter(|s| j_bool(s, &["recommended"])).collect();
    let total_cache_bytes: u64 = rec_space.iter().map(|s| j_u64(s, &["size"])).sum();
    let rem_cache_bytes: u64 = rec_space.iter().filter(|s| !sel.space.contains(j_str(s, &["id"]))).map(|s| j_u64(s, &["size"])).sum();

    let clamp = |v: f64| -> i32 { (v.round() as i32).clamp(0, 100) };
    let current_score = clamp(cur_perf_score + cur_tw_score + cur_edge_score + calc_cache(total_cache_bytes));
    let projected_score = clamp(proj_perf_score + proj_tw_score + proj_edge_score + calc_cache(rem_cache_bytes));

    let mut est_ram_mb = 0u64;
    let ram_gb = j_f64(scan, &["hardware", "ram", "totalGB"])
        .map(|g| g.round() as u64)
        .unwrap_or_else(|| (j_f64(scan, &["system", "ramTotalMB"]).unwrap_or(0.0) / 1024.0).round() as u64);

    let perf_map: HashMap<&str, &Value> = perf_items.iter().map(|x| (j_str(x, &["id"]), x)).collect();
    let tweak_map: HashMap<&str, &Value> = tweak_items.iter().map(|x| (j_str(x, &["id"]), x)).collect();
    let bloat_map: HashMap<&str, &Value> = bloat_items.iter().map(|x| (j_str(x, &["id"]), x)).collect();
    let edge_map: HashMap<&str, &Value> = edge_items.iter().map(|x| (j_str(x, &["id"]), x)).collect();

    if sel.performance.contains("perf-svchost") && !perf_map.get("perf-svchost").is_some_and(|x| j_bool(x, &["applied"])) {
        est_ram_mb += if ram_gb >= 16 { 550 } else if ram_gb >= 8 { 350 } else { 150 };
    }
    if sel.performance.contains("perf-startup-bloat") && !perf_map.get("perf-startup-bloat").is_some_and(|x| j_bool(x, &["applied"])) {
        let tray_count = j_arr(scan, &["hardware", "detectedTrayBloat"]).len() as u64;
        est_ram_mb += if tray_count > 0 { (tray_count * 80).min(400) } else { 120 };
    }
    for &(id, mb) in RAM_SAVING_ESTIMATES_MB {
        if id.starts_with("perf-") {
            if sel.performance.contains(id) && !perf_map.get(id).is_some_and(|x| j_bool(x, &["applied"])) {
                est_ram_mb += mb;
            }
        } else if id.starts_with("tweak-") {
            if sel.tweaks.contains(id) && !tweak_map.get(id).is_some_and(|x| j_bool(x, &["applied"])) {
                est_ram_mb += mb;
            }
        } else if id.starts_with("edge-") {
            if sel.edge.contains(id) && edge_map.get(id).is_some_and(|x| j_bool(x, &["installed"])) {
                est_ram_mb += mb;
            }
        } else if sel.bloat.contains(id) && bloat_map.get(id).is_some_and(|x| j_bool(x, &["installed"])) {
            est_ram_mb += mb;
        }
    }
    if sel.bloat.contains("widgets-web")
        && bloat_map.get("widgets-web").is_some_and(|x| j_bool(x, &["installed"]))
        && !(sel.tweaks.contains("tweak-widgets") && !tweak_map.get("tweak-widgets").is_some_and(|x| j_bool(x, &["applied"])))
    {
        est_ram_mb += 150;
    }

    ImpactPreview {
        total_count: stats.total_count,
        total_bytes: stats.total_bytes,
        est_ram_mb,
        current_score,
        projected_score,
    }
}

pub fn get_preset_tier_ids(scan: &Value, group: GroupKey, tier: &str) -> Vec<String> {
    if tier == "off" {
        return Vec::new();
    }
    match group {
        GroupKey::Performance => {
            let items = j_arr(scan, &["performance"]);
            let map: HashMap<&str, &Value> = items.iter().map(|x| (j_str(x, &["id"]), x)).collect();
            let rec_ids: Vec<&str> = items.iter().filter(|p| j_bool(p, &["recommended"])).map(|p| j_str(p, &["id"])).collect();
            let is_hdd = j_str(scan, &["hardware", "storage", "osMediaType"]) == "HDD";
            let sysmain_rec = map.get("perf-sysmain").is_some_and(|x| j_bool(x, &["recommended"]));

            let mut set = HashSet::<&str>::new();
            match tier {
                "safe" => {
                    for &id in PERF_PRESET_SAFE { set.insert(id); }
                    if sysmain_rec { set.insert("perf-sysmain"); }
                }
                "recommended" => {
                    for id in rec_ids { set.insert(id); }
                }
                "gaming" => {
                    for id in rec_ids { set.insert(id); }
                    for &id in PERF_PRESET_GAMING_EXTRA { set.insert(id); }
                    if is_hdd && !sysmain_rec { set.remove("perf-sysmain"); }
                }
                "advanced" => {
                    for id in rec_ids { set.insert(id); }
                    for &id in PERF_PRESET_GAMING_EXTRA { set.insert(id); }
                    for &id in PERF_PRESET_ADVANCED_EXTRA { set.insert(id); }
                    if is_hdd && !sysmain_rec { set.remove("perf-sysmain"); }
                }
                _ => {}
            }
            set.into_iter().filter(|id| map.contains_key(id)).map(str::to_string).collect()
        }
        GroupKey::Tweaks => {
            let map: HashSet<&str> = j_arr(scan, &["tweaks"]).iter().map(|x| j_str(x, &["id"])).collect();
            let mut ids = HashSet::<&str>::new();
            match tier {
                "basic" => for &id in PRIVACY_PRESET_BASIC { ids.insert(id); },
                "recommended" => for &id in PRIVACY_PRESET_RECOMMENDED { ids.insert(id); },
                "advanced" => {
                    for &id in PRIVACY_PRESET_RECOMMENDED { ids.insert(id); }
                    for &id in PRIVACY_PRESET_ADVANCED_EXTRA { ids.insert(id); }
                }
                _ => {}
            }
            ids.into_iter().filter(|id| map.contains(id)).map(str::to_string).collect()
        }
        GroupKey::Bloat => {
            let items = j_arr(scan, &["bloat"]);
            match tier {
                "recommended" => items
                    .iter()
                    .filter(|b| {
                        let id = j_str(b, &["id"]);
                        j_bool(b, &["recommended"]) && !id.starts_with("xbox-") && id != "win-camera"
                    })
                    .map(|b| j_str(b, &["id"]).to_string())
                    .collect(),
                "advanced" => items.iter().map(|b| j_str(b, &["id"]).to_string()).collect(),
                _ => Vec::new(),
            }
        }
        _ => Vec::new(),
    }
}

pub fn get_eligible_preset_ids(scan: &Value, group: GroupKey, tier: &str) -> Vec<String> {
    let raw = get_preset_tier_ids(scan, group, tier);
    match group {
        GroupKey::Performance => {
            let map: HashMap<&str, &Value> = j_arr(scan, &["performance"]).iter().map(|x| (j_str(x, &["id"]), x)).collect();
            raw.into_iter().filter(|id| map.get(id.as_str()).is_some_and(|x| !j_bool(x, &["applied"]))).collect()
        }
        GroupKey::Tweaks => {
            let map: HashMap<&str, &Value> = j_arr(scan, &["tweaks"]).iter().map(|x| (j_str(x, &["id"]), x)).collect();
            raw.into_iter().filter(|id| map.get(id.as_str()).is_some_and(|x| !j_bool(x, &["applied"]))).collect()
        }
        GroupKey::Bloat => {
            let map: HashMap<&str, &Value> = j_arr(scan, &["bloat"]).iter().map(|x| (j_str(x, &["id"]), x)).collect();
            raw.into_iter().filter(|id| map.get(id.as_str()).is_some_and(|x| j_bool(x, &["installed"]))).collect()
        }
        _ => Vec::new(),
    }
}

fn sets_equal_vec(set: &BTreeSet<String>, list: &[String]) -> bool {
    set.len() == list.len() && list.iter().all(|id| set.contains(id))
}

pub fn detect_preset_tier(
    scan: Option<&Value>,
    sel: &SelectionState,
    intent: &PresetIntent,
    group: GroupKey,
) -> &'static str {
    let Some(scan) = scan else { return "off" };
    let tiers: &[&'static str] = match group {
        GroupKey::Performance => &["safe", "recommended", "gaming", "advanced", "off"],
        GroupKey::Tweaks => &["basic", "recommended", "advanced", "off"],
        GroupKey::Bloat => &["recommended", "advanced", "off"],
        _ => return "off",
    };
    let set = sel.set_ref(group);
    if let Some(i) = intent.get(group) {
        if tiers.contains(&i) {
            let eligible = get_eligible_preset_ids(scan, group, i);
            if sets_equal_vec(set, &eligible) {
                return i;
            }
        }
    }
    if set.is_empty() {
        return "off";
    }
    for &tier in tiers {
        if tier == "off" {
            continue;
        }
        if sets_equal_vec(set, &get_eligible_preset_ids(scan, group, tier)) {
            return tier;
        }
    }
    "custom"
}

pub fn compute_goal_selections(scan: &Value, goal: HomeGoal) -> (SelectionState, PresetIntent) {
    let mut next = SelectionState::new();
    let mut intent = PresetIntent::default();
    match goal {
        HomeGoal::Balanced => {
            for id in get_eligible_preset_ids(scan, GroupKey::Performance, "recommended") { next.performance.insert(id); }
            for id in get_eligible_preset_ids(scan, GroupKey::Tweaks, "recommended") { next.tweaks.insert(id); }
            for id in get_eligible_preset_ids(scan, GroupKey::Bloat, "recommended") { next.bloat.insert(id); }
            for s in j_arr(scan, &["space"]) {
                if j_u64(s, &["size"]) > 0 && j_bool(s, &["recommended"]) {
                    next.space.insert(j_str(s, &["id"]).to_string());
                }
            }
            for c in j_arr(scan, &["edge", "components"]) {
                let id = j_str(c, &["id"]);
                if j_bool(c, &["installed"]) && j_bool(c, &["recommended"]) && id != "edge-webview2" {
                    next.edge.insert(id.to_string());
                }
            }
            intent.performance = Some("recommended");
            intent.tweaks = Some("recommended");
            intent.bloat = Some("recommended");
        }
        HomeGoal::Gaming => {
            for id in get_eligible_preset_ids(scan, GroupKey::Performance, "gaming") { next.performance.insert(id); }
            let tmap: HashMap<&str, &Value> = j_arr(scan, &["tweaks"]).iter().map(|x| (j_str(x, &["id"]), x)).collect();
            for &id in PRIVACY_PRESET_RECOMMENDED.iter().chain(std::iter::once(&"tweak-gamedvr")) {
                if tmap.get(id).is_some_and(|x| !j_bool(x, &["applied"])) {
                    next.tweaks.insert(id.to_string());
                }
            }
            for id in get_eligible_preset_ids(scan, GroupKey::Bloat, "recommended") { next.bloat.insert(id); }
            for s in j_arr(scan, &["space"]) {
                if j_u64(s, &["size"]) > 0 {
                    next.space.insert(j_str(s, &["id"]).to_string());
                }
            }
            intent.performance = Some("gaming");
            intent.tweaks = None;
            intent.bloat = Some("recommended");
        }
        HomeGoal::Privacy => {
            for id in get_eligible_preset_ids(scan, GroupKey::Tweaks, "advanced") { next.tweaks.insert(id); }
            let bmap: HashMap<&str, &Value> = j_arr(scan, &["bloat"]).iter().map(|x| (j_str(x, &["id"]), x)).collect();
            for &id in PRIVACY_GOAL_APPS {
                if bmap.get(id).is_some_and(|x| j_bool(x, &["installed"])) {
                    next.bloat.insert(id.to_string());
                }
            }
            intent.performance = Some("off");
            intent.tweaks = Some("advanced");
            intent.bloat = None;
        }
        HomeGoal::Cleanup => {
            for s in j_arr(scan, &["space"]) {
                if j_u64(s, &["size"]) > 0 {
                    next.space.insert(j_str(s, &["id"]).to_string());
                }
            }
            intent.performance = Some("off");
            intent.tweaks = Some("off");
            intent.bloat = Some("off");
        }
    }
    (next, intent)
}

pub fn prune_completed_selections(scan: &Value, sel: &mut SelectionState) {
    let edge_ok: HashSet<&str> = j_arr(scan, &["edge", "components"]).iter().filter(|c| j_bool(c, &["installed"])).map(|c| j_str(c, &["id"])).collect();
    sel.edge.retain(|id| edge_ok.contains(id.as_str()));

    let space_ok: HashSet<&str> = j_arr(scan, &["space"]).iter().filter(|s| j_u64(s, &["size"]) > 0).map(|s| j_str(s, &["id"])).collect();
    sel.space.retain(|id| space_ok.contains(id.as_str()));

    let bloat_ok: HashSet<&str> = j_arr(scan, &["bloat"]).iter().filter(|b| j_bool(b, &["installed"])).map(|b| j_str(b, &["id"])).collect();
    sel.bloat.retain(|id| bloat_ok.contains(id.as_str()));

    let perf_ok: HashSet<&str> = j_arr(scan, &["performance"]).iter().filter(|p| !j_bool(p, &["applied"])).map(|p| j_str(p, &["id"])).collect();
    sel.performance.retain(|id| perf_ok.contains(id.as_str()));

    let tweak_ok: HashSet<&str> = j_arr(scan, &["tweaks"]).iter().filter(|t| !j_bool(t, &["applied"])).map(|t| j_str(t, &["id"])).collect();
    sel.tweaks.retain(|id| tweak_ok.contains(id.as_str()));
}

pub fn recompute_live_subsystems(scan: &mut Value) {
    if j_get(scan, &["health"]).is_none() {
        return;
    }
    let perf_applied: HashMap<String, bool> = j_arr(scan, &["performance"])
        .iter()
        .map(|p| (j_str(p, &["id"]).to_string(), j_bool(p, &["applied"])))
        .collect();
    let perf_rec: HashMap<String, bool> = j_arr(scan, &["performance"])
        .iter()
        .map(|p| (j_str(p, &["id"]).to_string(), j_bool(p, &["recommended"])))
        .collect();

    let clamp = |v: f64| -> i64 { (v.round() as i64).clamp(0, 100) };

    let mut cpu_score = 100.0;
    let cpu_load = j_f64(scan, &["health", "cpu", "loadPct"]).unwrap_or(0.0);
    if cpu_load >= 85.0 { cpu_score -= 20.0; } else if cpu_load >= 70.0 { cpu_score -= 10.0; }
    let power_plan = first_non_empty(&[
        j_str(scan, &["health", "os", "powerPlan"]),
        j_str(scan, &["system", "powerPlan"]),
    ]).to_ascii_lowercase();
    if perf_rec.get("perf-powerplan").copied().unwrap_or(false) && !power_plan.contains("ultimate") && !power_plan.contains("high") {
        cpu_score -= 15.0;
    }
    for id in ["perf-throttling", "perf-win32prio", "perf-timer", "perf-network-nagle", "perf-mouse-raw"] {
        if perf_rec.get(id).copied().unwrap_or(false) && !perf_applied.get(id).copied().unwrap_or(false) {
            cpu_score -= 4.0;
        }
    }
    let cpu_score = clamp(cpu_score);

    let mut gpu_score = 100.0;
    let gm = resolve_gpu_metrics(scan);
    if let Some(temp) = gm.temp_c {
        if temp >= 88.0 { gpu_score -= 35.0; } else if temp >= 80.0 { gpu_score -= 18.0; } else if temp >= 72.0 { gpu_score -= 8.0; }
    }
    if let (Some(used), Some(total)) = (gm.vram_used_mb, gm.vram_total_mb) {
        if total > 0.0 {
            let ratio = used / total;
            if ratio >= 0.9 { gpu_score -= 15.0; } else if ratio >= 0.8 { gpu_score -= 8.0; }
        }
    }
    for id in ["perf-hags", "perf-gpu-prio", "perf-transparency"] {
        if perf_rec.get(id).copied().unwrap_or(false) && !perf_applied.get(id).copied().unwrap_or(false) {
            gpu_score -= 8.0;
        }
    }
    let gpu_score = clamp(gpu_score);

    let mut mem_score = 100.0;
    let ram_pct = j_f64(scan, &["health", "memory", "usedPct"]).unwrap_or(0.0);
    if ram_pct >= 92.0 { mem_score -= 35.0; }
    else if ram_pct >= 85.0 { mem_score -= 22.0; }
    else if ram_pct >= 75.0 { mem_score -= 12.0; }
    else if ram_pct >= 65.0 { mem_score -= 5.0; }
    if j_f64(scan, &["health", "memory", "nonPagedPoolMB"]).unwrap_or(0.0) > 1024.0 {
        mem_score -= 12.0;
    }
    for id in ["perf-svchost", "perf-ndu", "perf-sysmain", "perf-startup-edge", "perf-startup-bloat"] {
        if perf_rec.get(id).copied().unwrap_or(false) && !perf_applied.get(id).copied().unwrap_or(false) {
            mem_score -= 5.0;
        }
    }
    let mem_score = clamp(mem_score);

    let mut stor_score = 100.0;
    let d_health = first_non_empty(&[
        j_str(scan, &["health", "storage", "healthStatus"]),
        j_str(scan, &["hardware", "storage", "healthStatus"]),
        "Healthy",
    ]);
    if !d_health.is_empty() && d_health != "Healthy" {
        stor_score -= 45.0;
    }
    let d_used = j_f64(scan, &["health", "storage", "usedPct"]).unwrap_or(0.0);
    if d_used >= 95.0 { stor_score -= 35.0; }
    else if d_used >= 90.0 { stor_score -= 22.0; }
    else if d_used >= 80.0 { stor_score -= 12.0; }
    else if d_used >= 70.0 { stor_score -= 5.0; }
    if perf_rec.get("perf-ntfs").copied().unwrap_or(false) && !perf_applied.get("perf-ntfs").copied().unwrap_or(false) {
        stor_score -= 8.0;
    }
    let cache_gb = j_f64(scan, &["health", "storage", "junkBytes"])
        .or_else(|| j_f64(scan, &["health", "os", "junkBytes"]))
        .unwrap_or(0.0)
        / (1024.0 * 1024.0 * 1024.0);
    if cache_gb > 2.0 { stor_score -= 8.0; } else if cache_gb > 0.5 { stor_score -= 4.0; }
    let stor_score = clamp(stor_score);

    let clean_score = j_f64(scan, &["health", "subsystems", "cleanliness"]).unwrap_or(90.0).round() as i64;
    let priv_score = j_f64(scan, &["health", "subsystems", "privacy"]).unwrap_or(90.0).round() as i64;
    let overall = clamp((cpu_score + gpu_score + mem_score + stor_score + clean_score + priv_score) as f64 / 6.0);

    if let Some(health) = scan.get_mut("health").and_then(Value::as_object_mut) {
        health.insert(
            "subsystems".to_string(),
            json!({
                "cpu": cpu_score,
                "gpu": gpu_score,
                "memory": mem_score,
                "storage": stor_score,
                "cleanliness": clean_score,
                "privacy": priv_score,
            }),
        );
        health.insert("overallScore".to_string(), json!(overall));
    }
}

pub fn merge_telemetry_frame(scan: &mut Value, frame: &Value) {
    let prev_drives = j_get(scan, &["health", "storage", "drives"]).cloned();
    let frame_drives = j_get(frame, &["storage", "drives"]).and_then(Value::as_array);
    let has_frame_drives = frame_drives.is_some_and(|a| !a.is_empty());

    let prev_has_smi = j_bool(scan, &["health", "gpu", "hasLiveSmi"]);
    let frame_has_smi = j_bool(frame, &["gpu", "hasLiveSmi"]);
    let frame_has_pdh = j_f64(frame, &["gpu", "pdhLoadPct"]).is_some() || j_f64(frame, &["gpu", "pdhVramUsedMB"]).is_some();

    if let Some(health) = scan.get_mut("health").and_then(Value::as_object_mut) {
        merge_obj_field(health, "cpu", frame.get("cpu"));
        merge_obj_field(health, "memory", frame.get("memory"));
        merge_obj_field(health, "network", frame.get("network"));
        merge_obj_field(health, "storage", frame.get("storage"));
        if !has_frame_drives {
            if let Some(drives) = prev_drives {
                if let Some(st) = health.get_mut("storage").and_then(Value::as_object_mut) {
                    st.insert("drives".to_string(), drives);
                }
            }
        }
        if frame_has_smi || (frame_has_pdh && !prev_has_smi) {
            merge_obj_field(health, "gpu", frame.get("gpu"));
        }
        if let Some(tp) = frame.get("topProcesses").filter(|v| v.is_array()) {
            health.insert("topProcesses".to_string(), tp.clone());
        }
        if let Some(bat) = frame.get("battery") {
            health.insert("battery".to_string(), bat.clone());
        }
    }

    if let Some(sys) = scan.get_mut("system").and_then(Value::as_object_mut) {
        if let Some(u) = frame.get("memory").and_then(|m| m.get("usedMB")).filter(|v| v.is_number()) {
            sys.insert("ramUsedMB".to_string(), u.clone());
        }
        if let Some(f) = frame.get("memory").and_then(|m| m.get("freeMB")).filter(|v| v.is_number()) {
            sys.insert("ramFreeMB".to_string(), f.clone());
        }
        if let Some(pc) = frame.get("cpu").and_then(|c| c.get("processCount")).filter(|v| v.is_number()) {
            sys.insert("processCount".to_string(), pc.clone());
        }
        if let Some(tp) = frame.get("topProcesses").filter(|v| v.is_array()) {
            sys.insert("topRamProcs".to_string(), tp.clone());
        }
    }

    recompute_live_subsystems(scan);
}

fn merge_obj_field(target: &mut serde_json::Map<String, Value>, key: &str, src: Option<&Value>) {
    let Some(src_obj) = src.and_then(Value::as_object) else { return };
    let entry = target.entry(key.to_string()).or_insert_with(|| json!({}));
    if !entry.is_object() {
        *entry = json!({});
    }
    if let Some(dst_obj) = entry.as_object_mut() {
        for (k, v) in src_obj {
            dst_obj.insert(k.clone(), v.clone());
        }
    }
}

pub fn nice_scale_max(a: &[HistoryPoint], b: Option<&[HistoryPoint]>, floor: f64) -> f64 {
    let mut peak = 0.0f64;
    for pt in a {
        peak = peak.max(pt.val);
    }
    if let Some(sec) = b {
        for pt in sec {
            peak = peak.max(pt.val);
        }
    }
    let target = (peak * 1.15).max(floor);
    let exp = target.log10().floor();
    let base = 10f64.powf(exp);
    let norm = target / base;
    let nice_norm = if norm <= 1.0 {
        1.0
    } else if norm <= 2.0 {
        2.0
    } else if norm <= 2.5 {
        2.5
    } else if norm <= 5.0 {
        5.0
    } else {
        10.0
    };
    nice_norm * base
}

pub fn build_quick_find_matches(scan: Option<&Value>, query: &str) -> Vec<QuickFindMatch> {
    let q = query.trim().to_ascii_lowercase();
    let tokens: Vec<&str> = q.split_whitespace().collect();

    if tokens.is_empty() {
        let mut out = Vec::new();
        if let Some(s) = scan {
            let featured = [
                "perf-hags",
                "perf-svchost",
                "tweak-recall",
                "tweak-consumer-ads",
                "tweak-classic-menu",
                "perf-mouse-raw",
            ];
            for (group, path) in [
                (GroupKey::Performance, &["performance"][..]),
                (GroupKey::Tweaks, &["tweaks"][..]),
            ] {
                for item in j_arr(s, path) {
                    let id = j_str(item, &["id"]);
                    if featured.contains(&id) {
                        out.push(make_qf_item(s, group, item));
                    }
                }
            }
        }
        for page in QUICK_FIND_PAGES {
            out.push(QuickFindMatch::Page {
                tab_id: page.tab_id,
                title: page.title,
                subtitle: page.subtitle,
            });
        }
        return out;
    }

    let mut scored: Vec<(i32, String, QuickFindMatch)> = Vec::new();
    for page in QUICK_FIND_PAGES {
        let t_low = page.title.to_ascii_lowercase();
        let s_low = page.subtitle.to_ascii_lowercase();
        let hay = format!("{t_low} {s_low} {}", page.keywords.join(" "));
        if tokens.iter().all(|tok| hay.contains(tok)) {
            let mut sc = 0;
            for tok in &tokens {
                if t_low.contains(tok) { sc += 80; }
                if page.keywords.iter().any(|k| *k == *tok) { sc += 90; }
                if s_low.contains(tok) { sc += 20; }
            }
            scored.push((
                sc,
                page.title.to_string(),
                QuickFindMatch::Page {
                    tab_id: page.tab_id,
                    title: page.title,
                    subtitle: page.subtitle,
                },
            ));
        }
    }

    if let Some(s) = scan {
        for (group, path) in [
            (GroupKey::Performance, &["performance"][..]),
            (GroupKey::Tweaks, &["tweaks"][..]),
            (GroupKey::Bloat, &["bloat"][..]),
            (GroupKey::Edge, &["edge", "components"][..]),
            (GroupKey::Space, &["space"][..]),
        ] {
            for item in j_arr(s, path) {
                let meta = get_beginner_meta(item, group, s);
                let t_low = meta.title.to_ascii_lowercase();
                let s_low = meta.subtitle.to_ascii_lowercase();
                let hay = format!(
                    "{t_low} {s_low} {} {} {} {} {} {}",
                    meta.why.to_ascii_lowercase(),
                    meta.keywords.join(" "),
                    group.label().to_ascii_lowercase(),
                    j_str(item, &["name"]).to_ascii_lowercase(),
                    j_str(item, &["description"]).to_ascii_lowercase(),
                    j_str(item, &["id"]).to_ascii_lowercase(),
                );
                if !tokens.iter().all(|tok| hay.contains(tok)) {
                    continue;
                }
                let mut sc = 5;
                for tok in &tokens {
                    if t_low.split(|c: char| !c.is_alphanumeric()).any(|w| w == *tok) { sc += 120; }
                    else if t_low.contains(tok) { sc += 75; }
                    if meta.keywords.iter().any(|k| *k == *tok) { sc += 90; }
                    else if meta.keywords.iter().any(|k| k.contains(tok)) { sc += 50; }
                    if s_low.contains(tok) { sc += 24; }
                }
                let title_sort = meta.title.clone();
                scored.push((sc, title_sort, make_qf_item(s, group, item)));
            }
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().take(36).map(|(_, _, m)| m).collect()
}

fn make_qf_item(scan: &Value, group: GroupKey, item: &Value) -> QuickFindMatch {
    let meta = get_beginner_meta(item, group, scan);
    let size_bytes = match group {
        GroupKey::Bloat | GroupKey::Edge | GroupKey::Space => j_u64(item, &["size"]),
        _ => 0,
    };
    let size_part = if size_bytes > 0 {
        format!(" · {}", format_bytes(size_bytes))
    } else {
        String::new()
    };
    QuickFindMatch::Item {
        group_key: group,
        tab_id: group.tab_id(),
        id: j_str(item, &["id"]).to_string(),
        title: meta.title,
        subtitle: meta.subtitle,
        meta_label: format!("{} · {}{}", group.label(), meta.status_label, size_part),
        is_warn: meta.status_kind == StatusKind::Warn,
        is_applied: j_bool(item, &["applied"]) && matches!(group, GroupKey::Performance | GroupKey::Tweaks),
        is_checkbox: matches!(group, GroupKey::Bloat | GroupKey::Edge | GroupKey::Space),
    }
}

pub fn build_fallback_badges(scan: &Value) -> Vec<String> {
    let mut badges = Vec::new();
    let ff = j_str(scan, &["hardware", "formFactor"]);
    if !ff.is_empty() { badges.push(ff.to_string()); }
    if j_bool(scan, &["hardware", "cpu", "isX3D"]) { badges.push("3D V-Cache".to_string()); }
    if j_bool(scan, &["hardware", "cpu", "isHybrid"]) { badges.push("Hybrid P+E".to_string()); }
    if let Some(disc) = j_get(scan, &["hardware", "gpu", "isDiscrete"]).and_then(Value::as_bool) {
        badges.push(if disc { "Discrete GPU" } else { "Integrated GPU" }.to_string());
    }
    let bus = j_str(scan, &["hardware", "storage", "osBusType"]);
    if !bus.is_empty() { badges.push(bus.to_string()); }
    let pp = j_str(scan, &["health", "os", "powerPlan"]);
    if !pp.is_empty() { badges.push(pp.to_string()); }
    badges.truncate(5);
    badges
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_71_unique_entries() {
        let ids: HashSet<&str> = BEGINNER_CATALOG.iter().map(|e| e.id).collect();
        assert_eq!(BEGINNER_CATALOG.len(), 71);
        assert_eq!(ids.len(), 71);
    }

    #[test]
    fn formats_sizes_and_rates() {
        assert_eq!(format_bytes(0), "0 MB");
        assert_eq!(format_bytes(1024 * 1024 * 1024 * 2), "2.00 GB");
        assert_eq!(format_bytes(1024 * 1024 * 50), "50 MB");
        assert_eq!(format_uptime(1505), "1d 1h");
        assert_eq!(format_clock_ghz(3600.0), "3.60 GHz");
        assert_eq!(format_rate_kbps(2048.0), "2.0 MB/s");
    }

    #[test]
    fn impact_preview_excludes_non_recommended_space() {
        let scan = json!({
            "performance": [{ "id": "perf-hags", "recommended": true, "applied": false }],
            "tweaks": [{ "id": "tweak-ad-id", "recommended": true, "applied": true }],
            "edge": { "components": [] },
            "bloat": [],
            "space": [
                { "id": "space-logs", "recommended": false, "size": 4_294_967_296u64 },
                { "id": "space-temp", "recommended": true, "size": 0 }
            ]
        });
        let preview = compute_impact_preview(Some(&scan), &SelectionState::new());
        // 0 perf (0) + 1/1 tweak (30) + 0 edge (15) + 0 rec space (10) = 55
        assert_eq!(preview.current_score, 55);
    }

    #[test]
    fn webview2_unlocked_in_native_meta() {
        let scan = json!({ "system": { "hostedInWebView2": false } });
        let item = json!({ "id": "edge-webview2", "installed": true, "recommended": false, "size": 1_200_000_000u64 });
        let meta = get_beginner_meta(&item, GroupKey::Edge, &scan);
        assert_eq!(meta.status_label, "Heads up");
        assert!(meta.subtitle.contains("Unlocked"));
    }
}
