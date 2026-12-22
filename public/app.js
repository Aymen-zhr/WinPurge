(() => {
  'use strict';

  /* ==========================================================================
     State
     ========================================================================== */
  let scanData = null;
  let initialDefaultsApplied = false;
  let activeJobTimer = null;
  let flushResetTimer = null;
  let upgradePollTimer = null;
  let elevatePollTimer = null;

  let sessionToken = '';
  let sessionTokenPromise = null;
  let serverIsAdmin = null;

  let supportsLiveStream = false;
  let telemetryEventSource = null;
  let sseHasConnected = false;
  let lastHealthSampleStamp = '';

  const MAX_HISTORY = 60;
  const healthHistory = {
    cpu: [],
    gpuLoad: [],
    gpuTemp: [],
    ram: [],
    diskRead: [],
    diskWrite: [],
    netRx: [],
    netTx: [],
    bat: []
  };

  let activeHealthDevice = 'cpu';
  const chartRegistry = new Map();
  let hoveredChart = null; // { chartId, clientX }

  const selected = {
    edge: new Set(),
    space: new Set(),
    bloat: new Set(),
    performance: new Set(),
    tweaks: new Set()
  };

  const TAB_ORDER = [
    'tab-home',
    'tab-health',
    'tab-perf',
    'tab-tweaks',
    'tab-bloat',
    'tab-edge',
    'tab-space',
    'tab-settings'
  ];
  let activeTabId = 'tab-home';
  let activeTransitionSeq = 0;
  let dockExitSeq = 0;
  let lastRunContext = null;

  let bloatSearchQuery = '';
  let showInstalledOnly = true;

  let activeHomeGoal = null;
  const presetIntent = {
    performance: null,
    tweaks: null,
    bloat: null
  };
  const counterState = new WeakMap();

  /* ==========================================================================
     Beginner Plain-English Catalog (all scan.ps1 IDs)
     ========================================================================== */
  const BEGINNER_CATALOG = {
    // Performance (18)
    'perf-hags': {
      title: 'Let your GPU manage its own memory (Hardware GPU Scheduling)',
      subtitle: 'Reduces stutter in modern games · Safe for all PCs',
      why: 'Lets your graphics card schedule its own video memory instead of waiting on the CPU. Helps smooth out modern DirectX 12 games and unlocks DLSS Frame Generation on RTX cards.',
      tier: 'Recommended',
      keywords: ['fps', 'stutter', 'gpu', 'graphics', 'hags', 'smooth', 'dlss', 'vram', 'lag']
    },
    'perf-mpo': {
      title: 'Fix screen flicker & alt-tab black screens (Disable MPO)',
      subtitle: 'Troubleshooting fix only · May add tiny latency in borderless games',
      why: 'Multi-Plane Overlay helps borderless games stay responsive, so keep this off unless you see flickering browsers, driver crashes, or slow alt-tabbing.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['flicker', 'black screen', 'alt tab', 'mpo', 'dwm', 'stutter', 'gpu', 'troubleshoot']
    },
    'perf-gpu-prio': {
      title: 'Prioritize games for smoother frame rates',
      subtitle: 'Gives active games higher CPU and GPU priority · Safe for all PCs',
      why: 'Tells Windows to give games top scheduling priority over background tasks, which helps prevent random frame drops during intense moments.',
      tier: 'Recommended',
      keywords: ['fps', 'gaming', 'priority', 'mmcss', 'frame drops', '1% lows', 'stutter', 'lag']
    },
    'perf-transparency': {
      title: 'Turn off taskbar & window blur effects',
      subtitle: 'Frees a little GPU & video memory · Windows look becomes solid',
      why: 'Stops Windows from constantly drawing frosted glass blur behind menus and windows. Great on older GPUs or laptops; skip if you love the translucent look.',
      tier: 'Recommended',
      keywords: ['blur', 'acrylic', 'mica', 'transparency', 'dwm', 'vram', 'gpu', 'fps', 'visuals']
    },
    'perf-fso': {
      title: 'Turn off Windows Fullscreen Optimizations',
      subtitle: 'Older DX9/DX11 games only · Modern games run better with it on',
      why: 'Windows 11 uses Fullscreen Optimizations for fast alt-tabbing and variable refresh rate (G-Sync/FreeSync). Only flip this on if an older game stutters in fullscreen.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['fullscreen', 'fso', 'dx9', 'dx11', 'old games', 'gsync', 'vrr', 'stutter', 'fps']
    },
    'perf-svchost': {
      title: 'Combine background Windows services to save RAM',
      subtitle: 'Merges dozens of tiny helper processes · Safe for PCs with 8 GB+ RAM',
      why: 'By default Windows splits background services into 80+ separate processes. Merging them cuts wasted idle memory without removing any features.',
      tier: 'Recommended',
      keywords: ['ram', 'memory', 'svchost', 'background', 'processes', 'idle', 'slow']
    },
    'perf-ndu': {
      title: 'Stop the Windows network usage memory leak (Ndu)',
      subtitle: 'Prevents RAM slowly filling up over long sessions · Safe for all PCs',
      why: 'Disables an old network-data tracking driver known to slowly leak kernel memory when your PC stays on for days. Your internet keeps working normally.',
      tier: 'Recommended',
      keywords: ['ram', 'memory leak', 'ndu', 'pool', 'slow', 'uptime', 'network']
    },
    'perf-sysmain': {
      title: 'Stop Windows preloading unused apps into RAM (SysMain)',
      subtitle: 'Frees RAM & cuts SSD background reads · Keep on for mechanical HDDs',
      why: 'SysMain guesses what apps you might open and keeps them in memory. On fast SSDs it just eats RAM and writes to disk; on older spinning hard drives it actually helps.',
      tier: 'Recommended',
      keywords: ['ram', 'ssd', 'sysmain', 'superfetch', 'disk', '100%', 'background', 'memory']
    },
    'perf-startup-edge': {
      title: 'Stop Edge & Chrome from preloading at startup',
      subtitle: 'Frees ~350–500 MB of boot RAM · Browsers still open normally',
      why: 'Removes hidden auto-launch entries that silently start browsers in the background every time you sign in. Clicking the browser icon still works just as fast.',
      tier: 'Recommended',
      keywords: ['ram', 'boot', 'startup', 'edge', 'chrome', 'brave', 'slow startup', 'background']
    },
    'perf-startup-bloat': {
      title: 'Remove unnecessary background tray updaters at startup',
      subtitle: 'Faster login & less background clutter · Apps still work when opened',
      why: 'Stops detected third-party tray helpers from running automatically at Windows login. You can still launch those apps normally whenever you need them.',
      tier: 'Recommended',
      keywords: ['boot', 'startup', 'tray', 'slow', 'ram', 'background', 'login']
    },
    'perf-wsearch': {
      title: 'Pause background file search indexing (WSearch)',
      subtitle: 'Stops constant disk activity & saves ~120 MB RAM · File search gets slower',
      why: 'Turns off background content indexing. Searching by filename still works, though finding text inside lots of documents or emails will be noticeably slower.',
      tier: 'Advanced',
      keywords: ['search', 'indexer', 'wsearch', 'disk', '100%', 'ram', 'ssd', 'cpu']
    },
    'perf-powerplan': {
      title: 'Tune Windows power plan for faster CPU response',
      subtitle: 'Ultimate Performance on desktops · Battery-safe AC tweak on laptops',
      why: 'Keeps your processor ready to boost instantly instead of sleeping aggressively. On laptops WinPurge automatically keeps Balanced mode on battery so you do not drain it.',
      tier: 'Recommended',
      keywords: ['cpu', 'power', 'ultimate', 'fps', 'boost', 'lag', 'battery', 'laptop', 'speed']
    },
    'perf-throttling': {
      title: 'Remove Windows background network & CPU throttling',
      subtitle: 'Lower ping spikes & smoother gaming · Safe for voice chat and audio',
      why: 'Lowers the CPU slice Windows reserves for background tasks from 20% to 10% and turns off multimedia network throttling so online games stay responsive.',
      tier: 'Recommended',
      keywords: ['ping', 'lag', 'network', 'cpu', 'throttling', 'fps', 'gaming', 'latency', 'online']
    },
    'perf-win32prio': {
      title: 'Give your active window extra CPU responsiveness',
      subtitle: 'Snappier foreground apps & tighter frame pacing · Safe for all PCs',
      why: 'Adjusts how Windows divides CPU time so the game or app currently in front gets faster bursts of attention over apps sitting behind it.',
      tier: 'Recommended',
      keywords: ['cpu', 'fps', 'frametime', 'lag', 'stutter', 'responsive', 'gaming', 'latency']
    },
    'perf-timer': {
      title: 'Enable high-precision Windows game timer',
      subtitle: 'Steadier frame times in games · Slightly higher idle power draw on laptops',
      why: 'Lets Windows honor 0.5 ms precision timer requests across all threads so frame pacing stays smoother in fast-paced games. Desktop PCs benefit most.',
      tier: 'Recommended',
      keywords: ['timer', 'fps', 'latency', 'stutter', 'frametime', 'gaming', 'battery', 'input lag']
    },
    'perf-ntfs': {
      title: 'Reduce unnecessary drive timestamp writes (NTFS)',
      subtitle: 'Less background SSD wear & slightly faster file access · Safe for all PCs',
      why: 'Stops Windows from updating a "last accessed" timestamp every time a file is read and turns off old 1990s MS-DOS short filenames.',
      tier: 'Recommended',
      keywords: ['ssd', 'disk', 'storage', 'ntfs', 'speed', 'wear', 'fast', 'space']
    },
    'perf-network-nagle': {
      title: 'Send online game packets immediately (Disable Nagle)',
      subtitle: 'Reduces ping spikes on wired Ethernet · Skipped automatically on Wi-Fi',
      why: 'Normally Windows waits briefly to bundle tiny network packets together. Turning that delay off helps wired online games feel snappier without hurting downloads.',
      tier: 'Recommended',
      keywords: ['ping', 'lag', 'network', 'nagle', 'ethernet', 'tcp', 'latency', 'gaming', 'online']
    },
    'perf-mouse-raw': {
      title: 'Turn off mouse acceleration (1:1 Raw Aim)',
      subtitle: 'Predictable aim for FPS games · Changes how fast your cursor feels',
      why: 'Disables "Enhance pointer precision" so moving your mouse the same distance always moves the cursor the same amount. Great for muscle memory, though it feels different at first.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['mouse', 'aim', 'fps', 'acceleration', 'cursor', 'pointer', 'raw', 'gaming', 'sensitivity']
    },

    // Privacy (12)
    'tweak-copilot': {
      title: 'Turn off Windows Copilot & hide taskbar AI button',
      subtitle: 'Removes Copilot sidebar & background AI prompts · Safe for all PCs',
      why: 'Hides the Copilot AI button and disables its policy hooks across Windows. You can still use AI websites in your browser whenever you want.',
      tier: 'Recommended',
      keywords: ['ai', 'copilot', 'taskbar', 'privacy', 'sidebar', 'clutter', 'ram']
    },
    'tweak-recall': {
      title: 'Stop Windows from recording AI screen snapshots (Recall)',
      subtitle: 'Blocks automatic desktop screenshot history · Best for privacy',
      why: 'Prevents Windows 11 from saving periodic AI screenshots of what is on your screen. Keeps your passwords, chats, and work strictly off the snapshot timeline.',
      tier: 'Recommended',
      keywords: ['ai', 'recall', 'screenshots', 'snapshots', 'privacy', 'spying', 'tracking']
    },
    'tweak-telemetry': {
      title: 'Turn off Windows diagnostic tracking & telemetry',
      subtitle: 'Stops background usage reports to Microsoft · Safe for all PCs',
      why: 'Sets diagnostic data collection to its lowest allowed level and stops the DiagTrack background service from phoning home while you use your PC.',
      tier: 'Recommended',
      keywords: ['privacy', 'telemetry', 'tracking', 'spying', 'diagtrack', 'data', 'cpu', 'network']
    },
    'tweak-bing-start': {
      title: 'Make Start menu search fast & local (No Bing web results)',
      subtitle: 'Stops web search clutter & typing lag in Start · Safe for all PCs',
      why: 'Keeps Start menu searches strictly on your PC so pressing the Windows key finds your apps and files instantly instead of sending every keystroke to Bing.',
      tier: 'Recommended',
      keywords: ['bing', 'search', 'start menu', 'ads', 'privacy', 'lag', 'slow', 'web']
    },
    'tweak-consumer-ads': {
      title: 'Block Start menu ads & silent promo app installs',
      subtitle: 'Stops Candy Crush/TikTok-style auto-installs & tips · Safe for all PCs',
      why: 'Prevents Windows from quietly installing sponsored games, showing lock-screen promotions, or adding "Suggested" ads inside the Start menu.',
      tier: 'Recommended',
      keywords: ['ads', 'promo', 'candy crush', 'start menu', 'lock screen', 'tips', 'bloat', 'privacy']
    },
    'tweak-widgets': {
      title: 'Turn off taskbar Widgets & MSN news feed',
      subtitle: 'Stops clickbait news & saves ~180 MB RAM · Removes taskbar weather icon',
      why: 'Disables the taskbar Widgets panel that runs hidden WebView2 browser processes in the background just to show MSN headlines and ads.',
      tier: 'Advanced',
      keywords: ['widgets', 'news', 'msn', 'ads', 'ram', 'taskbar', 'weather', 'background']
    },
    'tweak-ad-id': {
      title: 'Turn off your Windows Advertising ID',
      subtitle: 'Stops apps tracking you for targeted ads · Safe for all PCs',
      why: 'Disables the unique tracking code Windows gives apps so they cannot build a profile of what you use across programs.',
      tier: 'Recommended',
      keywords: ['ads', 'tracking', 'privacy', 'advertising id', 'targeted']
    },
    'tweak-bg-apps': {
      title: 'Stop Microsoft Store apps running in the background',
      subtitle: 'Saves RAM & battery from idle background apps · Open apps still work',
      why: 'Prevents unused UWP/Store apps from waking up silently to sync or refresh data. Note: alarms or store app notifications may pause when closed.',
      tier: 'Recommended',
      keywords: ['ram', 'battery', 'background', 'store', 'apps', 'cpu', 'slow']
    },
    'tweak-gamedvr': {
      title: 'Turn off background GameDVR clip recording',
      subtitle: 'Reduces game stutter & GPU overhead · Skip if you record clips with Win+G',
      why: 'Turns off Windows always-on background screen recording buffer. Great for smooth FPS, unless you actively rely on Xbox Game Bar "Record what happened" clips.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['gamedvr', 'recording', 'clips', 'xbox', 'fps', 'stutter', 'gpu', 'win+g', 'gaming']
    },
    'tweak-classic-menu': {
      title: 'Restore the classic full right-click menu',
      subtitle: 'Skips "Show more options" for faster right-clicks · Safe to undo',
      why: 'Brings back the instant full Windows 10 right-click menu so Cut, Copy, Paste, and app actions appear immediately without an extra click.',
      tier: 'Advanced',
      keywords: ['right click', 'context menu', 'explorer', 'classic', 'slow', 'ui', 'show more options']
    },
    'tweak-file-ext': {
      title: 'Always show file extensions (.exe, .pdf, .jpg)',
      subtitle: 'Helps spot fake/unsafe files easily · Safe for all PCs',
      why: 'Shows the real ending of every filename so a disguised program like "invoice.pdf.exe" can never trick you by looking like a document.',
      tier: 'Recommended',
      keywords: ['file', 'extension', 'explorer', 'security', 'safety', 'exe', 'pdf']
    },
    'tweak-hibernation': {
      title: 'Turn off Hibernation to reclaim disk space',
      subtitle: 'Frees several GB of hiberfil.sys · Skip on laptops if you rely on Hibernate',
      why: 'Deletes the hidden hiberfil.sys file that reserves gigabytes on your OS drive. Fast Startup also turns off, though SSD boots stay very fast.',
      tier: 'Advanced',
      keywords: ['space', 'disk', 'storage', 'hibernation', 'hiberfil', 'gb', 'laptop', 'battery']
    },

    // Microsoft Edge (6)
    'edge-browser': {
      title: 'Uninstall Microsoft Edge browser',
      subtitle: 'Removes the main Edge browser & taskbar pins · Your other browsers stay safe',
      why: 'Removes the Edge browser application and shortcuts. Make sure you already have Chrome, Firefox, or Brave installed before removing it.',
      tier: 'Recommended',
      keywords: ['edge', 'browser', 'uninstall', 'space', 'bloat', 'microsoft']
    },
    'edge-core': {
      title: 'Delete leftover EdgeCore duplicate engine files',
      subtitle: 'Frees duplicate Chromium files normal uninstallers leave behind',
      why: 'Cleans up the hidden EdgeCore folder in Program Files (x86) that often sits there wasting hundreds of MB even after Edge is uninstalled.',
      tier: 'Recommended',
      keywords: ['edge', 'edgecore', 'space', 'disk', 'storage', 'leftover', 'mb', 'gb']
    },
    'edge-update': {
      title: 'Stop Edge auto-update services & scheduled tasks',
      subtitle: 'Stops background updater daemons from quietly returning Edge',
      why: 'Disables the 3 Edge updater services and scheduled tasks so they stop checking in the background and reinstalling the browser.',
      tier: 'Recommended',
      keywords: ['edge', 'update', 'service', 'ram', 'background', 'startup']
    },
    'edge-userdata': {
      title: 'Clean Edge profile cache & shopping telemetry data',
      subtitle: 'Removes cached MSN/Shopping files · Deletes saved Edge browsing data',
      why: 'Purges local Edge cache folders, preloaded MSN cards, and crash reports. Skip if you have bookmarks or passwords stored only in Edge.',
      tier: 'Recommended',
      keywords: ['edge', 'cache', 'space', 'userdata', 'shopping', 'bing', 'msn', 'privacy']
    },
    'edge-lock': {
      title: 'Block Windows Update from reinstalling Edge',
      subtitle: 'Adds safe registry policy locks · Reversible anytime',
      why: 'Tells Windows Update not to silently push Microsoft Edge back onto your PC during future monthly updates.',
      tier: 'Recommended',
      keywords: ['edge', 'lock', 'reinstall', 'windows update', 'block', 'policy']
    },
    'edge-webview2': {
      title: 'Remove Edge WebView2 shared runtime',
      subtitle: 'Keep unchecked if apps on your PC need embedded web login views',
      why: 'WebView2 frees ~1.7 GB, but several desktop apps (Xbox app, Discord login helpers, Widgets, Office add-ins) depend on it to show built-in web screens.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['edge', 'webview2', 'space', 'warning', 'login', 'xbox', 'widgets', 'risky']
    },

    // Storage Caches (10)
    'space-d3dscache': {
      title: 'DirectX game shader cache',
      subtitle: 'Safe to clear · Active games automatically rebuild needed shaders',
      why: 'Clears old compiled graphics shaders left behind by games you may no longer play. Your games will quietly rebuild only the ones they still use.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'shader', 'directx', 'games', 'cache', 'clean']
    },
    'space-nvidia': {
      title: 'GPU driver & shader cache',
      subtitle: 'Clears leftover GPU installer packs & stale shaders · Safe to clear',
      why: 'Removes accumulated NVIDIA, AMD, or Intel shader caches and downloaded driver installers that sit idle after updates.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'gpu', 'nvidia', 'amd', 'intel', 'shader', 'cache']
    },
    'space-recyclebin': {
      title: 'Empty the Recycle Bin',
      subtitle: 'Permanently removes files you already deleted',
      why: 'Frees up space taken by files sitting in C:\\$Recycle.Bin. Double-check you do not need to restore anything from the Recycle Bin first.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'recycle bin', 'trash', 'deleted', 'clean']
    },
    'space-winupdate': {
      title: 'Leftover Windows Update downloads',
      subtitle: 'Clears old update installers · Requires Administrator',
      why: 'Deletes downloaded update packages sitting inside SoftwareDistribution\\Download after updates have already finished installing.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'windows update', 'cache', 'admin', 'gb']
    },
    'space-devcaches': {
      title: 'Developer & installer caches (npm, pip, NuGet, Squirrel)',
      subtitle: 'Clears downloaded package archives · Safe to clear',
      why: 'Deletes cached installer tarballs and Python/Node package downloads. Future installs simply re-download whatever they actually need.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'npm', 'pip', 'nuget', 'dev', 'cache']
    },
    'space-temp': {
      title: 'Temporary system & app files',
      subtitle: 'Deletes stale temp folders · Personal files are untouched',
      why: 'Cleans out forgotten temporary unpack folders in %TEMP% and C:\\Windows\\Temp while skipping any files currently in use.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'temp', 'junk', 'clean', 'cache']
    },
    'space-logs': {
      title: 'Old Windows setup & servicing logs',
      subtitle: 'Clears CBS/Panther text logs · Requires Administrator',
      why: 'Removes old Windows upgrade and servicing log files that are only useful for troubleshooting past install errors.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'logs', 'cbs', 'panther', 'admin']
    },
    'space-dumps': {
      title: 'Crash dumps & error reports',
      subtitle: 'Removes old app crash snapshots · Safe to clear',
      why: 'Deletes queued Windows Error Reporting files and memory dump files left over from past app crashes.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'crash', 'dumps', 'wer', 'error', 'minidump']
    },
    'space-thumbs': {
      title: 'File Explorer thumbnail cache',
      subtitle: 'Rebuilds automatically as you browse folders · Safe to clear',
      why: 'Clears bloated preview thumbnail databases. Windows smoothly recreates fresh thumbnails for the folders you actually open.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'thumbnails', 'explorer', 'cache', 'images']
    },
    'space-prefetch': {
      title: 'Windows Prefetch & update sharing cache',
      subtitle: 'Clears old launch traces & peer-to-peer update cache · Needs Admin',
      why: 'Removes stale prefetch traces and Delivery Optimization update chunks saved for sharing updates on your network.',
      tier: 'Recommended',
      keywords: ['space', 'disk', 'storage', 'prefetch', 'delivery optimization', 'admin', 'cache']
    },

    // Preinstalled Apps (25)
    'onedrive-win32': {
      title: 'Microsoft OneDrive',
      subtitle: 'Removes cloud sync app & sidebar pin · Keep if you use OneDrive backup',
      why: 'Uninstalls the OneDrive client and frees ~660 MB of binaries. Skip this if your Desktop or Documents automatically sync to OneDrive.',
      tier: 'Recommended',
      keywords: ['onedrive', 'cloud', 'sync', 'space', 'ram', 'bloat', 'backup']
    },
    'outlook-new': {
      title: 'New Outlook for Windows',
      subtitle: 'Removes the ad-supported web-wrapper email app',
      why: 'Uninstalls Microsoft\'s newer WebView2 Outlook app that displays inbox ads. Webmail or classic Outlook stay unaffected.',
      tier: 'Recommended',
      keywords: ['outlook', 'mail', 'email', 'ads', 'bloat', 'microsoft']
    },
    'mail-calendar': {
      title: 'Legacy Windows Mail & Calendar',
      subtitle: 'Removes the retired built-in Mail & Calendar apps',
      why: 'Clears out the older Mail and Calendar packages that Microsoft deprecated in favor of webmail.',
      tier: 'Recommended',
      keywords: ['mail', 'calendar', 'email', 'bloat', 'legacy']
    },
    'get-help': {
      title: 'Microsoft Get Help',
      subtitle: 'Removes the built-in support chatbot window',
      why: 'Removes the Get Help helper app that mostly links out to Bing support articles.',
      tier: 'Recommended',
      keywords: ['help', 'support', 'chatbot', 'bing', 'bloat']
    },
    'people-app': {
      title: 'Microsoft People',
      subtitle: 'Removes the legacy contacts app',
      why: 'Removes the old Windows contacts integration that most users never open.',
      tier: 'Recommended',
      keywords: ['people', 'contacts', 'bloat', 'legacy']
    },
    'your-phone': {
      title: 'Phone Link',
      subtitle: 'Stops background phone sync · Keep if you text from your PC',
      why: 'Uninstalls Phone Link and stops its always-on background service. Skip if you pair your Android or iPhone to Windows.',
      tier: 'Recommended',
      keywords: ['phone', 'link', 'android', 'iphone', 'ram', 'background', 'bloat']
    },
    'cross-device': {
      title: 'Cross-Device Experience Host',
      subtitle: 'Removes companion mobile continuity background service',
      why: 'Companion package used for phone popups and sharing prompts. Safe to remove if you do not link mobile devices to Windows.',
      tier: 'Recommended',
      keywords: ['phone', 'cross device', 'mobile', 'background', 'bloat']
    },
    'copilot-app': {
      title: 'Microsoft Copilot app',
      subtitle: 'Removes the standalone Copilot AI app from Start & taskbar',
      why: 'Uninstalls the preinstalled Copilot AI web wrapper. You can still use Copilot or other AI tools in your browser anytime.',
      tier: 'Recommended',
      keywords: ['ai', 'copilot', 'assistant', 'bloat', 'taskbar', 'privacy']
    },
    'core-ai': {
      title: 'Windows 11 CoreAI & Recall components',
      subtitle: 'Removes built-in system AI & Recall background packages',
      why: 'Removes Windows 11 24H2 CoreAI workload components associated with Recall and local AI features.',
      tier: 'Recommended',
      keywords: ['ai', 'coreai', 'recall', 'privacy', 'bloat', '24h2']
    },
    'widgets-web': {
      title: 'Windows Widgets & MSN News feed',
      subtitle: 'Removes the taskbar news/weather feed that uses background RAM',
      why: 'Removes the WebExperience package powering the MSN news feed and taskbar Widgets board.',
      tier: 'Recommended',
      keywords: ['widgets', 'news', 'msn', 'ads', 'ram', 'weather', 'bloat']
    },
    'clipchamp': {
      title: 'Clipchamp video editor',
      subtitle: 'Removes the preinstalled freemium cloud video editor',
      why: 'Clears out Microsoft\'s bundled video editor. Reinstall from the Store anytime if you ever want it.',
      tier: 'Recommended',
      keywords: ['clipchamp', 'video', 'editor', 'bloat', 'space']
    },
    'bing-news': {
      title: 'MSN News / Microsoft Start',
      subtitle: 'Removes the preinstalled news feed app',
      why: 'Removes the bundled MSN news app filled with clickbait headlines and ads.',
      tier: 'Recommended',
      keywords: ['news', 'msn', 'bing', 'ads', 'bloat', 'start']
    },
    'bing-weather': {
      title: 'MSN Weather',
      subtitle: 'Removes the ad-supported preinstalled weather app',
      why: 'Clears out Microsoft\'s bundled weather app. Skip if you check forecasts inside it regularly.',
      tier: 'Recommended',
      keywords: ['weather', 'msn', 'bing', 'ads', 'bloat']
    },
    'office-hub': {
      title: 'Microsoft 365 (Office) promo hub',
      subtitle: 'Removes the subscription nag portal · Does not remove Word/Excel',
      why: 'Only removes the Microsoft 365 launcher/promo app. Installed desktop Word, Excel, and PowerPoint stay completely intact.',
      tier: 'Recommended',
      keywords: ['office', '365', 'ads', 'nag', 'promo', 'bloat']
    },
    'solitaire': {
      title: 'Microsoft Solitaire Collection',
      subtitle: 'Removes the preinstalled ad-supported card game',
      why: 'Uninstalls the bundled Solitaire game with ads and subscription prompts.',
      tier: 'Recommended',
      keywords: ['solitaire', 'game', 'ads', 'bloat']
    },
    'feedback-hub': {
      title: 'Windows Feedback Hub',
      subtitle: 'Removes Microsoft\'s diagnostic feedback reporter app',
      why: 'Uninstalls the Feedback Hub app used to submit logs and bug reports to Microsoft.',
      tier: 'Recommended',
      keywords: ['feedback', 'telemetry', 'privacy', 'bloat']
    },
    'maps-app': {
      title: 'Windows Maps',
      subtitle: 'Removes the deprecated built-in Bing Maps app',
      why: 'Removes the retired Windows Maps client. Most users rely on web maps instead.',
      tier: 'Recommended',
      keywords: ['maps', 'bing', 'bloat', 'legacy']
    },
    'teams-personal': {
      title: 'Microsoft Teams (personal chat)',
      subtitle: 'Removes consumer Teams that auto-starts at login',
      why: 'Removes the personal Teams chat app bundled with Windows. Work/School Teams installed separately is untouched.',
      tier: 'Recommended',
      keywords: ['teams', 'chat', 'startup', 'ram', 'bloat']
    },
    'zune-music': {
      title: 'Windows Media Player',
      subtitle: 'Optional · Keep if you use it to play local music or videos',
      why: 'Removes the built-in Windows Media Player app. Safe to skip if you do not have another player like VLC.',
      tier: 'Advanced',
      keywords: ['media', 'player', 'music', 'video', 'zune', 'optional']
    },
    'xbox-gaming-overlay': {
      title: 'Xbox Game Bar (Win+G overlay)',
      subtitle: 'Keep if you use PC Game Pass, Xbox party chat, or clips',
      why: 'Controls the Win+G gaming overlay and capture bar. Skip if you play Xbox or Game Pass games on PC.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['xbox', 'game bar', 'win+g', 'gaming', 'game pass', 'overlay']
    },
    'xbox-game-overlay': {
      title: 'Xbox Game Overlay helper',
      subtitle: 'Keep if you play Microsoft Store or Xbox games',
      why: 'Helper service used by Xbox UWP titles and overlays. Leave unchecked if you use Game Pass.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['xbox', 'overlay', 'gaming', 'game pass']
    },
    'xbox-tcui': {
      title: 'Xbox Live in-game experience (TCUI)',
      subtitle: 'Keep if you play Microsoft Store or Game Pass titles',
      why: 'Provides Xbox Live popups and friend invites inside PC games from the Microsoft Store.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['xbox', 'live', 'gaming', 'game pass', 'tcui']
    },
    'xbox-identity': {
      title: 'Xbox Identity Provider (sign-in)',
      subtitle: 'Do not remove if you play any Xbox or Game Pass games',
      why: 'Handles Xbox Live sign-in for Game Pass, Forza, Halo, Minecraft, and Store games. Removing it can block games from signing in.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['xbox', 'login', 'sign in', 'minecraft', 'game pass', 'gaming']
    },
    'xbox-speech': {
      title: 'Xbox speech-to-text overlay',
      subtitle: 'Keep if you use voice transcription in Xbox party chat',
      why: 'Accessibility speech-to-text helper for Xbox party chat overlays.',
      tier: 'Heads up',
      headsUp: true,
      keywords: ['xbox', 'speech', 'voice', 'gaming', 'game pass']
    },
    'win-camera': {
      title: 'Windows Camera',
      subtitle: 'Optional · Keep if you use your laptop webcam app',
      why: 'Built-in Windows webcam viewer. Skip if you ever take quick photos or test your webcam.',
      tier: 'Advanced',
      keywords: ['camera', 'webcam', 'optional', 'photo']
    }
  };

  const PERF_PRESET_SAFE = [
    'perf-hags',
    'perf-gpu-prio',
    'perf-svchost',
    'perf-ndu',
    'perf-startup-edge',
    'perf-startup-bloat',
    'perf-ntfs'
  ];
  const PERF_PRESET_GAMING_EXTRA = [
    'perf-transparency',
    'perf-throttling',
    'perf-win32prio',
    'perf-timer',
    'perf-network-nagle',
    'perf-mouse-raw'
  ];
  const PERF_PRESET_ADVANCED_EXTRA = [
    'perf-wsearch',
    'perf-mpo',
    'perf-fso'
  ];

  const PRIVACY_PRESET_BASIC = [
    'tweak-consumer-ads',
    'tweak-ad-id',
    'tweak-bing-start',
    'tweak-file-ext'
  ];
  const PRIVACY_PRESET_RECOMMENDED = [
    'tweak-consumer-ads',
    'tweak-ad-id',
    'tweak-bing-start',
    'tweak-telemetry',
    'tweak-recall',
    'tweak-copilot',
    'tweak-bg-apps',
    'tweak-file-ext'
  ];
  const PRIVACY_PRESET_ADVANCED_EXTRA = [
    'tweak-widgets',
    'tweak-gamedvr',
    'tweak-classic-menu',
    'tweak-hibernation'
  ];

  const PRIVACY_GOAL_APPS = [
    'copilot-app',
    'core-ai',
    'widgets-web',
    'bing-news',
    'bing-weather'
  ];

  const RAM_SAVING_ESTIMATES_MB = {
    'perf-startup-edge': 350,
    'perf-sysmain': 220,
    'perf-wsearch': 120,
    'tweak-widgets': 180,
    'tweak-bg-apps': 160,
    'tweak-copilot': 90,
    'edge-update': 60,
    'your-phone': 60,
    'teams-personal': 180,
    'onedrive-win32': 110
  };

  function getBeginnerMeta(item, groupKey = '') {
    const id = String(item?.id || '');
    const entry = BEGINNER_CATALOG[id] || null;
    const isLaptop = scanData?.hardware?.formFactor === 'Laptop';
    const isHdd = scanData?.hardware?.storage?.osMediaType === 'HDD';
    const isWifi = scanData?.hardware?.network?.connectionType && scanData.hardware.network.connectionType !== 'Ethernet';

    const title = entry?.title || item?.name || id;
    let subtitle = entry?.subtitle || shortenDescription(item?.description || '');
    const why = entry?.why || String(item?.reason || item?.description || '').trim();
    const keywords = Array.isArray(entry?.keywords) ? entry.keywords : [];

    let isHeadsUp = Boolean(entry?.headsUp);
    if (id === 'tweak-hibernation' && isLaptop) {
      isHeadsUp = true;
      subtitle = 'Frees disk space · Skip on laptops if you use Hibernate with unsaved work';
    } else if (id === 'perf-sysmain' && isHdd) {
      isHeadsUp = true;
      subtitle = 'HDD detected · Keeping SysMain on is safer for spinning hard drives';
    } else if (id === 'perf-network-nagle' && isWifi) {
      subtitle = 'Ethernet tweak · Minimal effect on Wi-Fi connections';
    } else if (groupKey === 'performance' && !item?.recommended && !isHeadsUp && entry?.tier === 'Recommended') {
      subtitle = entry.subtitle;
    }

    const done = (groupKey === 'bloat' || groupKey === 'edge')
      ? !item?.installed
      : Boolean(item?.applied);

    let statusLabel = '';
    let statusKind = 'neutral'; // 'done' | 'warn' | 'advanced' | 'neutral'
    if (done) {
      statusLabel = (groupKey === 'bloat' || groupKey === 'edge') ? 'Removed' : 'Active';
      statusKind = 'done';
    } else if (isHeadsUp) {
      statusLabel = 'Heads up';
      statusKind = 'warn';
    } else if (groupKey === 'space') {
      statusLabel = item?.requiresAdmin ? 'Needs admin' : 'Recommended';
      statusKind = item?.requiresAdmin ? 'warn' : 'neutral';
    } else if (item?.recommended || entry?.tier === 'Recommended') {
      statusLabel = 'Recommended';
      statusKind = 'neutral';
    } else {
      statusLabel = 'Advanced';
      statusKind = 'advanced';
    }

    return { title, subtitle, why, statusLabel, statusKind, isHeadsUp, done, keywords };
  }

  function animateCounter(el, targetValue, { format = (v) => String(Math.round(v)), duration = 260 } = {}) {
    if (!el) return;
    const target = Number(targetValue);
    if (!Number.isFinite(target)) {
      el.textContent = format(0);
      return;
    }

    const prev = counterState.get(el);
    if (prev && prev.rafId) {
      cancelAnimationFrame(prev.rafId);
    }

    if (respectReducedMotion() || !prev || prev.value === target) {
      el.textContent = format(target);
      counterState.set(el, { value: target, rafId: 0 });
      return;
    }

    const startVal = prev.value;
    const startTime = performance.now();
    const state = { value: startVal, rafId: 0 };
    counterState.set(el, state);

    const step = (now) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const current = startVal + (target - startVal) * eased;
      state.value = current;
      el.textContent = format(t >= 1 ? target : current);
      if (t < 1) {
        state.rafId = requestAnimationFrame(step);
      } else {
        state.value = target;
        state.rafId = 0;
      }
    };
    state.rafId = requestAnimationFrame(step);
  }

  const hasNativeSwitch = 'switch' in HTMLInputElement.prototype;
  if (!hasNativeSwitch) {
    document.documentElement.classList.add('no-native-switch');
  }

  const CHECK_CIRCLE_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="m9 12 2 2 4-4" /></svg>';
  const ARROW_RIGHT_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>';
  const CHEVRON_DOWN_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>';
  const GROUP_ICON_SVGS = {
    gpu: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="3" /><path d="M6 12h4M8 10v4" /><circle cx="15.5" cy="11" r="0.8" fill="currentColor" /><circle cx="17.5" cy="13" r="0.8" fill="currentColor" /></svg>',
    ram: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="6" width="16" height="12" rx="2" /><path d="M8 6V3M12 6V3M16 6V3M8 21v-3M12 21v-3M16 21v-3M9 10h6v4H9z" /></svg>',
    cpu: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" /></svg>',
    other: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" /></svg>',
    apps: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1.5" /><rect x="14" y="4" width="6" height="6" rx="1.5" /><rect x="4" y="14" width="6" height="6" rx="1.5" /><rect x="14" y="14" width="6" height="6" rx="1.5" /></svg>'
  };
  const DIAG_OK_SVG =
    '<svg class="diag-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>';
  const DIAG_WARN_SVG =
    '<svg class="diag-icon tone-warn" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5 14 13H2Z" /><path d="M8 6.5v3" /><path d="M8 11.3v.1" /></svg>';
  const DIAG_DANGER_SVG =
    '<svg class="diag-icon tone-danger" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6" /><path d="M8 5v3.5" /><path d="M8 11v.1" /></svg>';

  function respectReducedMotion() {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  function syncSwitchStateLabel(input) {
    if (!input) return;
    if (!hasNativeSwitch) {
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-checked', String(Boolean(input.checked)));
    }
    const isApplied = input.dataset.applied === 'true';
    const nextText = isApplied
      ? (input.checked ? 'Re-apply' : 'Active')
      : (input.checked ? 'On' : 'Off');
    const labelMap = {
      chkHealthLive: 'lblHealthLiveState',
      chkShowInstalledOnly: 'lblInstalledOnlyState',
      chkRestorePoint: 'lblRestorePointState',
      chkShowTerminal: 'lblShowTerminalState',
      chkDryRun: 'lblDryRunState'
    };
    const labelId = labelMap[input.id];
    if (labelId) {
      const lbl = document.getElementById(labelId);
      if (lbl) lbl.textContent = nextText;
    }
    const siblingState = input.closest('.switch-control')?.querySelector('.switch-state');
    if (siblingState) {
      siblingState.textContent = nextText;
      siblingState.classList.toggle('is-on', nextText === 'On' || nextText === 'Re-apply');
    }
  }

  function formatClockGHz(mhz) {
    const n = Number(mhz);
    if (!Number.isFinite(n) || n <= 0) return '--';
    return `${(n / 1000).toFixed(2)} GHz`;
  }

  function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function syncAllStaticSwitches() {
    document.querySelectorAll('input[type="checkbox"][switch]').forEach(syncSwitchStateLabel);
  }

  /* ==========================================================================
     CSRF Session Token & Authenticated POST Helper
     ========================================================================== */
  async function ensureSessionToken() {
    if (sessionToken) return sessionToken;
    if (sessionTokenPromise) return sessionTokenPromise;

    sessionTokenPromise = (async () => {
      try {
        const res = await fetch('/api/session-token', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          const tok = data?.token || data?.sessionToken || '';
          if (tok) {
            sessionToken = String(tok);
            return sessionToken;
          }
        }
      } catch (_) {}

      try {
        const hRes = await fetch('/api/health', { cache: 'no-store' });
        if (hRes.ok) {
          const info = await hRes.json();
          const tok = info?.sessionToken || info?.token || '';
          if (tok) sessionToken = String(tok);
          if (typeof info?.isAdmin === 'boolean') serverIsAdmin = info.isAdmin;
        }
      } catch (_) {}
      return sessionToken;
    })().finally(() => {
      sessionTokenPromise = null;
    });

    return sessionTokenPromise;
  }

  async function apiPost(url, body = {}) {
    if (!sessionToken) {
      await ensureSessionToken();
    }
    const send = (tok) => fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WinPurge-Token': tok || '',
        'X-WinPurge-Host': isRunningInWebView2() ? 'webview2' : (isRunningInEdgeWindow() ? 'edge' : 'browser')
      },
      body: JSON.stringify(body ?? {})
    });
    let res = await send(sessionToken);
    if (res.status === 403) {
      sessionToken = '';
      const refreshed = await ensureSessionToken();
      if (refreshed) {
        res = await send(refreshed);
      }
    }
    return res;
  }

  /* ==========================================================================
     Native Dialog Helpers & Fallbacks
     ========================================================================== */
  let supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
      return false;
    }
    const probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = 'none';
    supportsDisplayTransition = getComputedStyle(probe).display === 'block';
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
  }

  async function closeTopLayer(dialog) {
    if (!dialog || !dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute('data-closing', '');
      const animations = dialog.getAnimations ? dialog.getAnimations({ subtree: true }) : [];
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((resolve) => setTimeout(resolve, 250))
        ]);
      }
      if (!dialog.hasAttribute('data-closing')) return;
      dialog.removeAttribute('data-closing');
    }
    dialog.close();
  }

  function initDialogFallbacks() {
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => {
          pressedOutside = isOutside(e, dialog);
        });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && isOutside(e, dialog)) {
            closeTopLayer(dialog);
          }
        });
      }
    }
  }

  /* ==========================================================================
     Theme Management
     ========================================================================== */
  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolved;
    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) colorSchemeMeta.content = resolved;
    try {
      localStorage.setItem('winpurge-theme', resolved);
    } catch (_) {}
    const darkRadio = document.getElementById('themeRadioDark');
    const lightRadio = document.getElementById('themeRadioLight');
    if (darkRadio) darkRadio.checked = resolved === 'dark';
    if (lightRadio) lightRadio.checked = resolved === 'light';
  }

  function initTheme() {
    let saved = 'dark';
    try {
      const v = localStorage.getItem('winpurge-theme');
      if (v === 'light' || v === 'dark') saved = v;
    } catch (_) {}
    applyTheme(saved);
  }

  /* ==========================================================================
     Formatting & Hardware Helpers
     ========================================================================== */
  function formatBytes(bytes) {
    const b = Number(bytes) || 0;
    if (b <= 0) return '0 MB';
    const gb = b / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
    const mb = b / (1024 * 1024);
    if (mb >= 1) return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
    const kb = b / 1024;
    return `${kb.toFixed(0)} KB`;
  }

  function formatMB(mb) {
    const n = Number(mb);
    if (!Number.isFinite(n) || n <= 0) return '0 MB';
    if (n >= 1024) return `${(n / 1024).toFixed(1)} GB`;
    return `${Math.round(n)} MB`;
  }

  function formatUptime(mins) {
    const total = Math.max(0, Number(mins) || 0);
    const days = Math.floor(total / 1440);
    const hours = Math.floor((total % 1440) / 60);
    const remMins = total % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${remMins}m`;
    return `${remMins}m`;
  }

  function formatRateKBps(kbps) {
    const k = Math.max(0, Number(kbps) || 0);
    if (k >= 1024) return `${(k / 1024).toFixed(1)} MB/s`;
    return `${Math.round(k)} KB/s`;
  }

  function formatRateMBps(mbps) {
    const m = Math.max(0, Number(mbps) || 0);
    if (m >= 100) return `${Math.round(m)} MB/s`;
    if (m >= 10) return `${m.toFixed(1)} MB/s`;
    return `${m.toFixed(2)} MB/s`;
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shortenDescription(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    // Strip inline registry paths/DWORD tokens from the collapsed 1-line summary; full text remains in the expander
    const cleaned = text
      .replace(/\s*\([^)]*(?:HKLM|HKCU|HKCR|REG_|DWORD|0x[0-9a-f]+|bcdedit|powercfg)[^)]*\)/gi, '')
      .replace(/\s*(?:Sets|Writes)\s+HK[A-Z_]+\\[^\s.,;]+[^.]*\.?/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return cleaned || text;
  }

  function shortCpuName(raw) {
    const text = String(raw || '').trim();
    if (!text) return 'Processor';
    return text
      .replace(/\b\d+th Gen Intel\(R\) Core\(TM\)\s*/i, '')
      .replace(/Intel\(R\) Core\(TM\)\s*/i, '')
      .replace(/Intel\(R\)\s*/i, '')
      .replace(/AMD Ryzen\s+/i, 'Ryzen ')
      .replace(/\s+\d+-Core Processor$/i, '')
      .replace(/\s+with Radeon.*$/i, '')
      .replace(/\s+CPU\s+@.*$/i, '')
      .replace(/\(R\)|\(TM\)/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || 'Processor';
  }

  function shortGpuName(raw) {
    const text = String(raw || '').trim();
    if (!text) return 'Graphics';
    return text
      .replace(/NVIDIA GeForce\s*/i, '')
      .replace(/AMD Radeon(?:\(TM\))?\s*/i, 'Radeon ')
      .replace(/Intel\(R\)\s*/i, 'Intel ')
      .replace(/\(R\)|\(TM\)/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || 'Graphics';
  }

  function formatCompactDisk(raw) {
    const text = String(raw || '').trim();
    if (!text) return 'System drive';
    return text
      .replace(/\s*\([^)]*\)\s*$/i, '')
      .replace(/\s*\((?:NVMe|SATA|SSD|HDD|M\.2)\)/gi, '')
      .replace(/\bNVMe\s+M\.2(?:\s+\d{4})?\b/gi, '')
      .replace(/\bM\.2(?:\s+\d{4})?\b/gi, '')
      .replace(/\bPCIe\s+Gen\s*\d(?:\.\d)?\s*(?:x\d)?\b/gi, '')
      .replace(/\bSSD\s+(?=\d+(?:\.\d+)?\s*(?:GB|TB)\b)/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || 'System drive';
  }

  function shortNicName(raw) {
    const text = String(raw || '').trim();
    if (!text) return 'Network';
    return text
      .replace(/\(R\)|\(TM\)/gi, '')
      .replace(/\bEthernet Connection\s*(?:\(\d+\)\s*)?/i, '')
      .replace(/\bGigabit Network Connection\b/i, 'GbE')
      .replace(/\bGigabit Ethernet Controller\b/i, 'GbE')
      .replace(/\bNetwork Connection\b/i, '')
      .replace(/\bPCIe\s+(?:GbE\s+)?Family Controller\b/i, 'GbE')
      .replace(/\b2\.5GbE\s+Family Controller\b/i, '2.5GbE')
      .replace(/\bFamily Controller\b/i, '')
      .replace(/\bWireless(?:-AC|-AX)?\s+Network Adapter\b/i, '')
      .replace(/\s+\d+MHz\b/i, '')
      .replace(/\s+#\d+$/i, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || 'Network';
  }

  function shortBoardName(raw) {
    const text = String(raw || '').trim();
    if (!text) return 'System board';
    return text.replace(/\s*\(MS-[^)]+\)/i, '').trim() || 'System board';
  }

  function getHardwareContext() {
    const sys = scanData?.system || {};
    const hw = scanData?.hardware || {};
    const h = scanData?.health || {};

    const cpuRaw = hw.cpu?.shortName || hw.cpu?.name || h.cpu?.name || sys.cpuName || '';
    const gpuRaw = hw.gpu?.shortName || hw.gpu?.name || h.gpu?.name || sys.gpuName || '';
    const diskRaw = hw.storage?.osDriveModel || h.storage?.model || sys.diskModel || '';
    const boardRaw = hw.boardName || sys.boardName || '';

    const ramTotalMB = Number(hw.ram?.totalMB || h.memory?.totalMB || sys.ramTotalMB) || 0;
    const ramTotalGB = hw.ram?.totalGB
      ? Math.round(Number(hw.ram.totalGB))
      : (ramTotalMB > 0 ? Math.max(1, Math.round(ramTotalMB / 1024)) : 0);
    const ramSpeed = Number(hw.ram?.speedMHz || h.memory?.speedMHz || sys.ramSpeedMHz) || 0;
    const ddrType = hw.ram?.ddrType || '';

    let ramLabel = '--';
    if (hw.ram?.configLabel) {
      ramLabel = hw.ram.configLabel;
    } else if (ramTotalGB > 0) {
      const hasNamedDdr = ddrType && ddrType !== 'RAM';
      const speedPart = hasNamedDdr && ramSpeed
        ? `${ddrType}-${ramSpeed}`
        : (hasNamedDdr ? ddrType : (ramSpeed ? `${ramSpeed} MHz` : 'RAM'));
      ramLabel = `${ramTotalGB} GB ${speedPart}`;
    }

    return {
      sys,
      hw,
      h,
      cpuShort: hw.cpu?.shortName ? hw.cpu.shortName : shortCpuName(cpuRaw),
      gpuShort: hw.gpu?.shortName ? hw.gpu.shortName : shortGpuName(gpuRaw),
      diskRaw,
      diskShort: formatCompactDisk(diskRaw),
      boardShort: shortBoardName(boardRaw),
      ramTotalMB,
      ramTotalGB,
      ramSpeed,
      ddrType,
      ramLabel,
      netAdapter: hw.network?.adapterName || h.network?.adapterName || h.network?.name || 'Network',
      osName: hw.os?.name || sys.osName || 'Windows',
      osBuild: hw.os?.build || sys.osBuild || '--'
    };
  }

  function resolveGpuMetrics(gpuObj, hwGpu) {
    const g = gpuObj || {};
    const hasLiveSmi = Boolean(g.hasLiveSmi);
    const tempC = hasLiveSmi && typeof g.tempC === 'number' ? g.tempC : null;
    const loadPct = typeof g.loadPct === 'number'
      ? g.loadPct
      : (typeof g.pdhLoadPct === 'number' ? g.pdhLoadPct : null);
    const vramUsedMB = typeof g.vramUsedMB === 'number'
      ? g.vramUsedMB
      : (typeof g.pdhVramUsedMB === 'number' ? g.pdhVramUsedMB : null);
    const vramTotalMB = (typeof g.vramTotalMB === 'number' && g.vramTotalMB > 0)
      ? g.vramTotalMB
      : ((typeof hwGpu?.vramMB === 'number' && hwGpu.vramMB > 0) ? hwGpu.vramMB : null);
    const isPdh = !hasLiveSmi && (typeof g.pdhLoadPct === 'number' || typeof g.pdhVramUsedMB === 'number');
    return { hasLiveSmi, isPdh, tempC, loadPct, vramUsedMB, vramTotalMB };
  }

  function scoreTone(score) {
    const n = Number(score) || 0;
    if (n >= 80) return 'ok';
    if (n >= 60) return 'warn';
    return 'danger';
  }

  /* ==========================================================================
     Selection Management
     ========================================================================== */
  function getTotalSelectionStats() {
    let edgeBytes = 0;
    let spaceBytes = 0;
    let bloatBytes = 0;

    (scanData?.edge?.components || []).forEach((c) => {
      if (selected.edge.has(c.id)) edgeBytes += Number(c.size) || 0;
    });
    (scanData?.space || []).forEach((s) => {
      if (selected.space.has(s.id)) spaceBytes += Number(s.size) || 0;
    });
    (scanData?.bloat || []).forEach((b) => {
      if (selected.bloat.has(b.id)) bloatBytes += Number(b.size) || 0;
    });

    const totalCount =
      selected.performance.size +
      selected.tweaks.size +
      selected.bloat.size +
      selected.edge.size +
      selected.space.size;

    return {
      totalCount,
      totalBytes: edgeBytes + spaceBytes + bloatBytes,
      edgeBytes,
      spaceBytes,
      bloatBytes
    };
  }

  function getImpactPreview() {
    const perfItems = scanData?.performance || [];
    const tweakItems = scanData?.tweaks || [];
    const edgeItems = scanData?.edge?.components || [];
    const spaceItems = scanData?.space || [];
    const bloatItems = scanData?.bloat || [];

    const { totalCount, totalBytes } = getTotalSelectionStats();

    // Exact scan.ps1 weights: Perf 45%, Privacy 30%, Edge 15%, Cache 10%
    const recPerf = perfItems.filter((p) => p.recommended);
    const curPerfApplied = recPerf.filter((p) => p.applied).length;
    const projPerfApplied = recPerf.filter((p) => p.applied || selected.performance.has(p.id)).length;
    const curPerfScore = recPerf.length > 0 ? (curPerfApplied / recPerf.length) * 45 : 45;
    const projPerfScore = recPerf.length > 0 ? (projPerfApplied / recPerf.length) * 45 : 45;

    const recTweaks = tweakItems.filter((t) => t.recommended);
    const curTweakApplied = recTweaks.filter((t) => t.applied).length;
    const projTweakApplied = recTweaks.filter((t) => t.applied || selected.tweaks.has(t.id)).length;
    const curTweakScore = recTweaks.length > 0 ? (curTweakApplied / recTweaks.length) * 30 : 30;
    const projTweakScore = recTweaks.length > 0 ? (projTweakApplied / recTweaks.length) * 30 : 30;

    const recEdge = edgeItems.filter((c) => c.recommended && c.installed);
    const curEdgeRem = recEdge.length;
    const projEdgeRem = recEdge.filter((c) => !selected.edge.has(c.id)).length;
    const curEdgeScore = curEdgeRem === 0 ? 15 : Math.max(0, 15 - curEdgeRem * 3);
    const projEdgeScore = projEdgeRem === 0 ? 15 : Math.max(0, 15 - projEdgeRem * 3);

    const calcCacheScore = (bytes) => {
      const gb = bytes / (1024 * 1024 * 1024);
      if (gb <= 0.25) return 10;
      if (gb >= 4.0) return 0;
      return Math.max(0, 10 * (1 - gb / 4.0));
    };
    const totalCacheBytes = spaceItems.reduce((sum, s) => sum + (Number(s.size) || 0), 0);
    const remCacheBytes = spaceItems.reduce((sum, s) => sum + (selected.space.has(s.id) ? 0 : (Number(s.size) || 0)), 0);
    const curCacheScore = calcCacheScore(totalCacheBytes);
    const projCacheScore = calcCacheScore(remCacheBytes);

    const clampScore = (v) => Math.min(100, Math.max(0, Math.round(v)));
    const currentScore = clampScore(curPerfScore + curTweakScore + curEdgeScore + curCacheScore);
    const projectedScore = clampScore(projPerfScore + projTweakScore + projEdgeScore + projCacheScore);

    // Conservative background RAM estimate from selected unapplied items
    let estRamMB = 0;
    const ramGB = Number(scanData?.hardware?.ram?.totalGB) || Math.round((Number(scanData?.system?.ramTotalMB) || 0) / 1024);
    const perfMap = new Map(perfItems.map((p) => [p.id, p]));
    const tweakMap = new Map(tweakItems.map((t) => [t.id, t]));
    const bloatMap = new Map(bloatItems.map((b) => [b.id, b]));
    const edgeMap = new Map(edgeItems.map((c) => [c.id, c]));

    if (selected.performance.has('perf-svchost') && !perfMap.get('perf-svchost')?.applied) {
      estRamMB += ramGB >= 16 ? 550 : (ramGB >= 8 ? 350 : 150);
    }
    if (selected.performance.has('perf-startup-bloat') && !perfMap.get('perf-startup-bloat')?.applied) {
      const trayCount = Array.isArray(scanData?.hardware?.detectedTrayBloat) ? scanData.hardware.detectedTrayBloat.length : 0;
      estRamMB += trayCount > 0 ? Math.min(400, trayCount * 80) : 120;
    }
    for (const [id, mb] of Object.entries(RAM_SAVING_ESTIMATES_MB)) {
      if (id.startsWith('perf-') && selected.performance.has(id) && !perfMap.get(id)?.applied) estRamMB += mb;
      else if (id.startsWith('tweak-') && selected.tweaks.has(id) && !tweakMap.get(id)?.applied) estRamMB += mb;
      else if (id.startsWith('edge-') && selected.edge.has(id) && edgeMap.get(id)?.installed) estRamMB += mb;
      else if (selected.bloat.has(id) && bloatMap.get(id)?.installed) estRamMB += mb;
    }
    if (
      selected.bloat.has('widgets-web') &&
      bloatMap.get('widgets-web')?.installed &&
      !(selected.tweaks.has('tweak-widgets') && !tweakMap.get('tweak-widgets')?.applied)
    ) {
      estRamMB += 150;
    }

    return {
      totalCount,
      totalBytes,
      estRamMB,
      currentScore,
      projectedScore
    };
  }

  const RIG_DIAL_CIRCUMFERENCE = 2 * Math.PI * 76;

  function updateImpactDisplays() {
    if (!scanData) return;
    const impact = getImpactPreview();
    const scoreText = impact.projectedScore > impact.currentScore
      ? `${impact.currentScore}% \u2192 ${impact.projectedScore}%`
      : `${impact.currentScore}%`;

    const isDryRun = Boolean(document.getElementById('chkDryRun')?.checked);
    const restoreOn = Boolean(document.getElementById('chkRestorePoint')?.checked);

    // 188x188 Animated SVG Rig Score Dual-Arc Dial
    const rigVal = document.getElementById('homeRigScoreVal');
    const rigSub = document.getElementById('homeRigScoreSub');
    const rigArc = document.getElementById('homeRigArc');
    const rigBaseArc = document.getElementById('homeRigBaseArc');
    if (rigBaseArc) {
      const baseOffset = RIG_DIAL_CIRCUMFERENCE * (1 - Math.min(100, Math.max(0, impact.currentScore)) / 100);
      rigBaseArc.style.strokeDashoffset = baseOffset.toFixed(2);
    }
    if (rigArc) {
      const projOffset = RIG_DIAL_CIRCUMFERENCE * (1 - Math.min(100, Math.max(0, impact.projectedScore)) / 100);
      rigArc.style.strokeDashoffset = projOffset.toFixed(2);
    }
    if (rigVal) {
      const hasGain = impact.projectedScore > impact.currentScore;
      rigVal.classList.toggle('is-arrow', hasGain);
      if (hasGain) {
        animateCounter(rigVal, impact.projectedScore, {
          format: (v) => `${impact.currentScore} \u2192 ${Math.round(v)}`
        });
      } else {
        animateCounter(rigVal, impact.currentScore, {
          format: (v) => `${Math.round(v)}`
        });
      }
    }
    if (rigSub) {
      if (isDryRun) {
        rigSub.textContent = 'Dry run mode';
        rigSub.className = 'rig-score-sub is-warn';
      } else if (!restoreOn) {
        rigSub.textContent = 'Restore point off';
        rigSub.className = 'rig-score-sub is-warn';
      } else if (impact.totalCount === 0 && impact.currentScore >= 95) {
        rigSub.textContent = 'Fully tuned';
        rigSub.className = 'rig-score-sub';
      } else {
        rigSub.textContent = 'Safe to apply';
        rigSub.className = 'rig-score-sub';
      }
    }

    // Hero impact chips
    const homeChanges = document.getElementById('homeImpactChanges');
    const homeSpace = document.getElementById('homeImpactSpace');
    const homeRamWrap = document.getElementById('homeImpactRamWrap');
    const homeRam = document.getElementById('homeImpactRam');
    const homeSafety = document.getElementById('homeImpactSafety');
    const homeSafetyIcon = document.getElementById('homeImpactSafetyIcon');
    const safetyPill = document.getElementById('homeSafetyPill');
    const safetyPillText = document.getElementById('homeSafetyPillText');
    const dockSafety = document.getElementById('dockSafetyNote');

    if (homeChanges) {
      animateCounter(homeChanges, impact.totalCount, {
        format: (v) => {
          const n = Math.round(v);
          return `${n} change${n === 1 ? '' : 's'} ready`;
        }
      });
    }
    if (homeSpace) animateCounter(homeSpace, impact.totalBytes, { format: (v) => formatBytes(v) });
    if (homeRamWrap && homeRam) {
      if (impact.estRamMB > 0) {
        homeRamWrap.hidden = false;
        animateCounter(homeRam, impact.estRamMB, { format: (v) => `~${formatMB(v)}` });
      } else {
        homeRamWrap.hidden = true;
      }
    }

    const safetyLabel = isDryRun
      ? 'Dry run (simulation)'
      : (restoreOn ? 'Restore point ready' : 'Restore point off');
    const isSafeState = !isDryRun && restoreOn;
    if (homeSafety) homeSafety.textContent = safetyLabel;
    if (homeSafetyIcon) {
      homeSafetyIcon.classList.toggle('is-success', isSafeState);
      homeSafetyIcon.classList.toggle('is-warn', !isSafeState);
    }
    if (safetyPill) {
      safetyPill.classList.toggle('is-safe', isSafeState);
      safetyPill.classList.toggle('is-warn', !isSafeState);
    }
    if (safetyPillText) safetyPillText.textContent = safetyLabel;
    if (dockSafety) {
      dockSafety.textContent = isDryRun
        ? 'Dry run enabled \u2014 no Windows settings will be modified'
        : (restoreOn
          ? 'Automatic restore point created before applying'
          : 'Restore point is turned off in Settings');
    }

    const revSpace = document.getElementById('revImpactSpace');
    const revRam = document.getElementById('revImpactRam');
    const revScore = document.getElementById('revImpactScore');
    if (revSpace) revSpace.textContent = formatBytes(impact.totalBytes);
    if (revRam) revRam.textContent = impact.estRamMB > 0 ? `~${formatMB(impact.estRamMB)}` : '0 MB';
    if (revScore) revScore.textContent = scoreText;

    const revSafety = document.getElementById('revImpactSafety');
    const btnRestore = document.getElementById('btnQuickToggleRestore');
    const btnDry = document.getElementById('btnQuickToggleDryRun');
    if (revSafety) {
      revSafety.textContent = isDryRun
        ? 'Dry run (simulation)'
        : (restoreOn ? 'Restore point on' : 'Restore point off');
    }
    if (btnRestore) btnRestore.textContent = restoreOn ? 'Skip restore point' : 'Turn restore point on';
    if (btnDry) btnDry.textContent = isDryRun ? 'Exit dry run' : 'Dry run';
  }

  /* ==========================================================================
     Auto-Selecting Preset Mode Engine & Home Goal Picker
     ========================================================================== */
  function getPresetTierIds(groupKey, tier) {
    if (!scanData || tier === 'off') return [];

    if (groupKey === 'performance') {
      const items = scanData.performance || [];
      const itemMap = new Map(items.map((p) => [p.id, p]));
      const recIds = items.filter((p) => Boolean(p.recommended)).map((p) => p.id);
      if (tier === 'safe') {
        const ids = [...PERF_PRESET_SAFE];
        if (itemMap.get('perf-sysmain')?.recommended) ids.push('perf-sysmain');
        return ids.filter((id) => itemMap.has(id));
      }
      if (tier === 'recommended') return recIds;
      if (tier === 'gaming') {
        const set = new Set([...recIds, ...PERF_PRESET_GAMING_EXTRA]);
        if (scanData.hardware?.storage?.osMediaType === 'HDD' && !itemMap.get('perf-sysmain')?.recommended) {
          set.delete('perf-sysmain');
        }
        return Array.from(set).filter((id) => itemMap.has(id));
      }
      if (tier === 'advanced') {
        const set = new Set([...recIds, ...PERF_PRESET_GAMING_EXTRA, ...PERF_PRESET_ADVANCED_EXTRA]);
        if (scanData.hardware?.storage?.osMediaType === 'HDD' && !itemMap.get('perf-sysmain')?.recommended) {
          set.delete('perf-sysmain');
        }
        return Array.from(set).filter((id) => itemMap.has(id));
      }
      return [];
    }

    if (groupKey === 'tweaks') {
      const items = scanData.tweaks || [];
      const itemMap = new Map(items.map((t) => [t.id, t]));
      if (tier === 'basic') return PRIVACY_PRESET_BASIC.filter((id) => itemMap.has(id));
      if (tier === 'recommended') return PRIVACY_PRESET_RECOMMENDED.filter((id) => itemMap.has(id));
      if (tier === 'advanced') {
        return Array.from(new Set([...PRIVACY_PRESET_RECOMMENDED, ...PRIVACY_PRESET_ADVANCED_EXTRA]))
          .filter((id) => itemMap.has(id));
      }
      return [];
    }

    if (groupKey === 'bloat') {
      const items = scanData.bloat || [];
      if (tier === 'recommended') {
        return items
          .filter((b) => Boolean(b.recommended) && !b.id.startsWith('xbox-') && b.id !== 'win-camera')
          .map((b) => b.id);
      }
      if (tier === 'advanced') {
        return items.map((b) => b.id);
      }
      return [];
    }

    return [];
  }

  function getEligiblePresetIds(groupKey, tier) {
    const rawIds = getPresetTierIds(groupKey, tier);
    if (!scanData) return [];
    if (groupKey === 'performance') {
      const map = new Map((scanData.performance || []).map((p) => [p.id, p]));
      return rawIds.filter((id) => map.has(id) && !map.get(id).applied);
    }
    if (groupKey === 'tweaks') {
      const map = new Map((scanData.tweaks || []).map((t) => [t.id, t]));
      return rawIds.filter((id) => map.has(id) && !map.get(id).applied);
    }
    if (groupKey === 'bloat') {
      const map = new Map((scanData.bloat || []).map((b) => [b.id, b]));
      return rawIds.filter((id) => map.get(id)?.installed);
    }
    return [];
  }

  function setsEqual(setObj, arr) {
    if (setObj.size !== arr.length) return false;
    for (const id of arr) {
      if (!setObj.has(id)) return false;
    }
    return true;
  }

  function detectPresetTier(groupKey) {
    const selSet = selected[groupKey];
    const orderMap = {
      performance: ['safe', 'recommended', 'gaming', 'advanced', 'off'],
      tweaks: ['basic', 'recommended', 'advanced', 'off'],
      bloat: ['recommended', 'advanced', 'off']
    };
    const tiers = orderMap[groupKey] || [];
    const intent = presetIntent[groupKey];

    if (intent && tiers.includes(intent)) {
      const intentEligible = getEligiblePresetIds(groupKey, intent);
      if (setsEqual(selSet, intentEligible)) return intent;
    }
    if (selSet.size === 0) return 'off';
    for (const tier of tiers) {
      if (tier === 'off') continue;
      if (setsEqual(selSet, getEligiblePresetIds(groupKey, tier))) return tier;
    }
    return 'custom';
  }

  function syncPresetBarUI(groupKey) {
    const cfgMap = {
      performance: {
        barId: 'perfPresetBar',
        customId: 'perfPresetCustom',
        summaryId: 'perfPresetSummary',
        noteId: 'perfAdvancedNote',
        noteTier: 'advanced',
        totalItems: (scanData?.performance || []).length,
        doneCount: (scanData?.performance || []).filter((p) => p.applied).length
      },
      tweaks: {
        barId: 'privacyPresetBar',
        customId: 'privacyPresetCustom',
        summaryId: 'privacyPresetSummary',
        noteId: null,
        noteTier: null,
        totalItems: (scanData?.tweaks || []).length,
        doneCount: (scanData?.tweaks || []).filter((t) => t.applied).length
      },
      bloat: {
        barId: 'appsPresetBar',
        customId: 'appsPresetCustom',
        summaryId: 'appsPresetSummary',
        noteId: 'appsAdvancedNote',
        noteTier: 'advanced',
        totalItems: (scanData?.bloat || []).filter((b) => b.installed).length,
        doneCount: (scanData?.bloat || []).filter((b) => !b.installed).length
      }
    };
    const cfg = cfgMap[groupKey];
    if (!cfg) return;

    const bar = document.getElementById(cfg.barId);
    const customPill = document.getElementById(cfg.customId);
    const summaryEl = document.getElementById(cfg.summaryId);
    const noteEl = cfg.noteId ? document.getElementById(cfg.noteId) : null;

    const activeTier = detectPresetTier(groupKey);
    const isCustom = activeTier === 'custom';

    if (bar) {
      bar.classList.toggle('has-active-preset', !isCustom);
      bar.querySelectorAll('.preset-btn[data-preset]').forEach((btn) => {
        const isOn = !isCustom && btn.dataset.preset === activeTier;
        btn.setAttribute('aria-checked', String(isOn));
        btn.setAttribute('tabindex', isOn ? '0' : (isCustom && btn.dataset.preset === 'recommended' ? '0' : '-1'));
      });
    }
    if (customPill) customPill.hidden = !isCustom;
    if (noteEl) noteEl.hidden = activeTier !== cfg.noteTier;

    if (summaryEl) {
      const queued = selected[groupKey].size;
      if (!scanData) {
        summaryEl.textContent = 'Scanning\u2026';
      } else if (groupKey === 'bloat') {
        const installedTotal = cfg.totalItems;
        if (installedTotal === 0) {
          summaryEl.textContent = 'No removable preinstalled apps found';
        } else if (activeTier === 'off') {
          summaryEl.textContent = `0 of ${installedTotal} selected`;
        } else {
          summaryEl.textContent = `${queued} of ${installedTotal} selected`;
        }
      } else {
        const tierIds = (!isCustom && activeTier !== 'off') ? getPresetTierIds(groupKey, activeTier) : [];
        const tierAlready = tierIds.length
          ? tierIds.filter((id) => {
            const list = groupKey === 'performance' ? scanData.performance : scanData.tweaks;
            return list.find((x) => x.id === id)?.applied;
          }).length
          : cfg.doneCount;

        if (isCustom) {
          summaryEl.textContent = `${cfg.doneCount} active \u00b7 ${queued} queued`;
        } else if (activeTier === 'off') {
          summaryEl.textContent = queued === 0
            ? `${cfg.doneCount} active \u00b7 0 queued`
            : `${queued} queued`;
        } else if (queued === 0 && tierIds.length > 0 && tierAlready === tierIds.length) {
          summaryEl.textContent = `All ${activeTier} active`;
        } else if (tierAlready > 0) {
          summaryEl.textContent = `${tierAlready} active \u00b7 ${queued} queued`;
        } else {
          summaryEl.textContent = `${queued} of ${cfg.totalItems} selected`;
        }
      }
    }
  }

  function syncAllPresetBars() {
    syncPresetBarUI('performance');
    syncPresetBarUI('tweaks');
    syncPresetBarUI('bloat');
  }

  function triggerWaveOnCards(container, changedIds) {
    if (!container || !changedIds?.length || respectReducedMotion()) return;
    const set = new Set(changedIds);
    let idx = 0;
    container.querySelectorAll('.setting-card[data-item-id]').forEach((card) => {
      if (!set.has(card.dataset.itemId)) return;
      card.classList.remove('is-auto-toggled');
      card.style.setProperty('--wave-delay', `${Math.min(idx, 12) * 16}ms`);
      void card.offsetWidth;
      card.classList.add('is-auto-toggled');
      const delayMs = Math.min(idx, 12) * 16;
      setTimeout(() => card.classList.remove('is-auto-toggled'), delayMs + 460);
      idx++;
    });
  }

  function syncGroupInputsInPlace(groupKey, changedIds, { animate = true } = {}) {
    const containerIdMap = {
      performance: 'perfCardsContainer',
      tweaks: 'tweaksCardsContainer',
      bloat: 'bloatCardsContainer',
      edge: 'edgeCardsContainer',
      space: 'spaceCardsContainer'
    };
    const container = document.getElementById(containerIdMap[groupKey]);
    if (!container) return;

    const selSet = selected[groupKey];
    const cards = container.querySelectorAll('.setting-card[data-item-id]');
    if (!cards.length) {
      if (groupKey === 'performance') renderPerfTab();
      else if (groupKey === 'tweaks') renderTweaksTab();
      else if (groupKey === 'bloat') renderBloatTab();
      else if (groupKey === 'edge') renderEdgeTab();
      else if (groupKey === 'space') renderSpaceTab();
      if (animate) triggerWaveOnCards(container, changedIds);
      return;
    }

    cards.forEach((card) => {
      const id = card.dataset.itemId;
      const input = card.querySelector('input[type="checkbox"]');
      if (!input || input.disabled) return;
      const nextChecked = selSet.has(id);
      if (input.checked !== nextChecked) {
        input.checked = nextChecked;
        if (input.hasAttribute('switch')) syncSwitchStateLabel(input);
      }
    });
    if (groupKey === 'edge') syncEdgeHostWarnings();
    if (animate) triggerWaveOnCards(container, changedIds);
  }

  function applyPreset(groupKey, tier, { animate = true, fromGoal = false } = {}) {
    if (!scanData) return;
    const prev = new Set(selected[groupKey]);
    const nextIds = getEligiblePresetIds(groupKey, tier);
    const nextSet = new Set(nextIds);

    const changed = [];
    for (const id of prev) if (!nextSet.has(id)) changed.push(id);
    for (const id of nextSet) if (!prev.has(id)) changed.push(id);

    selected[groupKey].clear();
    nextIds.forEach((id) => selected[groupKey].add(id));
    presetIntent[groupKey] = tier;

    if (!fromGoal) {
      activeHomeGoal = null;
      syncGoalCardsUI();
    }

    syncGroupInputsInPlace(groupKey, changed, { animate });
    syncPresetBarUI(groupKey);
    updateSummaryUI();
  }

  function syncGoalCardsUI() {
    const group = document.getElementById('goalPickerGroup');
    if (!group) return;
    group.querySelectorAll('.goal-card[data-goal]').forEach((card) => {
      const isSelected = Boolean(activeHomeGoal) && card.dataset.goal === activeHomeGoal;
      card.setAttribute('aria-checked', String(isSelected));
      card.setAttribute('tabindex', isSelected || (!activeHomeGoal && card.dataset.goal === 'balanced') ? '0' : '-1');
    });
  }

  function applyHomeGoal(goalId, { animate = true } = {}) {
    if (!scanData) return;
    const prev = {
      performance: new Set(selected.performance),
      tweaks: new Set(selected.tweaks),
      bloat: new Set(selected.bloat),
      edge: new Set(selected.edge),
      space: new Set(selected.space)
    };

    activeHomeGoal = goalId;
    selected.performance.clear();
    selected.tweaks.clear();
    selected.bloat.clear();
    selected.edge.clear();
    selected.space.clear();

    if (goalId === 'balanced') {
      getEligiblePresetIds('performance', 'recommended').forEach((id) => selected.performance.add(id));
      getEligiblePresetIds('tweaks', 'recommended').forEach((id) => selected.tweaks.add(id));
      getEligiblePresetIds('bloat', 'recommended').forEach((id) => selected.bloat.add(id));
      (scanData.space || []).forEach((s) => {
        if ((Number(s.size) || 0) > 0 && s.recommended) selected.space.add(s.id);
      });
      (scanData.edge?.components || []).forEach((c) => {
        if (c.installed && c.recommended && c.id !== 'edge-webview2') selected.edge.add(c.id);
      });
      presetIntent.performance = 'recommended';
      presetIntent.tweaks = 'recommended';
      presetIntent.bloat = 'recommended';
    } else if (goalId === 'gaming') {
      getEligiblePresetIds('performance', 'gaming').forEach((id) => selected.performance.add(id));
      const tMap = new Map((scanData.tweaks || []).map((t) => [t.id, t]));
      [...PRIVACY_PRESET_RECOMMENDED, 'tweak-gamedvr'].forEach((id) => {
        if (tMap.has(id) && !tMap.get(id).applied) selected.tweaks.add(id);
      });
      getEligiblePresetIds('bloat', 'recommended').forEach((id) => selected.bloat.add(id));
      (scanData.space || []).forEach((s) => {
        if ((Number(s.size) || 0) > 0) selected.space.add(s.id);
      });
      presetIntent.performance = 'gaming';
      presetIntent.tweaks = null;
      presetIntent.bloat = 'recommended';
    } else if (goalId === 'privacy') {
      getEligiblePresetIds('tweaks', 'advanced').forEach((id) => selected.tweaks.add(id));
      const bMap = new Map((scanData.bloat || []).map((b) => [b.id, b]));
      PRIVACY_GOAL_APPS.forEach((id) => {
        if (bMap.get(id)?.installed) selected.bloat.add(id);
      });
      presetIntent.performance = 'off';
      presetIntent.tweaks = 'advanced';
      presetIntent.bloat = null;
    } else if (goalId === 'cleanup') {
      (scanData.space || []).forEach((s) => {
        if ((Number(s.size) || 0) > 0) selected.space.add(s.id);
      });
      presetIntent.performance = 'off';
      presetIntent.tweaks = 'off';
      presetIntent.bloat = 'off';
    }

    ['performance', 'tweaks', 'bloat', 'edge', 'space'].forEach((key) => {
      const changed = [];
      for (const id of prev[key]) if (!selected[key].has(id)) changed.push(id);
      for (const id of selected[key]) if (!prev[key].has(id)) changed.push(id);
      syncGroupInputsInPlace(key, changed, { animate });
    });

    syncAllPresetBars();
    syncGoalCardsUI();
    updateSummaryUI();
  }

  function applyRecommendedDefaults() {
    applyHomeGoal('balanced', { animate: false });
  }

  const EDGE_HOST_WARNING_TEXT =
    "Heads up: WinPurge is currently open inside a Microsoft Edge window because Brave/Chrome wasn't found. Removing Edge will close this window while cleanup finishes safely in a detached PowerShell terminal.";

  function isRunningInWebView2() {
    return Boolean(scanData?.system?.hostedInWebView2) ||
      /\bWebView2\b/i.test(navigator.userAgent || '') ||
      Boolean(window.__TAURI_INTERNALS__) ||
      Boolean(window.chrome && window.chrome.webview);
  }

  function isRunningInEdgeWindow() {
    return Boolean(scanData?.system?.hostedInEdge) ||
      (/\bEdg\//.test(navigator.userAgent || '') && !navigator.brave && !isRunningInWebView2());
  }

  function ensureEdgeWarningNote(id, parentEl, beforeEl) {
    let el = document.getElementById(id);
    if (!el && parentEl) {
      el = document.createElement('div');
      el.className = 'preset-note';
      el.id = id;
      el.setAttribute('role', 'note');
      el.hidden = true;
      el.textContent = EDGE_HOST_WARNING_TEXT;
      if (beforeEl && beforeEl.parentElement === parentEl) {
        parentEl.insertBefore(el, beforeEl);
      } else {
        parentEl.appendChild(el);
      }
    }
    return el;
  }

  function syncEdgeHostWarnings() {
    const showWarning = isRunningInEdgeWindow() && selected.edge.size > 0;
    const edgeCards = document.getElementById('edgeCardsContainer');
    const edgeNote = ensureEdgeWarningNote('edgeHostWarning', edgeCards?.parentElement, edgeCards);
    if (edgeNote) {
      edgeNote.textContent = EDGE_HOST_WARNING_TEXT;
      edgeNote.hidden = !showWarning;
    }

    const reviewHead = document.querySelector('#reviewDialog .dialog-head');
    const reviewNote = ensureEdgeWarningNote('reviewEdgeHostWarning', reviewHead, null);
    if (reviewNote) {
      reviewNote.textContent = EDGE_HOST_WARNING_TEXT;
      reviewNote.hidden = !showWarning;
    }
  }

  function pruneCompletedSelections() {
    if (!scanData) return;
    const webView2Host = isRunningInWebView2();
    const edgeMap = new Map((scanData.edge?.components || []).map((c) => [c.id, c]));
    for (const id of Array.from(selected.edge)) {
      if (!edgeMap.get(id)?.installed || (webView2Host && id === 'edge-webview2')) {
        selected.edge.delete(id);
      }
    }

    const spaceMap = new Map((scanData.space || []).map((s) => [s.id, s]));
    for (const id of Array.from(selected.space)) {
      if ((Number(spaceMap.get(id)?.size) || 0) <= 0) selected.space.delete(id);
    }

    const bloatMap = new Map((scanData.bloat || []).map((b) => [b.id, b]));
    for (const id of Array.from(selected.bloat)) {
      if (!bloatMap.get(id)?.installed) selected.bloat.delete(id);
    }

    const perfMap = new Map((scanData.performance || []).map((p) => [p.id, p]));
    for (const id of Array.from(selected.performance)) {
      if (perfMap.get(id)?.applied) selected.performance.delete(id);
    }

    const tweakMap = new Map((scanData.tweaks || []).map((t) => [t.id, t]));
    for (const id of Array.from(selected.tweaks)) {
      if (tweakMap.get(id)?.applied) selected.tweaks.delete(id);
    }
  }

  /* ==========================================================================
     Pending Changes InfoBar Lifecycle
     ========================================================================== */
  function waitForAnimationsWithTimeout(el, { subtree = false, timeoutMs = 250 } = {}) {
    const animations = typeof el?.getAnimations === 'function' ? el.getAnimations({ subtree }) : [];
    if (animations.length === 0) return Promise.resolve();
    let timerId = null;
    const timeoutPromise = new Promise((resolve) => {
      timerId = setTimeout(resolve, timeoutMs);
    });
    return Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)).finally(() => {
        if (timerId !== null) clearTimeout(timerId);
      }),
      timeoutPromise
    ]);
  }

  function showPendingBar(barEl) {
    if (!barEl) return;
    dockExitSeq++;
    barEl.removeAttribute('data-closing');
    if (barEl.hidden) barEl.hidden = false;
  }

  async function hidePendingBar(barEl, onHidden = null) {
    if (!barEl || barEl.hidden || barEl.hasAttribute('data-closing')) return;
    const exitSeq = ++dockExitSeq;
    if (barEl.contains(document.activeElement)) {
      focusActivePanelHeading(activeTabId);
    }
    if (!canTransitionDisplay() && !respectReducedMotion()) {
      barEl.setAttribute('data-closing', '');
      await waitForAnimationsWithTimeout(barEl, { subtree: true, timeoutMs: 220 });
      if (exitSeq !== dockExitSeq || !barEl.hasAttribute('data-closing')) return;
      barEl.removeAttribute('data-closing');
    }
    barEl.hidden = true;
    if (canTransitionDisplay() && !respectReducedMotion()) {
      await waitForAnimationsWithTimeout(barEl, { subtree: false, timeoutMs: 240 });
      if (exitSeq !== dockExitSeq || !barEl.hidden) return;
    }
    if (typeof onHidden === 'function') {
      onHidden();
    }
  }

  function clearSelectionQueue() {
    selected.edge.clear();
    selected.space.clear();
    selected.bloat.clear();
    selected.performance.clear();
    selected.tweaks.clear();
    presetIntent.performance = null;
    presetIntent.tweaks = null;
    presetIntent.bloat = null;
    activeHomeGoal = null;
    syncGoalCardsUI();
    syncGroupInputsInPlace('performance', [], { animate: false });
    syncGroupInputsInPlace('tweaks', [], { animate: false });
    syncGroupInputsInPlace('bloat', [], { animate: false });
    syncGroupInputsInPlace('edge', [], { animate: false });
    syncGroupInputsInPlace('space', [], { animate: false });
    syncAllPresetBars();
    updateSummaryUI();
  }

  function updatePendingBar() {
    const { totalCount, totalBytes } = getTotalSelectionStats();
    const dockEl = document.getElementById('batchQueueDock');
    const countEl = document.getElementById('dockSummaryCount');
    const sepEl = document.getElementById('dockSummarySep');
    const sizeEl = document.getElementById('dockSummarySize');
    const btnExec = document.getElementById('btnExecuteAll');
    const btnExecText = document.getElementById('btnExecuteText');
    const btnHomeClear = document.getElementById('btnHomeClearQueue');

    if (btnHomeClear) btnHomeClear.hidden = totalCount === 0;
    if (btnExec) btnExec.disabled = totalCount === 0;
    if (btnExecText) btnExecText.textContent = 'Review\u2026';

    const resetCopy = () => {
      if (countEl) {
        countEl.textContent = '0 changes selected';
        counterState.set(countEl, { value: 0, rafId: 0 });
      }
      if (sepEl) sepEl.hidden = true;
      if (sizeEl) {
        sizeEl.hidden = true;
        sizeEl.textContent = '';
        counterState.set(sizeEl, { value: 0, rafId: 0 });
      }
    };

    const shouldShowDock = totalCount > 0 && activeTabId !== 'tab-home' && activeTabId !== 'tab-health';

    if (shouldShowDock) {
      if (countEl) {
        animateCounter(countEl, totalCount, {
          format: (v) => {
            const n = Math.round(v);
            return `${n} change${n === 1 ? '' : 's'} selected`;
          },
          duration: 220
        });
      }
      if (totalBytes > 0) {
        if (sepEl) sepEl.hidden = false;
        if (sizeEl) {
          sizeEl.hidden = false;
          animateCounter(sizeEl, totalBytes, {
            format: (v) => formatBytes(v),
            duration: 240
          });
        }
      } else {
        if (sepEl) sepEl.hidden = true;
        if (sizeEl) sizeEl.hidden = true;
      }
      showPendingBar(dockEl);
    } else if (dockEl) {
      if (dockEl.hidden) {
        if (totalCount === 0) resetCopy();
      } else {
        hidePendingBar(dockEl, () => {
          if (getTotalSelectionStats().totalCount === 0) resetCopy();
        });
      }
    }
  }

  /* ==========================================================================
     Navigation & Keyboard Tablist + Directional View Transitions
     ========================================================================== */
  function applyTabDOM(tabId) {
    activeTabId = tabId;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const isActive = btn.dataset.tab === tabId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.setAttribute('tabindex', isActive ? '0' : '-1');
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === tabId);
    });
    const mainPane = document.getElementById('mainPane');
    if (mainPane) mainPane.scrollTop = 0;
    if (tabId === 'tab-health') renderHealthTab();
    updatePendingBar();
    syncHealthStream();
  }

  function focusActivePanelHeading(tabId) {
    const heading = document.getElementById(tabId)?.querySelector('h2');
    if (!heading) return;
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }

  function switchTab(tabId, { focusHeading = false } = {}) {
    if (!TAB_ORDER.includes(tabId)) return;
    const seq = ++activeTransitionSeq;
    const prevIdx = TAB_ORDER.indexOf(activeTabId);
    const nextIdx = TAB_ORDER.indexOf(tabId);
    const direction = nextIdx >= prevIdx ? 'forward' : 'backward';

    if (tabId === activeTabId) {
      applyTabDOM(tabId);
      if (focusHeading && seq === activeTransitionSeq) focusActivePanelHeading(tabId);
      return;
    }

    if (typeof document.startViewTransition === 'function' && !respectReducedMotion()) {
      try {
        const transition = document.startViewTransition({
          update: () => applyTabDOM(tabId),
          types: [direction]
        });
        if (focusHeading && transition?.finished) {
          transition.finished.catch(() => {}).finally(() => {
            if (seq === activeTransitionSeq && activeTabId === tabId) {
              focusActivePanelHeading(tabId);
            }
          });
        }
        return;
      } catch (_) {}
    }

    applyTabDOM(tabId);
    if (focusHeading && seq === activeTransitionSeq) focusActivePanelHeading(tabId);
  }

  function initTablistKeyboardNav(tablistEl, tabSelector, getTargetId, activateFn) {
    if (!tablistEl) return;
    tablistEl.addEventListener('keydown', (e) => {
      const tabs = Array.from(tablistEl.querySelectorAll(tabSelector));
      if (!tabs.length) return;
      const currentIdx = tabs.indexOf(e.target.closest(tabSelector));
      if (currentIdx === -1) return;

      const isVertical = tablistEl.getAttribute('aria-orientation') === 'vertical';
      const isRadioGroup = tablistEl.getAttribute('role') === 'radiogroup';
      const nextKey = isVertical ? 'ArrowDown' : 'ArrowRight';
      const prevKey = isVertical ? 'ArrowUp' : 'ArrowLeft';

      let nextIdx = -1;
      if (e.key === nextKey || (isRadioGroup && e.key === 'ArrowDown')) nextIdx = (currentIdx + 1) % tabs.length;
      else if (e.key === prevKey || (isRadioGroup && e.key === 'ArrowUp')) nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      else return;

      e.preventDefault();
      const targetTab = tabs[nextIdx];
      const targetId = getTargetId(targetTab);
      if (targetId) activateFn(targetId, { focusHeading: false });
      targetTab.focus();
    });
  }

  /* ==========================================================================
     Admin Elevation & About Meta
     ========================================================================== */
  function syncAdminState(isAdmin) {
    const adminBadge = document.getElementById('adminBadge');
    const adminBadgeText = document.getElementById('adminBadgeText');
    const adminDot = document.getElementById('adminStatusDot');
    const aboutMeta = document.getElementById('settingsAboutMeta');
    const settingsElevate = document.getElementById('btnSettingsElevate');
    const banner = document.getElementById('adminElevationBanner');

    if (isAdmin === null || isAdmin === undefined) return;
    if (banner) banner.hidden = Boolean(isAdmin);

    if (adminDot) {
      adminDot.className = `status-dot ${isAdmin ? 'is-admin' : 'is-uac'}`;
      adminDot.setAttribute('aria-label', isAdmin ? 'Administrator active' : 'Standard user privileges');
    }

    if (adminBadge && adminBadgeText) {
      if (isAdmin) {
        adminBadge.className = 'admin-link is-admin';
        adminBadgeText.textContent = 'Administrator';
        adminBadge.setAttribute('aria-disabled', 'true');
        adminBadge.title = 'Running with Administrator privileges';
      } else {
        adminBadge.className = 'admin-link is-uac';
        adminBadgeText.textContent = 'Run as administrator';
        adminBadge.setAttribute('aria-disabled', 'false');
        adminBadge.title = 'Relaunch WinPurge with Administrator privileges';
      }
    }

    if (aboutMeta) {
      aboutMeta.textContent = `Version 3.0 \u00b7 ${isAdmin ? 'Administrator' : 'Standard user'}`;
    }
    if (settingsElevate) {
      settingsElevate.hidden = Boolean(isAdmin);
    }
  }

  /* ==========================================================================
     Home Summary & Profile Rendering
     ========================================================================== */
  function buildFallbackBadges(ctx) {
    const badges = [];
    const { hw, h } = ctx;
    if (hw.formFactor) badges.push(hw.formFactor);
    if (hw.cpu?.isX3D) badges.push('3D V-Cache');
    if (hw.cpu?.isHybrid) badges.push('Hybrid P+E');
    if (hw.gpu?.isDiscrete) badges.push('Discrete GPU');
    else if (hw.gpu && hw.gpu.isDiscrete === false) badges.push('Integrated GPU');
    if (hw.storage?.osBusType) badges.push(hw.storage.osBusType);
    if (h.os?.powerPlan) badges.push(h.os.powerPlan);
    return badges.slice(0, 5);
  }

  function renderProfileSection() {
    if (!scanData) return;
    const ctx = getHardwareContext();
    const profile = scanData.profile || null;

    const pcTitle = profile?.name || `${ctx.hw?.formFactor || 'PC'} \u00b7 ${ctx.gpuShort}`;
    const profileTagline = profile?.tagline ||
      `Matched to ${ctx.cpuShort}, ${ctx.gpuShort}, and ${ctx.diskShort}.`;
    const badges = Array.isArray(profile?.badges) && profile.badges.length
      ? profile.badges
      : buildFallbackBadges(ctx);
    const decisions = Array.isArray(profile?.decisions) ? profile.decisions : [];
    const trayBloat = Array.isArray(ctx.hw.detectedTrayBloat) ? ctx.hw.detectedTrayBloat : [];

    const nameEl = document.getElementById('profileName');
    const tagEl = document.getElementById('profileTagline');
    const badgesEl = document.getElementById('profileBadges');
    const previewEl = document.getElementById('profileDecisionsPreview');

    if (nameEl) nameEl.textContent = pcTitle;
    if (tagEl) tagEl.textContent = profileTagline;
    if (badgesEl) {
      if (badges.length) {
        badgesEl.hidden = false;
        badgesEl.textContent = badges.join(' \u00b7 ');
      } else {
        badgesEl.hidden = true;
        badgesEl.textContent = '';
      }
    }

    if (previewEl) {
      const rows = decisions.map((d) => `
        <div class="decision-row">
          <span class="decision-area">${escapeHtml(d.area)}</span>
          <span class="decision-choice">${escapeHtml(d.choice)}</span>
          <span class="decision-reason">${escapeHtml(d.reason || '')}</span>
        </div>
      `);
      if (trayBloat.length > 0) {
        rows.push(`
          <div class="decision-row">
            <span class="decision-area">Tray / OEM</span>
            <span class="decision-choice">${trayBloat.length} detected</span>
            <span class="decision-reason">${escapeHtml(trayBloat.join(', '))}</span>
          </div>
        `);
      }
      previewEl.innerHTML = rows.length
        ? rows.join('')
        : '<div class="caption-text">Standard hardware defaults applied.</div>';
    }
  }

  function setModuleIndicator(el, isDone, isQueued) {
    if (!el) return;
    el.className = `module-card-badge${isDone ? ' is-done' : (isQueued ? ' is-queued' : '')}`;
    el.innerHTML = isDone ? CHECK_CIRCLE_SVG : ARROW_RIGHT_SVG;
  }

  function patchHomeCpuSparkline(series) {
    const svg = document.getElementById('ovCpuSparkline');
    if (!svg) return;
    const lineEl = svg.querySelector('.bento-spark-line');
    const areaEl = svg.querySelector('.bento-spark-area');
    if (!lineEl || !areaEl) return;
    const W = 180;
    const H = 34;
    if (!Array.isArray(series) || series.length === 0) {
      lineEl.setAttribute('points', '');
      areaEl.setAttribute('points', '');
      return;
    }
    const pts = buildSparklinePoints(series, 100, W, H);
    lineEl.setAttribute('points', pts.line);
    areaEl.setAttribute('points', pts.area);
  }

  function setStatBar(barEl, pct, isAccent) {
    if (!barEl) return;
    const clamped = Math.min(100, Math.max(0, Number(pct) || 0));
    barEl.style.setProperty('--pct', `${clamped}%`);
    barEl.classList.toggle('is-accent', Boolean(isAccent));
  }

  function updateSummaryUI() {
    if (!scanData) return;
    const ctx = getHardwareContext();
    const { sys, hw, h } = ctx;

    // Hardware specs inside "This PC" expander
    const hwMap = {
      hwCpuShort: [ctx.cpuShort, ctx.cpuShort],
      hwGpuShort: [ctx.gpuShort, ctx.gpuShort],
      hwRamShort: [
        ctx.ramLabel.length > 24 ? ctx.ramLabel.replace(/\s*\([^)]*\)/g, '').trim() : ctx.ramLabel,
        ctx.ramLabel
      ],
      hwDiskShort: [ctx.diskShort, ctx.diskRaw || ctx.diskShort],
      hwBoardShort: [ctx.boardShort, ctx.boardShort],
      hwNetShort: [shortNicName(ctx.netAdapter), ctx.netAdapter]
    };
    Object.entries(hwMap).forEach(([id, [val, tip]]) => {
      const el = document.getElementById(id);
      if (el) {
        el.textContent = val;
        el.title = tip;
      }
    });

    // Single hardware summary line on Home header
    const sysOsLabel = document.getElementById('sysOsLabel');
    if (sysOsLabel) {
      const ramPart = ctx.ramTotalGB > 0 ? `${ctx.ramTotalGB} GB` : '';
      sysOsLabel.textContent = [ctx.osName, ctx.cpuShort, ctx.gpuShort, ramPart].filter(Boolean).join(' \u00b7 ');
    }

    if (typeof sys.isAdmin === 'boolean') {
      serverIsAdmin = sys.isAdmin;
      syncAdminState(sys.isAdmin);
    }

    // Live 4-column telemetry bento tiles on Home
    const cpuLoad = Math.min(100, Math.max(0, Math.round(Number(h.cpu?.loadPct) || 0)));
    const cpuClock = h.cpu?.clockMHz || hw.cpu?.maxClockMHz || h.cpu?.maxClockMHz;
    const gpuMetrics = resolveGpuMetrics(h.gpu, hw.gpu);
    const ramTotalMB = Number(h.memory?.totalMB || sys.ramTotalMB) || 0;
    const ramUsedMB = Number(h.memory?.usedMB ?? sys.ramUsedMB) || 0;
    const ramPct = ramTotalMB > 0
      ? Math.min(100, Math.max(0, Math.round((ramUsedMB / ramTotalMB) * 100)))
      : 0;
    const overallHealthScore =
      scanData.health && typeof scanData.health.overallScore === 'number'
        ? Math.round(scanData.health.overallScore)
        : (typeof sys.healthScore === 'number' ? Math.round(sys.healthScore) : 50);

    const ovCpuVal = document.getElementById('ovCpuVal');
    const ovCpuSub = document.getElementById('ovCpuSub');
    if (ovCpuVal) ovCpuVal.textContent = cpuClock ? `CPU ${cpuLoad}% \u00b7 ${formatClockGHz(cpuClock)}` : `CPU ${cpuLoad}%`;
    if (ovCpuSub) {
      ovCpuSub.textContent = ctx.cpuShort;
      ovCpuSub.title = ctx.cpuShort;
    }
    patchHomeCpuSparkline(healthHistory.cpu);

    const ovGpuStatus = document.getElementById('ovGpuStatus');
    const ovGpuVal = document.getElementById('ovGpuVal');
    const ovGpuSub = document.getElementById('ovGpuSub');
    const gpuBarPct = gpuMetrics.loadPct !== null ? gpuMetrics.loadPct : (gpuMetrics.tempC !== null ? gpuMetrics.tempC : 0);
    if (ovGpuStatus) {
      if (gpuMetrics.tempC === null) {
        ovGpuStatus.textContent = gpuMetrics.loadPct !== null ? 'Active' : 'Ready';
        ovGpuStatus.className = 'tile-mono-tag';
      } else if (gpuMetrics.tempC >= 88) {
        ovGpuStatus.textContent = 'Hot';
        ovGpuStatus.className = 'tile-mono-tag is-danger';
      } else if (gpuMetrics.tempC >= 78) {
        ovGpuStatus.textContent = 'Warm';
        ovGpuStatus.className = 'tile-mono-tag is-warn';
      } else {
        ovGpuStatus.textContent = 'Optimal';
        ovGpuStatus.className = 'tile-mono-tag is-success';
      }
    }
    if (ovGpuVal) {
      if (gpuMetrics.tempC !== null) ovGpuVal.textContent = `GPU ${Math.round(gpuMetrics.tempC)}\u00b0C \u00b7 ${ctx.gpuShort}`;
      else if (gpuMetrics.loadPct !== null) ovGpuVal.textContent = `GPU ${Math.round(gpuMetrics.loadPct)}% \u00b7 ${ctx.gpuShort}`;
      else ovGpuVal.textContent = `GPU \u00b7 ${ctx.gpuShort}`;
      ovGpuVal.title = ctx.gpuShort;
    }
    if (ovGpuSub) {
      const parts = [];
      if (gpuMetrics.loadPct !== null) parts.push(`${Math.round(gpuMetrics.loadPct)}% load`);
      if (gpuMetrics.vramUsedMB !== null && gpuMetrics.vramTotalMB) {
        parts.push(`${(gpuMetrics.vramUsedMB / 1024).toFixed(1)} / ${(gpuMetrics.vramTotalMB / 1024).toFixed(1)} GB VRAM`);
      } else if (gpuMetrics.vramTotalMB) {
        parts.push(`${Math.round(gpuMetrics.vramTotalMB / 1024)} GB VRAM`);
      } else {
        parts.push(gpuMetrics.isPdh ? 'Live sensors' : 'Windows graphics');
      }
      ovGpuSub.textContent = parts.join(' \u00b7 ');
    }
    setStatBar(document.getElementById('ovGpuBar'), gpuBarPct, gpuBarPct >= 85);

    const ramRatioText = document.getElementById('ramRatioText');
    const ramSummarySub = document.getElementById('ramSummarySub');
    if (ramRatioText) {
      ramRatioText.textContent = ramTotalMB > 0
        ? `Memory ${(ramUsedMB / 1024).toFixed(1)} / ${Math.round(ramTotalMB / 1024)} GB`
        : `Memory ${ramPct}%`;
    }
    if (ramSummarySub) {
      const ddrPart = ctx.ddrType && ctx.ddrType !== 'RAM' && ctx.ramSpeed
        ? `${ctx.ddrType} ${ctx.ramSpeed}`
        : (ctx.ramSpeed ? `${ctx.ramSpeed} MHz` : '');
      ramSummarySub.textContent = ddrPart ? `${ramPct}% in use \u00b7 ${ddrPart}` : `${ramPct}% in use`;
    }
    setStatBar(document.getElementById('ramBarUsed'), ramPct, ramPct >= 85);

    // Storage (C:) tile
    const st = h.storage || {};
    const stFreeBytes = Math.max(0, Number(st.freeBytes ?? sys.diskFree) || 0);
    const stTotalBytes = Math.max(0, Number(st.totalBytes ?? sys.diskTotal) || 0);
    const stUsedPct = typeof st.usedPct === 'number'
      ? Math.min(100, Math.max(0, Math.round(st.usedPct)))
      : (stTotalBytes > 0 ? Math.round(((stTotalBytes - stFreeBytes) / stTotalBytes) * 100) : 0);
    const ovDiskTag = document.getElementById('ovDiskTag');
    const ovDiskVal = document.getElementById('ovDiskVal');
    const ovDiskSub = document.getElementById('ovDiskSub');
    if (ovDiskTag) {
      const bus = hw.storage?.osBusType || '';
      const media = hw.storage?.osMediaType || '';
      ovDiskTag.textContent = bus && media && !bus.includes(media) ? `${bus} ${media}` : (bus || media || 'OS Drive');
    }
    if (ovDiskVal) {
      ovDiskVal.textContent = stFreeBytes > 0 ? `Storage ${formatBytes(stFreeBytes)} free` : 'Storage ready';
    }
    setStatBar(document.getElementById('ovDiskBar'), stUsedPct, stUsedPct >= 90);

    // Recommended plan counts (unified with Balanced goal & PRIVACY_PRESET_RECOMMENDED)
    const recPerf = (scanData.performance || []).filter((p) => p.recommended && !p.applied);
    const totalTweaks = (scanData.tweaks || []).length;
    const appliedTweaks = (scanData.tweaks || []).filter((t) => t.applied).length;
    const recPrivacySet = new Set(PRIVACY_PRESET_RECOMMENDED);
    const recTweaks = (scanData.tweaks || []).filter((t) => recPrivacySet.has(t.id) && !t.applied);
    const bloatInstalled = (scanData.bloat || []).filter((b) => b.installed);
    const recBloat = bloatInstalled.filter((b) => b.recommended && !b.id.startsWith('xbox-') && b.id !== 'win-camera');
    const recBloatBytes = recBloat.reduce((sum, b) => sum + (Number(b.size) || 0), 0);
    const spaceItems = (scanData.space || []).filter((s) => (Number(s.size) || 0) > 0);
    const recSpace = spaceItems.filter((s) => s.recommended);
    const recSpaceBytes = recSpace.reduce((sum, s) => sum + (Number(s.size) || 0), 0);
    const spaceTotalBytes = spaceItems.reduce((sum, s) => sum + (Number(s.size) || 0), 0);
    const edgeInstalled = (scanData.edge?.components || []).filter((c) => c.installed);
    const recEdge = edgeInstalled.filter((c) => c.recommended && c.id !== 'edge-webview2');
    const recEdgeBytes = recEdge.reduce((sum, c) => sum + (Number(c.size) || 0), 0);

    if (ovDiskSub) {
      ovDiskSub.textContent = spaceTotalBytes > 0
        ? `${formatBytes(spaceTotalBytes)} temp cache ready`
        : 'All tracked caches clean';
    }

    const btnSpaceToggle = document.getElementById('btnSelectAllSpace');
    if (btnSpaceToggle) {
      const allSpaceSelected = spaceItems.length > 0 && spaceItems.every((s) => selected.space.has(s.id));
      btnSpaceToggle.textContent = allSpaceSelected ? 'Deselect all' : 'Select all';
    }

    const recCount = recPerf.length + recTweaks.length + recBloat.length + recSpace.length + recEdge.length;
    const selStats = getTotalSelectionStats();
    const goalLabels = {
      balanced: 'Balanced',
      gaming: 'Gaming Boost',
      privacy: 'Privacy & No AI',
      cleanup: 'Disk Cleanup Only'
    };

    // Hero dynamic Stitch headline & subtitle
    const statusTitle = document.getElementById('homeStatusTitle');
    const statusDesc = document.getElementById('homeStatusDesc');
    const btnOpt = document.getElementById('btnOptimizeEverythingNow');

    if (statusTitle && statusDesc) {
      if (activeHomeGoal && selStats.totalCount > 0) {
        const n = selStats.totalCount;
        const plural = n === 1 ? '' : 's';
        const headlineMap = {
          balanced: `Your PC is running well \u2014 ${n} safe tweak${plural} will unlock balanced speed & privacy.`,
          gaming: `Ready for smoother FPS \u2014 ${n} tweak${plural} will unlock peak gaming responsiveness.`,
          privacy: `Reclaim your privacy \u2014 ${n} change${plural} will silence ads, Copilot & tracking.`,
          cleanup: `Quick cleanup ready \u2014 ${n} cache folder${plural} will reclaim ${formatBytes(selStats.totalBytes)}.`
        };
        statusTitle.textContent = headlineMap[activeHomeGoal] || `${n} change${plural} ready to review.`;
        const freePart = selStats.totalBytes > 0 ? `Frees about ${formatBytes(selStats.totalBytes)}. ` : '';
        statusDesc.textContent = `${goalLabels[activeHomeGoal] || 'Custom'} mode is active. ${freePart}WinPurge keeps everything reversible in one click.`;
      } else if (activeHomeGoal && selStats.totalCount === 0) {
        statusTitle.textContent = `Your PC is dialed in for ${goalLabels[activeHomeGoal] || 'this mode'}.`;
        statusDesc.textContent = 'Every item in this mode is already applied or clean on this PC.';
      } else if (selStats.totalCount > 0) {
        const n = selStats.totalCount;
        statusTitle.textContent = `${n} custom change${n === 1 ? '' : 's'} queued and ready to review.`;
        statusDesc.textContent = `${selStats.totalBytes > 0 ? `Frees about ${formatBytes(selStats.totalBytes)}. ` : ''}Nothing changes until you approve every line in the Review dialog.`;
      } else if (recCount > 0) {
        statusTitle.textContent = `Your PC is running well \u2014 ${recCount} safe improvement${recCount === 1 ? '' : 's'} available.`;
        statusDesc.textContent = 'WinPurge scanned Windows services, GPU scheduling, privacy defaults, and temp caches. Everything below is reversible.';
      } else {
        statusTitle.textContent = 'Your PC is fully optimized.';
        statusDesc.textContent = 'All recommended tweaks, cleanups, and removals are complete.';
      }
    }
    if (btnOpt) btnOpt.disabled = false;

    // 5-column interactive module bento cards
    const homePerfSub = document.getElementById('homePerfSub');
    if (homePerfSub) {
      homePerfSub.textContent = selected.performance.size > 0
        ? `${selected.performance.size} queued tweak${selected.performance.size === 1 ? '' : 's'}`
        : (recPerf.length > 0 ? `${recPerf.length} recommended` : 'All tuned');
    }
    setModuleIndicator(
      document.getElementById('homePerfCount'),
      selected.performance.size === 0 && recPerf.length === 0,
      selected.performance.size > 0
    );

    const homeBloatSub = document.getElementById('homeBloatSub');
    if (homeBloatSub) {
      homeBloatSub.textContent = selected.bloat.size > 0
        ? `${selected.bloat.size} app${selected.bloat.size === 1 ? '' : 's'} queued`
        : (recBloat.length > 0
          ? `${recBloat.length} preinstalled app${recBloat.length === 1 ? '' : 's'}`
          : 'No recommended bloat');
    }
    setModuleIndicator(
      document.getElementById('homeBloatCount'),
      selected.bloat.size === 0 && recBloat.length === 0,
      selected.bloat.size > 0
    );

    const homeSpaceSub = document.getElementById('homeSpaceSub');
    const selSpaceBytes = (scanData.space || []).reduce(
      (sum, s) => sum + (selected.space.has(s.id) ? (Number(s.size) || 0) : 0),
      0
    );
    if (homeSpaceSub) {
      homeSpaceSub.textContent = selected.space.size > 0
        ? `${formatBytes(selSpaceBytes)} reclaimable`
        : (spaceTotalBytes > 0 ? `${formatBytes(spaceTotalBytes)} reclaimable` : 'Caches clean');
    }
    setModuleIndicator(
      document.getElementById('homeSpaceCount'),
      selected.space.size === 0 && spaceTotalBytes <= 0,
      selected.space.size > 0
    );

    const homeEdgeSub = document.getElementById('homeEdgeSub');
    if (homeEdgeSub) {
      homeEdgeSub.textContent = selected.edge.size > 0
        ? `${selected.edge.size} component${selected.edge.size === 1 ? '' : 's'} queued`
        : (edgeInstalled.length > 0
          ? (recEdgeBytes > 0 ? `${formatBytes(recEdgeBytes)} removable` : 'Installed')
          : 'Already removed');
    }
    setModuleIndicator(
      document.getElementById('homeEdgeCount'),
      selected.edge.size === 0 && edgeInstalled.length === 0,
      selected.edge.size > 0
    );

    const homeTweaksSub = document.getElementById('homeTweaksSub');
    if (homeTweaksSub) {
      homeTweaksSub.textContent = selected.tweaks.size > 0
        ? `${appliedTweaks}/${totalTweaks} on \u00b7 ${selected.tweaks.size} queued`
        : `${appliedTweaks}/${totalTweaks} protections on`;
    }
    setModuleIndicator(
      document.getElementById('homeTweaksCount'),
      selected.tweaks.size === 0 && recTweaks.length === 0,
      selected.tweaks.size > 0
    );

    // Storage page total line
    const spaceTotalLine = document.getElementById('spaceTotalLine');
    if (spaceTotalLine) {
      spaceTotalLine.textContent = spaceTotalBytes > 0
        ? `${formatBytes(spaceTotalBytes)} can be freed`
        : 'All tracked caches are clean';
    }

    // Left nav mono badges
    const setNavCount = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    const healthBadgeEl = document.getElementById('navBadgeHealth');
    if (healthBadgeEl) {
      healthBadgeEl.textContent = `${overallHealthScore}`;
      healthBadgeEl.className = `nav-count nav-count-health${overallHealthScore >= 80 ? '' : (overallHealthScore >= 60 ? ' is-warn' : ' is-danger')}`;
    }
    setNavCount('navBadgePerf', selected.performance.size > 0 ? `${selected.performance.size}` : (recPerf.length > 0 ? `${recPerf.length}` : ''));
    setNavCount('navBadgeTweaks', totalTweaks > 0 ? `${appliedTweaks}/${totalTweaks}` : '');
    setNavCount('navBadgeBloat', selected.bloat.size > 0 ? `${selected.bloat.size}` : (bloatInstalled.length > 0 ? `${bloatInstalled.length}` : ''));
    setNavCount('navBadgeEdge', selected.edge.size > 0 ? `${selected.edge.size}` : (recEdgeBytes > 0 ? formatBytes(recEdgeBytes) : ''));
    setNavCount('navBadgeSpace', spaceTotalBytes > 0 ? formatBytes(spaceTotalBytes) : '');

    updateImpactDisplays();
    syncGoalCardsUI();
    updatePendingBar();
  }

  /* ==========================================================================
     Customize Pages: Settings Cards, Expanders, Switches & Checkboxes
     ========================================================================== */
  function bindCardToggle(headEl, inputEl, targetSet, itemId, { syncSwitch = false, groupKey = '' } = {}) {
    if (!headEl || !inputEl) return;
    if (syncSwitch) syncSwitchStateLabel(inputEl);

    const applyState = (checked) => {
      if (inputEl.disabled) return;
      if (checked) targetSet.add(itemId);
      else targetSet.delete(itemId);
      if (syncSwitch) syncSwitchStateLabel(inputEl);
      if (groupKey && presetIntent[groupKey] !== undefined) {
        presetIntent[groupKey] = null;
        syncPresetBarUI(groupKey);
      }
      if (groupKey === 'edge') {
        syncEdgeHostWarnings();
      }
      if (activeHomeGoal) {
        activeHomeGoal = null;
        syncGoalCardsUI();
      }
      updateSummaryUI();
    };

    inputEl.addEventListener('change', () => applyState(inputEl.checked));

    headEl.addEventListener('click', (e) => {
      if (inputEl.disabled) return;
      if (e.target.closest('input, label, button, a')) return;
      inputEl.checked = !inputEl.checked;
      applyState(inputEl.checked);
    });
  }

  function createSettingCard({
    item,
    prefix,
    groupKey = '',
    isChecked,
    sizeLabel = '',
    sizeStrong = false,
    controlType = 'switch', // 'switch' | 'checkbox'
    extraMeta = '',
    reasonsMap = {},
    disabled = false,
    disabledNote = '',
    targetSet
  }) {
    const safeId = String(item.id || 'item').replace(/[^a-zA-Z0-9_-]/g, '-');
    const panelId = `${prefix}-why-${safeId}`;
    const meta = getBeginnerMeta(item, groupKey);
    const fullDesc = String(item.description || '').replace(/\s*\(\s*\)/g, '').trim();
    const reason = String(item.reason || reasonsMap[item.id] || '').trim();
    const hasExtraDetails = Boolean(meta.why || fullDesc || reason || extraMeta);

    const card = document.createElement('div');
    card.className = 'setting-card spotlight-surface';
    card.dataset.expanded = 'false';
    card.dataset.itemId = String(item.id || '');
    card.dataset.group = groupKey;

    const statusCls = meta.statusKind === 'done'
      ? ' is-done'
      : (meta.statusKind === 'warn' ? ' is-optional' : (meta.statusKind === 'advanced' ? ' is-advanced' : ''));
    const statusInner = meta.statusKind === 'done'
      ? `<span class="status-pill-dot" aria-hidden="true"></span>${escapeHtml(meta.statusLabel)}`
      : escapeHtml(meta.statusLabel);
    const statusMarkup = meta.statusLabel
      ? `<span class="row-status${statusCls}">${statusInner}</span>`
      : '';

    const sizeMarkup = sizeLabel
      ? `<span class="${sizeStrong ? 'row-size' : 'row-size-caption'}">${escapeHtml(sizeLabel)}</span>`
      : '';

    const isApplied = Boolean(item.applied) && (groupKey === 'performance' || groupKey === 'tweaks');
    const switchStateText = isApplied
      ? (isChecked ? 'Re-apply' : 'Active')
      : (isChecked ? 'On' : 'Off');
    const switchOnCls = (switchStateText === 'On' || switchStateText === 'Re-apply') ? ' is-on' : '';
    const disabledAttr = disabled ? ' disabled' : '';
    const controlMarkup = controlType === 'checkbox'
      ? `<input type="checkbox" class="fluent-checkbox" ${isChecked && !disabled ? 'checked' : ''}${disabledAttr} aria-label="Select ${escapeHtml(meta.title)}" />`
      : `<label class="switch-control">
           <span class="switch-state${switchOnCls}" aria-hidden="true">${switchStateText}</span>
           <input type="checkbox" switch data-applied="${isApplied}" ${isChecked && !disabled ? 'checked' : ''}${disabledAttr} aria-label="Select ${escapeHtml(meta.title)}" />
         </label>`;

    const expanderBtnMarkup = hasExtraDetails
      ? `<button type="button" class="setting-expander-btn" aria-expanded="false" aria-controls="${panelId}" aria-label="Details: ${escapeHtml(meta.title)}" title="Details"><span class="setting-expander-label">Details</span>${CHEVRON_DOWN_SVG}</button>`
      : '';

    const whyText = meta.why || fullDesc;
    const techCodeParts = [];
    if (fullDesc && fullDesc !== whyText) techCodeParts.push(fullDesc);
    if (extraMeta && extraMeta !== whyText && extraMeta !== fullDesc) techCodeParts.push(extraMeta);

    const techMetaLines = [];
    if (item.name && item.name !== meta.title) {
      techMetaLines.push(`<div class="setting-tech-meta"><strong>Windows setting:</strong>${escapeHtml(item.name)}</div>`);
    }
    if (reason && reason !== fullDesc && reason !== whyText) {
      techMetaLines.push(`<div class="setting-tech-meta"><strong>Profile note:</strong>${escapeHtml(reason)}</div>`);
    }
    const hasTechCol = Boolean(techCodeParts.length || techMetaLines.length);

    const expanderBodyMarkup = hasExtraDetails
      ? `<div class="setting-why-note" id="${panelId}" data-expanded="false" inert>
           <div class="setting-why-drawer-wrap">
             <div class="setting-why-inner${hasTechCol ? '' : ' is-single'}">
               <div class="setting-why-col">
                 <span class="setting-why-heading">Why this helps first-timers</span>
                 <p class="setting-why-plain">${escapeHtml(whyText)}</p>
               </div>
               ${hasTechCol ? `<div class="setting-why-tech-block">
                 <span class="setting-why-tech-heading">Technical detail</span>
                 ${techCodeParts.map((t) => `<code class="setting-tech-code">${escapeHtml(t)}</code>`).join('')}
                 ${techMetaLines.join('')}
               </div>` : ''}
             </div>
           </div>
         </div>`
      : '';

    const effectiveSubtitle = disabledNote || meta.subtitle;
    if (disabled) {
      card.classList.add('is-disabled');
      card.setAttribute('aria-disabled', 'true');
    }

    card.innerHTML = `
      <div class="setting-card-head">
        <div class="setting-info">
          <div class="setting-title-row">
            <span class="setting-title">${escapeHtml(meta.title)}</span>
            ${statusMarkup}
          </div>
          ${effectiveSubtitle ? `<p class="setting-desc">${escapeHtml(effectiveSubtitle)}</p>` : ''}
        </div>
        <div class="setting-controls">
          ${sizeMarkup}
          ${expanderBtnMarkup}
          ${controlMarkup}
        </div>
      </div>
      ${expanderBodyMarkup}
    `;

    const expBtn = card.querySelector('.setting-expander-btn');
    const expNote = card.querySelector('.setting-why-note');
    if (expBtn && expNote) {
      expBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = expBtn.getAttribute('aria-expanded') !== 'true';
        expBtn.setAttribute('aria-expanded', String(next));
        expNote.dataset.expanded = String(next);
        card.dataset.expanded = String(next);
        card.classList.toggle('is-expanded', next);
        if (next) expNote.removeAttribute('inert');
        else expNote.setAttribute('inert', '');
      });
    }

    const head = card.querySelector('.setting-card-head');
    const input = card.querySelector('input[type="checkbox"]');
    bindCardToggle(head, input, targetSet, item.id, { syncSwitch: controlType === 'switch', groupKey });
    return card;
  }

  function renderPerfTab() {
    if (!scanData) return;
    const container = document.getElementById('perfCardsContainer');
    if (!container) return;
    container.innerHTML = '';

    const items = scanData.performance || [];
    const reasonsMap = scanData.profile?.reasons || {};

    const groups = [
      { key: 'gpu', title: 'Graphics', items: [] },
      { key: 'ram', title: 'Memory', items: [] },
      { key: 'cpu', title: 'CPU & network', items: [] },
      { key: 'other', title: 'Other', items: [] }
    ];

    items.forEach((p) => {
      const cat = String(p.category || '').toUpperCase();
      if (cat.includes('GPU') || cat.includes('GRAPHICS')) groups[0].items.push(p);
      else if (cat.includes('RAM') || cat.includes('MEMORY')) groups[1].items.push(p);
      else if (cat.includes('CPU') || cat.includes('NET') || cat.includes('SSD') || cat.includes('INPUT') || cat.includes('LATENCY')) groups[2].items.push(p);
      else groups[3].items.push(p);
    });

    groups.forEach((g) => {
      if (!g.items.length) return;
      const section = document.createElement('section');
      section.className = 'settings-group';
      const head = document.createElement('div');
      head.className = 'settings-group-head';
      head.innerHTML = `<span class="settings-group-icon">${GROUP_ICON_SVGS[g.key] || GROUP_ICON_SVGS.other}</span><h3 class="settings-group-title">${escapeHtml(g.title)}</h3>`;
      section.appendChild(head);

      const grid = document.createElement('div');
      grid.className = 'settings-bento-grid';
      g.items.forEach((p) => {
        grid.appendChild(createSettingCard({
          item: p,
          prefix: 'perf',
          groupKey: 'performance',
          isChecked: selected.performance.has(p.id),
          controlType: 'switch',
          reasonsMap,
          targetSet: selected.performance
        }));
      });
      section.appendChild(grid);
      container.appendChild(section);
    });
    syncPresetBarUI('performance');
  }

  function renderTweaksTab() {
    if (!scanData) return;
    const container = document.getElementById('tweaksCardsContainer');
    if (!container) return;
    container.innerHTML = '';

    const reasonsMap = scanData.profile?.reasons || {};
    (scanData.tweaks || []).forEach((t) => {
      container.appendChild(createSettingCard({
        item: t,
        prefix: 'tweak',
        groupKey: 'tweaks',
        isChecked: selected.tweaks.has(t.id),
        controlType: 'switch',
        reasonsMap,
        targetSet: selected.tweaks
      }));
    });
    syncPresetBarUI('tweaks');
  }

  function getFilteredBloatItems() {
    if (!scanData || !scanData.bloat) return [];
    return scanData.bloat.filter((b) => {
      if (showInstalledOnly && !b.installed) return false;
      if (bloatSearchQuery) {
        const q = bloatSearchQuery.toLowerCase();
        const meta = getBeginnerMeta(b, 'bloat');
        const hay = `${meta.title} ${meta.subtitle} ${meta.keywords.join(' ')} ${b.name} ${b.pattern} ${b.description} ${b.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderBloatTab() {
    if (!scanData) return;
    const container = document.getElementById('bloatCardsContainer');
    if (!container) return;
    container.innerHTML = '';

    const items = getFilteredBloatItems();
    if (!items.length) {
      container.innerHTML =
        '<div class="empty-state">No matching apps found. Turn off "Installed only" to see removed apps.</div>';
      syncPresetBarUI('bloat');
      return;
    }

    const byCategory = new Map();
    items.forEach((b) => {
      const cat = b.category || 'Apps';
      if (!byCategory.has(cat)) byCategory.set(cat, []);
      byCategory.get(cat).push(b);
    });

    for (const [cat, list] of byCategory.entries()) {
      const section = document.createElement('section');
      section.className = 'settings-group';
      const head = document.createElement('div');
      head.className = 'settings-group-head';
      head.innerHTML = `<span class="settings-group-icon">${GROUP_ICON_SVGS.apps}</span><h3 class="settings-group-title">${escapeHtml(cat.replace(/Slop/gi, 'apps').replace(/Nagware/gi, 'prompts'))}</h3>`;
      section.appendChild(head);

      const grid = document.createElement('div');
      grid.className = 'settings-bento-grid';
      list.forEach((b) => {
        const sizeBytes = Number(b.size) || 0;
        grid.appendChild(createSettingCard({
          item: b,
          prefix: 'bloat',
          groupKey: 'bloat',
          isChecked: selected.bloat.has(b.id),
          sizeLabel: sizeBytes > 0 ? formatBytes(sizeBytes) : (b.installed ? '' : '0 MB'),
          sizeStrong: false,
          controlType: 'checkbox',
          extraMeta: b.pattern ? `Package: ${b.pattern}` : '',
          targetSet: selected.bloat
        }));
      });
      section.appendChild(grid);
      container.appendChild(section);
    }
    syncPresetBarUI('bloat');
  }

  function renderEdgeTab() {
    if (!scanData || !scanData.edge) return;
    const edge = scanData.edge;

    const verEl = document.getElementById('edgeStatVersions');
    const svcEl = document.getElementById('edgeStatServices');
    const procEl = document.getElementById('edgeStatProcs');
    const lockEl = document.getElementById('edgeStatLock');
    if (verEl) verEl.textContent = edge.versions?.length ? edge.versions.join(', ') : 'Removed';
    if (svcEl) svcEl.textContent = edge.services?.length ? `${edge.services.length} present` : 'None';
    if (procEl) procEl.textContent = `${edge.runningProcs || 0} running`;
    if (lockEl) lockEl.textContent = edge.locked ? 'Locked' : 'Unlocked';

    const container = document.getElementById('edgeCardsContainer');
    if (!container) return;
    container.innerHTML = '';

    const webView2Host = isRunningInWebView2();
    if (webView2Host) {
      selected.edge.delete('edge-webview2');
    }
    (edge.components || []).forEach((comp) => {
      const sizeBytes = Number(comp.size) || 0;
      const isProtectedWebView2 = webView2Host && comp.id === 'edge-webview2';
      container.appendChild(createSettingCard({
        item: comp,
        prefix: 'edge',
        groupKey: 'edge',
        isChecked: !isProtectedWebView2 && selected.edge.has(comp.id),
        sizeLabel: comp.id === 'edge-lock' ? 'Policy' : formatBytes(sizeBytes),
        sizeStrong: false,
        controlType: 'checkbox',
        extraMeta: comp.path || '',
        disabled: isProtectedWebView2,
        disabledNote: isProtectedWebView2 ? "Protected — powers WinPurge's native window" : '',
        targetSet: selected.edge
      }));
    });
    syncEdgeHostWarnings();
  }

  function renderSpaceTab() {
    if (!scanData || !scanData.space) return;
    const container = document.getElementById('spaceCardsContainer');
    if (!container) return;
    container.innerHTML = '';

    const sorted = [...scanData.space].sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
    sorted.forEach((item) => {
      container.appendChild(createSettingCard({
        item,
        prefix: 'space',
        groupKey: 'space',
        isChecked: selected.space.has(item.id),
        sizeLabel: formatBytes(Number(item.size) || 0),
        sizeStrong: true,
        controlType: 'checkbox',
        extraMeta: item.path || '',
        targetSet: selected.space
      }));
    });
  }

  /* ==========================================================================
     Review ContentDialog (SINGLE way to apply anything)
     ========================================================================== */
  function buildReviewGroups() {
    const groups = [
      { key: 'performance', title: 'Performance', items: [], map: new Map((scanData?.performance || []).map((x) => [x.id, x])) },
      { key: 'tweaks', title: 'Privacy', items: [], map: new Map((scanData?.tweaks || []).map((x) => [x.id, x])) },
      { key: 'bloat', title: 'Apps', items: [], map: new Map((scanData?.bloat || []).map((x) => [x.id, x])) },
      { key: 'edge', title: 'Microsoft Edge', items: [], map: new Map((scanData?.edge?.components || []).map((x) => [x.id, x])) },
      { key: 'space', title: 'Storage', items: [], map: new Map((scanData?.space || []).map((x) => [x.id, x])) }
    ];

    groups.forEach((g) => {
      const set = selected[g.key];
      for (const id of set) {
        const item = g.map.get(id);
        if (!item) continue;
        const meta = getBeginnerMeta(item, g.key);
        const sizeBytes = (g.key === 'bloat' || g.key === 'edge' || g.key === 'space')
          ? (Number(item.size) || 0)
          : 0;
        const caption = sizeBytes > 0
          ? (g.key === 'space' ? `Frees ${formatBytes(sizeBytes)}` : `Removes ${formatBytes(sizeBytes)}`)
          : meta.subtitle;
        g.items.push({ id, name: meta.title, caption, sizeBytes });
      }
    });
    return groups;
  }

  function updateReviewFooter() {
    const { totalCount, totalBytes } = getTotalSelectionStats();
    const isDryRun = Boolean(document.getElementById('chkDryRun')?.checked);
    const restoreOn = Boolean(document.getElementById('chkRestorePoint')?.checked);

    const subEl = document.getElementById('reviewDialogSubtitle');
    if (subEl) {
      if (isDryRun) {
        subEl.textContent = 'Dry run is enabled. No changes will be made to this PC.';
      } else if (restoreOn) {
        subEl.textContent = 'These changes will be applied to this PC. A restore point is created first.';
      } else {
        subEl.textContent = 'These changes will be applied directly to this PC without a restore point.';
      }
    }

    const totalEl = document.getElementById('reviewDialogTotal');
    if (totalEl) {
      const base = `${totalCount} change${totalCount === 1 ? '' : 's'}`;
      totalEl.textContent = totalBytes > 0 ? `${base} \u00b7 frees about ${formatBytes(totalBytes)}` : base;
    }

    const btn = document.getElementById('btnConfirmApply');
    if (btn) {
      btn.disabled = totalCount === 0;
      const verb = isDryRun ? 'Simulate' : 'Apply';
      animateCounter(btn, totalCount, {
        format: (v) => {
          const n = Math.round(v);
          return `${verb} ${n} change${n === 1 ? '' : 's'}`;
        },
        duration: 180
      });
    }
    updateImpactDisplays();
    syncEdgeHostWarnings();
  }

  function renderReviewBody() {
    const body = document.getElementById('reviewDialogBody');
    if (!body) return;
    body.innerHTML = '';

    const groups = buildReviewGroups().filter((g) => g.items.length > 0);
    if (!groups.length) {
      body.innerHTML = '<div class="review-empty">No changes selected.</div>';
      updateReviewFooter();
      return;
    }

    groups.forEach((g) => {
      const sec = document.createElement('div');
      sec.className = 'review-group';

      const head = document.createElement('div');
      head.className = 'review-group-head';
      head.innerHTML = `<span>${escapeHtml(g.title)}</span><span class="review-group-count">${g.items.length}</span>`;
      sec.appendChild(head);

      g.items.forEach((item) => {
        const label = document.createElement('label');
        label.className = 'review-item';
        label.innerHTML = `
          <input type="checkbox" class="fluent-checkbox" checked />
          <span class="review-item-copy">
            <span class="review-item-title">${escapeHtml(item.name)}</span>
            ${item.caption ? `<div class="review-item-meta">${escapeHtml(item.caption)}</div>` : ''}
          </span>
        `;
        const chk = label.querySelector('input');
        chk.addEventListener('change', () => {
          if (chk.checked) selected[g.key].add(item.id);
          else selected[g.key].delete(item.id);
          if (presetIntent[g.key] !== undefined) presetIntent[g.key] = null;
          activeHomeGoal = null;
          head.querySelector('.review-group-count').textContent = String(selected[g.key].size);
          syncGroupInputsInPlace(g.key, [], { animate: false });
          syncAllPresetBars();
          syncGoalCardsUI();
          updateReviewFooter();
          updateSummaryUI();
        });
        sec.appendChild(label);
      });

      body.appendChild(sec);
    });

    updateReviewFooter();
  }

  function openReviewDialog({ selectRecommended = false } = {}) {
    if (selectRecommended && scanData) {
      applyRecommendedDefaults();
    }
    renderReviewBody();
    const dlg = document.getElementById('reviewDialog');
    if (dlg && !dlg.open) dlg.showModal();
  }

  function showHomeResultBanner(text, tone = 'ok') {
    const bar = document.getElementById('homeResultBanner');
    const txt = document.getElementById('homeResultText');
    if (!bar || !txt) return;
    bar.className = `info-bar${tone === 'error' ? ' is-error' : (tone === 'warn' ? ' is-warn' : '')}`;
    txt.textContent = text;
    bar.hidden = false;
  }

  /* ==========================================================================
     Health — Task Manager "Performance" Style (1 Hz In-Place Patching)
     ========================================================================== */
  function pushHistory(arr, val, tsMs, clampMax = null) {
    if (val === null || val === undefined || val === '') return;
    const n = Number(val);
    if (!Number.isFinite(n)) return;
    let clamped = Math.max(0, n);
    if (typeof clampMax === 'number') clamped = Math.min(clampMax, clamped);
    const rounded = Math.round(clamped * 100) / 100;
    const ts = Number.isFinite(tsMs) ? tsMs : Date.now();
    if (arr.length === 0) arr.push({ ts: ts - 1000, val: rounded }, { ts, val: rounded });
    else arr.push({ ts, val: rounded });
    while (arr.length > MAX_HISTORY) arr.shift();
  }

  function recordHealthSnapshot(h, stamp) {
    if (!h) return;
    const key = stamp || `${h.cpu?.loadPct}-${h.memory?.usedMB}-${h.gpu?.tempC ?? 'na'}-${h.network?.rxKBps ?? 0}`;
    if (lastHealthSampleStamp && key === lastHealthSampleStamp) return;
    lastHealthSampleStamp = key;

    const parsedTs = stamp ? Date.parse(stamp) : NaN;
    const tsMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();

    pushHistory(healthHistory.cpu, h.cpu?.loadPct, tsMs, 100);
    pushHistory(healthHistory.ram, h.memory?.usedPct, tsMs, 100);
    pushHistory(healthHistory.diskRead, h.storage?.readMBps, tsMs);
    pushHistory(healthHistory.diskWrite, h.storage?.writeMBps, tsMs);
    pushHistory(healthHistory.netRx, h.network?.rxKBps, tsMs);
    pushHistory(healthHistory.netTx, h.network?.txKBps, tsMs);

    const gpuMetrics = resolveGpuMetrics(h.gpu, scanData?.hardware?.gpu);
    if (gpuMetrics.tempC !== null) pushHistory(healthHistory.gpuTemp, gpuMetrics.tempC, tsMs, 100);
    if (gpuMetrics.loadPct !== null) pushHistory(healthHistory.gpuLoad, gpuMetrics.loadPct, tsMs, 100);
    if (typeof h.battery?.pct === 'number') pushHistory(healthHistory.bat, h.battery.pct, tsMs, 100);
  }

  function niceScaleMax(seriesA, seriesB = null, floor = 10) {
    let peak = 0;
    if (Array.isArray(seriesA)) for (const pt of seriesA) peak = Math.max(peak, Number(pt?.val) || 0);
    if (Array.isArray(seriesB)) for (const pt of seriesB) peak = Math.max(peak, Number(pt?.val) || 0);
    const target = Math.max(floor, peak * 1.15);
    const exp = Math.floor(Math.log10(target));
    const base = Math.pow(10, exp);
    const norm = target / base;
    let niceNorm = 10;
    if (norm <= 1) niceNorm = 1;
    else if (norm <= 2) niceNorm = 2;
    else if (norm <= 2.5) niceNorm = 2.5;
    else if (norm <= 5) niceNorm = 5;
    return niceNorm * base;
  }

  function buildSparklinePoints(series, maxVal, w = 48, h = 28) {
    if (!Array.isArray(series) || series.length === 0) return { line: '', area: '' };
    const cap = Math.max(0.01, Number(maxVal) || 100);
    const denom = Math.max(1, series.length - 1);
    const coords = series.map((pt, i) => {
      const val = Math.min(cap, Math.max(0, Number(pt?.val) || 0));
      const x = series.length === 1 ? w : (i / denom) * w;
      const y = h - 2 - (val / cap) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const line = coords.join(' ');
    const lastX = coords[coords.length - 1].split(',')[0];
    const firstX = coords[0].split(',')[0];
    return { line, area: `${line} ${lastX},${h} ${firstX},${h}` };
  }

  function patchInteractiveChart(hostEl, chartId, series, {
    maxVal = 100,
    secondarySeries = null,
    primaryLabel = 'Value',
    secondaryLabel = '',
    formatValue = (v) => `${Math.round(v)}`,
    formatSecondaryValue = (v) => `${Math.round(v)}`,
    formatAxis = (v) => `${Math.round(v)}`,
    ariaLabel = 'Telemetry chart',
    emptyText = 'Waiting for live data...',
    footerLeft = '',
    footerRight = ''
  } = {}) {
    if (!hostEl) return;
    const W = 560;
    const H = 190;
    const x0 = 44;
    const x1 = 550;
    const w = x1 - x0;
    const yTop = 14;
    const yBot = 166;
    const h = yBot - yTop;
    const yMid = (yTop + yBot) / 2;
    const cap = Math.max(0.01, Number(maxVal) || 100);

    const safeChartId = String(chartId || 'chart').replace(/[^a-zA-Z0-9_-]/g, '');
    const gradId = `chartCrimsonArea-${safeChartId}`;

    let wrap = hostEl.querySelector('.chart-canvas-wrap');
    if (!wrap) {
      hostEl.innerHTML = `
        <div class="chart-canvas-wrap" data-chart-id="${escapeHtml(chartId)}">
          <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(ariaLabel)}">
            <defs>
              <linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#FF535A" stop-opacity="0.32" />
                <stop offset="55%" stop-color="#E4283D" stop-opacity="0.14" />
                <stop offset="100%" stop-color="#D91E36" stop-opacity="0.01" />
              </linearGradient>
            </defs>
            <text class="chart-axis-label" data-axis="top" x="${x0 - 8}" y="${yTop + 4}" text-anchor="end"></text>
            <text class="chart-axis-label" data-axis="mid" x="${x0 - 8}" y="${yMid + 4}" text-anchor="end"></text>
            <text class="chart-axis-label" data-axis="bot" x="${x0 - 8}" y="${yBot + 4}" text-anchor="end"></text>
            <line x1="${x0}" y1="${yTop}" x2="${x1}" y2="${yTop}" class="spark-grid-line" />
            <line x1="${x0}" y1="${yMid}" x2="${x1}" y2="${yMid}" class="spark-grid-line" />
            <line x1="${x0}" y1="${yBot}" x2="${x1}" y2="${yBot}" class="spark-grid-line" />
            <text class="chart-empty-label" x="${(x0 + x1) / 2}" y="${yMid + 4}" text-anchor="middle" hidden></text>
            <polygon class="spark-area" fill="url(#${gradId})" points="" hidden />
            <polyline class="spark-line-secondary" stroke="var(--text-3)" points="" hidden />
            <polyline class="spark-line" stroke="var(--crimson-glow)" points="" hidden />
            <circle class="spark-last-dot" cx="0" cy="0" r="4" fill="var(--crimson-glow)" stroke="var(--surface-lowest)" stroke-width="1.5" hidden />
            <line class="chart-crosshair" x1="0" y1="${yTop}" x2="0" y2="${yBot}" hidden />
            <circle class="chart-hover-dot" cx="0" cy="0" r="4" fill="var(--crimson-glow)" stroke="var(--on-accent)" stroke-width="1.5" hidden />
            <circle class="chart-hover-dot-secondary" cx="0" cy="0" r="3" fill="var(--text-3)" hidden />
          </svg>
          <div class="chart-tooltip" hidden aria-hidden="true"></div>
        </div>
        <div class="chart-stats-footer">
          <span class="chart-stats-left"></span>
          <span class="chart-stats-right"></span>
        </div>
      `;
      wrap = hostEl.querySelector('.chart-canvas-wrap');
    }

    wrap.dataset.chartId = chartId;
    const svg = wrap.querySelector('.chart-svg');
    const gradEl = svg.querySelector('linearGradient');
    const axisTop = svg.querySelector('[data-axis="top"]');
    const axisMid = svg.querySelector('[data-axis="mid"]');
    const axisBot = svg.querySelector('[data-axis="bot"]');
    const emptyLabel = svg.querySelector('.chart-empty-label');
    const areaEl = svg.querySelector('.spark-area');
    if (gradEl && gradEl.id !== gradId) gradEl.id = gradId;
    if (areaEl && areaEl.getAttribute('fill') !== `url(#${gradId})`) {
      areaEl.setAttribute('fill', `url(#${gradId})`);
    }
    const secLineEl = svg.querySelector('.spark-line-secondary');
    const lineEl = svg.querySelector('.spark-line');
    const lastDotEl = svg.querySelector('.spark-last-dot');
    const footerLeftEl = hostEl.querySelector('.chart-stats-left');
    const footerRightEl = hostEl.querySelector('.chart-stats-right');

    svg.setAttribute('aria-label', ariaLabel);
    if (axisTop) axisTop.textContent = formatAxis(cap);
    if (axisMid) axisMid.textContent = formatAxis(cap / 2);
    if (axisBot) axisBot.textContent = formatAxis(0);

    let stats = null;
    if (!Array.isArray(series) || series.length === 0) {
      chartRegistry.delete(chartId);
      if (emptyLabel) {
        emptyLabel.textContent = emptyText;
        emptyLabel.removeAttribute('hidden');
      }
      if (areaEl) areaEl.setAttribute('hidden', '');
      if (secLineEl) secLineEl.setAttribute('hidden', '');
      if (lineEl) lineEl.setAttribute('hidden', '');
      if (lastDotEl) lastDotEl.setAttribute('hidden', '');
    } else {
      const buildCoords = (arr) => {
        const denom = Math.max(1, arr.length - 1);
        return arr.map((pt, idx) => {
          const val = Number(pt?.val) || 0;
          const clamped = Math.min(cap, Math.max(0, val));
          const x = arr.length === 1 ? x1 : x0 + (idx / denom) * w;
          const y = yBot - (clamped / cap) * h;
          return [x, y];
        });
      };

      const coords = buildCoords(series);
      const polyPts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      const areaPts = `${polyPts} ${coords[coords.length - 1][0].toFixed(1)},${yBot} ${coords[0][0].toFixed(1)},${yBot}`;
      const lastPt = coords[coords.length - 1];

      let secCoords = null;
      if (Array.isArray(secondarySeries) && secondarySeries.length > 0) {
        secCoords = buildCoords(secondarySeries);
        const secPts = secCoords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
        if (secLineEl) {
          secLineEl.setAttribute('points', secPts);
          secLineEl.removeAttribute('hidden');
        }
      } else {
        if (secLineEl) secLineEl.setAttribute('hidden', '');
        const hSec = svg.querySelector('.chart-hover-dot-secondary');
        if (hSec) hSec.setAttribute('hidden', '');
      }

      if (emptyLabel) emptyLabel.setAttribute('hidden', '');
      if (areaEl) {
        areaEl.setAttribute('points', areaPts);
        areaEl.removeAttribute('hidden');
      }
      if (lineEl) {
        lineEl.setAttribute('points', polyPts);
        lineEl.removeAttribute('hidden');
      }
      if (lastDotEl) {
        lastDotEl.setAttribute('cx', lastPt[0].toFixed(1));
        lastDotEl.setAttribute('cy', lastPt[1].toFixed(1));
        lastDotEl.removeAttribute('hidden');
      }

      chartRegistry.set(chartId, {
        W, x0, x1, w, series, coords,
        secondarySeries: Array.isArray(secondarySeries) && secondarySeries.length ? secondarySeries : null,
        secondaryCoords: secCoords,
        primaryLabel, secondaryLabel, formatValue, formatSecondaryValue
      });

      const vals = series.map((p) => Number(p?.val) || 0);
      stats = {
        minV: Math.min(...vals),
        maxV: Math.max(...vals),
        avgV: vals.reduce((a, b) => a + b, 0) / vals.length
      };
    }

    if (footerLeftEl) footerLeftEl.textContent = typeof footerLeft === 'function' ? footerLeft(stats) : footerLeft;
    if (footerRightEl) footerRightEl.textContent = typeof footerRight === 'function' ? footerRight(stats) : footerRight;
  }

  function hideChartOverlay(wrap) {
    if (!wrap) return;
    ['.chart-crosshair', '.chart-hover-dot', '.chart-hover-dot-secondary'].forEach((sel) => {
      const el = wrap.querySelector(sel);
      if (el) el.setAttribute('hidden', '');
    });
    const tip = wrap.querySelector('.chart-tooltip');
    if (tip) tip.hidden = true;
  }

  function updateChartHoverOverlay(clientX) {
    const host = document.getElementById('tmDeviceChartHost');
    const wrap = host?.querySelector('.chart-canvas-wrap');
    if (!wrap) return;
    const chartId = wrap.dataset.chartId;
    const meta = chartRegistry.get(chartId);
    if (!meta || !meta.series?.length) {
      hideChartOverlay(wrap);
      return;
    }

    const svg = wrap.querySelector('.chart-svg');
    const rect = svg?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;

    const svgX = ((clientX - rect.left) / rect.width) * meta.W;
    const clampedX = Math.min(meta.x1, Math.max(meta.x0, svgX));
    const frac = (clampedX - meta.x0) / Math.max(1, meta.w);
    const idx = meta.series.length === 1 ? 0 : Math.min(meta.series.length - 1, Math.max(0, Math.round(frac * (meta.series.length - 1))));

    const pt = meta.series[idx];
    const [px, py] = meta.coords[idx];
    const crosshair = wrap.querySelector('.chart-crosshair');
    const dot = wrap.querySelector('.chart-hover-dot');
    const secDot = wrap.querySelector('.chart-hover-dot-secondary');
    const tip = wrap.querySelector('.chart-tooltip');

    if (crosshair) {
      crosshair.setAttribute('x1', px.toFixed(1));
      crosshair.setAttribute('x2', px.toFixed(1));
      crosshair.removeAttribute('hidden');
    }
    if (dot) {
      dot.setAttribute('cx', px.toFixed(1));
      dot.setAttribute('cy', py.toFixed(1));
      dot.removeAttribute('hidden');
    }

    const timeStr = new Date(pt.ts || Date.now()).toTimeString().slice(0, 8);
    let valText = `${meta.primaryLabel} ${meta.formatValue(pt.val)}`;
    if (meta.secondarySeries && meta.secondaryCoords) {
      const sIdx = Math.min(meta.secondarySeries.length - 1, idx);
      const secPt = meta.secondarySeries[sIdx];
      const [sx, sy] = meta.secondaryCoords[sIdx];
      if (secDot && secPt) {
        secDot.setAttribute('cx', sx.toFixed(1));
        secDot.setAttribute('cy', sy.toFixed(1));
        secDot.removeAttribute('hidden');
      }
      if (secPt) valText += ` \u00b7 ${meta.secondaryLabel} ${meta.formatSecondaryValue(secPt.val)}`;
    }

    if (tip) {
      tip.textContent = `${timeStr} \u00b7 ${valText}`;
      const pctX = (px / meta.W) * 100;
      tip.style.left = `${pctX.toFixed(2)}%`;
      tip.style.transform = pctX > 58 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
      tip.hidden = false;
    }
  }

  function initChartHoverDelegation() {
    const host = document.getElementById('tmDeviceChartHost');
    if (!host) return;
    host.addEventListener('mousemove', (e) => {
      hoveredChart = { clientX: e.clientX };
      updateChartHoverOverlay(e.clientX);
    });
    host.addEventListener('mouseleave', () => {
      hoveredChart = null;
      hideChartOverlay(host.querySelector('.chart-canvas-wrap'));
    });
  }

  function recomputeLiveSubsystems() {
    if (!scanData || !scanData.health) return;
    const h = scanData.health;
    const sys = scanData.system || {};
    const hw = scanData.hardware || {};
    const perfApplied = new Map((scanData.performance || []).map((p) => [p.id, Boolean(p.applied)]));
    const perfRec = new Map((scanData.performance || []).map((p) => [p.id, Boolean(p.recommended)]));
    const clamp = (v) => Math.min(100, Math.max(0, Math.round(v)));

    let cpuScore = 100;
    const cpuLoad = Number(h.cpu?.loadPct) || 0;
    if (cpuLoad >= 85) cpuScore -= 20;
    else if (cpuLoad >= 70) cpuScore -= 10;
    const powerPlan = String(h.os?.powerPlan || sys.powerPlan || '');
    if (perfRec.get('perf-powerplan') && !/ultimate|high/i.test(powerPlan)) cpuScore -= 15;
    ['perf-throttling', 'perf-win32prio', 'perf-timer', 'perf-network-nagle', 'perf-mouse-raw'].forEach((id) => {
      if (perfRec.get(id) && !perfApplied.get(id)) cpuScore -= 4;
    });
    cpuScore = clamp(cpuScore);

    let gpuScore = 100;
    const gpuMetrics = resolveGpuMetrics(h.gpu, hw.gpu);
    if (gpuMetrics.tempC !== null) {
      if (gpuMetrics.tempC >= 88) gpuScore -= 35;
      else if (gpuMetrics.tempC >= 80) gpuScore -= 18;
      else if (gpuMetrics.tempC >= 72) gpuScore -= 8;
    }
    if (gpuMetrics.vramTotalMB && gpuMetrics.vramUsedMB !== null) {
      const ratio = gpuMetrics.vramUsedMB / gpuMetrics.vramTotalMB;
      if (ratio >= 0.9) gpuScore -= 15;
      else if (ratio >= 0.8) gpuScore -= 8;
    }
    ['perf-hags', 'perf-gpu-prio', 'perf-transparency'].forEach((id) => {
      if (perfRec.get(id) && !perfApplied.get(id)) gpuScore -= 8;
    });
    gpuScore = clamp(gpuScore);

    let memScore = 100;
    const ramPct = Number(h.memory?.usedPct) || 0;
    if (ramPct >= 92) memScore -= 35;
    else if (ramPct >= 85) memScore -= 22;
    else if (ramPct >= 75) memScore -= 12;
    else if (ramPct >= 65) memScore -= 5;
    if ((Number(h.memory?.nonPagedPoolMB) || 0) > 1024) memScore -= 12;
    ['perf-svchost', 'perf-ndu', 'perf-sysmain', 'perf-startup-edge', 'perf-startup-bloat'].forEach((id) => {
      if (perfRec.get(id) && !perfApplied.get(id)) memScore -= 5;
    });
    memScore = clamp(memScore);

    let storScore = 100;
    const dHealth = String(h.storage?.healthStatus || hw.storage?.healthStatus || 'Healthy');
    if (dHealth && dHealth !== 'Healthy') storScore -= 45;
    const dUsedPct = Number(h.storage?.usedPct) || 0;
    if (dUsedPct >= 95) storScore -= 35;
    else if (dUsedPct >= 90) storScore -= 22;
    else if (dUsedPct >= 80) storScore -= 12;
    else if (dUsedPct >= 70) storScore -= 5;
    if (perfRec.get('perf-ntfs') && !perfApplied.get('perf-ntfs')) storScore -= 8;
    const cacheGB = (Number(h.storage?.junkBytes ?? h.os?.junkBytes) || 0) / (1024 * 1024 * 1024);
    if (cacheGB > 2.0) storScore -= 8;
    else if (cacheGB > 0.5) storScore -= 4;
    storScore = clamp(storScore);

    const existing = h.subsystems || {};
    const cleanScore = typeof existing.cleanliness === 'number' ? existing.cleanliness : 90;
    const privScore = typeof existing.privacy === 'number' ? existing.privacy : 90;

    h.subsystems = { cpu: cpuScore, gpu: gpuScore, memory: memScore, storage: storScore, cleanliness: cleanScore, privacy: privScore };
    h.overallScore = clamp((cpuScore + gpuScore + memScore + storScore + cleanScore + privScore) / 6);
  }

  function patchMetaGrid(el, pairs) {
    if (!el) return;
    if (el.children.length !== pairs.length || !el.querySelector('.chart-meta-item')) {
      el.innerHTML = pairs
        .map(([k, v]) => `<div class="chart-meta-item"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`)
        .join('');
      return;
    }
    for (let i = 0; i < pairs.length; i++) {
      const row = el.children[i];
      const dt = row.querySelector('dt');
      const dd = row.querySelector('dd');
      const kStr = String(pairs[i][0] ?? '');
      const vStr = String(pairs[i][1] ?? '');
      if (dt && dt.textContent !== kStr) dt.textContent = kStr;
      if (dd && dd.textContent !== vStr) dd.textContent = vStr;
    }
  }

  function patchSubsystemsList(listEl, subRows) {
    if (!listEl) return;
    if (listEl.children.length !== subRows.length) {
      listEl.innerHTML = subRows.map((item) => {
        const s = Math.min(100, Math.max(0, Math.round(Number(item.score) || 0)));
        const tone = scoreTone(s);
        const valCls = tone === 'ok' ? '' : ` tone-${tone}`;
        const barCls = tone === 'ok' ? '' : ` tone-${tone}`;
        return `
          <div class="subsystem-row">
            <div class="subsystem-top">
              <span class="subsystem-name">${escapeHtml(item.label)}</span>
              <span class="subsystem-val${valCls}">${s}</span>
            </div>
            <div class="subsystem-bar-track" aria-hidden="true">
              <div class="subsystem-bar-fill${barCls}" style="--bar-pct: ${s}%"></div>
            </div>
          </div>
        `;
      }).join('');
      return;
    }

    for (let i = 0; i < subRows.length; i++) {
      const s = Math.min(100, Math.max(0, Math.round(Number(subRows[i].score) || 0)));
      const tone = scoreTone(s);
      const row = listEl.children[i];
      const valEl = row.querySelector('.subsystem-val');
      const fillEl = row.querySelector('.subsystem-bar-fill');
      if (valEl) {
        valEl.textContent = String(s);
        valEl.className = `subsystem-val${tone === 'ok' ? '' : ` tone-${tone}`}`;
      }
      if (fillEl) {
        fillEl.className = `subsystem-bar-fill${tone === 'ok' ? '' : ` tone-${tone}`}`;
        fillEl.style.setProperty('--bar-pct', `${s}%`);
      }
    }
  }

  function computeCoreGridCols(count) {
    const n = Math.max(1, Math.round(Number(count) || 1));
    if (n <= 8) return n;
    if (n <= 12) return 6;
    if (n <= 16) return 8;
    if (n <= 24) return 12;
    return 16;
  }

  function renderPerCoreMatrix(perCorePct) {
    const coresEl = document.getElementById('healthCpuCores');
    if (!coresEl) return;
    if (!Array.isArray(perCorePct) || perCorePct.length === 0) {
      coresEl.hidden = true;
      return;
    }

    coresEl.hidden = false;
    coresEl.style.setProperty('--core-cols', String(computeCoreGridCols(perCorePct.length)));

    if (coresEl.children.length === perCorePct.length) {
      for (let i = 0; i < perCorePct.length; i++) {
        const pct = Math.min(100, Math.max(0, Math.round(Number(perCorePct[i]) || 0)));
        const col = coresEl.children[i];
        const fill = col.querySelector('.core-bar-fill');
        const txt = col.querySelector('.core-bar-pct');
        if (fill) {
          fill.style.setProperty('--core-pct', `${Math.max(3, pct)}%`);
          fill.className = `core-bar-fill${pct >= 85 ? ' tone-danger' : ''}`;
        }
        if (txt && txt.textContent !== `${pct}%`) txt.textContent = `${pct}%`;
      }
      return;
    }

    coresEl.innerHTML = perCorePct.map((rawPct, i) => {
      const pct = Math.min(100, Math.max(0, Math.round(Number(rawPct) || 0)));
      return `
        <div class="core-bar-col" title="Thread ${i}: ${pct}%">
          <span class="core-bar-label">T${i}</span>
          <div class="core-bar-track" aria-hidden="true">
            <div class="core-bar-fill${pct >= 85 ? ' tone-danger' : ''}" style="--core-pct: ${Math.max(3, pct)}%"></div>
          </div>
          <span class="core-bar-pct">${pct}%</span>
        </div>
      `;
    }).join('');
  }

  function renderGpuVramBar(gpuMetrics, hwGpu) {
    const wrap = document.getElementById('healthGpuVramBar');
    if (!wrap) return;
    if (!wrap.querySelector('.vram-bar-head')) {
      wrap.innerHTML = `
        <div class="vram-bar-head">
          <span class="vram-label"></span>
          <span class="vram-val"></span>
        </div>
        <div class="vram-bar-track" aria-hidden="true" hidden>
          <div class="vram-bar-fill"></div>
        </div>
      `;
    }
    const labelEl = wrap.querySelector('.vram-label');
    const valEl = wrap.querySelector('.vram-val');
    const trackEl = wrap.querySelector('.vram-bar-track');
    const fillEl = wrap.querySelector('.vram-bar-fill');

    if (gpuMetrics.vramTotalMB && gpuMetrics.vramUsedMB !== null) {
      const pct = Math.min(100, Math.max(0, (gpuMetrics.vramUsedMB / gpuMetrics.vramTotalMB) * 100));
      if (labelEl) labelEl.textContent = 'Dedicated VRAM';
      if (valEl) valEl.textContent = `${formatMB(gpuMetrics.vramUsedMB)} / ${formatMB(gpuMetrics.vramTotalMB)} (${Math.round(pct)}%)`;
      if (trackEl) trackEl.hidden = false;
      if (fillEl) {
        fillEl.className = `vram-bar-fill${pct >= 90 ? ' tone-danger' : ''}`;
        fillEl.style.setProperty('--vram-pct', `${Math.max(2, pct).toFixed(1)}%`);
      }
      return;
    }

    if (trackEl) trackEl.hidden = true;
    if (labelEl) labelEl.textContent = gpuMetrics.vramTotalMB ? 'Adapter memory' : 'Memory model';
    if (valEl) {
      valEl.textContent = gpuMetrics.vramTotalMB
        ? formatMB(gpuMetrics.vramTotalMB)
        : (hwGpu?.isDiscrete === false ? 'Shared system memory' : 'WDDM graphics memory');
    }
  }

  function renderMemSubView(mem, memUsedPct, memCachePct, procs) {
    const allocHost = document.getElementById('healthMemAllocBar');
    if (allocHost) {
      if (!allocHost.querySelector('.segmented-usage-bar')) {
        allocHost.innerHTML = `
          <div class="segmented-usage-bar" aria-label="Memory allocation">
            <div class="seg-part-primary" style="inline-size: 0%"></div>
            <div class="seg-part-cache" style="inline-size: 0%"></div>
          </div>
          <div class="seg-legend">
            <span class="seg-legend-item"><span class="seg-swatch seg-part-primary"></span><span class="seg-text-used"></span></span>
            <span class="seg-legend-item"><span class="seg-swatch seg-part-cache"></span><span class="seg-text-cache"></span></span>
            <span class="seg-legend-item"><span class="seg-text-free"></span></span>
          </div>
        `;
      }
      const pBar = allocHost.querySelector('.seg-part-primary');
      const cBar = allocHost.querySelector('.seg-part-cache');
      if (pBar) pBar.style.inlineSize = `${memUsedPct.toFixed(1)}%`;
      if (cBar) cBar.style.inlineSize = `${memCachePct.toFixed(1)}%`;
      const uTxt = allocHost.querySelector('.seg-text-used');
      const cTxt = allocHost.querySelector('.seg-text-cache');
      const fTxt = allocHost.querySelector('.seg-text-free');
      if (uTxt) uTxt.textContent = `In use ${((Number(mem.usedMB) || 0) / 1024).toFixed(1)} GB`;
      if (cTxt) cTxt.textContent = `Cached ${((Number(mem.cacheMB) || 0) / 1024).toFixed(1)} GB`;
      if (fTxt) fTxt.textContent = `Free ${((Number(mem.freeMB) || 0) / 1024).toFixed(1)} GB`;
    }

    const listEl = document.getElementById('healthTopProcs');
    if (!listEl) return;
    const top6 = (Array.isArray(procs) ? procs : []).slice(0, 6);
    if (!top6.length) {
      listEl.innerHTML = '<div class="caption-text">No process memory snapshot.</div>';
      return;
    }
    if (listEl.children.length !== top6.length || !listEl.querySelector('.proc-row')) {
      listEl.innerHTML = top6.map((p) => `
        <div class="proc-row">
          <span class="proc-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
          <span class="proc-mem">${escapeHtml(formatMB(p.mb))}</span>
        </div>
      `).join('');
      return;
    }
    for (let i = 0; i < top6.length; i++) {
      const row = listEl.children[i];
      const nEl = row.querySelector('.proc-name');
      const mEl = row.querySelector('.proc-mem');
      if (nEl && nEl.textContent !== top6[i].name) {
        nEl.textContent = top6[i].name;
        nEl.title = top6[i].name;
      }
      const nextM = formatMB(top6[i].mb);
      if (mEl && mEl.textContent !== nextM) mEl.textContent = nextM;
    }
  }

  function renderDrivesList(drives, st, sys) {
    const listEl = document.getElementById('healthDrivesList');
    if (!listEl) return;

    let items = Array.isArray(drives) && drives.length > 0 ? drives : null;
    if (!items) {
      const totalBytes = Number(st.totalBytes || sys.diskTotal) || 0;
      const freeBytes = Number(st.freeBytes ?? sys.diskFree) || 0;
      if (totalBytes > 0) {
        items = [{ letter: 'C:', label: 'Windows', totalBytes, freeBytes, usedPct: Math.round(((totalBytes - freeBytes) / totalBytes) * 100) }];
      } else {
        items = [];
      }
    }
    if (!items.length) {
      listEl.innerHTML = '';
      return;
    }
    if (listEl.children.length !== items.length) {
      listEl.innerHTML = items.map((d) => {
        const usedPct = Math.min(100, Math.max(0, Math.round(Number(d.usedPct) || 0)));
        const rawLetter = String(d.letter || 'C:').replace(/\\+$/, '');
        const letter = rawLetter.endsWith(':') ? rawLetter : `${rawLetter}:`;
        const label = d.label ? `${letter} ${d.label}` : letter;
        return `
          <div class="drive-mini-row">
            <div class="drive-mini-top">
              <span class="drive-mini-name">${escapeHtml(label)}</span>
              <span class="drive-mini-stats">${escapeHtml(formatBytes(d.freeBytes))} free / ${escapeHtml(formatBytes(d.totalBytes))} (${usedPct}%)</span>
            </div>
            <div class="drive-mini-track" aria-hidden="true">
              <div class="drive-mini-fill${usedPct >= 92 ? ' tone-danger' : ''}" style="--drive-pct: ${Math.max(2, usedPct)}%"></div>
            </div>
          </div>
        `;
      }).join('');
      return;
    }
    for (let i = 0; i < items.length; i++) {
      const d = items[i];
      const usedPct = Math.min(100, Math.max(0, Math.round(Number(d.usedPct) || 0)));
      const row = listEl.children[i];
      const statsEl = row.querySelector('.drive-mini-stats');
      const fillEl = row.querySelector('.drive-mini-fill');
      const nextStats = `${formatBytes(d.freeBytes)} free / ${formatBytes(d.totalBytes)} (${usedPct}%)`;
      if (statsEl && statsEl.textContent !== nextStats) statsEl.textContent = nextStats;
      if (fillEl) {
        fillEl.className = `drive-mini-fill${usedPct >= 92 ? ' tone-danger' : ''}`;
        fillEl.style.setProperty('--drive-pct', `${Math.max(2, usedPct)}%`);
      }
    }
  }

  function patchDeviceList(listEl, devices) {
    if (!listEl) return;
    if (listEl.children.length !== devices.length) {
      listEl.innerHTML = devices.map((dev) => {
        const isSel = dev.id === activeHealthDevice;
        return `
          <button
            type="button"
            class="tm-device-item${isSel ? ' active' : ''}"
            data-device="${dev.id}"
            role="tab"
            aria-selected="${isSel}"
            tabindex="${isSel ? '0' : '-1'}"
          >
            <svg class="tm-spark-svg" viewBox="0 0 48 28" aria-hidden="true">
              <polygon class="tm-spark-area" points="" />
              <polyline class="tm-spark-line" points="" />
            </svg>
            <span class="tm-device-copy">
              <span class="tm-device-name">${escapeHtml(dev.name)}</span>
              <span class="tm-device-stat">${escapeHtml(dev.stat)}</span>
            </span>
          </button>
        `;
      }).join('');
    }

    for (let i = 0; i < devices.length; i++) {
      const dev = devices[i];
      const btn = listEl.children[i];
      const isSel = dev.id === activeHealthDevice;
      btn.classList.toggle('active', isSel);
      btn.setAttribute('aria-selected', String(isSel));
      btn.setAttribute('tabindex', isSel ? '0' : '-1');
      btn.dataset.device = dev.id;

      const nameEl = btn.querySelector('.tm-device-name');
      const statEl = btn.querySelector('.tm-device-stat');
      if (nameEl && nameEl.textContent !== dev.name) nameEl.textContent = dev.name;
      if (statEl && statEl.textContent !== dev.stat) statEl.textContent = dev.stat;

      const pts = buildSparklinePoints(dev.series, dev.maxVal);
      const lineEl = btn.querySelector('.tm-spark-line');
      const areaEl = btn.querySelector('.tm-spark-area');
      if (lineEl) lineEl.setAttribute('points', pts.line);
      if (areaEl) areaEl.setAttribute('points', pts.area);
    }
  }

  function patchDiagList(diagEl, diagItems) {
    if (!diagEl) return;
    const renderItemHtml = (d) => {
      const iconSvg = d.tone === 'danger' ? DIAG_DANGER_SVG : (d.tone === 'warn' ? DIAG_WARN_SVG : DIAG_OK_SVG);
      const actionMarkup = d.jumpTab
        ? `<button class="btn-link" type="button" data-jump-tab="${escapeHtml(d.jumpTab)}">${escapeHtml(d.jumpLabel)}</button>`
        : `<span class="diag-status${d.tone === 'ok' ? '' : ` tone-${d.tone}`}">${escapeHtml(d.jumpLabel)}</span>`;
      return `
        <div class="diag-row" data-sig="${escapeHtml(`${d.tone}|${d.jumpTab || ''}|${d.jumpLabel}`)}">
          <div class="diag-main">
            ${iconSvg}
            <div>
              <div class="diag-title">${escapeHtml(d.title)}</div>
              <div class="diag-detail">${escapeHtml(d.detail)}</div>
            </div>
          </div>
          <div class="diag-actions">${actionMarkup}</div>
        </div>
      `;
    };
    if (diagEl.children.length !== diagItems.length || !diagEl.querySelector('.diag-row')) {
      diagEl.innerHTML = diagItems.map(renderItemHtml).join('');
      return;
    }
    for (let i = 0; i < diagItems.length; i++) {
      const d = diagItems[i];
      const row = diagEl.children[i];
      const sig = `${d.tone}|${d.jumpTab || ''}|${d.jumpLabel}`;
      if (row.dataset.sig !== sig) {
        row.outerHTML = renderItemHtml(d);
        continue;
      }
      const titleEl = row.querySelector('.diag-title');
      const detailEl = row.querySelector('.diag-detail');
      if (titleEl && titleEl.textContent !== d.title) titleEl.textContent = d.title;
      if (detailEl && detailEl.textContent !== d.detail) detailEl.textContent = d.detail;
    }
  }

  function renderHealthTab() {
    if (!scanData) return;
    const ctx = getHardwareContext();
    const { sys, hw, h } = ctx;
    if (!h) return;

    const subs = h.subsystems || {};
    const overall = Math.round(typeof h.overallScore === 'number' ? h.overallScore : (sys.healthScore || 50));
    const overallTone = scoreTone(overall);
    const optScore = Math.round(typeof sys.healthScore === 'number' ? sys.healthScore : overall);

    const subEl = document.getElementById('healthSubtitle');
    if (subEl) subEl.textContent = 'Live hardware performance and diagnostics.';

    const scoreNum = document.getElementById('healthOverallScore');
    if (scoreNum) scoreNum.textContent = `${overall}`;
    const statusEl = document.getElementById('healthOverallStatus');
    if (statusEl) {
      statusEl.className = `health-score-status${overallTone === 'ok' ? '' : ` tone-${overallTone}`}`;
      statusEl.textContent = overall >= 80 ? 'Good' : (overall >= 60 ? 'Fair' : 'Needs attention');
    }
    const optEl = document.getElementById('healthOptSummary');
    if (optEl) optEl.textContent = `Optimization score: ${optScore}`;

    patchSubsystemsList(document.getElementById('healthSubsystemsList'), [
      { label: 'CPU', score: subs.cpu ?? 85 },
      { label: 'GPU', score: subs.gpu ?? 85 },
      { label: 'Memory', score: subs.memory ?? 85 },
      { label: 'Storage', score: subs.storage ?? 85 },
      { label: 'Cleanliness', score: subs.cleanliness ?? 85 },
      { label: 'Privacy', score: subs.privacy ?? 85 }
    ]);

    // Gather device metrics
    const cpuLoad = Math.min(100, Math.max(0, Math.round(Number(h.cpu?.loadPct) || 0)));
    const cpuClock = h.cpu?.clockMHz || hw.cpu?.maxClockMHz || h.cpu?.maxClockMHz || '--';
    const cpuMaxClock = h.cpu?.maxClockMHz || hw.cpu?.maxClockMHz || '--';
    const cpuCores = h.cpu?.cores || hw.cpu?.cores || '--';
    const cpuThreads = h.cpu?.threads || h.cpu?.threadCount || hw.cpu?.threads || '--';

    const mem = h.memory || {};
    const memTotal = Math.max(1, Number(mem.totalMB || ctx.ramTotalMB) || 1);
    const memUsed = Math.max(0, Number(mem.usedMB) || 0);
    const memUsedPct = Math.min(100, Math.max(0, Math.round(typeof mem.usedPct === 'number' ? mem.usedPct : (memUsed / memTotal) * 100)));
    const memCacheMB = Math.max(0, Number(mem.cacheMB) || 0);
    const memCachePct = Math.min(Math.max(0, 100 - memUsedPct), (memCacheMB / memTotal) * 100);

    const st = h.storage || {};
    const stFree = Math.max(0, Number(st.freeBytes ?? sys.diskFree) || 0);
    const stJunk = Math.max(0, Number(st.junkBytes ?? h.os?.junkBytes) || 0);
    const stHealth = st.healthStatus || hw.storage?.healthStatus || 'Healthy';
    const stHealthy = String(stHealth) === 'Healthy';
    const diskMaxVal = niceScaleMax(healthHistory.diskRead, healthHistory.diskWrite, 2);

    const net = h.network || {};
    const rxKBps = Number(net.rxKBps) || 0;
    const txKBps = Number(net.txKBps) || 0;
    const netMaxVal = niceScaleMax(healthHistory.netRx, healthHistory.netTx, 16);
    const netConnType = hw.network?.connectionType || net.connectionType || net.status || 'Connected';
    const netLinkSpeed = hw.network?.linkSpeed || net.linkSpeed || '--';

    const gpu = h.gpu || {};
    const gpuMetrics = resolveGpuMetrics(gpu, hw.gpu);
    const useTempPrimary = gpuMetrics.hasLiveSmi && healthHistory.gpuTemp.length > 0;

    const bat = h.battery || hw.battery || null;
    const hasBattery = Boolean(hw.hasBattery || bat?.present || typeof (bat?.pct ?? bat?.chargePct) === 'number');

    const cpuClockNum = Number(h.cpu?.clockMHz || hw.cpu?.maxClockMHz || h.cpu?.maxClockMHz) || 0;
    const cpuMaxClockNum = Number(h.cpu?.maxClockMHz || hw.cpu?.maxClockMHz) || 0;
    const cpuClockText = cpuClockNum > 0 ? formatClockGHz(cpuClockNum) : '--';
    const cpuSpeedPair = cpuClockNum > 0 && cpuMaxClockNum > 0 && Math.abs(cpuClockNum - cpuMaxClockNum) >= 50
      ? `${formatClockGHz(cpuClockNum)} / ${formatClockGHz(cpuMaxClockNum)}`
      : cpuClockText;

    const devices = [
      { id: 'cpu', name: 'CPU', stat: `${cpuLoad}%  ${cpuClockText}`, series: healthHistory.cpu, maxVal: 100 },
      { id: 'memory', name: 'Memory', stat: `${(memUsed / 1024).toFixed(1)}/${(memTotal / 1024).toFixed(1)} GB (${memUsedPct}%)`, series: healthHistory.ram, maxVal: 100 },
      { id: 'disk', name: 'Disk (C:)', stat: `${st.activePct ?? 0}%  ${formatRateMBps(st.readMBps)}`, series: healthHistory.diskRead, maxVal: diskMaxVal },
      { id: 'network', name: 'Network', stat: `\u2193 ${formatRateKBps(rxKBps)}`, series: healthHistory.netRx, maxVal: netMaxVal },
      {
        id: 'gpu',
        name: 'GPU',
        stat: gpuMetrics.tempC !== null
          ? `${Math.round(gpuMetrics.tempC)}\u00b0C${gpuMetrics.loadPct !== null ? `  ${Math.round(gpuMetrics.loadPct)}%` : ''}`
          : (gpuMetrics.loadPct !== null ? `${Math.round(gpuMetrics.loadPct)}%` : 'Active'),
        series: useTempPrimary ? healthHistory.gpuTemp : healthHistory.gpuLoad,
        maxVal: 100
      }
    ];
    if (hasBattery && bat) {
      const bp = Math.round(Number(bat.pct ?? bat.chargePct) || 0);
      devices.push({ id: 'battery', name: 'Battery', stat: `${bp}%`, series: healthHistory.bat, maxVal: 100 });
    }
    if (!devices.some((d) => d.id === activeHealthDevice)) activeHealthDevice = 'cpu';

    patchDeviceList(document.getElementById('healthDeviceList'), devices);

    // Toggle sub-views
    const toggleSubview = (id, show) => {
      const el = document.getElementById(id);
      if (el) el.hidden = !show;
    };
    toggleSubview('tmSubviewCpu', activeHealthDevice === 'cpu');
    toggleSubview('tmSubviewGpu', activeHealthDevice === 'gpu');
    toggleSubview('tmSubviewMem', activeHealthDevice === 'memory');
    toggleSubview('tmSubviewDisk', activeHealthDevice === 'disk');

    const titleEl = document.getElementById('tmDeviceTitle');
    const modelEl = document.getElementById('tmDeviceModel');
    const primEl = document.getElementById('tmDevicePrimary');
    const secEl = document.getElementById('tmDeviceSecondary');
    const chartHost = document.getElementById('tmDeviceChartHost');
    const statsGrid = document.getElementById('tmDeviceStats');

    if (activeHealthDevice === 'cpu') {
      if (titleEl) titleEl.textContent = 'CPU';
      if (modelEl) modelEl.textContent = ctx.cpuShort;
      if (primEl) primEl.textContent = `${cpuLoad}%`;
      if (secEl) secEl.textContent = cpuClockText;
      patchInteractiveChart(chartHost, 'cpu', healthHistory.cpu, {
        maxVal: 100,
        primaryLabel: 'CPU',
        formatValue: (v) => `${Math.round(v)}%`,
        formatAxis: (v) => `${Math.round(v)}%`,
        ariaLabel: `CPU utilization ${cpuLoad} percent`,
        footerLeft: (stats) => stats ? `Min ${Math.round(stats.minV)}% \u00b7 Avg ${Math.round(stats.avgV)}% \u00b7 Peak ${Math.round(stats.maxV)}%` : 'Sampling...',
        footerRight: '60 seconds'
      });
      renderPerCoreMatrix(h.cpu?.perCorePct);
      patchMetaGrid(statsGrid, [
        ['Utilization', `${cpuLoad}%`],
        ['Speed', cpuSpeedPair],
        ['Processes', `${h.cpu?.processCount || sys.processCount || '--'}`],
        ['Uptime', formatUptime(h.cpu?.uptimeMinutes)],
        ['Cores', `${cpuCores}`],
        ['Logical processors', `${cpuThreads}`],
        ['Power plan', h.os?.powerPlan || sys.powerPlan || 'Balanced'],
        ['Base / boost', cpuMaxClockNum > 0 ? formatClockGHz(cpuMaxClockNum) : '--']
      ]);
    } else if (activeHealthDevice === 'memory') {
      if (titleEl) titleEl.textContent = 'Memory';
      if (modelEl) modelEl.textContent = ctx.ramLabel;
      if (primEl) primEl.textContent = `${memUsedPct}%`;
      if (secEl) secEl.textContent = `${(memUsed / 1024).toFixed(1)} / ${(memTotal / 1024).toFixed(1)} GB`;
      patchInteractiveChart(chartHost, 'ram', healthHistory.ram, {
        maxVal: 100,
        primaryLabel: 'Memory',
        formatValue: (v) => `${Math.round(v)}%`,
        formatAxis: (v) => `${Math.round(v)}%`,
        ariaLabel: `Memory usage ${memUsedPct} percent`,
        footerLeft: (stats) => stats ? `Min ${Math.round(stats.minV)}% \u00b7 Avg ${Math.round(stats.avgV)}% \u00b7 Peak ${Math.round(stats.maxV)}%` : 'Sampling...',
        footerRight: '60 seconds'
      });
      renderMemSubView(mem, memUsedPct, memCachePct, h.topProcesses || sys.topRamProcs);
      patchMetaGrid(statsGrid, [
        ['In use', `${(memUsed / 1024).toFixed(1)} GB`],
        ['Available', `${((Number(mem.availableMB) || 0) / 1024).toFixed(1)} GB`],
        ['Committed', `${((Number(mem.committedMB) || 0) / 1024).toFixed(1)} / ${((Number(mem.commitLimitMB) || 0) / 1024).toFixed(1)} GB`],
        ['Cached', `${(memCacheMB / 1024).toFixed(1)} GB`],
        ['Non-paged pool', `${mem.nonPagedPoolMB ?? 0} MB`],
        ['Speed', ctx.ramSpeed ? `${ctx.ramSpeed} MHz` : '--']
      ]);
    } else if (activeHealthDevice === 'disk') {
      if (titleEl) titleEl.textContent = 'Disk (C:)';
      if (modelEl) modelEl.textContent = ctx.diskShort;
      if (primEl) primEl.textContent = `${st.activePct ?? 0}%`;
      if (secEl) secEl.textContent = `${formatBytes(stFree)} free`;
      patchInteractiveChart(chartHost, 'disk', healthHistory.diskRead, {
        maxVal: diskMaxVal,
        secondarySeries: healthHistory.diskWrite,
        primaryLabel: 'Read',
        secondaryLabel: 'Write',
        formatValue: formatRateMBps,
        formatSecondaryValue: formatRateMBps,
        formatAxis: (v) => (v >= 10 || v === 0 ? `${Math.round(v)}` : v.toFixed(1)),
        ariaLabel: 'Disk read and write throughput',
        footerLeft: (stats) => stats ? `Read avg ${formatRateMBps(stats.avgV)} \u00b7 Peak ${formatRateMBps(stats.maxV)}` : 'Sampling...',
        footerRight: 'Solid: Read \u00b7 Dashed: Write'
      });
      renderDrivesList(st.drives || hw.storage?.drives, st, sys);
      patchMetaGrid(statsGrid, [
        ['Active time', `${st.activePct ?? 0}%`],
        ['Read speed', formatRateMBps(st.readMBps)],
        ['Write speed', formatRateMBps(st.writeMBps)],
        ['Health', stHealth],
        ['Free space', formatBytes(stFree)],
        ['Reclaimable', formatBytes(stJunk)],
        ['Bus', hw.storage?.osBusType || hw.storage?.osMediaType || '--'],
        ['Used', `${st.usedPct ?? 0}%`]
      ]);
    } else if (activeHealthDevice === 'network') {
      if (titleEl) titleEl.textContent = 'Network';
      if (modelEl) modelEl.textContent = shortNicName(ctx.netAdapter);
      if (primEl) primEl.textContent = `\u2193 ${formatRateKBps(rxKBps)}`;
      if (secEl) secEl.textContent = `\u2191 ${formatRateKBps(txKBps)}`;
      patchInteractiveChart(chartHost, 'net', healthHistory.netRx, {
        maxVal: netMaxVal,
        secondarySeries: healthHistory.netTx,
        primaryLabel: 'Receive',
        secondaryLabel: 'Send',
        formatValue: formatRateKBps,
        formatSecondaryValue: formatRateKBps,
        formatAxis: (v) => (v <= 0 ? '0' : (v >= 1024 ? `${(v / 1024).toFixed(1)}M` : `${Math.round(v)}K`)),
        ariaLabel: 'Network receive and send throughput',
        footerLeft: (stats) => stats ? `Avg \u2193 ${formatRateKBps(stats.avgV)} \u00b7 Peak ${formatRateKBps(stats.maxV)}` : 'Sampling...',
        footerRight: 'Solid: Receive \u00b7 Dashed: Send'
      });
      patchMetaGrid(statsGrid, [
        ['Receive', formatRateKBps(rxKBps)],
        ['Send', formatRateKBps(txKBps)],
        ['Connection', netConnType],
        ['Link speed', netLinkSpeed]
      ]);
    } else if (activeHealthDevice === 'gpu') {
      if (titleEl) titleEl.textContent = 'GPU';
      if (modelEl) modelEl.textContent = ctx.gpuShort;
      if (primEl) {
        primEl.textContent = gpuMetrics.tempC !== null
          ? `${gpuMetrics.tempC.toFixed(0)}\u00b0C`
          : (gpuMetrics.loadPct !== null ? `${Math.round(gpuMetrics.loadPct)}%` : 'Active');
      }
      if (secEl) {
        secEl.textContent = gpuMetrics.tempC !== null && gpuMetrics.loadPct !== null
          ? `${Math.round(gpuMetrics.loadPct)}% load`
          : (gpuMetrics.isPdh ? 'Live sensors' : 'Windows graphics');
      }
      patchInteractiveChart(chartHost, 'gpu', useTempPrimary ? healthHistory.gpuTemp : healthHistory.gpuLoad, {
        maxVal: 100,
        secondarySeries: useTempPrimary && healthHistory.gpuLoad.length ? healthHistory.gpuLoad : null,
        primaryLabel: useTempPrimary ? 'Temp' : 'Load',
        secondaryLabel: useTempPrimary ? 'Load' : '',
        formatValue: (v) => (useTempPrimary ? `${v.toFixed(1)}\u00b0C` : `${Math.round(v)}%`),
        formatSecondaryValue: (v) => `${Math.round(v)}%`,
        formatAxis: (v) => `${Math.round(v)}${useTempPrimary ? '\u00b0' : '%'}`,
        ariaLabel: 'GPU temperature and utilization history',
        emptyText: 'Windows graphics active — live GPU utilization sensors unavailable',
        footerLeft: (stats) => stats
          ? (useTempPrimary ? `Min ${Math.round(stats.minV)}\u00b0C \u00b7 Avg ${Math.round(stats.avgV)}\u00b0C \u00b7 Peak ${Math.round(stats.maxV)}\u00b0C` : `Avg ${Math.round(stats.avgV)}% \u00b7 Peak ${Math.round(stats.maxV)}%`)
          : 'No sensor history',
        footerRight: useTempPrimary ? 'Solid: Temp \u00b7 Dashed: Load' : '60 seconds'
      });
      renderGpuVramBar(gpuMetrics, hw.gpu);
      const gpuPowerWatts = typeof gpu.powerWatts === 'number'
        ? gpu.powerWatts
        : (typeof gpu.powerDrawW === 'number' ? gpu.powerDrawW : null);
      patchMetaGrid(statsGrid, [
        ['Temperature', gpuMetrics.tempC !== null ? `${gpuMetrics.tempC.toFixed(1)}\u00b0C` : '--'],
        ['Utilization', gpuMetrics.loadPct !== null ? `${Math.round(gpuMetrics.loadPct)}%` : '--'],
        gpuPowerWatts !== null
          ? ['Power', `${gpuPowerWatts}W`]
          : ['Scheduling', hw.gpu?.supportsHags ? 'Hardware (HAGS)' : 'Standard'],
        ['Driver', gpu.driverVersion || hw.gpu?.driverVersion || '--']
      ]);
    } else if (activeHealthDevice === 'battery' && bat) {
      const pct = Math.round(Number(bat.pct ?? bat.chargePct) || 0);
      const estMins = bat.estimatedMins ?? bat.estimatedMinutes;
      if (titleEl) titleEl.textContent = 'Battery';
      if (modelEl) modelEl.textContent = bat.status || 'Battery';
      if (primEl) primEl.textContent = `${pct}%`;
      if (secEl) secEl.textContent = estMins ? `${formatUptime(estMins)} left` : '';
      patchInteractiveChart(chartHost, 'battery', healthHistory.bat, {
        maxVal: 100,
        primaryLabel: 'Charge',
        formatValue: (v) => `${Math.round(v)}%`,
        formatAxis: (v) => `${Math.round(v)}%`,
        ariaLabel: 'Battery level history',
        footerLeft: `Current ${pct}%`,
        footerRight: '60 seconds'
      });
      patchMetaGrid(statsGrid, [
        ['Charge', `${pct}%`],
        ['Status', bat.status || '--'],
        ['Health', typeof bat.healthPct === 'number' ? `${Math.round(bat.healthPct)}%` : '--'],
        ['Time left', estMins ? formatUptime(estMins) : '--']
      ]);
    }

    // Diagnostics list (unified recommended privacy & app counts)
    const unappliedPerf = (scanData.performance || []).filter((p) => p.recommended && !p.applied).length;
    const recPrivacySet = new Set(PRIVACY_PRESET_RECOMMENDED);
    const unappliedTweaks = (scanData.tweaks || []).filter((t) => recPrivacySet.has(t.id) && !t.applied).length;
    const recEdgeCount = (scanData.edge?.components || []).filter((c) => c.recommended && c.installed && c.id !== 'edge-webview2').length;
    const recBloatCount = (scanData.bloat || []).filter((b) => b.recommended && b.installed && !b.id.startsWith('xbox-') && b.id !== 'win-camera').length;

    const vbsStatus = h.os?.vbsStatus ?? hw.os?.vbsStatus;
    const vbsLabel = h.os?.vbsLabel || hw.os?.vbsLabel || '';
    const vbsActive = (vbsStatus !== undefined && vbsStatus !== null || vbsLabel)
      ? (typeof vbsStatus === 'boolean' ? vbsStatus : (typeof vbsStatus === 'number' ? vbsStatus > 0 : !/off|disabled|not\s+enabled|none|^0$/i.test(String(vbsLabel || vbsStatus))))
      : false;

    const diagItems = [
      {
        tone: h.os?.defenderRunning ? 'ok' : 'danger',
        title: 'Windows Security',
        detail: h.os?.defenderRunning ? 'Real-time protection is active.' : 'Defender service is not running.',
        jumpTab: null,
        jumpLabel: h.os?.defenderRunning ? 'Active' : 'Check Windows'
      },
      {
        tone: vbsActive ? 'warn' : 'ok',
        title: 'Memory integrity (VBS)',
        detail: vbsActive ? `${vbsLabel || 'Enabled'} \u2014 adds slight latency overhead in games.` : 'Disabled for lower scheduling latency.',
        jumpTab: null,
        jumpLabel: vbsActive ? 'Enabled' : 'Off'
      },
      {
        tone: stHealthy && (st.usedPct || 0) < 88 ? 'ok' : ((st.usedPct || 0) >= 92 || !stHealthy ? 'danger' : 'warn'),
        title: 'System drive',
        detail: `${ctx.diskShort} is ${stHealth.toLowerCase()} (${st.usedPct ?? 0}% used, ${formatBytes(stJunk)} cleanable).`,
        jumpTab: stJunk > 25 * 1024 * 1024 ? 'tab-space' : null,
        jumpLabel: stJunk > 25 * 1024 * 1024 ? 'Open Storage' : 'Healthy'
      },
      {
        tone: h.os?.rebootPending ? 'warn' : 'ok',
        title: 'Windows restart',
        detail: h.os?.rebootPending ? 'A restart is pending to finish recent updates.' : 'No restart required.',
        jumpTab: null,
        jumpLabel: h.os?.rebootPending ? 'Restart pending' : 'Up to date'
      },
      {
        tone: recEdgeCount > 0 || recBloatCount > 0 ? 'warn' : 'ok',
        title: 'Unwanted software',
        detail: `${recEdgeCount} Edge component${recEdgeCount === 1 ? '' : 's'} \u00b7 ${recBloatCount} preinstalled app${recBloatCount === 1 ? '' : 's'}.`,
        jumpTab: recEdgeCount > 0 ? 'tab-edge' : (recBloatCount > 0 ? 'tab-bloat' : null),
        jumpLabel: recEdgeCount > 0 ? 'Open Edge' : (recBloatCount > 0 ? 'Open Apps' : 'Clean')
      },
      {
        tone: unappliedPerf === 0 && unappliedTweaks === 0 ? 'ok' : 'warn',
        title: 'Tuning & privacy',
        detail: `${unappliedPerf} performance \u00b7 ${unappliedTweaks} privacy recommendations remaining.`,
        jumpTab: unappliedPerf > 0 ? 'tab-perf' : (unappliedTweaks > 0 ? 'tab-tweaks' : null),
        jumpLabel: unappliedPerf > 0 ? 'Open Performance' : (unappliedTweaks > 0 ? 'Open Privacy' : 'Applied')
      }
    ];

    patchDiagList(document.getElementById('healthDiagList'), diagItems);
    if (hoveredChart) updateChartHoverOverlay(hoveredChart.clientX);
  }

  /* ==========================================================================
     SSE 1 Hz Stream Controller
     ========================================================================== */
  function setStreamStatus(mode) {
    const el = document.getElementById('healthStreamPill');
    if (!el) return;
    el.className = `stream-caption${mode === 'live' ? ' is-live' : ''}`;
    el.textContent = mode === 'live' ? 'Live 1 Hz' : (mode === 'connecting' ? 'Connecting' : (mode === 'paused' ? 'Paused' : 'Snapshot'));
  }

  function closeTelemetryStream() {
    if (telemetryEventSource) {
      telemetryEventSource.close();
      telemetryEventSource = null;
    }
  }

  function handleTelemetryFrame(frame) {
    if (!frame || typeof frame !== 'object') return;
    setStreamStatus('live');

    if (!scanData) {
      const tsMs = frame.timestamp ? Date.parse(frame.timestamp) : Date.now();
      const safeTs = Number.isFinite(tsMs) ? tsMs : Date.now();
      pushHistory(healthHistory.cpu, frame.cpu?.loadPct, safeTs, 100);
      pushHistory(healthHistory.ram, frame.memory?.usedPct, safeTs, 100);
      pushHistory(healthHistory.diskRead, frame.storage?.readMBps, safeTs);
      pushHistory(healthHistory.diskWrite, frame.storage?.writeMBps, safeTs);
      pushHistory(healthHistory.netRx, frame.network?.rxKBps, safeTs);
      pushHistory(healthHistory.netTx, frame.network?.txKBps, safeTs);
      return;
    }

    const prevHealth = scanData.health || {};
    const prevStorage = prevHealth.storage || {};
    const frameStorage = frame.storage || {};
    const mergedDrives = Array.isArray(frameStorage.drives) && frameStorage.drives.length > 0
      ? frameStorage.drives
      : prevStorage.drives;

    const mergedGpu = (frame.gpu && frame.gpu.hasLiveSmi)
      ? { ...(prevHealth.gpu || {}), ...frame.gpu }
      : (frame.gpu && (typeof frame.gpu.pdhLoadPct === 'number' || typeof frame.gpu.pdhVramUsedMB === 'number') && !prevHealth.gpu?.hasLiveSmi)
        ? { ...(prevHealth.gpu || {}), ...frame.gpu }
        : (prevHealth.gpu || frame.gpu || {});

    scanData.health = {
      ...prevHealth,
      cpu: { ...(prevHealth.cpu || {}), ...(frame.cpu || {}) },
      gpu: mergedGpu,
      memory: { ...(prevHealth.memory || {}), ...(frame.memory || {}) },
      storage: { ...prevStorage, ...frameStorage, drives: mergedDrives },
      network: { ...(prevHealth.network || {}), ...(frame.network || {}) },
      topProcesses: Array.isArray(frame.topProcesses) ? frame.topProcesses : prevHealth.topProcesses,
      battery: frame.battery !== undefined ? frame.battery : prevHealth.battery
    };

    if (scanData.system) {
      if (typeof frame.memory?.usedMB === 'number') scanData.system.ramUsedMB = frame.memory.usedMB;
      if (typeof frame.memory?.freeMB === 'number') scanData.system.ramFreeMB = frame.memory.freeMB;
      if (typeof frame.cpu?.processCount === 'number') scanData.system.processCount = frame.cpu.processCount;
      if (Array.isArray(frame.topProcesses)) scanData.system.topRamProcs = frame.topProcesses;
    }

    recomputeLiveSubsystems();
    recordHealthSnapshot(scanData.health, frame.timestamp || new Date().toISOString());

    const lbl = document.getElementById('healthLastUpdated');
    if (lbl) {
      lbl.textContent = `Updated ${new Date().toTimeString().slice(0, 8)}`;
    }

    updateSummaryUI();
    if (activeTabId === 'tab-health') renderHealthTab();
  }

  function syncHealthStream() {
    const liveChecked = Boolean(document.getElementById('chkHealthLive')?.checked);
    const isVisible = document.visibilityState === 'visible';

    if (!supportsLiveStream) {
      closeTelemetryStream();
      setStreamStatus('snapshot');
      return;
    }

    if (liveChecked && isVisible) {
      if (telemetryEventSource && telemetryEventSource.readyState !== EventSource.CLOSED) return;
      setStreamStatus('connecting');
      const es = new EventSource('/api/telemetry/stream');
      telemetryEventSource = es;

      const onFrame = (e) => {
        if (!e?.data || e.data[0] !== '{') return;
        try {
          const parsed = JSON.parse(e.data);
          sseHasConnected = true;
          handleTelemetryFrame(parsed);
        } catch (_) {}
      };

      es.onopen = () => {
        sseHasConnected = true;
        setStreamStatus('live');
      };
      es.onmessage = onFrame;
      es.addEventListener('telemetry', onFrame);
      es.onerror = () => {
        if (telemetryEventSource !== es) return;
        if (es.readyState === EventSource.CLOSED) {
          closeTelemetryStream();
          if (!sseHasConnected) {
            supportsLiveStream = false;
            const banner = document.getElementById('serverUpgradeBanner');
            if (banner) banner.hidden = false;
            setStreamStatus('snapshot');
          } else {
            setStreamStatus('paused');
          }
        } else if (es.readyState === EventSource.CONNECTING) {
          setStreamStatus('connecting');
        }
      };
    } else {
      closeTelemetryStream();
      setStreamStatus('paused');
    }
  }

  async function checkServerCapabilities() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();
      supportsLiveStream = Boolean(info?.ok && Number(info?.serverVersion) >= 2);
      if (typeof info?.isAdmin === 'boolean') {
        serverIsAdmin = info.isAdmin;
        if (!scanData) syncAdminState(info.isAdmin);
      }
      const inlineToken = info?.sessionToken || info?.token || '';
      if (inlineToken) sessionToken = String(inlineToken);
    } catch (_) {
      supportsLiveStream = false;
    }

    await ensureSessionToken();
    const banner = document.getElementById('serverUpgradeBanner');
    if (banner) banner.hidden = supportsLiveStream;
    syncHealthStream();
  }

  /* ==========================================================================
     Admin Elevation & Server Upgrade
     ========================================================================== */
  async function relaunchAndPollHealth({ btn, setLabel, idleText, busyText, timerKey, maxAttempts = 10, isReady, onReady }) {
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    setLabel(busyText);

    try {
      const res = await apiPost('/api/relaunch-admin', {});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (_) {
      btn.disabled = false;
      setLabel(idleText);
      return;
    }

    const activeTimer = timerKey === 'elevate' ? elevatePollTimer : upgradePollTimer;
    if (activeTimer) clearTimeout(activeTimer);

    let attempts = 0;
    const poll = async () => {
      attempts++;
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json();
          if (isReady(info)) {
            sessionToken = String(info?.sessionToken || info?.token || '');
            await ensureSessionToken();
            if (typeof info?.isAdmin === 'boolean') {
              serverIsAdmin = info.isAdmin;
              syncAdminState(info.isAdmin);
            }
            btn.disabled = false;
            setLabel(idleText);
            onReady(info);
            return;
          }
        }
      } catch (_) {}

      if (attempts < maxAttempts) {
        const nextId = setTimeout(poll, 1400);
        if (timerKey === 'elevate') elevatePollTimer = nextId;
        else upgradePollTimer = nextId;
      } else {
        btn.disabled = false;
        setLabel(idleText);
      }
    };

    const initialId = setTimeout(poll, 1400);
    if (timerKey === 'elevate') elevatePollTimer = initialId;
    else upgradePollTimer = initialId;
  }

  function triggerServerUpgrade() {
    const btn = document.getElementById('btnUpgradeServer');
    return relaunchAndPollHealth({
      btn,
      setLabel: (txt) => { if (btn) btn.textContent = txt; },
      idleText: 'Enable live stream',
      busyText: 'Relaunching...',
      timerKey: 'upgrade',
      maxAttempts: 10,
      isReady: (info) => Boolean(info?.ok && Number(info.serverVersion) >= 2),
      onReady: () => {
        supportsLiveStream = true;
        sseHasConnected = false;
        const banner = document.getElementById('serverUpgradeBanner');
        if (banner) banner.hidden = true;
        syncHealthStream();
        loadSystemScan(true);
      }
    });
  }

  function elevateAdminNow() {
    const btn = document.getElementById('btnElevateAdmin');
    const lbl = document.getElementById('btnElevateAdminText');
    return relaunchAndPollHealth({
      btn,
      setLabel: (txt) => { if (lbl) lbl.textContent = txt; },
      idleText: 'Run as administrator',
      busyText: 'Elevating...',
      timerKey: 'elevate',
      maxAttempts: 12,
      isReady: (info) => Boolean(info?.ok && info.isAdmin === true),
      onReady: (info) => {
        supportsLiveStream = Boolean(info?.ok && Number(info.serverVersion) >= 2);
        sseHasConnected = false;
        syncHealthStream();
        loadSystemScan(true);
      }
    });
  }

  /* ==========================================================================
     Memory Flush & System Scan
     ========================================================================== */
  async function flushRamNow() {
    const btns = [
      [document.getElementById('btnFlushRamTop'), document.getElementById('btnFlushRamTopText')],
      [document.getElementById('btnFlushRamHealth'), document.getElementById('btnFlushRamHealthText')]
    ];
    if (flushResetTimer) {
      clearTimeout(flushResetTimer);
      flushResetTimer = null;
    }
    btns.forEach(([b, t]) => {
      if (b) b.disabled = true;
      if (t) t.textContent = 'Freeing...';
    });

    try {
      const res = await apiPost('/api/flush-ram', {});
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);

      if (scanData?.system) {
        if (data.usedAfterMB !== undefined) scanData.system.ramUsedMB = data.usedAfterMB;
        if (data.freeAfterMB !== undefined) scanData.system.ramFreeMB = data.freeAfterMB;
        if (data.procsAfter !== undefined) scanData.system.processCount = data.procsAfter;
        if (scanData.health?.memory) {
          if (data.usedAfterMB !== undefined) scanData.health.memory.usedMB = data.usedAfterMB;
          if (data.freeAfterMB !== undefined) scanData.health.memory.freeMB = data.freeAfterMB;
          const total = Math.max(1, Number(scanData.health.memory.totalMB) || 1);
          scanData.health.memory.usedPct = Math.min(100, Math.max(0, Math.round((scanData.health.memory.usedMB / total) * 100)));
          recomputeLiveSubsystems();
          recordHealthSnapshot(scanData.health, new Date().toISOString());
        }
        renderHealthTab();
        updateSummaryUI();
      }
      const label = data.freedMB > 0 ? `Freed ${data.freedMB} MB` : `Trimmed ${data.trimmedProcs}`;
      btns.forEach(([, t]) => { if (t) t.textContent = label; });
    } catch (_) {
      btns.forEach(([, t]) => { if (t) t.textContent = 'Failed'; });
    } finally {
      btns.forEach(([b]) => { if (b) b.disabled = false; });
      flushResetTimer = setTimeout(() => {
        btns.forEach(([, t]) => { if (t) t.textContent = 'Free up memory'; });
      }, 3200);
    }
  }

  function renderAll() {
    renderProfileSection();
    renderPerfTab();
    renderEdgeTab();
    renderSpaceTab();
    renderBloatTab();
    renderTweaksTab();
    renderHealthTab();
    syncAllPresetBars();
    syncGoalCardsUI();
    updateSummaryUI();
  }

  /* ==========================================================================
     Quick Find Command Palette (Ctrl+K)
     ========================================================================== */
  const QUICK_FIND_PAGES = [
    { kind: 'page', tabId: 'tab-home', title: 'Home', subtitle: 'Guided setup, goal picker, and impact preview', keywords: ['home', 'overview', 'start', 'goal', 'balanced', 'gaming'] },
    { kind: 'page', tabId: 'tab-health', title: 'Health monitor', subtitle: 'Live CPU, Memory, Disk, Network & GPU charts', keywords: ['health', 'monitor', 'cpu', 'gpu', 'ram', 'temp', 'temperature', 'task manager', 'charts'] },
    { kind: 'page', tabId: 'tab-perf', title: 'Performance', subtitle: 'Presets and hardware-matched speed tuning', keywords: ['performance', 'fps', 'speed', 'presets', 'gaming', 'safe', 'advanced', 'lag'] },
    { kind: 'page', tabId: 'tab-tweaks', title: 'Privacy', subtitle: 'Stop ads, Recall AI snapshots, Copilot & tracking', keywords: ['privacy', 'ads', 'ai', 'copilot', 'recall', 'telemetry', 'tracking', 'bing'] },
    { kind: 'page', tabId: 'tab-bloat', title: 'Apps', subtitle: 'Remove preinstalled Windows apps safely', keywords: ['apps', 'bloat', 'uninstall', 'onedrive', 'xbox', 'widgets', 'copilot'] },
    { kind: 'page', tabId: 'tab-edge', title: 'Microsoft Edge', subtitle: 'Remove Edge browser, updater services & lock policy', keywords: ['edge', 'browser', 'webview2', 'microsoft edge'] },
    { kind: 'page', tabId: 'tab-space', title: 'Storage', subtitle: 'Clean shader caches, temp files, Recycle Bin & logs', keywords: ['storage', 'space', 'disk', 'clean', 'cache', 'temp', 'gb'] },
    { kind: 'page', tabId: 'tab-settings', title: 'Settings', subtitle: 'Theme, restore point, dry run, export/import preset & undo', keywords: ['settings', 'theme', 'light', 'dark', 'export', 'import', 'preset', 'json', 'restore', 'undo', 'log'] }
  ];

  function buildQuickFindEntries() {
    const entries = [...QUICK_FIND_PAGES];
    if (!scanData) return entries;

    const addGroup = (groupKey, tabId, groupLabel, list, controlType) => {
      (list || []).forEach((item) => {
        const meta = getBeginnerMeta(item, groupKey);
        const sizeBytes = (groupKey === 'bloat' || groupKey === 'edge' || groupKey === 'space')
          ? (Number(item.size) || 0)
          : 0;
        const sizePart = sizeBytes > 0 ? ` \u00b7 ${formatBytes(sizeBytes)}` : '';
        entries.push({
          kind: 'item',
          groupKey,
          tabId,
          id: item.id,
          title: meta.title,
          subtitle: meta.subtitle,
          metaLabel: `${groupLabel}${meta.statusLabel ? ` \u00b7 ${meta.statusLabel}` : ''}${sizePart}`,
          isWarn: meta.statusKind === 'warn',
          controlType,
          isApplied: Boolean(item.applied) && (groupKey === 'performance' || groupKey === 'tweaks'),
          titleLower: meta.title.toLowerCase(),
          subtitleLower: meta.subtitle.toLowerCase(),
          keywordsLower: meta.keywords.map((k) => k.toLowerCase()),
          searchText: [
            meta.title,
            meta.subtitle,
            meta.why,
            meta.keywords.join(' '),
            groupLabel,
            item.name || '',
            item.description || '',
            item.category || '',
            item.pattern || '',
            item.id || ''
          ].join(' ').toLowerCase()
        });
      });
    };

    addGroup('performance', 'tab-perf', 'Performance', scanData.performance, 'switch');
    addGroup('tweaks', 'tab-tweaks', 'Privacy', scanData.tweaks, 'switch');
    addGroup('bloat', 'tab-bloat', 'Apps', scanData.bloat, 'checkbox');
    addGroup('edge', 'tab-edge', 'Microsoft Edge', scanData.edge?.components, 'checkbox');
    addGroup('space', 'tab-space', 'Storage', scanData.space, 'checkbox');

    return entries;
  }

  function getQuickFindMatches(queryRaw = '') {
    const q = String(queryRaw || '').trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const entries = buildQuickFindEntries();

    if (!tokens.length) {
      const featuredIds = new Set(['perf-hags', 'perf-svchost', 'tweak-recall', 'tweak-consumer-ads', 'tweak-classic-menu', 'perf-mouse-raw']);
      const pages = entries.filter((e) => e.kind === 'page');
      const featured = entries.filter((e) => e.kind === 'item' && featuredIds.has(e.id));
      return [...featured, ...pages];
    }

    const tokenChecks = tokens.map((tok) => {
      const isShort = tok.length <= 3;
      const wordPrefixRe = new RegExp(`\\b${escapeRegExp(tok)}`, 'i');
      const exactWordRe = new RegExp(`\\b${escapeRegExp(tok)}\\b`, 'i');
      return { tok, isShort, wordPrefixRe, exactWordRe };
    });

    const scored = [];
    for (const e of entries) {
      const titleLower = e.titleLower ?? e.title.toLowerCase();
      const subtitleLower = e.subtitleLower ?? e.subtitle.toLowerCase();
      const keywordsLower = e.keywordsLower ?? e.keywords.map((k) => k.toLowerCase());
      const hay = e.kind === 'page'
        ? `${titleLower} ${subtitleLower} ${keywordsLower.join(' ')}`
        : e.searchText;

      let score = 0;
      let matchedAll = true;
      for (const tc of tokenChecks) {
        const inTitleWord = tc.wordPrefixRe.test(titleLower);
        const inTitleExact = tc.exactWordRe.test(titleLower);
        const inKwExact = keywordsLower.some((k) => k === tc.tok || tc.exactWordRe.test(k));
        const inKwWord = keywordsLower.some((k) => tc.wordPrefixRe.test(k));
        const inSubWord = tc.wordPrefixRe.test(subtitleLower);
        const inHay = tc.isShort ? tc.wordPrefixRe.test(hay) : hay.includes(tc.tok);

        if (!inHay) {
          matchedAll = false;
          break;
        }
        if (inTitleExact) score += 120;
        else if (inTitleWord) score += 75;
        if (inKwExact) score += 90;
        else if (inKwWord) score += 50;
        if (inSubWord) score += 24;
        if (!inTitleWord && !inKwWord && !inSubWord) score += 8;
      }

      if (!matchedAll) continue;
      if (e.kind === 'item') score += 5;
      scored.push({ entry: e, score });
    }

    scored.sort((a, b) => (b.score - a.score) || a.entry.title.localeCompare(b.entry.title));
    return scored.slice(0, 36).map((s) => s.entry);
  }

  async function jumpToItemInTab(tabId, itemId) {
    const dlg = document.getElementById('quickFindDialog');
    if (dlg?.open) {
      await closeTopLayer(dlg);
    }

    if (itemId && tabId === 'tab-bloat') {
      const bloatItem = (scanData?.bloat || []).find((b) => b.id === itemId);
      if (bloatItem && !bloatItem.installed && showInstalledOnly) {
        const chk = document.getElementById('chkShowInstalledOnly');
        if (chk) {
          chk.checked = false;
          syncSwitchStateLabel(chk);
        }
        showInstalledOnly = false;
        renderBloatTab();
      }
      if (bloatSearchQuery) {
        const si = document.getElementById('bloatSearchInput');
        if (si) si.value = '';
        bloatSearchQuery = '';
        renderBloatTab();
      }
    }

    switchTab(tabId, { focusHeading: !itemId });
    if (!itemId) return;

    setTimeout(() => {
      const card = document.querySelector(`#${tabId} .setting-card[data-item-id="${CSS.escape(itemId)}"]`);
      if (!card) return;
      card.scrollIntoView({ behavior: respectReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      const expBtn = card.querySelector('.setting-expander-btn');
      const expNote = card.querySelector('.setting-why-note');
      if (expBtn && expNote && expBtn.getAttribute('aria-expanded') !== 'true') {
        expBtn.setAttribute('aria-expanded', 'true');
        expNote.dataset.expanded = 'true';
        card.dataset.expanded = 'true';
        card.classList.add('is-expanded');
        expNote.removeAttribute('inert');
      }
      const focusTarget = card.querySelector('input[type="checkbox"]') || expBtn || card;
      if (typeof focusTarget.focus === 'function') {
        focusTarget.focus({ preventScroll: true });
      }
      if (!respectReducedMotion()) {
        card.classList.remove('is-auto-toggled');
        card.style.setProperty('--wave-delay', '0ms');
        void card.offsetWidth;
        card.classList.add('is-auto-toggled');
        setTimeout(() => card.classList.remove('is-auto-toggled'), 460);
      }
    }, 240);
  }

  function renderQuickFindResults(queryRaw = '') {
    const listEl = document.getElementById('quickFindResults');
    const emptyEl = document.getElementById('quickFindEmpty');
    if (!listEl || !emptyEl) return;

    const matches = getQuickFindMatches(queryRaw);

    listEl.innerHTML = '';
    if (!matches.length) {
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;

    matches.forEach((m) => {
      const row = document.createElement('div');
      row.className = 'qf-row';
      row.setAttribute('role', 'listitem');

      if (m.kind === 'page') {
        row.innerHTML = `
          <div class="qf-row-main">
            <div class="qf-row-title-line">
              <span class="qf-row-title">${escapeHtml(m.title)}</span>
              <span class="qf-row-meta">Page</span>
            </div>
            <div class="qf-row-sub">${escapeHtml(m.subtitle)}</div>
          </div>
          <div class="qf-row-actions">
            <button type="button" class="btn-link-sm" data-qf-jump>Go to page</button>
          </div>
        `;
        row.querySelector('[data-qf-jump]').addEventListener('click', () => jumpToItemInTab(m.tabId, null));
      } else {
        const isChecked = selected[m.groupKey]?.has(m.id);
        const switchStateText = m.isApplied
          ? (isChecked ? 'Re-apply' : 'Active')
          : (isChecked ? 'On' : 'Off');
        const toggleHtml = m.controlType === 'checkbox'
          ? `<input type="checkbox" class="fluent-checkbox" ${isChecked ? 'checked' : ''} aria-label="Select ${escapeHtml(m.title)}" />`
          : `<label class="switch-control">
               <span class="switch-state" aria-hidden="true">${switchStateText}</span>
               <input type="checkbox" switch data-applied="${Boolean(m.isApplied)}" ${isChecked ? 'checked' : ''} aria-label="Select ${escapeHtml(m.title)}" />
             </label>`;
        row.innerHTML = `
          <div class="qf-row-main">
            <div class="qf-row-title-line">
              <span class="qf-row-title">${escapeHtml(m.title)}</span>
              <span class="qf-row-meta${m.isWarn ? ' is-warn' : ''}">${escapeHtml(m.metaLabel)}</span>
            </div>
            <div class="qf-row-sub">${escapeHtml(m.subtitle)}</div>
          </div>
          <div class="qf-row-actions">
            <button type="button" class="btn-link-sm" data-qf-jump>Go to section</button>
            ${toggleHtml}
          </div>
        `;
        const input = row.querySelector('input[type="checkbox"]');
        if (input) {
          if (m.controlType === 'switch') syncSwitchStateLabel(input);
          input.addEventListener('change', () => {
            if (input.checked) selected[m.groupKey].add(m.id);
            else selected[m.groupKey].delete(m.id);
            if (m.controlType === 'switch') syncSwitchStateLabel(input);
            if (presetIntent[m.groupKey] !== undefined) presetIntent[m.groupKey] = null;
            activeHomeGoal = null;
            syncGroupInputsInPlace(m.groupKey, [], { animate: false });
            syncAllPresetBars();
            syncGoalCardsUI();
            updateSummaryUI();
          });
        }
        row.querySelector('[data-qf-jump]').addEventListener('click', () => jumpToItemInTab(m.tabId, m.id));
      }
      listEl.appendChild(row);
    });
  }

  function openQuickFind() {
    const dlg = document.getElementById('quickFindDialog');
    const input = document.getElementById('quickFindInput');
    if (!dlg) return;
    if (!dlg.open) {
      renderQuickFindResults(input?.value || '');
      dlg.showModal();
    }
    if (input) {
      input.focus();
      input.select();
    }
  }

  /* ==========================================================================
     Settings: Export / Import Preset (.json)
     ========================================================================== */
  function setPresetIoStatus(msg, isError = false) {
    const el = document.getElementById('presetIoStatus');
    if (!el) return;
    el.textContent = msg;
    el.className = `preset-io-status${isError ? ' is-error' : ''}`;
    el.hidden = !msg;
  }

  function exportPresetJson() {
    const payload = {
      app: 'WinPurge',
      version: 3,
      exportedAt: new Date().toISOString(),
      goal: activeHomeGoal,
      presets: {
        performance: detectPresetTier('performance'),
        tweaks: detectPresetTier('tweaks'),
        bloat: detectPresetTier('bloat')
      },
      selected: {
        performance: Array.from(selected.performance),
        tweaks: Array.from(selected.tweaks),
        bloat: Array.from(selected.bloat),
        edge: Array.from(selected.edge),
        space: Array.from(selected.space)
      }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'winpurge-preset.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const total = getTotalSelectionStats().totalCount;
    setPresetIoStatus(`Exported ${total} selected item${total === 1 ? '' : 's'} to winpurge-preset.json.`);
  }

  async function importPresetFile(file) {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setPresetIoStatus('Preset file is too large (maximum 1 MB).', true);
      return;
    }
    if (!scanData) {
      setPresetIoStatus('Wait for the system scan to finish before importing a preset.', true);
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const selObj = parsed?.selected && typeof parsed.selected === 'object' ? parsed.selected : null;
      if (!selObj) {
        setPresetIoStatus('That file is not a valid WinPurge preset (missing "selected" object).', true);
        return;
      }

      const perfMap = new Map((scanData.performance || []).map((p) => [p.id, p]));
      const tweakMap = new Map((scanData.tweaks || []).map((t) => [t.id, t]));
      const bloatMap = new Map((scanData.bloat || []).map((b) => [b.id, b]));
      const edgeMap = new Map((scanData.edge?.components || []).map((c) => [c.id, c]));
      const spaceMap = new Map((scanData.space || []).map((s) => [s.id, s]));

      const filterIds = (arr, predicate) => new Set(
        Array.isArray(arr) ? arr.filter((id) => typeof id === 'string' && predicate(id)) : []
      );

      const nextPerf = filterIds(selObj.performance, (id) => perfMap.has(id) && !perfMap.get(id).applied);
      const nextTweaks = filterIds(selObj.tweaks, (id) => tweakMap.has(id) && !tweakMap.get(id).applied);
      const nextBloat = filterIds(selObj.bloat, (id) => bloatMap.get(id)?.installed);
      const webView2Host = isRunningInWebView2();
      const nextEdge = filterIds(selObj.edge, (id) => edgeMap.get(id)?.installed && !(webView2Host && id === 'edge-webview2'));
      const nextSpace = filterIds(selObj.space, (id) => spaceMap.has(id) && (Number(spaceMap.get(id)?.size) || 0) > 0);

      const loadedCount = nextPerf.size + nextTweaks.size + nextBloat.size + nextEdge.size + nextSpace.size;
      if (loadedCount === 0) {
        setPresetIoStatus('Preset loaded, but none of its items apply to this PC right now (already applied or not installed).', true);
        return;
      }

      selected.performance = nextPerf;
      selected.tweaks = nextTweaks;
      selected.bloat = nextBloat;
      selected.edge = nextEdge;
      selected.space = nextSpace;
      presetIntent.performance = null;
      presetIntent.tweaks = null;
      presetIntent.bloat = null;
      activeHomeGoal = null;

      ['performance', 'tweaks', 'bloat', 'edge', 'space'].forEach((k) => {
        syncGroupInputsInPlace(k, [], { animate: false });
      });
      syncAllPresetBars();
      syncGoalCardsUI();
      updateSummaryUI();
      setPresetIoStatus(`Loaded ${loadedCount} matching change${loadedCount === 1 ? '' : 's'} from ${file.name}.`);
      openReviewDialog({ selectRecommended: false });
    } catch (_) {
      setPresetIoStatus('Could not read that preset file. Make sure it is valid JSON.', true);
    }
  }

  async function loadSystemScan(force = false) {
    const btnRescan = document.getElementById('btnRescan');
    const btnRescanText = document.getElementById('btnRescanText');
    const btnRefresh = document.getElementById('btnRefreshHealth');
    const btnRefreshText = document.getElementById('btnRefreshHealthText');

    if (btnRescan) btnRescan.disabled = true;
    if (btnRescanText) btnRescanText.textContent = 'Scanning...';
    if (btnRefresh) btnRefresh.disabled = true;
    if (btnRefreshText) btnRefreshText.textContent = 'Refreshing...';

    try {
      const res = await fetch(`/api/scan${force ? '?refresh=1' : ''}`);
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      scanData = data;
      if (scanData.health) {
        recordHealthSnapshot(scanData.health, scanData.timestamp);
        const lbl = document.getElementById('healthLastUpdated');
        if (lbl && !telemetryEventSource) lbl.textContent = `Updated ${new Date().toTimeString().slice(0, 8)}`;
      }
      if (!initialDefaultsApplied) {
        initialDefaultsApplied = true;
        applyHomeGoal('balanced', { animate: false });
        renderAll();
      } else {
        pruneCompletedSelections();
        renderAll();
      }
    } catch (err) {
      const osLbl = document.getElementById('sysOsLabel');
      if (osLbl) osLbl.textContent = `Scan error: ${err.message}`;
    } finally {
      if (btnRescan) btnRescan.disabled = false;
      if (btnRescanText) btnRescanText.textContent = 'Rescan';
      if (btnRefresh) btnRefresh.disabled = false;
      if (btnRefreshText) btnRefreshText.textContent = 'Refresh';
    }
  }

  /* ==========================================================================
     Activity Log ContentDialog & Execution
     ========================================================================== */
  function openConsole() {
    const dlg = document.getElementById('consoleModal');
    if (dlg && !dlg.open) dlg.showModal();
  }

  function appendConsoleLog(evt) {
    const list = document.getElementById('consoleLogList');
    if (!list) return;
    const rawType = String(evt.type || 'info').toLowerCase();
    const type = rawType.replace(/[^a-z0-9_-]/g, '') || 'info';
    const row = document.createElement('div');
    row.className = `log-line log-${type}`;
    row.innerHTML = `
      <span class="log-ts">${escapeHtml(evt.ts || '--:--:--')}</span>
      <span class="log-level">${escapeHtml(type)}</span>
      <span class="log-msg">${escapeHtml(evt.msg || '')}</span>
    `;
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;

    if (typeof evt.progress === 'number') {
      const pb = document.getElementById('consoleProgressBar');
      if (pb) pb.value = Math.min(100, Math.max(0, evt.progress));
    }
    if (typeof evt.freedBytes === 'number') {
      const fv = document.getElementById('consoleFreedVal');
      if (fv) fv.textContent = formatBytes(evt.freedBytes);
      if (lastRunContext) lastRunContext.freedBytes = evt.freedBytes;
    }
  }

  async function runJobInConsole(title, dryRun, requestFn) {
    if (activeJobTimer) {
      clearInterval(activeJobTimer);
      activeJobTimer = null;
    }

    openConsole();
    const modeTag = document.getElementById('consoleModeTag');
    const titleEl = document.getElementById('consoleTitle');
    const logList = document.getElementById('consoleLogList');
    const pb = document.getElementById('consoleProgressBar');
    const fv = document.getElementById('consoleFreedVal');
    const dot = document.getElementById('consolePulse');

    if (titleEl) titleEl.textContent = title;
    if (logList) logList.innerHTML = '';
    if (pb) pb.value = 2;
    if (fv) fv.textContent = '0 MB';
    if (dot) dot.classList.add('running');
    if (modeTag) {
      modeTag.className = 'console-mode';
      modeTag.textContent = dryRun ? 'Dry run' : 'Running';
    }

    try {
      const res = await requestFn();
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);

      const jobId = data.jobId;
      let renderedCount = 0;
      let hasErrors = false;
      let hasWarnings = false;

      activeJobTimer = setInterval(async () => {
        try {
          const jRes = await fetch(`/api/job?id=${encodeURIComponent(jobId)}`);
          const jData = await jRes.json();
          const events = jData.events || [];
          while (renderedCount < events.length) {
            const evt = events[renderedCount];
            const evtType = String(evt?.type || '').toLowerCase();
            if (evtType === 'error') hasErrors = true;
            else if (evtType === 'warn' || evtType === 'warning') hasWarnings = true;
            appendConsoleLog(evt);
            renderedCount++;
          }
          if (jData.finished || jData.done) {
            clearInterval(activeJobTimer);
            activeJobTimer = null;
            if (dot) dot.classList.remove('running');
            if (pb) pb.value = 100;

            const isAdmin = Boolean(jData.isAdmin ?? data?.isAdmin ?? scanData?.system?.isAdmin ?? serverIsAdmin);
            if (modeTag) {
              if (jData.error) {
                modeTag.className = 'console-mode is-danger';
                modeTag.textContent = 'Failed';
              } else if (hasErrors || hasWarnings) {
                modeTag.className = 'console-mode is-warn';
                modeTag.textContent = isAdmin ? 'Completed with warnings' : 'Needs administrator';
              } else {
                modeTag.className = 'console-mode';
                modeTag.textContent = 'Completed';
              }
            }

            if (lastRunContext && !jData.error) {
              const verb = lastRunContext.dryRun ? 'simulated' : 'applied';
              const freed = lastRunContext.freedBytes > 0 ? `, ${formatBytes(lastRunContext.freedBytes)} freed` : '';
              if (hasErrors) {
                showHomeResultBanner(
                  `Completed with errors \u2014 ${lastRunContext.count} change${lastRunContext.count === 1 ? '' : 's'} attempted${freed}. Open the activity log for details.`,
                  'error'
                );
              } else if (hasWarnings) {
                const reboot = isAdmin ? ' Restart recommended.' : ' Run as administrator to apply remaining items.';
                showHomeResultBanner(
                  `Completed with warnings \u2014 ${lastRunContext.count} change${lastRunContext.count === 1 ? '' : 's'} ${verb}${freed}.${reboot}`,
                  'warn'
                );
              } else {
                showHomeResultBanner(
                  `Done \u2014 ${lastRunContext.count} change${lastRunContext.count === 1 ? '' : 's'} ${verb}${freed}.`,
                  'ok'
                );
              }
              lastRunContext = null;
            }
            await loadSystemScan(true);
          }
        } catch (pollErr) {
          console.error('Poll error:', pollErr);
        }
      }, 250);
    } catch (err) {
      if (dot) dot.classList.remove('running');
      if (modeTag) {
        modeTag.className = 'console-mode is-danger';
        modeTag.textContent = 'Failed';
      }
      appendConsoleLog({
        ts: new Date().toTimeString().slice(0, 8),
        type: 'error',
        msg: `Execution failed: ${err.message}`,
        progress: 100
      });
    }
  }

  async function executeSelected() {
    const dryRun = Boolean(document.getElementById('chkDryRun')?.checked);
    const createRestorePoint = Boolean(document.getElementById('chkRestorePoint')?.checked);
    const showTerminal = Boolean(document.getElementById('chkShowTerminal')?.checked);

    const webView2Host = isRunningInWebView2();
    const edgeList = Array.from(selected.edge).filter((id) => !(webView2Host && id === 'edge-webview2'));
    const edgeHostActive = !dryRun && isRunningInEdgeWindow() && edgeList.length > 0;

    const payload = {
      dryRun,
      createRestorePoint,
      showTerminal: edgeHostActive ? true : showTerminal,
      detachFromEdgeHost: edgeHostActive,
      params: (scanData?.profile?.params && typeof scanData.profile.params === 'object') ? scanData.profile.params : {},
      edge: edgeList,
      space: Array.from(selected.space),
      bloat: Array.from(selected.bloat),
      performance: Array.from(selected.performance),
      tweaks: Array.from(selected.tweaks)
    };

    const count =
      payload.edge.length +
      payload.space.length +
      payload.bloat.length +
      payload.performance.length +
      payload.tweaks.length;
    if (count === 0) return;

    lastRunContext = { count, freedBytes: 0, dryRun };
    await runJobInConsole(dryRun ? 'Dry run' : 'Applying changes', dryRun, () => apiPost('/api/execute', payload));
  }

  /* ==========================================================================
     Boot
     ========================================================================== */
  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    syncAllStaticSwitches();
    initDialogFallbacks();
    initChartHoverDelegation();

    // Navigation tablist
    initTablistKeyboardNav(document.getElementById('mainNavTabs'), '.nav-tab', (el) => el.dataset.tab, switchTab);
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', (e) => switchTab(btn.dataset.tab, { focusHeading: e.detail === 0 }));
    });

    // Health device list tablist
    const deviceList = document.getElementById('healthDeviceList');
    const selectDevice = (devId) => {
      const changed = devId !== activeHealthDevice;
      activeHealthDevice = devId;
      hoveredChart = null;
      hideChartOverlay(document.getElementById('tmDeviceChartHost')?.querySelector('.chart-canvas-wrap'));
      renderHealthTab();
      if (changed && !respectReducedMotion()) {
        const detailCard = document.getElementById('healthDeviceDetail');
        if (detailCard) {
          detailCard.classList.remove('is-device-swapping');
          void detailCard.offsetWidth;
          detailCard.classList.add('is-device-swapping');
          setTimeout(() => detailCard.classList.remove('is-device-swapping'), 200);
        }
      }
    };
    initTablistKeyboardNav(deviceList, '.tm-device-item', (el) => el.dataset.device, selectDevice);
    deviceList?.addEventListener('click', (e) => {
      const btn = e.target.closest('.tm-device-item[data-device]');
      if (btn) selectDevice(btn.dataset.device);
    });

    // Quick Find (sidebar button + Ctrl+K / Cmd+K)
    const quickFindDialog = document.getElementById('quickFindDialog');
    const quickFindInput = document.getElementById('quickFindInput');
    document.getElementById('btnOpenQuickFind')?.addEventListener('click', openQuickFind);
    document.getElementById('quickFindClear')?.addEventListener('click', () => closeTopLayer(quickFindDialog));
    quickFindInput?.addEventListener('input', (e) => renderQuickFindResults(e.target.value));
    quickFindInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeTopLayer(quickFindDialog);
        return;
      }
      if (e.key === 'ArrowDown') {
        const first = document.querySelector('#quickFindResults button, #quickFindResults input');
        if (first) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === 'Enter') {
        const firstJump = document.querySelector('#quickFindResults [data-qf-jump]');
        if (firstJump && quickFindInput.value.trim()) {
          e.preventDefault();
          firstJump.click();
        }
      }
    });
    document.getElementById('quickFindResults')?.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const rows = Array.from(document.querySelectorAll('#quickFindResults .qf-row'));
      const curRow = e.target.closest('.qf-row');
      const idx = rows.indexOf(curRow);
      if (idx === -1) return;
      if (e.key === 'ArrowDown' && idx < rows.length - 1) {
        const nextBtn = rows[idx + 1].querySelector('[data-qf-jump]');
        if (nextBtn) {
          e.preventDefault();
          nextBtn.focus();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (idx === 0) quickFindInput?.focus();
        else rows[idx - 1].querySelector('[data-qf-jump]')?.focus();
      }
    });
    document.getElementById('quickFindChips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-qf-term]');
      if (!chip || !quickFindInput) return;
      quickFindInput.value = chip.dataset.qfTerm || '';
      renderQuickFindResults(quickFindInput.value);
      quickFindInput.focus();
    });
    quickFindDialog?.addEventListener('cancel', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeTopLayer(quickFindDialog);
      }
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open]:not(#quickFindDialog)')) return;
        e.preventDefault();
        openQuickFind();
      }
    });

    // Cursor-following subtle radial crimson spotlight on bento cards (rAF-throttled)
    let spotlightRaf = 0;
    let pendingSpotlight = null;
    document.addEventListener('pointermove', (e) => {
      if (respectReducedMotion()) return;
      const card = e.target.closest('.spotlight-surface');
      if (!card) return;
      pendingSpotlight = { card, x: e.clientX, y: e.clientY };
      if (spotlightRaf) return;
      spotlightRaf = requestAnimationFrame(() => {
        spotlightRaf = 0;
        const job = pendingSpotlight;
        pendingSpotlight = null;
        if (!job) return;
        const rect = job.card.getBoundingClientRect();
        job.card.style.setProperty('--mx', `${(job.x - rect.left).toFixed(1)}px`);
        job.card.style.setProperty('--my', `${(job.y - rect.top).toFixed(1)}px`);
      });
    }, { passive: true });

    // Home telemetry bento tiles jump directly to Health monitor device
    document.querySelectorAll('.telemetry-tile[data-health-jump]').forEach((tile) => {
      const go = (focusHeading) => {
        const dev = tile.dataset.healthJump;
        if (dev) activeHealthDevice = dev;
        switchTab('tab-health', { focusHeading });
      };
      tile.addEventListener('click', (e) => {
        if (e.target.closest('#btnFlushRamTop')) return;
        go(e.detail === 0);
      });
      tile.addEventListener('keydown', (e) => {
        if (e.target.closest('button')) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          go(true);
        }
      });
    });

    // Home 4-Card Goal Picker
    const goalGroup = document.getElementById('goalPickerGroup');
    goalGroup?.addEventListener('click', (e) => {
      const card = e.target.closest('.goal-card[data-goal]');
      if (card) applyHomeGoal(card.dataset.goal, { animate: true });
    });
    initTablistKeyboardNav(goalGroup, '.goal-card[data-goal]', (el) => el.dataset.goal, (goalId) => applyHomeGoal(goalId, { animate: true }));

    // Preset Mode Bars (Performance, Privacy, Apps)
    [
      ['perfPresetBar', 'performance'],
      ['privacyPresetBar', 'tweaks'],
      ['appsPresetBar', 'bloat']
    ].forEach(([barId, groupKey]) => {
      const bar = document.getElementById(barId);
      if (!bar) return;
      bar.addEventListener('click', (e) => {
        const btn = e.target.closest('.preset-btn[data-preset]');
        if (btn) applyPreset(groupKey, btn.dataset.preset, { animate: true });
      });
      initTablistKeyboardNav(bar, '.preset-btn[data-preset]', (el) => el.dataset.preset, (tier) => applyPreset(groupKey, tier, { animate: true }));
    });

    // Theme radios (Settings page)
    document.querySelectorAll('input[name="themeChoice"]').forEach((r) => {
      r.addEventListener('change', () => {
        if (r.checked) applyTheme(r.value);
      });
    });
    window.addEventListener('storage', (e) => {
      if (e.key === 'winpurge-theme') applyTheme(e.newValue === 'light' ? 'light' : 'dark');
    });

    // Admin & upgrade
    document.getElementById('adminBadge')?.addEventListener('click', () => {
      if ((scanData?.system?.isAdmin ?? serverIsAdmin) !== false) return;
      elevateAdminNow();
    });
    document.getElementById('btnElevateAdmin')?.addEventListener('click', elevateAdminNow);
    document.getElementById('btnSettingsElevate')?.addEventListener('click', elevateAdminNow);
    document.getElementById('btnUpgradeServer')?.addEventListener('click', triggerServerUpgrade);

    // Home actions
    document.getElementById('btnRescan')?.addEventListener('click', () => loadSystemScan(true));
    document.getElementById('btnHomeClearQueue')?.addEventListener('click', clearSelectionQueue);
    document.getElementById('btnOptimizeEverythingNow')?.addEventListener('click', () => {
      const hasExplicitSelection = activeHomeGoal !== null || getTotalSelectionStats().totalCount > 0;
      openReviewDialog({ selectRecommended: !hasExplicitSelection });
    });
    document.getElementById('btnCustomizePerf')?.addEventListener('click', (e) => switchTab('tab-perf', { focusHeading: e.detail === 0 }));
    document.getElementById('btnCustomizeBloat')?.addEventListener('click', (e) => switchTab('tab-bloat', { focusHeading: e.detail === 0 }));
    document.getElementById('btnCustomizeSpace')?.addEventListener('click', (e) => switchTab('tab-space', { focusHeading: e.detail === 0 }));
    document.getElementById('btnCustomizeEdge')?.addEventListener('click', (e) => switchTab('tab-edge', { focusHeading: e.detail === 0 }));
    document.getElementById('btnCustomizeTweaks')?.addEventListener('click', (e) => switchTab('tab-tweaks', { focusHeading: e.detail === 0 }));
    document.getElementById('btnFlushRamTop')?.addEventListener('click', flushRamNow);
    document.getElementById('btnFlushRamHealth')?.addEventListener('click', flushRamNow);
    document.getElementById('btnOpenHealthFromOverview')?.addEventListener('click', (e) => switchTab('tab-health', { focusHeading: e.detail === 0 }));

    // Home result InfoBar
    document.getElementById('btnDismissResultBanner')?.addEventListener('click', () => {
      const bar = document.getElementById('homeResultBanner');
      if (bar) bar.hidden = true;
    });
    document.getElementById('btnOpenLogFromBanner')?.addEventListener('click', openConsole);

    // Health controls
    document.getElementById('btnRefreshHealth')?.addEventListener('click', () => loadSystemScan(true));
    document.getElementById('chkHealthLive')?.addEventListener('change', (e) => {
      syncSwitchStateLabel(e.target);
      syncHealthStream();
    });
    document.addEventListener('visibilitychange', syncHealthStream);
    window.addEventListener('beforeunload', closeTelemetryStream);
    document.getElementById('healthDiagList')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-jump-tab]');
      if (btn?.dataset.jumpTab) switchTab(btn.dataset.jumpTab, { focusHeading: e.detail === 0 });
    });

    // Customize selection helpers (Preset Bars replace old Perf/Privacy/Apps header buttons)
    document.getElementById('bloatSearchInput')?.addEventListener('input', (e) => {
      bloatSearchQuery = e.target.value.trim();
      renderBloatTab();
    });
    document.getElementById('chkShowInstalledOnly')?.addEventListener('change', (e) => {
      syncSwitchStateLabel(e.target);
      showInstalledOnly = e.target.checked;
      renderBloatTab();
    });
    document.getElementById('btnSelectRecEdge')?.addEventListener('click', () => {
      const changed = [];
      const webView2Host = isRunningInWebView2();
      (scanData?.edge?.components || []).forEach((c) => {
        if (c.installed && c.recommended && !(webView2Host && c.id === 'edge-webview2') && !selected.edge.has(c.id)) {
          selected.edge.add(c.id);
          changed.push(c.id);
        }
      });
      syncGroupInputsInPlace('edge', changed, { animate: true });
      updateSummaryUI();
    });
    document.getElementById('btnSelectAllSpace')?.addEventListener('click', () => {
      const nonEmpty = (scanData?.space || []).filter((s) => (Number(s.size) || 0) > 0);
      const allSelected = nonEmpty.length > 0 && nonEmpty.every((s) => selected.space.has(s.id));
      const changed = [];
      if (allSelected) {
        nonEmpty.forEach((s) => {
          if (selected.space.delete(s.id)) changed.push(s.id);
        });
      } else {
        nonEmpty.forEach((s) => {
          if (!selected.space.has(s.id)) {
            selected.space.add(s.id);
            changed.push(s.id);
          }
        });
      }
      activeHomeGoal = null;
      syncGoalCardsUI();
      syncGroupInputsInPlace('space', changed, { animate: true });
      updateSummaryUI();
    });

    // Settings safety switches & Preset Export/Import
    ['chkRestorePoint', 'chkShowTerminal', 'chkDryRun'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', (e) => {
        syncSwitchStateLabel(e.target);
        updateReviewFooter();
      });
    });
    document.getElementById('btnQuickToggleRestore')?.addEventListener('click', () => {
      const chk = document.getElementById('chkRestorePoint');
      if (!chk) return;
      chk.checked = !chk.checked;
      syncSwitchStateLabel(chk);
      updateReviewFooter();
    });
    document.getElementById('btnQuickToggleDryRun')?.addEventListener('click', () => {
      const chk = document.getElementById('chkDryRun');
      if (!chk) return;
      chk.checked = !chk.checked;
      syncSwitchStateLabel(chk);
      updateReviewFooter();
    });
    document.getElementById('btnExportPreset')?.addEventListener('click', exportPresetJson);
    const importInput = document.getElementById('importPresetInput');
    document.getElementById('btnImportPreset')?.addEventListener('click', () => {
      if (!importInput) return;
      importInput.value = '';
      importInput.click();
    });
    importInput?.addEventListener('change', () => {
      const file = importInput.files?.[0];
      if (file) importPresetFile(file);
    });
    document.getElementById('btnOpenConsole')?.addEventListener('click', openConsole);

    // Pending bar -> Review dialog
    document.getElementById('btnClearSelectionQueue')?.addEventListener('click', clearSelectionQueue);
    document.getElementById('btnExecuteAll')?.addEventListener('click', () => openReviewDialog({ selectRecommended: false }));

    // Review dialog
    const reviewDialog = document.getElementById('reviewDialog');
    document.getElementById('btnCancelReview')?.addEventListener('click', () => closeTopLayer(reviewDialog));
    reviewDialog?.addEventListener('cancel', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeTopLayer(reviewDialog);
      }
    });
    let confirmApplyInFlight = false;
    document.getElementById('btnConfirmApply')?.addEventListener('click', async () => {
      if (confirmApplyInFlight) return;
      confirmApplyInFlight = true;
      const btn = document.getElementById('btnConfirmApply');
      if (btn) btn.disabled = true;
      try {
        await closeTopLayer(reviewDialog);
        await executeSelected();
      } finally {
        confirmApplyInFlight = false;
        updateReviewFooter();
      }
    });

    // Activity log dialog
    const consoleDialog = document.getElementById('consoleModal');
    document.getElementById('btnCloseConsole')?.addEventListener('click', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeTopLayer(consoleDialog);
      }
    });
    consoleDialog?.addEventListener('cancel', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeTopLayer(consoleDialog);
      }
    });

    // Restore defaults dialog (from Performance header & Settings)
    const revertDialog = document.getElementById('revertConfirmDialog');
    let revertConfirmInFlight = false;
    const openRevertDialog = () => {
      if (!revertDialog || revertDialog.open) return;
      revertDialog.returnValue = '';
      revertDialog.showModal();
    };
    document.getElementById('btnRevertDefaults')?.addEventListener('click', openRevertDialog);
    document.getElementById('btnSettingsRevertDefaults')?.addEventListener('click', openRevertDialog);
    document.getElementById('btnCancelRevert')?.addEventListener('click', () => closeTopLayer(revertDialog));
    document.getElementById('btnConfirmRevert')?.addEventListener('click', async () => {
      if (revertConfirmInFlight) return;
      revertConfirmInFlight = true;
      try {
        await closeTopLayer(revertDialog);
        const dryRun = Boolean(document.getElementById('chkDryRun')?.checked);
        const showTerminal = Boolean(document.getElementById('chkShowTerminal')?.checked);
        lastRunContext = null;
        await runJobInConsole('Restore Windows defaults', dryRun, () =>
          apiPost('/api/revert', { dryRun, showTerminal })
        );
      } finally {
        revertConfirmInFlight = false;
      }
    });
    revertDialog?.addEventListener('cancel', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeTopLayer(revertDialog);
      }
    });

    checkServerCapabilities();
    loadSystemScan(false);
  });
})();
