const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');

let explicitPort = null;
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--port=')) {
    const parsed = parseInt(arg.slice('--port='.length), 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      explicitPort = parsed;
    }
  }
}
const envPortParsed = process.env.PORT ? parseInt(process.env.PORT, 10) : NaN;
const hasValidEnvPort = Number.isInteger(envPortParsed) && envPortParsed >= 1 && envPortParsed <= 65535;
const isPortPinned = explicitPort !== null || hasValidEnvPort;
const initialPort = explicitPort !== null ? explicitPort : (hasValidEnvPort ? envPortParsed : 17420);
const ALLOW_FALLBACK = process.argv.includes('--allow-fallback');
const MAX_AUTO_PORT = isPortPinned ? Math.min(65535, initialPort + 15) : 17435;
const OPEN_ONLY = process.argv.includes('--open-only');
let boundPort = initialPort;
let lastLaunchedBrowser = null;
const SERVER_VERSION = 2;
const API_TOKEN = crypto.randomBytes(24).toString('hex');
const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MB
const JOB_ID_REGEX = /^(job|revert)_\d+_[a-z0-9]{5}$/;
const JOB_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_JOBS_ENTRIES = 100;
const MIN_SVCHOST_SPLIT_KB = 3670016;
const MAX_SVCHOST_SPLIT_KB = 134217728;
const ALLOWED_STARTUP_BLOAT_NAMES = new Set([
  'RobloxPlayerBeta',
  'Free Download Manager',
  'OneDrive',
  'Teams',
  'ms-teams',
  'CCXProcess',
  'AdobeGCInvoker-1.0',
  'EpicGamesLauncher',
  'Spotify',
  'Skype',
  'Cortana',
  'BingWallpaperApp',
  'Opera Browser Assistant',
  'CCleaner Smart Cleaning'
]);
const PUBLIC_DIR = path.join(__dirname, 'public');
const ENGINE_DIR = path.join(__dirname, 'engine');
const JOBS_DIR = path.join(__dirname, '.jobs');
const SCAN_SCRIPT = path.join(ENGINE_DIR, 'scan.ps1');
const TELEMETRY_SCRIPT = path.join(ENGINE_DIR, 'telemetry.ps1');
const LIVE_DAEMON_SCRIPT = path.join(ENGINE_DIR, 'live-daemon.ps1');
const EXEC_SCRIPT = path.join(ENGINE_DIR, 'execute.ps1');
const FLUSH_RAM_SCRIPT = path.join(ENGINE_DIR, 'flush-ram.ps1');
const REVERT_SCRIPT = path.join(ENGINE_DIR, 'revert.ps1');
const JOB_LAUNCHER_SCRIPT = path.join(ENGINE_DIR, 'job-launcher.ps1');

fs.mkdirSync(JOBS_DIR, { recursive: true });
try {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of fs.readdirSync(JOBS_DIR)) {
    const full = path.join(JOBS_DIR, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.mtimeMs < cutoff) {
        fs.unlinkSync(full);
      }
    } catch (_) {}
  }
} catch (_) {}

function detectServerIsAdmin() {
  try {
    execFileSync('net.exe', ['session'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch (_) {
    return false;
  }
}

const SERVER_IS_ADMIN = detectServerIsAdmin();

let cachedScan = null;
let scanPromise = null;
let telemetryPromise = null;
const jobs = new Map();

const BEST_CONFIG_PERF_IDS = [
  'perf-hags',
  'perf-gpu-prio',
  'perf-transparency',
  'perf-svchost',
  'perf-ndu',
  'perf-sysmain',
  'perf-startup-edge',
  'perf-startup-bloat',
  'perf-powerplan',
  'perf-throttling',
  'perf-win32prio',
  'perf-timer',
  'perf-ntfs',
  'perf-network-nagle',
  'perf-mouse-raw'
];

const BEST_CONFIG_TWEAK_IDS = [
  'tweak-copilot',
  'tweak-recall',
  'tweak-telemetry',
  'tweak-bing-start',
  'tweak-consumer-ads',
  'tweak-widgets',
  'tweak-ad-id',
  'tweak-bg-apps',
  'tweak-gamedvr',
  'tweak-classic-menu',
  'tweak-file-ext',
  'tweak-hibernation'
];

const ALL_SPACE_IDS = [
  'space-d3dscache',
  'space-nvidia',
  'space-recyclebin',
  'space-winupdate',
  'space-devcaches',
  'space-temp',
  'space-logs',
  'space-dumps',
  'space-thumbs',
  'space-prefetch'
];

const RECOMMENDED_EDGE_IDS = [
  'edge-browser',
  'edge-core',
  'edge-update',
  'edge-userdata',
  'edge-lock'
];

const RECOMMENDED_BLOAT_IDS = [
  'onedrive-win32',
  'outlook-new',
  'mail-calendar',
  'get-help',
  'people-app',
  'your-phone',
  'cross-device',
  'copilot-app',
  'core-ai',
  'widgets-web',
  'clipchamp',
  'bing-news',
  'bing-weather',
  'office-hub',
  'solitaire',
  'feedback-hub',
  'maps-app',
  'teams-personal'
];

/**
 * Send a JSON error response with no-store caching.
 * @param {import('http').ServerResponse} res
 * @param {number} statusCode
 * @param {string} message
 * @param {Record<string, string>} [extraHeaders]
 */
function sendJsonError(res, statusCode, message, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify({ error: message }));
}

/**
 * Verify that the remote address is loopback.
 * @param {import('http').IncomingMessage} req
 * @returns {boolean}
 */
function isLoopbackAddress(req) {
  const remote = (req.socket && req.socket.remoteAddress) || '';
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}

/**
 * Validate Host header strictly against loopback host + boundPort to block DNS rebinding.
 * @param {import('http').IncomingMessage} req
 * @returns {boolean}
 */
function isAllowedHost(req) {
  const host = req.headers['host'];
  if (typeof host !== 'string') return false;
  const normalized = host.trim().toLowerCase();
  return normalized === `127.0.0.1:${boundPort}` || normalized === `localhost:${boundPort}`;
}

/**
 * Validate Origin and Sec-Fetch-Site headers if present.
 * @param {import('http').IncomingMessage} req
 * @returns {boolean}
 */
function isAllowedOriginAndFetchSite(req) {
  const origin = req.headers['origin'];
  if (origin !== undefined) {
    if (typeof origin !== 'string') return false;
    const normalizedOrigin = origin.trim().toLowerCase();
    if (normalizedOrigin !== `http://127.0.0.1:${boundPort}` && normalizedOrigin !== `http://localhost:${boundPort}`) {
      return false;
    }
  }
  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite !== undefined) {
    if (typeof secFetchSite !== 'string') return false;
    const normalizedSite = secFetchSite.trim().toLowerCase();
    if (normalizedSite !== 'same-origin' && normalizedSite !== 'none') {
      return false;
    }
  }
  return true;
}

/**
 * Constant-time check of X-WinPurge-Token against API_TOKEN.
 * @param {import('http').IncomingMessage} req
 * @returns {boolean}
 */
function hasValidApiToken(req) {
  const provided = req.headers['x-winpurge-token'];
  if (typeof provided !== 'string' || provided.length === 0) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(API_TOKEN, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Verify Content-Type is application/json.
 * @param {import('http').IncomingMessage} req
 * @returns {boolean}
 */
function hasJsonContentType(req) {
  const ct = req.headers['content-type'];
  if (typeof ct !== 'string') return false;
  const mediaType = ct.split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

/**
 * Enforce loopback, Host, Origin/Sec-Fetch-Site, X-WinPurge-Token, and optional JSON Content-Type.
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {{ requireJsonBody?: boolean }} [options]
 * @returns {boolean}
 */
function validateMutatingRequest(req, res, { requireJsonBody = false } = {}) {
  if (!isLoopbackAddress(req)) {
    sendJsonError(res, 403, 'Forbidden');
    return false;
  }
  if (!isAllowedHost(req)) {
    sendJsonError(res, 403, 'Invalid Host header');
    return false;
  }
  if (!isAllowedOriginAndFetchSite(req)) {
    sendJsonError(res, 403, 'Cross-origin request blocked');
    return false;
  }
  if (!hasValidApiToken(req)) {
    sendJsonError(res, 403, 'Invalid or missing session token');
    return false;
  }
  if (requireJsonBody && !hasJsonContentType(req)) {
    sendJsonError(res, 415, 'Content-Type must be application/json');
    return false;
  }
  return true;
}

/**
 * Validate jobId against expected format to prevent path traversal.
 * @param {string | null | undefined} jobId
 * @returns {boolean}
 */
function isValidJobId(jobId) {
  return typeof jobId === 'string' && JOB_ID_REGEX.test(jobId);
}

/**
 * Generate a job identifier guaranteed to match JOB_ID_REGEX.
 * @param {'job' | 'revert'} prefix
 * @returns {string}
 */
function generateJobId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex').slice(0, 5)}`;
}

/**
 * Evict expired finished jobs (> 1 hour) and enforce max 100 entries in the jobs Map.
 */
function pruneJobsMap() {
  const now = Date.now();
  for (const [id, state] of jobs.entries()) {
    if (state.finished && (now - (state.finishedAt || state.startedAt)) > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
  while (jobs.size > MAX_JOBS_ENTRIES) {
    let evicted = false;
    for (const [id, state] of jobs.entries()) {
      if (state.finished) {
        jobs.delete(id);
        evicted = true;
        break;
      }
    }
    if (!evicted) {
      const oldestKey = jobs.keys().next().value;
      if (oldestKey === undefined) break;
      jobs.delete(oldestKey);
    }
  }
}

/**
 * Sanitize an array of string task IDs.
 * @param {any} list
 * @returns {string[]}
 */
function sanitizeStringIdArray(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (typeof item === 'string' && item.length > 0 && item.length <= 128) {
      out.push(item);
    }
  }
  return out;
}

/**
 * Sanitize job params: allowlist startupBloatNames and clamp svcHostSplitKB.
 * @param {any} rawParams
 * @returns {Record<string, any>}
 */
function sanitizeJobParams(rawParams) {
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return {};
  }
  const clean = {};
  if (rawParams.svcHostSplitKB !== undefined && rawParams.svcHostSplitKB !== null && rawParams.svcHostSplitKB !== '') {
    const num = Number(rawParams.svcHostSplitKB);
    if (Number.isFinite(num)) {
      clean.svcHostSplitKB = Math.min(MAX_SVCHOST_SPLIT_KB, Math.max(MIN_SVCHOST_SPLIT_KB, Math.trunc(num)));
    }
  }
  if (typeof rawParams.powerPlanMode === 'string') {
    const mode = rawParams.powerPlanMode.trim();
    if (mode === 'ultimate' || mode === 'ac-balanced') {
      clean.powerPlanMode = mode;
    }
  }
  if (Array.isArray(rawParams.startupBloatNames)) {
    const seen = new Set();
    const filtered = [];
    for (const name of rawParams.startupBloatNames) {
      if (typeof name === 'string' && ALLOWED_STARTUP_BLOAT_NAMES.has(name) && !seen.has(name)) {
        seen.add(name);
        filtered.push(name);
      }
    }
    clean.startupBloatNames = filtered;
  }
  if (rawParams.hwLabels && typeof rawParams.hwLabels === 'object' && !Array.isArray(rawParams.hwLabels)) {
    const hwLabels = {};
    for (const key of ['cpuShort', 'gpuShort', 'ramLabel', 'diskName', 'nicName']) {
      if (typeof rawParams.hwLabels[key] === 'string') {
        hwLabels[key] = rawParams.hwLabels[key].slice(0, 200);
      }
    }
    clean.hwLabels = hwLabels;
  }
  return clean;
}

/**
 * Strip UTF-8 BOM and any preamble text before the first JSON object, then parse.
 * @param {string} text
 * @returns {any}
 */
function stripBomAndParseJson(text) {
  const clean = String(text || '').replace(/\uFEFF/g, '').trim();
  const jsonStart = clean.indexOf('{');
  const slice = jsonStart >= 0 ? clean.slice(jsonStart) : clean;
  return JSON.parse(slice);
}

/**
 * Read and parse an incoming HTTP JSON request body with a 1 MB size limit.
 * @param {import('http').IncomingMessage} req
 * @returns {Promise<any>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
      const err = new Error('Payload Too Large');
      err.statusCode = 413;
      req.pause();
      reject(err);
      return;
    }

    const chunks = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        aborted = true;
        const err = new Error('Payload Too Large');
        err.statusCode = 413;
        req.pause();
        reject(err);
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw || '{}'));
      } catch (err) {
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (aborted) return;
      reject(err);
    });
  });
}

function runSystemScan(force = false) {
  if (!force && cachedScan) {
    return Promise.resolve(cachedScan);
  }
  if (scanPromise) {
    return scanPromise;
  }
  scanPromise = new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCAN_SCRIPT],
      { maxBuffer: 15 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        scanPromise = null;
        if (err && !stdout) {
          return reject(new Error(stderr || err.message));
        }
        try {
          const parsed = stripBomAndParseJson(stdout);
          cachedScan = parsed;
          resolve(parsed);
        } catch (parseErr) {
          reject(new Error('Failed to parse system scan output: ' + parseErr.message));
        }
      }
    );
  });
  return scanPromise;
}

function runLiveTelemetry() {
  if (telemetryPromise) {
    return telemetryPromise;
  }
  telemetryPromise = new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', TELEMETRY_SCRIPT],
      { maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        telemetryPromise = null;
        if (err && !stdout) {
          return reject(new Error(stderr || err.message));
        }
        try {
          resolve(stripBomAndParseJson(stdout));
        } catch (parseErr) {
          reject(new Error('Failed to parse live telemetry output: ' + parseErr.message));
        }
      }
    );
  });
  return telemetryPromise;
}

function findNvidiaSmiPath() {
  const known = [
    'C:\\Windows\\System32\\nvidia-smi.exe',
    'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'
  ];
  for (const p of known) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, 'nvidia-smi.exe');
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) {}
  }
  return null;
}

function parseSmiNum(raw) {
  if (raw === null || raw === undefined) return null;
  const clean = String(raw).trim();
  if (!clean || /N\/A|not\s+supported|err/i.test(clean)) return null;
  const num = Number(clean);
  return Number.isFinite(num) ? num : null;
}

const sseClients = new Set();
let liveDaemonProc = null;
let nvidiaSmiProc = null;
let latestGpuFrame = null;
let latestTelemetryFrame = null;
let latestTelemetryAt = 0;
let daemonIdleTimer = null;
let daemonRestartTimer = null;
let isShuttingDown = false;

function broadcastTelemetryFrame(frame) {
  if (latestGpuFrame) {
    frame.gpu = latestGpuFrame;
  }
  latestTelemetryFrame = frame;
  latestTelemetryAt = Date.now();
  const payload = `data: ${JSON.stringify(frame)}\n\n`;
  for (const clientRes of sseClients) {
    try {
      if (!clientRes.writableEnded && !clientRes.destroyed) {
        clientRes.write(payload);
      } else {
        sseClients.delete(clientRes);
      }
    } catch (_) {
      sseClients.delete(clientRes);
    }
  }
}

function startNvidiaSmiStream(nvidiaSmiPath) {
  if (!nvidiaSmiPath || nvidiaSmiProc || isShuttingDown) return;
  const args = [
    '--query-gpu=name,temperature.gpu,utilization.gpu,utilization.memory,memory.used,memory.total,power.draw,power.limit,clocks.gr,clocks.mem,fan.speed,driver_version',
    '--format=csv,noheader,nounits',
    '-l',
    '1'
  ];
  try {
    const proc = spawn(nvidiaSmiPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    nvidiaSmiProc = proc;
    let buf = '';
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nlIdx).trim();
        buf = buf.slice(nlIdx + 1);
        if (!line) continue;
        const parts = line.split(/,\s*/);
        if (parts.length < 12) continue;

        const tempVal = parseSmiNum(parts[1]);
        const gpuLoadVal = parseSmiNum(parts[2]);
        const memCtrlVal = parseSmiNum(parts[3]);
        const vramUsed = parseSmiNum(parts[4]);
        const vramTotal = parseSmiNum(parts[5]);
        const powerDraw = parseSmiNum(parts[6]);
        const powerLimit = parseSmiNum(parts[7]);
        const clockGr = parseSmiNum(parts[8]);
        const clockMem = parseSmiNum(parts[9]);
        const fanPct = parseSmiNum(parts[10]);

        latestGpuFrame = {
          hasLiveSmi: true,
          name: parts[0].trim(),
          tempC: tempVal !== null ? Math.round(tempVal * 10) / 10 : null,
          loadPct: gpuLoadVal !== null ? Math.round(gpuLoadVal) : null,
          memCtrlPct: memCtrlVal !== null ? Math.round(memCtrlVal) : null,
          vramUsedMB: vramUsed !== null ? Math.round(vramUsed) : null,
          vramTotalMB: vramTotal !== null ? Math.round(vramTotal) : null,
          powerDrawW: powerDraw !== null ? Math.round(powerDraw * 10) / 10 : null,
          powerLimitW: powerLimit !== null ? Math.round(powerLimit * 10) / 10 : null,
          clockCoreMHz: clockGr !== null ? Math.round(clockGr) : null,
          clockMemMHz: clockMem !== null ? Math.round(clockMem) : null,
          fanPct: fanPct !== null ? Math.round(fanPct) : null,
          driverVersion: parts[11].trim()
        };
      }
    });
    proc.on('error', () => {
      if (nvidiaSmiProc === proc) {
        nvidiaSmiProc = null;
        latestGpuFrame = null;
      }
    });
    proc.on('close', () => {
      if (nvidiaSmiProc === proc) {
        nvidiaSmiProc = null;
        latestGpuFrame = null;
      }
    });
  } catch (_) {
    nvidiaSmiProc = null;
  }
}

function ensureLiveDaemon() {
  if (isShuttingDown) return;
  if (daemonIdleTimer) {
    clearTimeout(daemonIdleTimer);
    daemonIdleTimer = null;
  }
  if (daemonRestartTimer) {
    clearTimeout(daemonRestartTimer);
    daemonRestartTimer = null;
  }

  const nvidiaSmiPath = findNvidiaSmiPath();
  if (nvidiaSmiPath && !nvidiaSmiProc) {
    startNvidiaSmiStream(nvidiaSmiPath);
  }

  if (liveDaemonProc) return;

  const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIVE_DAEMON_SCRIPT];
  if (!nvidiaSmiPath) {
    psArgs.push('-IncludePdhGpu');
  }

  const proc = spawn('powershell.exe', psArgs, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  liveDaemonProc = proc;

  let psBuf = '';
  proc.stdout.on('data', (chunk) => {
    psBuf += chunk.toString('utf8');
    let nlIdx;
    while ((nlIdx = psBuf.indexOf('\n')) >= 0) {
      const line = psBuf.slice(0, nlIdx).replace(/\uFEFF/g, '').trim();
      psBuf = psBuf.slice(nlIdx + 1);
      if (!line) continue;
      const jsonStart = line.indexOf('{');
      if (jsonStart < 0) continue;
      try {
        const frame = JSON.parse(line.slice(jsonStart));
        broadcastTelemetryFrame(frame);
      } catch (_) {}
    }
  });
  proc.stderr.on('data', () => {});
  proc.on('error', () => {
    if (liveDaemonProc === proc) liveDaemonProc = null;
  });
  proc.on('close', () => {
    if (liveDaemonProc === proc) {
      liveDaemonProc = null;
    }
    if (!isShuttingDown && sseClients.size > 0 && !daemonRestartTimer) {
      daemonRestartTimer = setTimeout(() => {
        daemonRestartTimer = null;
        if (!isShuttingDown && sseClients.size > 0) {
          ensureLiveDaemon();
        }
      }, 1500);
      if (daemonRestartTimer.unref) daemonRestartTimer.unref();
    }
  });
}

function stopLiveDaemon() {
  latestGpuFrame = null;
  if (daemonIdleTimer) {
    clearTimeout(daemonIdleTimer);
    daemonIdleTimer = null;
  }
  if (daemonRestartTimer) {
    clearTimeout(daemonRestartTimer);
    daemonRestartTimer = null;
  }
  if (liveDaemonProc) {
    const proc = liveDaemonProc;
    liveDaemonProc = null;
    try { proc.stdout && proc.stdout.destroy(); } catch (_) {}
    try { proc.stderr && proc.stderr.destroy(); } catch (_) {}
    try { proc.kill('SIGTERM'); } catch (_) {
      try { proc.kill(); } catch (_) {}
    }
  }
  if (nvidiaSmiProc) {
    const proc = nvidiaSmiProc;
    nvidiaSmiProc = null;
    try { proc.stdout && proc.stdout.destroy(); } catch (_) {}
    try { proc.kill('SIGTERM'); } catch (_) {
      try { proc.kill(); } catch (_) {}
    }
  }
}

function scheduleDaemonStopIfIdle() {
  if (sseClients.size > 0) return;
  if (daemonIdleTimer) {
    clearTimeout(daemonIdleTimer);
  }
  daemonIdleTimer = setTimeout(() => {
    daemonIdleTimer = null;
    if (sseClients.size === 0) {
      stopLiveDaemon();
    }
  }, 20000);
  if (daemonIdleTimer.unref) daemonIdleTimer.unref();
}

process.on('exit', () => {
  isShuttingDown = true;
  stopLiveDaemon();
});
process.on('SIGINT', () => {
  isShuttingDown = true;
  stopLiveDaemon();
  process.exit(0);
});
process.on('SIGTERM', () => {
  isShuttingDown = true;
  stopLiveDaemon();
  process.exit(0);
});

function detectRequestHostFlags(req) {
  const ua = (req && req.headers && typeof req.headers['user-agent'] === 'string') ? req.headers['user-agent'] : '';
  const hostHint = (req && req.headers && typeof req.headers['x-winpurge-host'] === 'string')
    ? req.headers['x-winpurge-host'].trim().toLowerCase()
    : '';
  const hostedInWebView2 = hostHint === 'webview2' || /\bWebView2\b/i.test(ua) || process.env.WINPURGE_HOST_WEBVIEW2 === '1';
  const hostedInEdge = !hostedInWebView2 && (hostHint === 'edge' || /\bEdg\//.test(ua) || (!ua && lastLaunchedBrowser === 'edge'));
  return {
    hostedInEdge: Boolean(hostedInEdge),
    hostedInWebView2: Boolean(hostedInWebView2)
  };
}

function launchJobRunner({
  jobId,
  targetScript,
  jobFile = null,
  logFile,
  dryRun,
  showTerminal = true,
  elevate = true,
  detachFromEdgeHost = false,
  hostedInWebView2 = false
}) {
  const effectiveShowTerminal = !dryRun && (showTerminal || detachFromEdgeHost);
  const isServerAdmin = SERVER_IS_ADMIN || Boolean(cachedScan && cachedScan.system && cachedScan.system.isAdmin);
  const needsAdminPrompt = !dryRun && !isServerAdmin && elevate !== false;

  fs.writeFileSync(logFile, '', 'utf8');

  const jobState = {
    id: jobId,
    status: 'running',
    finished: false,
    jobFile,
    logFile,
    startedAt: Date.now(),
    finishedAt: null
  };
  jobs.set(jobId, jobState);
  pruneJobsMap();

  let closed = false;
  const onChildClose = () => {
    if (closed) return;
    closed = true;
    jobState.status = 'completed';
    jobState.finished = true;
    jobState.finishedAt = Date.now();
    cachedScan = null;
  };

  const childEnv = {
    ...process.env,
    WINPURGE_HOST_WEBVIEW2: hostedInWebView2 ? '1' : (process.env.WINPURGE_HOST_WEBVIEW2 || '0')
  };

  if (!needsAdminPrompt && !effectiveShowTerminal && !detachFromEdgeHost) {
    const directArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', targetScript];
    if (jobFile) {
      directArgs.push('-JobFile', jobFile);
    }
    directArgs.push('-LogFile', logFile);
    if (!jobFile && dryRun) {
      directArgs.push('-DryRun');
    }
    const child = spawn('powershell.exe', directArgs, {
      env: childEnv,
      windowsHide: true
    });
    child.on('error', onChildClose);
    child.on('close', onChildClose);
  } else {
    const launcherEnv = {
      ...childEnv,
      WINPURGE_LAUNCH_KIND: 'job',
      WINPURGE_TARGET_SCRIPT: targetScript,
      WINPURGE_JOB_FILE: jobFile || '',
      WINPURGE_LOG_FILE: logFile,
      WINPURGE_DRY_RUN: dryRun ? '1' : '0',
      WINPURGE_SHOW_TERMINAL: effectiveShowTerminal ? '1' : '0',
      WINPURGE_NEEDS_ADMIN: needsAdminPrompt ? '1' : '0',
      WINPURGE_DETACH: detachFromEdgeHost ? '1' : '0'
    };
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', JOB_LAUNCHER_SCRIPT],
      {
        env: launcherEnv,
        detached: Boolean(detachFromEdgeHost),
        stdio: 'ignore',
        windowsHide: true
      }
    );
    child.on('error', onChildClose);
    child.on('close', onChildClose);
    if (detachFromEdgeHost) {
      child.unref();
    }
  }

  return jobId;
}

function startExecutionJob(payload, reqHostFlags = { hostedInWebView2: false }) {
  const jobId = generateJobId('job');
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  const jobFile = path.join(JOBS_DIR, `${jobId}.json`);
  const logFile = path.join(JOBS_DIR, `${jobId}.log`);

  const dryRun = Boolean(payload.dryRun);
  const hostedInWebView2 = Boolean(reqHostFlags && reqHostFlags.hostedInWebView2);
  const jobConfig = {
    dryRun,
    createRestorePoint: Boolean(payload.createRestorePoint),
    hostedInWebView2,
    edge: sanitizeStringIdArray(payload.edge),
    space: sanitizeStringIdArray(payload.space),
    bloat: sanitizeStringIdArray(payload.bloat),
    performance: sanitizeStringIdArray(payload.performance),
    tweaks: sanitizeStringIdArray(payload.tweaks),
    params: sanitizeJobParams(payload.params)
  };

  const showTerminal = payload.showTerminal !== false;
  const detachFromEdgeHost = !dryRun && Boolean(payload.detachFromEdgeHost);

  fs.writeFileSync(jobFile, JSON.stringify(jobConfig, null, 2), 'utf8');

  return launchJobRunner({
    jobId,
    targetScript: EXEC_SCRIPT,
    jobFile,
    logFile,
    dryRun: jobConfig.dryRun,
    showTerminal,
    elevate: payload.elevate,
    detachFromEdgeHost,
    hostedInWebView2
  });
}

function startRevertJob(payload) {
  const jobId = generateJobId('revert');
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  const logFile = path.join(JOBS_DIR, `${jobId}.log`);

  const dryRun = Boolean(payload.dryRun);
  const showTerminal = payload.showTerminal !== false;

  return launchJobRunner({
    jobId,
    targetScript: REVERT_SCRIPT,
    logFile,
    dryRun,
    showTerminal,
    elevate: payload.elevate
  });
}

function readJobEvents(jobId) {
  if (!isValidJobId(jobId)) {
    return null;
  }
  const jobState = jobs.get(jobId);
  if (!jobState) {
    return null;
  }
  const events = [];
  if (fs.existsSync(jobState.logFile)) {
    const raw = fs.readFileSync(jobState.logFile, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        const cleanLine = line.replace(/^\uFEFF/, '');
        const idx = cleanLine.indexOf('{');
        if (idx >= 0) {
          events.push(JSON.parse(cleanLine.slice(idx)));
        }
      } catch (_) {}
    }
  }
  const hasDoneEvent = events.some((e) => e.type === 'done');
  return {
    id: jobState.id,
    status: hasDoneEvent || jobState.finished ? 'completed' : 'running',
    finished: Boolean(hasDoneEvent || jobState.finished),
    events
  };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const server = http.createServer(async (req, res) => {
  if (!isLoopbackAddress(req)) {
    sendJsonError(res, 403, 'Forbidden');
    return;
  }
  if (!isAllowedHost(req)) {
    sendJsonError(res, 403, 'Invalid Host header');
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${boundPort}`);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }
  const pathname = parsedUrl.pathname;

  if (pathname.startsWith('/api/') && !isAllowedOriginAndFetchSite(req)) {
    sendJsonError(res, 403, 'Cross-origin request blocked');
    return;
  }

  // API Routes
  if (pathname === '/api/session-token' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ token: API_TOKEN }));
    return;
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    const hostFlags = detectRequestHostFlags(req);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      ok: true,
      appName: 'WinPurge',
      port: boundPort,
      pid: process.pid,
      isAdmin: SERVER_IS_ADMIN,
      serverVersion: SERVER_VERSION,
      liveStreamActive: Boolean(liveDaemonProc),
      hostedInEdge: hostFlags.hostedInEdge,
      hostedInWebView2: hostFlags.hostedInWebView2,
      hostBrowser: lastLaunchedBrowser
    }));
    return;
  }

  if (pathname === '/api/shutdown' && req.method === 'POST') {
    if (!validateMutatingRequest(req, res)) return;
    isShuttingDown = true;
    for (const clientRes of sseClients) {
      try { clientRes.end(); } catch (_) {}
    }
    sseClients.clear();
    stopLiveDaemon();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'close'
    });
    res.end(JSON.stringify({ ok: true, shuttingDown: true }), () => {
      try { server.close(() => process.exit(0)); } catch (_) { process.exit(0); }
      if (typeof server.closeAllConnections === 'function') {
        try { server.closeAllConnections(); } catch (_) {}
      }
      const exitTimer = setTimeout(() => process.exit(0), 120);
      if (exitTimer.unref) exitTimer.unref();
    });
    return;
  }

  if (pathname === '/api/relaunch-admin' && req.method === 'POST') {
    if (!validateMutatingRequest(req, res)) return;
    const exePath = path.join(__dirname, 'WinPurge.exe');
    if (fs.existsSync(exePath)) {
      spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', JOB_LAUNCHER_SCRIPT],
        {
          env: {
            ...process.env,
            WINPURGE_LAUNCH_KIND: 'relaunch-exe',
            WINPURGE_RELAUNCH_EXE: exePath,
            WINPURGE_PORT: String(boundPort)
          },
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        }
      ).unref();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, launching: true }));
      return;
    }

    // Node mode: flush response, close listener so the port is freed cleanly, then spawn elevated node.exe
    const serverScriptPath = path.join(__dirname, 'server.js');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'close'
    });
    res.end(JSON.stringify({ ok: true, launching: true }), () => {
      isShuttingDown = true;
      for (const clientRes of sseClients) {
        try { clientRes.end(); } catch (_) {}
      }
      sseClients.clear();
      stopLiveDaemon();

      let spawned = false;
      const spawnElevatedAndExit = () => {
        if (spawned) return;
        spawned = true;
        try {
          spawn(
            'powershell.exe',
            ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', JOB_LAUNCHER_SCRIPT],
            {
              env: {
                ...process.env,
                WINPURGE_LAUNCH_KIND: 'relaunch-node',
                WINPURGE_NODE_EXE: process.execPath,
                WINPURGE_SERVER_JS: serverScriptPath,
                WINPURGE_PORT: String(boundPort)
              },
              detached: true,
              stdio: 'ignore',
              windowsHide: true
            }
          ).unref();
        } catch (_) {}
        setTimeout(() => process.exit(0), 50);
      };

      try {
        server.close(spawnElevatedAndExit);
      } catch (_) {
        spawnElevatedAndExit();
      }
      if (typeof server.closeAllConnections === 'function') {
        try { server.closeAllConnections(); } catch (_) {}
      }
      const fallbackTimer = setTimeout(spawnElevatedAndExit, 500);
      if (fallbackTimer.unref) fallbackTimer.unref();
    });
    return;
  }

  if (pathname === '/api/scan' && req.method === 'GET') {
    try {
      const force = parsedUrl.searchParams.get('refresh') === '1';
      const data = await runSystemScan(force);
      const hostFlags = detectRequestHostFlags(req);
      const responseData = {
        ...data,
        system: {
          ...(data && data.system && typeof data.system === 'object' ? data.system : {}),
          hostedInEdge: hostFlags.hostedInEdge,
          hostedInWebView2: hostFlags.hostedInWebView2,
          hostBrowser: lastLaunchedBrowser
        }
      };
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(responseData));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/telemetry/stream' && req.method === 'GET') {
    req.setTimeout(0);
    if (res.setTimeout) res.setTimeout(0);
    if (req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    sseClients.add(res);
    if (latestTelemetryFrame) {
      try {
        res.write(`data: ${JSON.stringify(latestTelemetryFrame)}\n\n`);
      } catch (_) {}
    } else {
      try {
        res.write(': connected\n\n');
      } catch (_) {}
    }

    ensureLiveDaemon();

    const keepalive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(keepalive);
        sseClients.delete(res);
        scheduleDaemonStopIfIdle();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch (_) {
        clearInterval(keepalive);
        sseClients.delete(res);
        scheduleDaemonStopIfIdle();
      }
    }, 15000);
    if (keepalive.unref) keepalive.unref();

    let closed = false;
    const onClose = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      sseClients.delete(res);
      scheduleDaemonStopIfIdle();
    };
    req.on('close', onClose);
    res.on('close', onClose);
    return;
  }

  if (pathname === '/api/telemetry' && req.method === 'GET') {
    try {
      const data = (latestTelemetryFrame && (Date.now() - latestTelemetryAt < 3000))
        ? latestTelemetryFrame
        : await runLiveTelemetry();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/execute' && req.method === 'POST') {
    if (!validateMutatingRequest(req, res, { requireJsonBody: true })) return;
    try {
      const payload = await readJsonBody(req);
      const jobId = startExecutionJob(payload, detectRequestHostFlags(req));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ jobId }));
    } catch (err) {
      const status = err && err.statusCode === 413 ? 413 : 400;
      sendJsonError(res, status, err.message, status === 413 ? { Connection: 'close' } : {});
    }
    return;
  }

  if (pathname === '/api/best-config' && req.method === 'POST') {
    if (!validateMutatingRequest(req, res, { requireJsonBody: true })) return;
    try {
      const payload = await readJsonBody(req);
      let scan = cachedScan;
      if (!scan) {
        try {
          scan = await runSystemScan(false);
        } catch (_) {
          scan = null;
        }
      }
      const profile = (scan && scan.profile && typeof scan.profile === 'object') ? scan.profile : null;
      const perfIds = (profile && Array.isArray(profile.recommendedPerfIds))
        ? profile.recommendedPerfIds
        : BEST_CONFIG_PERF_IDS;
      const tweakIds = (profile && Array.isArray(profile.recommendedTweakIds))
        ? profile.recommendedTweakIds
        : BEST_CONFIG_TWEAK_IDS;
      const bloatRecommended = Array.isArray(scan && scan.bloat)
        ? scan.bloat.filter((b) => b.installed && b.recommended).map((b) => b.id)
        : RECOMMENDED_BLOAT_IDS;
      const bestPayload = {
        dryRun: Boolean(payload.dryRun),
        createRestorePoint: payload.createRestorePoint === undefined ? true : Boolean(payload.createRestorePoint),
        elevate: payload.elevate,
        showTerminal: payload.showTerminal,
        detachFromEdgeHost: payload.detachFromEdgeHost,
        performance: perfIds,
        tweaks: tweakIds,
        params: (profile && profile.params) ? profile.params : payload.params,
        edge: Array.isArray(payload.edge)
          ? payload.edge
          : (payload.includeEdge
            ? [...RECOMMENDED_EDGE_IDS, ...(payload.includeWebView2 ? ['edge-webview2'] : [])]
            : []),
        space: Array.isArray(payload.space)
          ? payload.space
          : (payload.includeSpace ? ALL_SPACE_IDS : []),
        bloat: Array.isArray(payload.bloat)
          ? payload.bloat
          : (payload.includeBloat ? bloatRecommended : [])
      };
      const jobId = startExecutionJob(bestPayload, detectRequestHostFlags(req));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ jobId }));
    } catch (err) {
      const status = err && err.statusCode === 413 ? 413 : 400;
      sendJsonError(res, status, err.message, status === 413 ? { Connection: 'close' } : {});
    }
    return;
  }

  if (pathname === '/api/revert' && req.method === 'POST') {
    if (!validateMutatingRequest(req, res, { requireJsonBody: true })) return;
    try {
      const payload = await readJsonBody(req);
      const jobId = startRevertJob(payload);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ jobId }));
    } catch (err) {
      const status = err && err.statusCode === 413 ? 413 : 400;
      sendJsonError(res, status, err.message, status === 413 ? { Connection: 'close' } : {});
    }
    return;
  }

  if ((pathname === '/api/job' || pathname.startsWith('/api/job/')) && req.method === 'GET') {
    let jobId = null;
    if (pathname === '/api/job') {
      jobId = parsedUrl.searchParams.get('id');
    } else {
      try {
        jobId = decodeURIComponent(pathname.slice('/api/job/'.length));
      } catch (_) {
        sendJsonError(res, 400, 'Invalid job id');
        return;
      }
    }
    if (!isValidJobId(jobId)) {
      sendJsonError(res, 400, 'Invalid job id');
      return;
    }
    const info = readJobEvents(jobId);
    if (!info) {
      sendJsonError(res, 404, 'Job not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(info));
    return;
  }

  if (pathname === '/api/flush-ram' && req.method === 'POST') {
    if (!validateMutatingRequest(req, res)) return;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', FLUSH_RAM_SCRIPT],
      { windowsHide: true },
      (err, stdout, stderr) => {
        cachedScan = null;
        if (err && !stdout) {
          sendJsonError(res, 500, stderr || err.message);
          return;
        }
        try {
          const parsed = stripBomAndParseJson(stdout);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(parsed));
        } catch (parseErr) {
          sendJsonError(res, 500, parseErr.message);
        }
      }
    );
    return;
  }

  // Static Files
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }
  const relRequest = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^[/\\]+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relRequest);
  const relToPublic = path.relative(PUBLIC_DIR, filePath);

  if (relToPublic.startsWith('..') || path.isAbsolute(relToPublic)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }

  if (!relToPublic || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(filePath).pipe(res);
});

function launchAppWindow(url) {
  const profileDir = path.join(process.env['LOCALAPPDATA'] || '', 'WinPurge', 'StandaloneProfile');
  try { fs.mkdirSync(profileDir, { recursive: true }); } catch (_) {}

  const candidates = [
    { kind: 'brave', exe: path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe') },
    { kind: 'brave', exe: path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe') },
    { kind: 'brave', exe: path.join(process.env['LOCALAPPDATA'] || '', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe') },
    { kind: 'chrome', exe: path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe') },
    { kind: 'chrome', exe: path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe') },
    { kind: 'chrome', exe: path.join(process.env['LOCALAPPDATA'] || '', 'Google\\Chrome\\Application\\chrome.exe') },
    { kind: 'edge', exe: path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe') },
    { kind: 'edge', exe: path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe') }
  ];

  const appArgs = [
    `--app=${url}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1280,860',
    '--class=WinPurge',
    '--app-id=WinPurgeApp',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-features=BraveP3A,Translate,OptimizationHints'
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate.exe)) {
      lastLaunchedBrowser = candidate.kind;
      spawn(candidate.exe, appArgs, {
        detached: true,
        stdio: 'ignore'
      }).unref();
      return candidate.kind;
    }
  }
  lastLaunchedBrowser = 'system';
  spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return 'system';
}

function startServer(portToTry) {
  boundPort = portToTry;
  server.listen(boundPort, '127.0.0.1');
}

if (OPEN_ONLY) {
  launchAppWindow(`http://127.0.0.1:${boundPort}`);
  process.exitCode = 0;
} else {
  server.on('listening', () => {
    const addr = server.address();
    if (addr && typeof addr === 'object' && typeof addr.port === 'number') {
      boundPort = addr.port;
    }
    const url = `http://127.0.0.1:${boundPort}`;
    console.log(`WinPurge Control Center running at ${url}`);
    // Pre-warm system scan immediately on startup
    runSystemScan(false).catch(() => {});
    if (process.argv.includes('--open')) {
      launchAppWindow(url);
    }
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && (!isPortPinned || ALLOW_FALLBACK) && boundPort < MAX_AUTO_PORT) {
      const nextPort = boundPort + 1;
      console.warn(`Port ${boundPort} is in use; retrying on ${nextPort}...`);
      startServer(nextPort);
      return;
    }
    console.error(`Failed to start server on port ${boundPort}:`, err && err.message ? err.message : err);
    process.exit(1);
  });

  startServer(initialPort);
}
