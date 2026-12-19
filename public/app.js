(() => {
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
    netTx: []
  };

  const chartRegistry = new Map();
  let hoveredChart = null; // { chartId, clientX, clientY }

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
    'tab-space'
  ];
  let activeTabId = 'tab-home';
  let activeTransitionSeq = 0;
  let lastDockCount = 0;
  let dockExitSeq = 0;

  let activeBloatCategory = 'ALL';
  let activePerfCategory = 'ALL';
  let bloatSearchQuery = '';
  let showInstalledOnly = true;

  const hasNativeSwitch = 'switch' in HTMLInputElement.prototype;
  const supportsHasSelector =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('selector(:has(*))');
  const supportsSiblingIndex =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('animation-delay', 'calc(sibling-index() * 0.1s)');

  function respectReducedMotion() {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  function applyStaggerIndices(container) {
    if (!container || supportsSiblingIndex) return;
    const children = container.children;
    for (let i = 0; i < children.length; i++) {
      children[i].style.setProperty('--sibling-index', String(Math.min(i + 1, 10)));
    }
  }

  if (!hasNativeSwitch) {
    document.documentElement.classList.add('no-native-switch');
  }

  function syncSwitchControl(input) {
    if (!input || hasNativeSwitch) return;
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-checked', String(Boolean(input.checked)));
  }

  function syncAllStaticSwitches() {
    document.querySelectorAll('input[type="checkbox"][switch]').forEach(syncSwitchControl);
  }

  /* CSRF Session Token & Authenticated POST Helper */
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
        'X-WinPurge-Token': tok || ''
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

  /* Native Top-Layer Dialog Helpers & Exit Fallbacks */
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
      const animations = dialog.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((resolve) => setTimeout(resolve, 400))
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

  /* Theme Management */
  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolved;
    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.content = resolved;
    }
    try {
      localStorage.setItem('winpurge-theme', resolved);
    } catch (_) {}
    const labelEl = document.getElementById('themeToggleText');
    if (labelEl) {
      labelEl.textContent = resolved === 'dark' ? 'Light' : 'Dark';
    }
  }

  function initTheme() {
    let saved = 'dark';
    try {
      const v = localStorage.getItem('winpurge-theme');
      if (v === 'light' || v === 'dark') saved = v;
    } catch (_) {}
    applyTheme(saved);
  }

  /* Formatting & Hardware Helpers (Zero Hardcoded Model Names) */
  function formatBytes(bytes) {
    const b = Number(bytes) || 0;
    if (b <= 0) return '0 MB';
    const gb = b / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(2)} GB`;
    const mb = b / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    const kb = b / 1024;
    return `${kb.toFixed(0)} KB`;
  }

  function formatMB(mb) {
    const n = Number(mb);
    if (!Number.isFinite(n) || n <= 0) return '0 MB';
    if (n >= 1024) return `${(n / 1024).toFixed(1)} GB`;
    return `${Math.round(n)} MB`;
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
    if (!text) return 'System Drive';
    return text
      .replace(/\s*\([^)]*\)\s*$/i, '')
      .replace(/\s*\((?:NVMe|SATA|SSD|HDD|M\.2)\)/gi, '')
      .replace(/\bNVMe\s+M\.2(?:\s+\d{4})?\b/gi, '')
      .replace(/\bM\.2(?:\s+\d{4})?\b/gi, '')
      .replace(/\bPCIe\s+Gen\s*\d(?:\.\d)?\s*(?:x\d)?\b/gi, '')
      .replace(/\bSSD\s+(?=\d+(?:\.\d+)?\s*(?:GB|TB)\b)/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || 'System Drive';
  }

  function shortDiskName(raw) {
    return formatCompactDisk(raw);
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
    if (!text) return 'System Board';
    return text.replace(/\s*\(MS-[^)]+\)/i, '').trim() || 'System Board';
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

    const cpuShort = hw.cpu?.shortName ? hw.cpu.shortName : shortCpuName(cpuRaw);
    const gpuShort = hw.gpu?.shortName ? hw.gpu.shortName : shortGpuName(gpuRaw);
    const diskShort = formatCompactDisk(diskRaw);
    const boardShort = shortBoardName(boardRaw);

    return {
      sys,
      hw,
      h,
      cpuShort,
      gpuShort,
      diskRaw,
      diskShort,
      boardShort,
      ramTotalMB,
      ramTotalGB,
      ramSpeed,
      ddrType,
      ramLabel,
      netAdapter: hw.network?.adapterName || h.network?.adapterName || h.network?.name || 'Network',
      osName: hw.os?.name || sys.osName || 'Microsoft Windows',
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

  /* Selection Management */
  function syncWebView2Checkbox() {
    const chk = document.getElementById('chkHomeIncludeWebView2');
    if (!chk) return;
    const isSelected = selected.edge.has('edge-webview2');
    if (chk.checked !== isSelected) {
      chk.checked = isSelected;
    }
    syncSwitchControl(chk);
  }

  function applyRecommendedDefaults() {
    if (!scanData) return;

    selected.edge.clear();
    selected.space.clear();
    selected.bloat.clear();
    selected.performance.clear();
    selected.tweaks.clear();

    (scanData.edge?.components || []).forEach((c) => {
      if (c.installed && c.recommended) selected.edge.add(c.id);
    });
    (scanData.space || []).forEach((s) => {
      if ((Number(s.size) || 0) > 0 && s.recommended) selected.space.add(s.id);
    });
    (scanData.bloat || []).forEach((b) => {
      if (b.installed && b.recommended) selected.bloat.add(b.id);
    });
    (scanData.performance || []).forEach((p) => {
      if (!p.applied && p.recommended) selected.performance.add(p.id);
    });
    (scanData.tweaks || []).forEach((t) => {
      if (!t.applied && t.recommended) selected.tweaks.add(t.id);
    });

    syncWebView2Checkbox();
    renderAll();
  }

  function pruneCompletedSelections() {
    if (!scanData) return;
    const edgeMap = new Map((scanData.edge?.components || []).map((c) => [c.id, c]));
    for (const id of Array.from(selected.edge)) {
      if (!edgeMap.get(id)?.installed) selected.edge.delete(id);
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

    syncWebView2Checkbox();
  }

  /* Safety Popover & Contextual Queue Dock Lifecycle */
  function updateSafetySummaryBadge() {
    const badge = document.getElementById('safetySummaryBadge');
    const btn = document.getElementById('btnSafetyOptions');
    if (!badge) return;

    const restoreOn = Boolean(document.getElementById('chkRestorePoint')?.checked);
    const termOn = Boolean(document.getElementById('chkShowTerminal')?.checked);
    const dryRun = Boolean(document.getElementById('chkDryRun')?.checked);

    badge.classList.remove('is-dry-run', 'is-direct', 'is-safe');
    if (dryRun) {
      badge.textContent = 'DRY-RUN';
      badge.classList.add('is-dry-run');
      if (btn) btn.dataset.safetyState = 'dry-run';
    } else if (!restoreOn) {
      badge.textContent = termOn ? 'Direct · Term' : 'Direct';
      badge.classList.add('is-direct');
      if (btn) btn.dataset.safetyState = 'direct';
    } else {
      badge.textContent = termOn ? 'Safe · Term' : 'Safe';
      badge.classList.add('is-safe');
      if (btn) btn.dataset.safetyState = 'safe';
    }
  }

  function closeSafetyPopover(pop) {
    if (!pop) return;
    let isOpen = false;
    try {
      isOpen = pop.matches(':popover-open');
    } catch (_) {
      return;
    }
    if (!isOpen) return;

    if (supportsTopLayerExit()) {
      try {
        pop.hidePopover();
      } catch (_) {}
      return;
    }

    pop.setAttribute('data-closing', '');
    const animations = pop.getAnimations ? pop.getAnimations({ subtree: true }) : [];
    const finish = () => {
      if (!pop.hasAttribute('data-closing')) return;
      pop.removeAttribute('data-closing');
      try {
        pop.hidePopover();
      } catch (_) {}
    };
    if (animations.length > 0 && !respectReducedMotion()) {
      Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((resolve) => setTimeout(resolve, 300))
      ]).then(finish);
    } else {
      finish();
    }
  }

  function initSafetyPopover() {
    const pop = document.getElementById('safetySettingsPopover');
    if (!pop) return;

    pop.addEventListener('beforetoggle', (e) => {
      if (e.newState === 'open') {
        pop.removeAttribute('data-closing');
      }
    });

    const closeBtn = document.getElementById('btnCloseSafetyPopover');
    if (closeBtn) {
      closeBtn.addEventListener('click', (e) => {
        if (supportsTopLayerExit()) return;
        e.preventDefault();
        closeSafetyPopover(pop);
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('dialog[open]')) return;
      let isOpen = false;
      try {
        isOpen = pop.matches(':popover-open');
      } catch (_) {
        return;
      }
      if (!isOpen || supportsTopLayerExit()) return;
      e.preventDefault();
      closeSafetyPopover(pop);
    });
  }

  function waitForAnimationsWithTimeout(el, { subtree = false, timeoutMs = 500 } = {}) {
    const animations = typeof el?.getAnimations === 'function'
      ? el.getAnimations({ subtree })
      : [];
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

  function showDock(dockEl) {
    if (!dockEl) return;
    dockExitSeq++;
    dockEl.removeAttribute('data-closing');
    if (dockEl.hidden) {
      dockEl.hidden = false;
    }
  }

  async function hideDock(dockEl, onHidden = null) {
    if (!dockEl || dockEl.hidden || dockEl.hasAttribute('data-closing')) return;
    const exitSeq = ++dockExitSeq;
    if (dockEl.contains(document.activeElement)) {
      focusActivePanelHeading(activeTabId);
    }
    if (!canTransitionDisplay() && !respectReducedMotion()) {
      dockEl.setAttribute('data-closing', '');
      await waitForAnimationsWithTimeout(dockEl, { subtree: true, timeoutMs: 350 });
      if (exitSeq !== dockExitSeq || !dockEl.hasAttribute('data-closing')) return;
      dockEl.removeAttribute('data-closing');
    }
    dockEl.hidden = true;
    if (typeof onHidden === 'function') {
      if (canTransitionDisplay() && typeof dockEl.getAnimations === 'function') {
        await waitForAnimationsWithTimeout(dockEl, { subtree: false, timeoutMs: 500 });
        if (exitSeq !== dockExitSeq || !dockEl.hidden) return;
      }
      if (exitSeq !== dockExitSeq || !dockEl.hidden) return;
      onHidden();
    }
  }

  function clearSelectionQueue() {
    const dockEl = document.getElementById('batchQueueDock');
    if (dockEl && dockEl.contains(document.activeElement)) {
      focusActivePanelHeading(activeTabId);
    }
    selected.edge.clear();
    selected.space.clear();
    selected.bloat.clear();
    selected.performance.clear();
    selected.tweaks.clear();
    syncWebView2Checkbox();
    renderPerfTab();
    renderEdgeTab();
    renderSpaceTab();
    renderBloatTab();
    renderTweaksTab();
    updateTelemetryCounters();
  }

  /* Targeted WAAPI Micro-Feedback */
  function triggerScanPulse() {
    if (respectReducedMotion()) return;
    const panel = document.getElementById(activeTabId);
    if (!panel) return;
    const targets = panel.querySelectorAll('.hero-deck > *, .metric-cell, .domain-card, .health-chart-card, .setting-group');
    targets.forEach((el, idx) => {
      if (idx >= 8 || typeof el.animate !== 'function') return;
      el.animate(
        [
          { opacity: 0.88 },
          { opacity: 1 }
        ],
        {
          duration: 360,
          delay: idx * 24,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
        }
      );
    });
  }

  function triggerFlushPulse() {
    if (respectReducedMotion()) return;
    const ramCard = document.getElementById('ovRamCard');
    const ramBar = document.getElementById('ramBarUsed');
    const healthRam = document.getElementById('healthRamPct');
    [ramCard, ramBar, healthRam].forEach((el) => {
      if (!el || typeof el.animate !== 'function') return;
      el.animate(
        [
          { opacity: 0.55 },
          { opacity: 1 }
        ],
        {
          duration: 420,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
        }
      );
    });
  }

  function setConsoleNavActive(isRunning) {
    const dot = document.getElementById('consoleNavDot');
    if (dot) dot.classList.toggle('is-running', Boolean(isRunning));
  }

  /* Navigation & WAI-ARIA Tablist Support with Directional View Transitions */
  function applyTabDOM(tabId) {
    activeTabId = tabId;
    const navList = document.getElementById('mainNavTabs');
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const isActive = btn.dataset.tab === tabId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.setAttribute('tabindex', isActive ? '0' : '-1');
      if (isActive && navList && navList.scrollWidth > navList.clientWidth) {
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === tabId);
    });
    const mainPane = document.getElementById('mainPane');
    if (mainPane) mainPane.scrollTop = 0;
    if (tabId === 'tab-home') {
      applyStaggerIndices(document.querySelector('.domain-matrix'));
    }
    if (tabId === 'tab-health') {
      renderHealthTab();
    }
    if (tabId === 'tab-perf') renderTopRamPills();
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
      if (focusHeading && seq === activeTransitionSeq && activeTabId === tabId) {
        focusActivePanelHeading(tabId);
      }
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
      } catch (_) {
        // Fallback when options-object form with types is unsupported
      }
    }

    applyTabDOM(tabId);
    if (focusHeading && seq === activeTransitionSeq && activeTabId === tabId) {
      focusActivePanelHeading(tabId);
    }
  }

  function initTablistKeyboardNav(tablistEl, tabSelector, getTargetId, activateFn) {
    if (!tablistEl) return;
    tablistEl.addEventListener('keydown', (e) => {
      const tabs = Array.from(tablistEl.querySelectorAll(tabSelector));
      if (!tabs.length) return;
      const currentIdx = tabs.indexOf(e.target.closest(tabSelector));
      if (currentIdx === -1) return;

      const isVertical = tablistEl.getAttribute('aria-orientation') === 'vertical';
      const nextKey = isVertical ? 'ArrowDown' : 'ArrowRight';
      const prevKey = isVertical ? 'ArrowUp' : 'ArrowLeft';

      let nextIdx = -1;
      if (e.key === nextKey) {
        nextIdx = (currentIdx + 1) % tabs.length;
      } else if (e.key === prevKey) {
        nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = tabs.length - 1;
      } else {
        return;
      }

      e.preventDefault();
      const targetTab = tabs[nextIdx];
      const targetId = getTargetId(targetTab);
      if (targetId) activateFn(targetId, { focusHeading: false });
      targetTab.focus();
    });
  }

  /* Profile Rendering */
  function buildFallbackBadges(ctx) {
    const badges = [];
    const { hw, h } = ctx;
    if (hw.formFactor) badges.push(hw.formFactor);
    if (hw.cpu?.isX3D) badges.push('3D V-Cache');
    if (hw.cpu?.isHybrid) badges.push('Hybrid P+E');
    if (hw.gpu?.isDiscrete) badges.push('Discrete GPU');
    else if (hw.gpu && hw.gpu.isDiscrete === false) badges.push('Integrated GPU');
    if (hw.storage?.osBusType) badges.push(hw.storage.osBusType);
    else if (hw.storage?.osMediaType) badges.push(hw.storage.osMediaType);
    if (h.os?.powerPlan) badges.push(h.os.powerPlan);
    return badges.slice(0, 5);
  }

  function renderProfileSection() {
    if (!scanData) return;
    const ctx = getHardwareContext();
    const profile = scanData.profile || null;

    const profileTitle = profile?.name || `${ctx.cpuShort} · ${ctx.gpuShort}`;
    const profileTagline = profile?.tagline ||
      `Tailored to ${ctx.cpuShort}, ${ctx.gpuShort}, ${ctx.ramLabel}, and ${ctx.diskShort}.`;
    const badges = Array.isArray(profile?.badges) && profile.badges.length
      ? profile.badges
      : buildFallbackBadges(ctx);
    const decisions = Array.isArray(profile?.decisions) ? profile.decisions : [];

    const sideBadge = document.getElementById('sideProfileBadge');
    if (sideBadge) {
      sideBadge.textContent = profile?.name || 'Adaptive Profile';
      sideBadge.title = `${profile?.name || 'Adaptive Profile'} — ${profileTagline}`;
    }

    const nameEl = document.getElementById('profileName');
    const tagEl = document.getElementById('profileTagline');
    const badgesEl = document.getElementById('profileBadges');
    const previewEl = document.getElementById('profileDecisionsPreview');

    if (nameEl) nameEl.textContent = profileTitle;
    if (tagEl) tagEl.textContent = profileTagline;
    if (badgesEl) {
      badgesEl.innerHTML = badges
        .map((b) => `<span class="tag-badge">${escapeHtml(b)}</span>`)
        .join('');
    }
    if (previewEl) {
      if (decisions.length > 0) {
        previewEl.innerHTML = decisions
          .slice(0, 5)
          .map((d) => `
            <span class="profile-chip" title="${escapeHtml(d.reason || '')}">
              <strong>${escapeHtml(d.area)}:</strong> ${escapeHtml(d.choice)}
            </span>
          `)
          .join('');
      } else {
        previewEl.innerHTML = '';
      }
    }

    const summaryMeta = document.getElementById('healthProfileSummaryMeta');
    const decisionsBody = document.getElementById('healthProfileDecisions');
    const trayBloat = Array.isArray(ctx.hw.detectedTrayBloat) ? ctx.hw.detectedTrayBloat : [];

    if (summaryMeta) {
      summaryMeta.textContent = decisions.length
        ? `${decisions.length} hardware rule${decisions.length === 1 ? '' : 's'}`
        : profileTitle;
    }

    if (decisionsBody) {
      if (decisions.length === 0 && trayBloat.length === 0) {
        decisionsBody.innerHTML = '<p class="section-hint">Standard hardware scan defaults applied.</p>';
      } else {
        const rows = decisions.map((d) => `
          <div class="profile-decision-row">
            <span class="profile-decision-area">${escapeHtml(d.area)}</span>
            <span class="tag-badge tag-ok profile-decision-choice">${escapeHtml(d.choice)}</span>
            <span class="profile-decision-reason">${escapeHtml(d.reason || '')}</span>
          </div>
        `);
        if (trayBloat.length > 0) {
          rows.push(`
            <div class="profile-decision-row">
              <span class="profile-decision-area">Tray / OEM Bloat</span>
              <span class="tag-badge tag-warn profile-decision-choice">${trayBloat.length} detected</span>
              <span class="profile-decision-reason">${escapeHtml(trayBloat.join(', '))}</span>
            </div>
          `);
        }
        decisionsBody.innerHTML = rows.join('');
      }
    }

    const perfNote = document.getElementById('perfProfileNote');
    if (perfNote) {
      const recCount = (scanData.performance || []).filter((p) => p.recommended).length;
      perfNote.hidden = false;
      perfNote.innerHTML = `
        <span>Profile: <strong>${escapeHtml(profileTitle)}</strong> — ${escapeHtml(profileTagline)}</span>
        <span class="tag-badge">${recCount} recommended</span>
      `;
    }
  }

  /* Admin Elevation Banner & Topbar Privilege Pill */
  function syncAdminBadgeState(isAdmin) {
    const adminBadge = document.getElementById('adminBadge');
    const adminBadgeText = document.getElementById('adminBadgeText');
    if (!adminBadge || !adminBadgeText || isAdmin === null || isAdmin === undefined) return;
    if (isAdmin) {
      adminBadge.className = 'privilege-pill is-admin';
      adminBadgeText.textContent = 'Admin';
      adminBadge.setAttribute('aria-disabled', 'true');
      adminBadge.title = 'Running with Administrator privileges';
    } else {
      adminBadge.className = 'privilege-pill is-uac';
      adminBadgeText.textContent = 'UAC Ready';
      adminBadge.setAttribute('aria-disabled', 'false');
      adminBadge.title = 'Click to elevate WinPurge as Administrator';
    }
  }

  function updateAdminBanner(isAdmin) {
    const banner = document.getElementById('adminElevationBanner');
    if (isAdmin === null || isAdmin === undefined) return;
    if (banner) banner.hidden = Boolean(isAdmin);
    syncAdminBadgeState(isAdmin);
  }

  function updateTweaksRailBadge() {
    const badge = document.getElementById('navBadgeTweaks');
    if (!badge || !scanData) return;
    const tweaks = scanData.tweaks || [];
    if (tweaks.length === 0) {
      badge.textContent = '0/0';
      return;
    }
    const appliedCount = tweaks.filter((t) => t.applied).length;
    badge.textContent = `${appliedCount}/${tweaks.length}`;
  }

  /* Live Sensor & Overview Updates */
  function updateLiveStripOnly(frame) {
    if (!frame) return;
    const cpuLoad = Math.min(100, Math.max(0, Math.round(Number(frame.cpu?.loadPct) || 0)));
    const gpuMetrics = resolveGpuMetrics(frame.gpu, scanData?.hardware?.gpu);
    const ramPct = Math.min(100, Math.max(0, Math.round(Number(frame.memory?.usedPct) || 0)));

    const elCpu = document.getElementById('sideLiveCpu');
    const elGpu = document.getElementById('sideLiveGpu');
    const elRam = document.getElementById('sideLiveRam');
    const elHealth = document.getElementById('topLiveHealth');
    if (elCpu) elCpu.textContent = `${cpuLoad}%`;
    if (elGpu) {
      if (gpuMetrics.tempC !== null) elGpu.textContent = `${Math.round(gpuMetrics.tempC)}°C`;
      else if (gpuMetrics.loadPct !== null) elGpu.textContent = `${Math.round(gpuMetrics.loadPct)}%`;
      else elGpu.textContent = 'WDDM';
    }
    if (elRam) elRam.textContent = `${ramPct}%`;
    const liveHealth = typeof frame.overallScore === 'number'
      ? frame.overallScore
      : (typeof scanData?.health?.overallScore === 'number' ? scanData.health.overallScore : null);
    if (elHealth && liveHealth !== null) elHealth.textContent = `${Math.round(liveHealth)}%`;
  }

  function updateTelemetryCounters() {
    if (!scanData) return;

    const ctx = getHardwareContext();
    const { sys, hw, h } = ctx;

    const hwCpuEl = document.getElementById('hwCpuShort');
    if (hwCpuEl) {
      hwCpuEl.textContent = ctx.cpuShort;
      hwCpuEl.title = ctx.cpuShort;
    }
    const hwGpuEl = document.getElementById('hwGpuShort');
    if (hwGpuEl) {
      hwGpuEl.textContent = ctx.gpuShort;
      hwGpuEl.title = ctx.gpuShort;
    }
    const hwRamEl = document.getElementById('hwRamShort');
    if (hwRamEl) {
      const compactRam = ctx.ramLabel.length > 18
        ? ctx.ramLabel.replace(/\s*\([^)]*\)/g, '').trim()
        : ctx.ramLabel;
      hwRamEl.textContent = compactRam;
      hwRamEl.title = ctx.ramLabel;
    }
    const hwDiskEl = document.getElementById('hwDiskShort');
    if (hwDiskEl) {
      const compactDisk = formatCompactDisk(ctx.diskRaw);
      hwDiskEl.textContent = compactDisk;
      hwDiskEl.title = ctx.diskRaw || compactDisk;
    }
    const hwBoardEl = document.getElementById('hwBoardShort');
    if (hwBoardEl) {
      hwBoardEl.textContent = ctx.boardShort;
      hwBoardEl.title = ctx.boardShort;
    }

    document.getElementById('sysOsLabel').textContent =
      `${ctx.osName} (Build ${ctx.osBuild}) • ${ctx.boardShort}`;

    if (typeof sys.isAdmin === 'boolean') {
      serverIsAdmin = sys.isAdmin;
      updateAdminBanner(sys.isAdmin);
    } else {
      syncAdminBadgeState(sys.isAdmin);
    }

    // Live CPU & GPU & RAM metrics for sidebar strip and 4-column Overview strip
    const cpuLoad = Math.min(100, Math.max(0, Math.round(Number(h.cpu?.loadPct) || 0)));
    const cpuCores = hw.cpu?.cores || h.cpu?.cores;
    const cpuThreads = hw.cpu?.threads || h.cpu?.threadCount || h.cpu?.threads;
    const cpuClock = h.cpu?.clockMHz || hw.cpu?.maxClockMHz || h.cpu?.maxClockMHz;
    const gpuMetrics = resolveGpuMetrics(h.gpu, hw.gpu);

    const ramTotalMB = Number(h.memory?.totalMB || sys.ramTotalMB) || 0;
    const ramUsedMB = Number(h.memory?.usedMB ?? sys.ramUsedMB) || 0;
    const ramPct = ramTotalMB > 0
      ? Math.min(100, Math.max(0, Math.round((ramUsedMB / ramTotalMB) * 100)))
      : 0;

    // Sidebar 3-cell live strip
    const sideCpu = document.getElementById('sideLiveCpu');
    const sideGpu = document.getElementById('sideLiveGpu');
    const sideRam = document.getElementById('sideLiveRam');
    if (sideCpu) sideCpu.textContent = `${cpuLoad}%`;
    if (sideGpu) {
      if (gpuMetrics.tempC !== null) sideGpu.textContent = `${Math.round(gpuMetrics.tempC)}°C`;
      else if (gpuMetrics.loadPct !== null) sideGpu.textContent = `${Math.round(gpuMetrics.loadPct)}%`;
      else sideGpu.textContent = 'WDDM';
    }
    if (sideRam) sideRam.textContent = `${ramPct}%`;

    // Overview Cell 1: CPU & Load
    document.getElementById('ovCpuVal').textContent = `${cpuLoad}%`;
    document.getElementById('ovCpuBar').style.setProperty('--cpu-pct', `${Math.max(2, cpuLoad)}%`);
    const cpuParts = [ctx.cpuShort];
    if (cpuCores && cpuThreads) cpuParts.push(`${cpuCores}C/${cpuThreads}T`);
    if (cpuClock) cpuParts.push(`${cpuClock} MHz`);
    document.getElementById('ovCpuSub').textContent = cpuParts.join(' · ');

    // Overview Cell 2: GPU & Temp
    const ovGpuVal = document.getElementById('ovGpuVal');
    const ovGpuBar = document.getElementById('ovGpuBar');
    const ovGpuSub = document.getElementById('ovGpuSub');
    if (gpuMetrics.tempC !== null) {
      ovGpuVal.textContent = `${gpuMetrics.tempC.toFixed(0)}°C`;
      const barPct = gpuMetrics.loadPct !== null ? gpuMetrics.loadPct : Math.min(100, gpuMetrics.tempC);
      ovGpuBar.style.setProperty('--gpu-pct', `${Math.max(3, barPct)}%`);
    } else if (gpuMetrics.loadPct !== null) {
      ovGpuVal.textContent = `${Math.round(gpuMetrics.loadPct)}%`;
      ovGpuBar.style.setProperty('--gpu-pct', `${Math.max(3, gpuMetrics.loadPct)}%`);
    } else {
      ovGpuVal.textContent = 'Active';
      ovGpuBar.style.setProperty('--gpu-pct', '0%');
    }
    const vramSummary = gpuMetrics.vramTotalMB
      ? (gpuMetrics.vramUsedMB !== null
        ? `${formatMB(gpuMetrics.vramUsedMB)}/${formatMB(gpuMetrics.vramTotalMB)}`
        : `${formatMB(gpuMetrics.vramTotalMB)} VRAM`)
      : '';
    const gpuSubParts = [];
    if (gpuMetrics.loadPct !== null) gpuSubParts.push(`${Math.round(gpuMetrics.loadPct)}% load`);
    gpuSubParts.push(ctx.gpuShort);
    if (vramSummary) gpuSubParts.push(vramSummary);
    ovGpuSub.textContent = gpuSubParts.join(' · ');

    // Selection sizes
    let edgeSelectedBytes = 0;
    let edgeTotalBytes = 0;
    let edgeInstalledCount = 0;
    (scanData.edge?.components || []).forEach((c) => {
      const sz = Number(c.size) || 0;
      edgeTotalBytes += sz;
      if (c.installed) edgeInstalledCount++;
      if (selected.edge.has(c.id)) edgeSelectedBytes += sz;
    });

    let spaceSelectedBytes = 0;
    let spaceTotalBytes = 0;
    (scanData.space || []).forEach((s) => {
      const sz = Number(s.size) || 0;
      spaceTotalBytes += sz;
      if (selected.space.has(s.id)) spaceSelectedBytes += sz;
    });

    let bloatSelectedBytes = 0;
    let bloatInstalledCount = 0;
    let bloatRecCount = 0;
    let bloatRecBytes = 0;
    (scanData.bloat || []).forEach((b) => {
      const sz = Number(b.size) || 0;
      if (b.installed) {
        bloatInstalledCount++;
        if (b.recommended) {
          bloatRecCount++;
          bloatRecBytes += sz;
        }
      }
      if (selected.bloat.has(b.id)) bloatSelectedBytes += sz;
    });

    const totalReclaimBytes = edgeSelectedBytes + spaceSelectedBytes + bloatSelectedBytes;
    const totalSelectedItems =
      selected.edge.size +
      selected.space.size +
      selected.bloat.size +
      selected.performance.size +
      selected.tweaks.size;

    const diskTotal = Number(h.storage?.totalBytes || sys.diskTotal) || 1;
    const diskFree = Number(h.storage?.freeBytes ?? sys.diskFree) || 0;
    const diskUsed = Math.max(0, diskTotal - diskFree);
    const diskUsedPct = Math.min(100, Math.max(0, (diskUsed / diskTotal) * 100));
    const reclaimPct = Math.min(100, (totalReclaimBytes / diskTotal) * 100);
    const usedAfterPct = Math.max(0, ((diskUsed - totalReclaimBytes) / diskTotal) * 100);

    const ovDiskVal = document.getElementById('ovDiskVal');
    const ovDiskBar = document.getElementById('ovDiskBar');
    const ovDiskSub = document.getElementById('ovDiskSub');
    if (ovDiskVal) ovDiskVal.textContent = formatBytes(diskFree);
    if (ovDiskBar) ovDiskBar.style.setProperty('--used-pct', `${diskUsedPct.toFixed(1)}%`);
    if (ovDiskSub) ovDiskSub.textContent = `Free · ${Math.round(diskUsedPct)}% used · ${ctx.diskShort}`;

    document.getElementById('totalReclaimValue').textContent = formatBytes(totalReclaimBytes);
    document.getElementById('diskBarUsed').style.setProperty('--used-pct', `${usedAfterPct.toFixed(1)}%`);
    document.getElementById('diskBarReclaim').style.setProperty('--reclaim-pct', `${reclaimPct.toFixed(1)}%`);
    document.getElementById('diskSummarySub').textContent =
      `${formatBytes(diskFree)} free of ${formatBytes(diskTotal)} (${formatBytes(diskFree + totalReclaimBytes)} after)`;

    // Overview Cell 3: Memory
    document.getElementById('ramRatioText').textContent = ramTotalMB > 0
      ? `${(ramUsedMB / 1024).toFixed(1)} / ${(ramTotalMB / 1024).toFixed(1)} GB`
      : '-- / -- GB';
    document.getElementById('ramBarUsed').style.setProperty('--ram-pct', `${Math.max(4, ramPct).toFixed(1)}%`);
    const procCount = h.cpu?.processCount || sys.processCount || '--';
    document.getElementById('ramSummarySub').textContent = `${procCount} procs · ${ramPct}%`;

    const unappliedRecPerf = (scanData.performance || []).filter((p) => p.recommended && !p.applied).length;
    const healthScore = typeof sys.healthScore === 'number' ? sys.healthScore : 50;
    const overallHealthScore =
      scanData.health && typeof scanData.health.overallScore === 'number'
        ? scanData.health.overallScore
        : healthScore;

    document.getElementById('healthScoreText').textContent = `${overallHealthScore}%`;
    document.getElementById('healthBarScore').style.setProperty('--health-pct', `${Math.min(100, Math.max(0, overallHealthScore))}%`);
    document.getElementById('healthDetailText').textContent =
      `Opt ${healthScore}% · ${unappliedRecPerf} boost${unappliedRecPerf === 1 ? '' : 's'} ready`;
    document.getElementById('navBadgeHealth').textContent = `${overallHealthScore}%`;
    const topLiveHealth = document.getElementById('topLiveHealth');
    if (topLiveHealth) topLiveHealth.textContent = `${overallHealthScore}%`;
    patchOverallGauge(document.getElementById('homeHeroGauge'), overallHealthScore, { size: 'compact' });

    document.getElementById('overviewSelectionHint').textContent =
      `${totalSelectedItems} items queued (${formatBytes(totalReclaimBytes)})`;

    document.getElementById('homePerfSub').textContent =
      unappliedRecPerf > 0
        ? `Applies ${unappliedRecPerf} profile-matched optimizations for ${ctx.cpuShort}, ${ctx.gpuShort}, ${ctx.ramLabel}, ${formatCompactDisk(ctx.diskRaw)}, and ${shortNicName(ctx.netAdapter)}.`
        : 'All recommended hardware & efficiency settings for this profile are active.';

    const includeWebView2 = Boolean(document.getElementById('chkHomeIncludeWebView2')?.checked);
    let targetEdgeBytes = 0;
    (scanData.edge?.components || []).forEach((c) => {
      if (!c.installed) return;
      if (c.id === 'edge-webview2' ? includeWebView2 : c.recommended) {
        targetEdgeBytes += Number(c.size) || 0;
      }
    });

    document.getElementById('homeEdgeSub').textContent =
      edgeInstalledCount > 0
        ? `${formatBytes(edgeTotalBytes)} found across Edge, EdgeCore, and background services.`
        : 'Microsoft Edge binaries are removed and Windows Update is locked.';

    const btnRemoveEdge = document.getElementById('btnOneClickRemoveEdge');
    document.getElementById('btnOneClickRemoveEdgeText').textContent =
      targetEdgeBytes > 0 ? `Remove Edge (${formatBytes(targetEdgeBytes)})` : 'Remove Edge';
    if (btnRemoveEdge) btnRemoveEdge.disabled = edgeInstalledCount === 0;

    document.getElementById('homeSpaceSub').textContent =
      spaceTotalBytes > 0
        ? `${formatBytes(spaceTotalBytes)} found across shader caches, Windows Update downloads, and temp folders.`
        : 'All tracked cache folders are clean.';

    const btnCleanSpace = document.getElementById('btnOneClickCleanSpace');
    document.getElementById('btnOneClickCleanSpaceText').textContent =
      spaceTotalBytes > 0 ? `Clean Junk (${formatBytes(spaceTotalBytes)})` : 'Clean Junk';
    if (btnCleanSpace) btnCleanSpace.disabled = spaceTotalBytes <= 0;

    document.getElementById('homeBloatSub').textContent =
      bloatRecCount > 0
        ? `${bloatRecCount} removable slop packages (${formatBytes(bloatRecBytes)}) found on this PC.`
        : 'No recommended bloatware packages remain installed.';

    const btnRemoveBloat = document.getElementById('btnOneClickRemoveBloat');
    document.getElementById('btnOneClickRemoveBloatText').textContent =
      bloatRecCount > 0 ? `Remove Slop (${bloatRecCount})` : 'Remove Slop';
    if (btnRemoveBloat) btnRemoveBloat.disabled = bloatRecCount === 0;

    // Sidebar rail badges
    const navBadgePerf = document.getElementById('navBadgePerf');
    if (navBadgePerf) navBadgePerf.textContent = unappliedRecPerf > 0 ? `${unappliedRecPerf}` : 'OK';
    const navBadgeEdge = document.getElementById('navBadgeEdge');
    if (navBadgeEdge) navBadgeEdge.textContent = formatBytes(edgeTotalBytes);
    const navBadgeSpace = document.getElementById('navBadgeSpace');
    if (navBadgeSpace) navBadgeSpace.textContent = formatBytes(spaceTotalBytes);
    const navBadgeBloat = document.getElementById('navBadgeBloat');
    if (navBadgeBloat) navBadgeBloat.textContent = `${bloatInstalledCount}`;
    updateTweaksRailBadge();

    // Contextual Staging Queue Dock
    const activeModules = [
      selected.edge.size,
      selected.space.size,
      selected.bloat.size,
      selected.performance.size,
      selected.tweaks.size
    ].filter((n) => n > 0).length;

    const isDryRun = Boolean(document.getElementById('chkDryRun')?.checked);
    const dockEl = document.getElementById('batchQueueDock');
    const summaryCountEl = document.getElementById('dockSummaryCount');
    const summarySizeEl = document.getElementById('dockSummarySize');
    const resetDockSummary = () => {
      if (summaryCountEl) summaryCountEl.textContent = '0 selected';
      if (summarySizeEl) summarySizeEl.textContent = '0.00 GB to free';
    };

    const btnExec = document.getElementById('btnExecuteAll');
    const btnExecText = document.getElementById('btnExecuteText');
    if (btnExec) btnExec.disabled = totalSelectedItems === 0;
    if (btnExecText) btnExecText.textContent = isDryRun ? 'Simulate Selected' : 'Run Selected';

    if (totalSelectedItems > 0) {
      if (summaryCountEl) {
        summaryCountEl.textContent = `${totalSelectedItems} staged across ${activeModules} module${activeModules === 1 ? '' : 's'}`;
      }
      if (summarySizeEl) {
        summarySizeEl.textContent = `${formatBytes(totalReclaimBytes)} to reclaim`;
      }
      if (dockEl) {
        const wasHidden = dockEl.hidden;
        showDock(dockEl);
        if (!wasHidden && lastDockCount !== totalSelectedItems && !respectReducedMotion() && typeof summaryCountEl?.animate === 'function') {
          summaryCountEl.animate(
            [
              { transform: 'scale(1.06)', opacity: 0.78 },
              { transform: 'scale(1)', opacity: 1 }
            ],
            { duration: 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
          );
        }
      }
    } else if (dockEl) {
      if (dockEl.hidden) {
        resetDockSummary();
      } else {
        hideDock(dockEl, resetDockSummary);
      }
    } else {
      resetDockSummary();
    }
    lastDockCount = totalSelectedItems;
  }

  /* Toggle Row Binding (Zero Double-Toggle) */
  function bindRowToggle(row, targetSet, itemId) {
    const chk = row.querySelector('input[type="checkbox"]');
    if (!chk) return;
    syncSwitchControl(chk);

    const applyState = (checked) => {
      if (checked) targetSet.add(itemId);
      else targetSet.delete(itemId);
      if (!supportsHasSelector) {
        row.classList.toggle('is-selected', checked);
      }
      if (!hasNativeSwitch) {
        chk.setAttribute('aria-checked', String(checked));
      }
      if (targetSet === selected.edge && itemId === 'edge-webview2') {
        syncWebView2Checkbox();
      }
      updateTelemetryCounters();
    };

    if (!supportsHasSelector && chk.checked) {
      row.classList.add('is-selected');
    }

    chk.addEventListener('change', () => {
      applyState(chk.checked);
    });

    row.addEventListener('click', (e) => {
      if (e.target.closest('input, label, button, summary, a, .setting-why-note')) return;
      chk.checked = !chk.checked;
      applyState(chk.checked);
    });
  }

  /* Tab Renders */
  function renderTopRamPills() {
    if (!scanData) return;
    const pillsContainer = document.getElementById('topRamPillsContainer');
    if (!pillsContainer) return;
    const procs = scanData.health?.topProcesses || scanData.system?.topRamProcs || [];
    pillsContainer.innerHTML = '';
    procs.slice(0, 6).forEach((proc) => {
      const pill = document.createElement('span');
      pill.className = 'ram-proc-pill';
      pill.innerHTML = `${escapeHtml(proc.name)} <strong>${escapeHtml(proc.mb)} MB</strong>`;
      pillsContainer.appendChild(pill);
    });
  }

  function buildWhySettingRow({ item, prefix, isChecked, statusBadge, noteBadge = '', reasonsMap, targetSet }) {
    const safeItemId = String(item.id || 'item').replace(/[^a-zA-Z0-9_-]/g, '-');
    const whyId = `${prefix}-why-${safeItemId}`;
    const desc = String(item.description || '').trim();
    const reason = String(item.reason || reasonsMap[item.id] || '').trim();
    const isRecommended = prefix === 'perf' ? Boolean(item.recommended) : item.recommended !== false;

    let primaryMarkup = '';
    let whyBtnMarkup = '';
    let whyNoteMarkup = '';

    if (isRecommended) {
      const primaryText = desc || reason;
      primaryMarkup = `<p class="setting-desc">${escapeHtml(primaryText)}</p>`;
      if (reason && reason !== primaryText) {
        whyBtnMarkup = `<button type="button" class="setting-why-btn" aria-expanded="false" aria-controls="${whyId}">Why</button>`;
        whyNoteMarkup = `<p class="setting-why-note" id="${whyId}" hidden>${escapeHtml(reason)}</p>`;
      }
    } else {
      const primaryText = reason || desc;
      primaryMarkup = `<p class="setting-reason-inline">${escapeHtml(primaryText)}</p>`;
      if (desc && desc !== primaryText) {
        whyBtnMarkup = `<button type="button" class="setting-why-btn" aria-expanded="false" aria-controls="${whyId}">Details</button>`;
        whyNoteMarkup = `<p class="setting-why-note" id="${whyId}" hidden>${escapeHtml(desc)}</p>`;
      }
    }

    const row = document.createElement('div');
    row.className = 'setting-row';
    row.innerHTML = `
      <div class="setting-info">
        <div class="setting-title-row">
          <span class="setting-title">${escapeHtml(item.name)}</span>
          ${statusBadge}
          ${noteBadge}
          ${whyBtnMarkup}
        </div>
        ${primaryMarkup}
        ${whyNoteMarkup}
      </div>
      <div class="setting-controls">
        <input type="checkbox" switch ${isChecked ? 'checked' : ''} aria-label="Toggle ${escapeHtml(item.name)}" />
      </div>
    `;

    const whyBtn = row.querySelector('.setting-why-btn');
    const whyNote = row.querySelector('.setting-why-note');
    if (whyBtn && whyNote) {
      whyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextExpanded = whyBtn.getAttribute('aria-expanded') !== 'true';
        whyBtn.setAttribute('aria-expanded', String(nextExpanded));
        whyNote.hidden = !nextExpanded;
      });
    }

    bindRowToggle(row, targetSet, item.id);
    return row;
  }

  function renderPerfTab() {
    if (!scanData) return;
    renderTopRamPills();

    const container = document.getElementById('perfCardsContainer');
    container.innerHTML = '';

    const items = (scanData.performance || []).filter((p) => {
      if (activePerfCategory === 'ALL') return true;
      return (p.category || '').toUpperCase().includes(activePerfCategory);
    });

    const reasonsMap = scanData.profile?.reasons || {};

    items.forEach((p) => {
      const isChecked = selected.performance.has(p.id);
      const statusBadge = p.applied
        ? '<span class="tag-badge tag-ok">Active</span>'
        : '<span class="tag-badge">Default</span>';
      const noteBadge = !p.recommended
        ? '<span class="tag-badge tag-warn">Optional</span>'
        : '';

      container.appendChild(buildWhySettingRow({
        item: p,
        prefix: 'perf',
        isChecked,
        statusBadge,
        noteBadge,
        reasonsMap,
        targetSet: selected.performance
      }));
    });
    applyStaggerIndices(container);
  }

  function renderEdgeTab() {
    if (!scanData || !scanData.edge) return;
    const edge = scanData.edge;

    document.getElementById('edgeStatVersions').textContent =
      edge.versions?.length ? edge.versions.join(', ') : 'Removed';
    document.getElementById('edgeStatServices').textContent =
      edge.services?.length ? `${edge.services.length} running/present` : '0 present';
    document.getElementById('edgeStatProcs').textContent = `${edge.runningProcs || 0} active`;
    document.getElementById('edgeStatLock').textContent = edge.locked ? 'Locked' : 'Unlocked';

    const container = document.getElementById('edgeCardsContainer');
    container.innerHTML = '';

    (edge.components || []).forEach((comp) => {
      const isChecked = selected.edge.has(comp.id);
      const sizeBytes = Number(comp.size) || 0;

      const statusBadge = comp.installed
        ? '<span class="tag-badge tag-issue">Installed</span>'
        : '<span class="tag-badge tag-ok">Removed</span>';

      const optBadge = comp.danger === 'warning'
        ? '<span class="tag-badge tag-warn">Optional</span>'
        : '';

      const cleanDesc = String(comp.description || '').replace(/\s*\(\s*\)/g, '');
      const row = document.createElement('div');
      row.className = 'setting-row';
      row.innerHTML = `
        <div class="setting-info">
          <div class="setting-title-row">
            <span class="setting-title">${escapeHtml(comp.name)}</span>
            ${statusBadge}
            ${optBadge}
          </div>
          <p class="setting-desc">${escapeHtml(cleanDesc)}</p>
          <div class="setting-path">${escapeHtml(comp.path)}</div>
        </div>
        <div class="setting-controls">
          <span class="size-pill">${comp.id === 'edge-lock' ? 'Policy' : formatBytes(sizeBytes)}</span>
          <input type="checkbox" switch ${isChecked ? 'checked' : ''} aria-label="Toggle ${escapeHtml(comp.name)}" />
        </div>
      `;

      bindRowToggle(row, selected.edge, comp.id);
      container.appendChild(row);
    });
    applyStaggerIndices(container);
  }

  function renderSpaceTab() {
    if (!scanData || !scanData.space) return;
    const container = document.getElementById('spaceCardsContainer');
    container.innerHTML = '';

    const sorted = [...scanData.space].sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
    const maxSize = Math.max(1, Number(sorted[0]?.size) || 1);

    sorted.forEach((item) => {
      const isChecked = selected.space.has(item.id);
      const sizeBytes = Number(item.size) || 0;
      const pct = sizeBytes > 0 ? Math.min(100, Math.max(2, (sizeBytes / maxSize) * 100)) : 0;

      const row = document.createElement('div');
      row.className = 'setting-row';
      row.style.setProperty('--usage-pct', `${pct.toFixed(1)}%`);
      row.innerHTML = `
        <div class="setting-info">
          <div class="setting-title-row">
            <span class="setting-title">${escapeHtml(item.name)}</span>
            ${item.requiresAdmin ? '<span class="tag-badge tag-warn">Admin</span>' : ''}
          </div>
          <p class="setting-desc">${escapeHtml(item.description)}</p>
          <div class="setting-path">${escapeHtml(item.path)}</div>
        </div>
        <div class="setting-controls">
          <span class="size-pill">${formatBytes(sizeBytes)}</span>
          <input type="checkbox" switch ${isChecked ? 'checked' : ''} aria-label="Toggle ${escapeHtml(item.name)}" />
        </div>
        <div class="row-usage-bar" aria-hidden="true"></div>
      `;

      bindRowToggle(row, selected.space, item.id);
      container.appendChild(row);
    });
    applyStaggerIndices(container);
  }

  function getFilteredBloatItems() {
    if (!scanData || !scanData.bloat) return [];
    return scanData.bloat.filter((b) => {
      if (showInstalledOnly && !b.installed) return false;
      if (activeBloatCategory !== 'ALL' && b.category !== activeBloatCategory) return false;
      if (bloatSearchQuery) {
        const q = bloatSearchQuery.toLowerCase();
        const hay = `${b.name} ${b.pattern} ${b.description} ${b.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderBloatTab() {
    if (!scanData || !scanData.bloat) return;
    const container = document.getElementById('bloatCardsContainer');
    container.innerHTML = '';

    const items = getFilteredBloatItems();

    if (items.length === 0) {
      container.innerHTML =
        '<div class="empty-state">No matching bloatware apps found. Turn off "Installed only" to inspect already-removed apps.</div>';
      return;
    }

    items.forEach((b) => {
      const isChecked = selected.bloat.has(b.id);
      const sizeBytes = Number(b.size) || 0;

      const statusBadge = b.installed
        ? '<span class="tag-badge tag-issue">Installed</span>'
        : '<span class="tag-badge tag-ok">Removed</span>';

      const row = document.createElement('div');
      row.className = 'setting-row';
      row.innerHTML = `
        <div class="setting-info">
          <div class="setting-title-row">
            <span class="setting-title">${escapeHtml(b.name)}</span>
            ${statusBadge}
            ${!b.recommended ? '<span class="tag-badge tag-warn">Optional</span>' : ''}
          </div>
          <p class="setting-desc">${escapeHtml(b.description)}</p>
          <div class="setting-path">${escapeHtml(b.pattern)}</div>
        </div>
        <div class="setting-controls">
          <span class="size-pill">${sizeBytes > 0 ? formatBytes(sizeBytes) : (b.installed ? 'AppX' : '0 MB')}</span>
          <input type="checkbox" switch ${isChecked ? 'checked' : ''} aria-label="Toggle ${escapeHtml(b.name)}" />
        </div>
      `;

      bindRowToggle(row, selected.bloat, b.id);
      container.appendChild(row);
    });
    applyStaggerIndices(container);
  }

  function renderTweaksTab() {
    if (!scanData || !scanData.tweaks) return;
    const container = document.getElementById('tweaksCardsContainer');
    container.innerHTML = '';

    const reasonsMap = scanData.profile?.reasons || {};

    scanData.tweaks.forEach((t) => {
      const isChecked = selected.tweaks.has(t.id);
      const statusBadge = t.applied
        ? '<span class="tag-badge tag-ok">Applied</span>'
        : '<span class="tag-badge">Default</span>';
      const noteBadge = t.recommended === false
        ? '<span class="tag-badge tag-warn">Optional</span>'
        : '';

      container.appendChild(buildWhySettingRow({
        item: t,
        prefix: 'tweak',
        isChecked,
        statusBadge,
        noteBadge,
        reasonsMap,
        targetSet: selected.tweaks
      }));
    });
    applyStaggerIndices(container);
  }

  /* PC Health 60s History & Interactive SVG Charts */
  function pushHistory(arr, val, tsMs, clampMax = null) {
    if (val === null || val === undefined || val === '') return;
    const n = Number(val);
    if (!Number.isFinite(n)) return;
    let clamped = Math.max(0, n);
    if (typeof clampMax === 'number') clamped = Math.min(clampMax, clamped);
    const rounded = Math.round(clamped * 100) / 100;
    const ts = Number.isFinite(tsMs) ? tsMs : Date.now();
    if (arr.length === 0) {
      arr.push({ ts: ts - 1000, val: rounded }, { ts, val: rounded });
    } else {
      arr.push({ ts, val: rounded });
    }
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
    if (gpuMetrics.tempC !== null) {
      pushHistory(healthHistory.gpuTemp, gpuMetrics.tempC, tsMs, 100);
    }
    if (gpuMetrics.loadPct !== null) {
      pushHistory(healthHistory.gpuLoad, gpuMetrics.loadPct, tsMs, 100);
    }
  }

  function scoreTone(score) {
    const n = Number(score) || 0;
    if (n >= 80) return 'ok';
    if (n >= 55) return 'warn';
    return 'danger';
  }

  function toneColorVar(tone) {
    if (tone === 'danger') return 'var(--danger)';
    if (tone === 'warn') return 'var(--warning)';
    return 'var(--success)';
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

  function niceScaleMax(seriesA, seriesB = null, floor = 10) {
    let peak = 0;
    if (Array.isArray(seriesA)) {
      for (const pt of seriesA) peak = Math.max(peak, Number(pt?.val) || 0);
    }
    if (Array.isArray(seriesB)) {
      for (const pt of seriesB) peak = Math.max(peak, Number(pt?.val) || 0);
    }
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

  function patchOverallGauge(container, score, { size = 'default', caption } = {}) {
    if (!container) return;
    const s = Math.min(100, Math.max(0, Math.round(Number(score) || 0)));
    const isCompact = size === 'compact';
    const r = 56;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - s / 100);
    const tone = scoreTone(s);
    const arcClass = `gauge-arc${tone === 'ok' ? '' : ` tone-${tone}`}`;
    const svgClass = `gauge-svg${isCompact ? ' gauge-compact' : ''}`;
    const captionText = caption !== undefined ? caption : (isCompact ? 'HEALTH' : 'PC HEALTH');

    let svg = container.querySelector('.gauge-svg');
    if (!svg) {
      container.innerHTML = `
        <svg class="${svgClass}" viewBox="0 0 148 148" role="img" aria-label="Overall PC health score ${s} percent" data-score="${s}" data-size="${escapeHtml(size)}">
          <circle class="gauge-track" cx="74" cy="74" r="${r}" />
          <circle
            class="${arcClass}"
            cx="74"
            cy="74"
            r="${r}"
            stroke-dasharray="${circ.toFixed(2)}"
            stroke-dashoffset="${offset.toFixed(2)}"
          />
          <text class="gauge-score" x="74" y="${captionText ? '70' : '74'}" text-anchor="middle" dominant-baseline="central">${s}%</text>
          ${captionText ? `<text class="gauge-caption" x="74" y="99" text-anchor="middle">${escapeHtml(captionText)}</text>` : ''}
        </svg>
      `;
      return;
    }

    svg.setAttribute('class', svgClass);
    svg.setAttribute('aria-label', `Overall PC health score ${s} percent`);
    svg.dataset.score = String(s);
    svg.dataset.size = size;
    const arc = svg.querySelector('.gauge-arc');
    if (arc) {
      arc.setAttribute('class', arcClass);
      arc.setAttribute('stroke-dasharray', circ.toFixed(2));
      arc.setAttribute('stroke-dashoffset', offset.toFixed(2));
    }
    const scoreText = svg.querySelector('.gauge-score');
    if (scoreText) scoreText.textContent = `${s}%`;
    const capEl = svg.querySelector('.gauge-caption');
    if (capEl && captionText) capEl.textContent = captionText;
  }

  function patchInteractiveChart(hostEl, chartId, series, {
    maxVal = 100,
    toneColor = 'var(--accent-text)',
    secondarySeries = null,
    secondaryColor = 'var(--warning)',
    primaryLabel = 'Value',
    secondaryLabel = '',
    formatValue = (v) => `${Math.round(v)}`,
    formatSecondaryValue = (v) => `${Math.round(v)}`,
    formatAxis = (v) => `${Math.round(v)}`,
    ariaLabel = 'Telemetry history chart',
    emptyText = 'Waiting for live telemetry...',
    footerLeft = '',
    footerRight = ''
  } = {}) {
    if (!hostEl) return { stats: null };
    const W = 360;
    const H = 96;
    const x0 = 38;
    const x1 = 352;
    const w = x1 - x0;
    const yTop = 10;
    const yBot = 82;
    const h = yBot - yTop;
    const yMid = (yTop + yBot) / 2;
    const cap = Math.max(0.01, Number(maxVal) || 100);
    const safeId = String(chartId || 'chart').replace(/[^a-zA-Z0-9_-]/g, '') || 'chart';
    const gradId = `chartGrad-${safeId}`;

    let wrap = hostEl.querySelector(`.chart-canvas-wrap[data-chart-id="${CSS.escape(chartId)}"]`);
    if (!wrap) {
      hostEl.innerHTML = `
        <div class="chart-canvas-wrap" data-chart-id="${escapeHtml(chartId)}">
          <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(ariaLabel)}">
            <defs>
              <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="${escapeHtml(toneColor)}" stop-opacity="0.32" />
                <stop offset="100%" stop-color="${escapeHtml(toneColor)}" stop-opacity="0.02" />
              </linearGradient>
            </defs>
            <text class="chart-axis-label" data-axis="top" x="${x0 - 5}" y="${yTop + 3}" text-anchor="end"></text>
            <text class="chart-axis-label" data-axis="mid" x="${x0 - 5}" y="${yMid + 3}" text-anchor="end"></text>
            <text class="chart-axis-label" data-axis="bot" x="${x0 - 5}" y="${yBot + 3}" text-anchor="end"></text>
            <line x1="${x0}" y1="${yTop}" x2="${x1}" y2="${yTop}" class="spark-grid-line" />
            <line x1="${x0}" y1="${yMid}" x2="${x1}" y2="${yMid}" class="spark-grid-line" />
            <line x1="${x0}" y1="${yBot}" x2="${x1}" y2="${yBot}" class="spark-grid-line" />
            <text class="chart-empty-label" x="${(x0 + x1) / 2}" y="${yMid + 3}" text-anchor="middle" hidden></text>
            <polygon class="spark-area" fill="url(#${gradId})" points="" hidden />
            <polyline class="spark-line-secondary" stroke="${secondaryColor}" points="" hidden />
            <polyline class="spark-line" stroke="${toneColor}" points="" hidden />
            <circle class="spark-last-dot" cx="0" cy="0" r="2.7" fill="${toneColor}" hidden />
            <line class="chart-crosshair" x1="0" y1="${yTop}" x2="0" y2="${yBot}" hidden />
            <circle class="chart-hover-dot" cx="0" cy="0" r="3.4" fill="${toneColor}" hidden />
            <circle class="chart-hover-dot-secondary" cx="0" cy="0" r="3" fill="${secondaryColor}" hidden />
          </svg>
          <div class="chart-tooltip" hidden aria-hidden="true"></div>
        </div>
        <div class="chart-stats-footer">
          <span class="chart-stats-left"></span>
          <span class="chart-stats-right"></span>
        </div>
      `;
      wrap = hostEl.querySelector(`.chart-canvas-wrap[data-chart-id="${CSS.escape(chartId)}"]`);
    }

    const svg = wrap.querySelector('.chart-svg');
    const axisTop = svg.querySelector('[data-axis="top"]');
    const axisMid = svg.querySelector('[data-axis="mid"]');
    const axisBot = svg.querySelector('[data-axis="bot"]');
    const emptyLabel = svg.querySelector('.chart-empty-label');
    const gradStops = svg.querySelectorAll(`#${gradId} stop`);
    const areaEl = svg.querySelector('.spark-area');
    const secLineEl = svg.querySelector('.spark-line-secondary');
    const lineEl = svg.querySelector('.spark-line');
    const lastDotEl = svg.querySelector('.spark-last-dot');
    const hoverDotEl = svg.querySelector('.chart-hover-dot');
    const hoverSecDotEl = svg.querySelector('.chart-hover-dot-secondary');
    const footerLeftEl = hostEl.querySelector('.chart-stats-left');
    const footerRightEl = hostEl.querySelector('.chart-stats-right');

    svg.setAttribute('aria-label', ariaLabel);
    gradStops.forEach((stop) => {
      stop.setAttribute('stop-color', toneColor);
    });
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
          secLineEl.setAttribute('stroke', secondaryColor);
          secLineEl.setAttribute('points', secPts);
          secLineEl.removeAttribute('hidden');
        }
        if (hoverSecDotEl) hoverSecDotEl.setAttribute('fill', secondaryColor);
      } else {
        if (secLineEl) secLineEl.setAttribute('hidden', '');
        if (hoverSecDotEl) hoverSecDotEl.setAttribute('hidden', '');
      }

      if (emptyLabel) emptyLabel.setAttribute('hidden', '');
      if (areaEl) {
        areaEl.setAttribute('fill', `url(#${gradId})`);
        areaEl.setAttribute('points', areaPts);
        areaEl.removeAttribute('hidden');
      }
      if (lineEl) {
        lineEl.setAttribute('stroke', toneColor);
        lineEl.setAttribute('points', polyPts);
        lineEl.removeAttribute('hidden');
      }
      if (lastDotEl) {
        lastDotEl.setAttribute('cx', lastPt[0].toFixed(1));
        lastDotEl.setAttribute('cy', lastPt[1].toFixed(1));
        lastDotEl.setAttribute('fill', toneColor);
        lastDotEl.removeAttribute('hidden');
      }
      if (hoverDotEl) hoverDotEl.setAttribute('fill', toneColor);

      chartRegistry.set(chartId, {
        chartId,
        x0,
        x1,
        w,
        yTop,
        yBot,
        series,
        coords,
        secondarySeries: Array.isArray(secondarySeries) && secondarySeries.length ? secondarySeries : null,
        secondaryCoords: secCoords,
        primaryLabel,
        secondaryLabel,
        formatValue,
        formatSecondaryValue
      });

      const vals = series.map((p) => Number(p?.val) || 0);
      stats = {
        minV: Math.min(...vals),
        maxV: Math.max(...vals),
        avgV: vals.reduce((a, b) => a + b, 0) / vals.length
      };
    }

    const leftText = typeof footerLeft === 'function' ? footerLeft(stats) : footerLeft;
    const rightText = typeof footerRight === 'function' ? footerRight(stats) : footerRight;
    if (footerLeftEl) footerLeftEl.textContent = leftText;
    if (footerRightEl) footerRightEl.textContent = rightText;

    return { stats };
  }

  function hideChartOverlay(wrap) {
    if (!wrap) return;
    const crosshair = wrap.querySelector('.chart-crosshair');
    const dot = wrap.querySelector('.chart-hover-dot');
    const secDot = wrap.querySelector('.chart-hover-dot-secondary');
    const tip = wrap.querySelector('.chart-tooltip');
    if (crosshair) crosshair.setAttribute('hidden', '');
    if (dot) dot.setAttribute('hidden', '');
    if (secDot) secDot.setAttribute('hidden', '');
    if (tip) tip.hidden = true;
  }

  function hideAllChartTooltips() {
    document.querySelectorAll('.chart-canvas-wrap').forEach(hideChartOverlay);
  }

  function updateChartHoverOverlay(chartId, clientX) {
    const meta = chartRegistry.get(chartId);
    const wrap = document.querySelector(`.chart-canvas-wrap[data-chart-id="${CSS.escape(chartId)}"]`);
    if (!meta || !wrap || !meta.series?.length) {
      hideChartOverlay(wrap);
      return;
    }

    const svg = wrap.querySelector('.chart-svg');
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;

    const svgX = ((clientX - rect.left) / rect.width) * 360;
    const clampedX = Math.min(meta.x1, Math.max(meta.x0, svgX));
    const count = meta.series.length;
    const frac = (clampedX - meta.x0) / Math.max(1, meta.w);
    const idx = count === 1 ? 0 : Math.min(count - 1, Math.max(0, Math.round(frac * (count - 1))));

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
      const secIdx = Math.min(meta.secondarySeries.length - 1, idx);
      const secPt = meta.secondarySeries[secIdx];
      const [sx, sy] = meta.secondaryCoords[secIdx];
      if (secDot && secPt) {
        secDot.setAttribute('cx', sx.toFixed(1));
        secDot.setAttribute('cy', sy.toFixed(1));
        secDot.removeAttribute('hidden');
      }
      if (secPt) {
        valText += ` · ${meta.secondaryLabel} ${meta.formatSecondaryValue(secPt.val)}`;
      }
    }

    if (tip) {
      tip.textContent = `${timeStr} • ${valText}`;
      const pctX = (px / 360) * 100;
      tip.style.left = `${pctX.toFixed(2)}%`;
      tip.style.transform = px > 210 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
      tip.hidden = false;
    }
  }

  function initChartHoverDelegation() {
    const grid = document.querySelector('.health-charts-grid');
    if (!grid) return;

    grid.addEventListener('mousemove', (e) => {
      const wrap = e.target.closest('.chart-canvas-wrap[data-chart-id]');
      if (!wrap) {
        if (hoveredChart) {
          hoveredChart = null;
          hideAllChartTooltips();
        }
        return;
      }
      const chartId = wrap.dataset.chartId;
      if (hoveredChart && hoveredChart.chartId !== chartId) {
        const prev = document.querySelector(`.chart-canvas-wrap[data-chart-id="${CSS.escape(hoveredChart.chartId)}"]`);
        hideChartOverlay(prev);
      }
      hoveredChart = { chartId, clientX: e.clientX, clientY: e.clientY };
      updateChartHoverOverlay(chartId, e.clientX);
    });

    grid.addEventListener('mouseleave', () => {
      hoveredChart = null;
      hideAllChartTooltips();
    });
  }

  function patchRadarChart(container, subsystems) {
    if (!container) return;
    const axes = [
      { key: 'cpu', label: 'CPU' },
      { key: 'gpu', label: 'GPU' },
      { key: 'memory', label: 'RAM' },
      { key: 'storage', label: 'Storage' },
      { key: 'cleanliness', label: 'Clean' },
      { key: 'privacy', label: 'Privacy' }
    ];
    const cx = 160;
    const cy = 122;
    const maxR = 68;
    const labelR = 88;

    if (!container.querySelector('.radar-svg')) {
      const ringMarkup = [0.33, 0.66, 1].map((scale) => {
        const pts = axes
          .map((_, i) => {
            const ang = -Math.PI / 2 + i * (Math.PI / 3);
            const x = cx + Math.cos(ang) * maxR * scale;
            const y = cy + Math.sin(ang) * maxR * scale;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(' ');
        return `<polygon class="radar-ring" points="${pts}" />`;
      }).join('');

      const spokesMarkup = axes.map((ax, i) => {
        const ang = -Math.PI / 2 + i * (Math.PI / 3);
        const x2 = cx + Math.cos(ang) * maxR;
        const y2 = cy + Math.sin(ang) * maxR;
        const lx = cx + Math.cos(ang) * labelR;
        const ly = cy + Math.sin(ang) * labelR;
        const cos = Math.cos(ang);
        const anchor = Math.abs(cos) < 0.2 ? 'middle' : (cos > 0 ? 'start' : 'end');
        return `
          <line class="radar-axis" x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" />
          <text class="radar-label" data-axis-key="${ax.key}" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" dominant-baseline="central"></text>
        `;
      }).join('');

      const dotsMarkup = axes
        .map((ax) => `<circle class="radar-dot" data-axis-key="${ax.key}" cx="${cx}" cy="${cy}" r="3.2" />`)
        .join('');

      container.innerHTML = `
        <svg class="radar-svg" viewBox="0 0 320 244" role="img" aria-label="6-pillar PC health balance radar">
          ${ringMarkup}
          ${spokesMarkup}
          <polygon class="radar-shape" points="" />
          ${dotsMarkup}
        </svg>
      `;
    }

    const svg = container.querySelector('.radar-svg');
    const dataPts = axes.map((ax, i) => {
      const ang = -Math.PI / 2 + i * (Math.PI / 3);
      const val = Math.min(100, Math.max(0, Math.round(Number(subsystems?.[ax.key] ?? 80))));
      const labelEl = svg.querySelector(`.radar-label[data-axis-key="${ax.key}"]`);
      if (labelEl) labelEl.textContent = `${ax.label} ${val}%`;
      const frac = Math.min(100, Math.max(0, Number(subsystems?.[ax.key] ?? 80))) / 100;
      return {
        key: ax.key,
        x: cx + Math.cos(ang) * maxR * frac,
        y: cy + Math.sin(ang) * maxR * frac
      };
    });

    const dataPoly = dataPts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const shapeEl = svg.querySelector('.radar-shape');
    if (shapeEl) shapeEl.setAttribute('points', dataPoly);
    dataPts.forEach((pt) => {
      const dot = svg.querySelector(`.radar-dot[data-axis-key="${pt.key}"]`);
      if (dot) {
        dot.setAttribute('cx', pt.x.toFixed(1));
        dot.setAttribute('cy', pt.y.toFixed(1));
      }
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
    if (gpuMetrics.vramTotalMB && gpuMetrics.vramTotalMB > 0 && gpuMetrics.vramUsedMB !== null) {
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

    h.subsystems = {
      cpu: cpuScore,
      gpu: gpuScore,
      memory: memScore,
      storage: storScore,
      cleanliness: cleanScore,
      privacy: privScore
    };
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
      const [k, v] = pairs[i];
      const kStr = k === null || k === undefined ? '' : String(k);
      const vStr = v === null || v === undefined ? '' : String(v);
      if (dt && dt.textContent !== kStr) dt.textContent = kStr;
      if (dd && dd.textContent !== vStr) dd.textContent = vStr;
    }
  }

  function patchSubsystemsList(listEl, subRows) {
    if (!listEl) return;
    if (listEl.children.length !== subRows.length || !listEl.querySelector('.subsystem-row')) {
      listEl.innerHTML = subRows.map((item) => {
        const s = Math.min(100, Math.max(0, Math.round(Number(item.score) || 0)));
        const tone = scoreTone(s);
        const toneCls = tone === 'ok' ? '' : ` tone-${tone}`;
        return `
          <div class="subsystem-row" data-score="${s}">
            <div class="subsystem-top">
              <span class="subsystem-name">${escapeHtml(item.label)}</span>
              <span class="subsystem-val">${s}%</span>
            </div>
            <div class="subsystem-bar-track" aria-hidden="true">
              <div class="subsystem-bar-fill${toneCls}" style="--bar-pct: ${s}%"></div>
            </div>
            <div class="subsystem-detail">${escapeHtml(item.detail)}</div>
          </div>
        `;
      }).join('');
      return;
    }

    for (let i = 0; i < subRows.length; i++) {
      const item = subRows[i];
      const row = listEl.children[i];
      const s = Math.min(100, Math.max(0, Math.round(Number(item.score) || 0)));
      const tone = scoreTone(s);
      const toneCls = tone === 'ok' ? '' : ` tone-${tone}`;

      row.dataset.score = String(s);
      const nameEl = row.querySelector('.subsystem-name');
      const valEl = row.querySelector('.subsystem-val');
      const fillEl = row.querySelector('.subsystem-bar-fill');
      const detailEl = row.querySelector('.subsystem-detail');

      if (nameEl && nameEl.textContent !== item.label) nameEl.textContent = item.label;
      const valText = `${s}%`;
      if (valEl && valEl.textContent !== valText) valEl.textContent = valText;
      if (fillEl) {
        const nextCls = `subsystem-bar-fill${toneCls}`;
        if (fillEl.className !== nextCls) fillEl.className = nextCls;
        fillEl.style.setProperty('--bar-pct', `${s}%`);
      }
      if (detailEl && detailEl.textContent !== item.detail) detailEl.textContent = item.detail;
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
      if (coresEl.children.length > 0) coresEl.innerHTML = '';
      return;
    }

    coresEl.hidden = false;
    coresEl.classList.toggle('is-dense', perCorePct.length > 16);
    coresEl.style.setProperty('--core-cols', String(computeCoreGridCols(perCorePct.length)));

    if (coresEl.children.length === perCorePct.length) {
      for (let i = 0; i < perCorePct.length; i++) {
        const pct = Math.min(100, Math.max(0, Math.round(Number(perCorePct[i]) || 0)));
        const col = coresEl.children[i];
        const fill = col.querySelector('.core-bar-fill');
        const txt = col.querySelector('.core-bar-pct');
        const nextTitle = `Thread ${i}: ${pct}%`;
        if (col.title !== nextTitle) col.title = nextTitle;
        if (fill) {
          fill.style.setProperty('--core-pct', `${Math.max(3, pct)}%`);
          const nextCls = `core-bar-fill${pct >= 85 ? ' tone-danger' : (pct >= 65 ? ' tone-warn' : '')}`;
          if (fill.className !== nextCls) fill.className = nextCls;
        }
        const pctText = `${pct}%`;
        if (txt && txt.textContent !== pctText) txt.textContent = pctText;
      }
      return;
    }

    coresEl.innerHTML = perCorePct.map((rawPct, i) => {
      const pct = Math.min(100, Math.max(0, Math.round(Number(rawPct) || 0)));
      const toneCls = pct >= 85 ? ' tone-danger' : (pct >= 65 ? ' tone-warn' : '');
      return `
        <div class="core-bar-col" title="Thread ${i}: ${pct}%">
          <span class="core-bar-label">T${i}</span>
          <div class="core-bar-track" aria-hidden="true">
            <div class="core-bar-fill${toneCls}" style="--core-pct: ${Math.max(3, pct)}%"></div>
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
          <strong class="vram-val"></strong>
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
      const toneCls = pct >= 90 ? ' tone-danger' : (pct >= 78 ? ' tone-warn' : '');
      if (labelEl) labelEl.textContent = 'Dedicated VRAM';
      if (valEl) valEl.textContent = `${formatMB(gpuMetrics.vramUsedMB)} / ${formatMB(gpuMetrics.vramTotalMB)} (${Math.round(pct)}%)`;
      if (trackEl) trackEl.hidden = false;
      if (fillEl) {
        fillEl.className = `vram-bar-fill${toneCls}`;
        fillEl.style.setProperty('--vram-pct', `${Math.max(2, pct).toFixed(1)}%`);
      }
      return;
    }

    if (trackEl) trackEl.hidden = true;
    if (gpuMetrics.vramTotalMB) {
      if (labelEl) labelEl.textContent = 'Adapter Memory';
      if (valEl) valEl.textContent = formatMB(gpuMetrics.vramTotalMB);
      return;
    }

    const modeLabel = hwGpu?.isDiscrete === false ? 'Shared System Memory (iGPU)' : 'WDDM Graphics Memory';
    if (labelEl) labelEl.textContent = 'Memory Model';
    if (valEl) valEl.textContent = modeLabel;
  }

  function renderTopProcsCardList(procs) {
    const listEl = document.getElementById('healthTopProcs');
    if (!listEl) return;
    const top5 = (Array.isArray(procs) ? procs : []).slice(0, 5);
    if (top5.length === 0) {
      if (!listEl.querySelector('.section-hint')) {
        listEl.innerHTML = '<div class="section-hint">No active process memory snapshot.</div>';
      }
      return;
    }

    const peakMb = Math.max(1, ...top5.map((p) => Number(p.mb) || 0));
    const existingRows = listEl.querySelectorAll('.top-proc-row');
    if (existingRows.length !== top5.length) {
      listEl.innerHTML = top5.map((proc) => {
        const mb = Number(proc.mb) || 0;
        const pct = Math.min(100, Math.max(3, (mb / peakMb) * 100));
        return `
          <div class="top-proc-row">
            <span class="top-proc-name" title="${escapeHtml(proc.name)}">${escapeHtml(proc.name)}</span>
            <div class="top-proc-track" aria-hidden="true">
              <div class="top-proc-fill" style="--proc-pct: ${pct.toFixed(1)}%"></div>
            </div>
            <span class="top-proc-val">${escapeHtml(formatMB(mb))}</span>
          </div>
        `;
      }).join('');
      return;
    }

    for (let i = 0; i < top5.length; i++) {
      const proc = top5[i];
      const row = existingRows[i];
      const mb = Number(proc.mb) || 0;
      const pct = Math.min(100, Math.max(3, (mb / peakMb) * 100));
      const nameEl = row.querySelector('.top-proc-name');
      const fillEl = row.querySelector('.top-proc-fill');
      const valEl = row.querySelector('.top-proc-val');
      if (nameEl) {
        if (nameEl.textContent !== proc.name) nameEl.textContent = proc.name;
        if (nameEl.title !== proc.name) nameEl.title = proc.name;
      }
      if (fillEl) fillEl.style.setProperty('--proc-pct', `${pct.toFixed(1)}%`);
      const valText = formatMB(mb);
      if (valEl && valEl.textContent !== valText) valEl.textContent = valText;
    }
  }

  function renderDrivesList(drives, st, sys) {
    const listEl = document.getElementById('healthDrivesList');
    if (!listEl) return;

    let items = Array.isArray(drives) && drives.length > 0 ? drives : null;
    if (!items) {
      const totalBytes = Number(st.totalBytes || sys.diskTotal) || 0;
      const freeBytes = Number(st.freeBytes ?? sys.diskFree) || 0;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usedPct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
      if (totalBytes > 0) {
        items = [{ letter: 'C:', label: 'Windows', totalBytes, freeBytes, usedBytes, usedPct }];
      } else {
        items = [];
      }
    }

    if (items.length === 0) {
      if (listEl.children.length > 0) listEl.innerHTML = '';
      return;
    }

    const existingRows = listEl.querySelectorAll('.drive-mini-row');
    if (existingRows.length !== items.length) {
      listEl.innerHTML = items.map((d) => {
        const usedPct = Math.min(100, Math.max(0, Math.round(Number(d.usedPct) || 0)));
        const toneCls = usedPct >= 92 ? ' tone-danger' : (usedPct >= 82 ? ' tone-warn' : '');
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
              <div class="drive-mini-fill${toneCls}" style="--drive-pct: ${Math.max(2, usedPct)}%"></div>
            </div>
          </div>
        `;
      }).join('');
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const d = items[i];
      const row = existingRows[i];
      const usedPct = Math.min(100, Math.max(0, Math.round(Number(d.usedPct) || 0)));
      const toneCls = usedPct >= 92 ? ' tone-danger' : (usedPct >= 82 ? ' tone-warn' : '');
      const rawLetter = String(d.letter || 'C:').replace(/\\+$/, '');
      const letter = rawLetter.endsWith(':') ? rawLetter : `${rawLetter}:`;
      const label = d.label ? `${letter} ${d.label}` : letter;
      const statsText = `${formatBytes(d.freeBytes)} free / ${formatBytes(d.totalBytes)} (${usedPct}%)`;

      const nameEl = row.querySelector('.drive-mini-name');
      const statsEl = row.querySelector('.drive-mini-stats');
      const fillEl = row.querySelector('.drive-mini-fill');
      if (nameEl && nameEl.textContent !== label) nameEl.textContent = label;
      if (statsEl && statsEl.textContent !== statsText) statsEl.textContent = statsText;
      if (fillEl) {
        const nextCls = `drive-mini-fill${toneCls}`;
        if (fillEl.className !== nextCls) fillEl.className = nextCls;
        fillEl.style.setProperty('--drive-pct', `${Math.max(2, usedPct)}%`);
      }
    }
  }

  function renderBatteryCard(hw, h) {
    const card = document.getElementById('healthBatteryCard');
    if (!card) return;
    const bat = h.battery || hw.battery || null;
    const rawPct = bat?.pct ?? bat?.chargePct;
    const hasBattery = Boolean(hw.hasBattery || bat?.present || typeof rawPct === 'number');
    if (!hasBattery || !bat) {
      card.hidden = true;
      return;
    }

    card.hidden = false;
    const pct = typeof rawPct === 'number' ? Math.min(100, Math.max(0, Math.round(rawPct))) : null;
    document.getElementById('healthBatPct').textContent = pct !== null ? `${pct}%` : '--%';

    const badge = document.getElementById('healthBatBadge');
    const statusText = String(bat.status || '');
    const isCharging = Boolean(bat.charging ?? bat.isCharging);
    const acOnline = Boolean(bat.acOnline ?? (isCharging || /plugged|ac|charging|full/i.test(statusText)));
    const batTone = isCharging ? 'tag-ok' : (pct !== null && pct <= 20 ? 'tag-issue' : (acOnline ? 'tag-ok' : 'tag-warn'));
    badge.className = `tag-badge ${batTone}`;
    badge.textContent = statusText || (isCharging ? 'Charging' : (acOnline ? 'AC Power' : 'On Battery'));

    let healthStr = '--';
    if (typeof bat.healthPct === 'number') healthStr = `${Math.round(bat.healthPct)}%`;
    else if (bat.designCapacityMWh && bat.fullChargeCapacityMWh) {
      healthStr = `${Math.round((bat.fullChargeCapacityMWh / bat.designCapacityMWh) * 100)}%`;
    }

    const estMins = bat.estimatedMins ?? bat.estimatedMinutes;
    patchMetaGrid(document.getElementById('healthBatMeta'), [
      ['State', statusText || (isCharging ? 'Charging' : (acOnline ? 'Plugged In' : 'Discharging'))],
      ['Power Source', acOnline ? 'AC Adapter' : 'Battery'],
      ['Battery Health', healthStr],
      ['Time Left', estMins ? formatUptime(estMins) : '--']
    ]);
  }

  function patchRamChartCard(hostEl, { memUsedPct, memCachePct, memUsed, memCacheMB, memFreeMB, series }) {
    if (!hostEl) return;
    if (!hostEl.querySelector('.ram-usage-skeleton')) {
      hostEl.innerHTML = `
        <div class="segmented-usage-bar ram-usage-skeleton" aria-label="Memory allocation breakdown">
          <div class="seg-part-primary" style="inline-size: 0%"></div>
          <div class="seg-part-cache" style="inline-size: 0%"></div>
        </div>
        <div class="seg-legend">
          <span class="seg-legend-item"><span class="seg-swatch seg-part-primary"></span><span class="seg-text-used"></span></span>
          <span class="seg-legend-item"><span class="seg-swatch seg-part-cache"></span><span class="seg-text-cache"></span></span>
          <span class="seg-legend-item"><span class="seg-text-free"></span></span>
        </div>
        <div class="ram-chart-slot"></div>
      `;
    }

    const primaryBar = hostEl.querySelector('.segmented-usage-bar .seg-part-primary');
    const cacheBar = hostEl.querySelector('.segmented-usage-bar .seg-part-cache');
    const usedTextEl = hostEl.querySelector('.seg-text-used');
    const cacheTextEl = hostEl.querySelector('.seg-text-cache');
    const freeTextEl = hostEl.querySelector('.seg-text-free');
    const chartSlot = hostEl.querySelector('.ram-chart-slot');

    if (primaryBar) primaryBar.style.inlineSize = `${memUsedPct.toFixed(1)}%`;
    if (cacheBar) cacheBar.style.inlineSize = `${memCachePct.toFixed(1)}%`;
    if (usedTextEl) usedTextEl.textContent = `Used ${(memUsed / 1024).toFixed(1)} GB`;
    if (cacheTextEl) cacheTextEl.textContent = `Cache ${(memCacheMB / 1024).toFixed(1)} GB`;
    if (freeTextEl) freeTextEl.textContent = `Free ${(memFreeMB / 1024).toFixed(1)} GB`;

    patchInteractiveChart(chartSlot, 'ram', series, {
      maxVal: 100,
      toneColor: 'var(--accent-text)',
      primaryLabel: 'RAM',
      formatValue: (v) => `${Math.round(v)}%`,
      formatAxis: (v) => `${Math.round(v)}%`,
      ariaLabel: `Memory usage history, current ${memUsedPct} percent`,
      footerLeft: (stats) => stats
        ? `Min ${Math.round(stats.minV)}% · Avg ${Math.round(stats.avgV)}% · Peak ${Math.round(stats.maxV)}%`
        : 'Sampling...',
      footerRight: `${MAX_HISTORY}s @ 1Hz`
    });
  }

  function patchDiagList(diagEl, diagItems) {
    if (!diagEl) return;
    if (diagEl.children.length !== diagItems.length || !diagEl.querySelector('.diag-row')) {
      diagEl.innerHTML = diagItems.map((d) => {
        const dotCls = d.tone === 'ok' ? '' : ` tone-${d.tone}`;
        const badgeCls = d.tone === 'ok' ? 'tag-ok' : (d.tone === 'warn' ? 'tag-warn' : 'tag-issue');
        const actionMarkup = d.jumpTab
          ? `<button class="btn btn-ghost btn-xs" type="button" data-jump-tab="${escapeHtml(d.jumpTab)}">${escapeHtml(d.jumpLabel)}</button>`
          : `<span class="tag-badge ${badgeCls}">${escapeHtml(d.jumpLabel)}</span>`;
        return `
          <div class="diag-row">
            <div class="diag-main">
              <span class="diag-dot${dotCls}" aria-hidden="true"></span>
              <div>
                <div class="diag-title">${escapeHtml(d.title)}</div>
                <div class="diag-detail">${escapeHtml(d.detail)}</div>
              </div>
            </div>
            <div class="diag-actions">${actionMarkup}</div>
          </div>
        `;
      }).join('');
      return;
    }

    for (let i = 0; i < diagItems.length; i++) {
      const d = diagItems[i];
      const row = diagEl.children[i];
      const dotEl = row.querySelector('.diag-dot');
      const titleEl = row.querySelector('.diag-title');
      const detailEl = row.querySelector('.diag-detail');
      const actionsEl = row.querySelector('.diag-actions');

      const nextDotCls = `diag-dot${d.tone === 'ok' ? '' : ` tone-${d.tone}`}`;
      if (dotEl && dotEl.className !== nextDotCls) dotEl.className = nextDotCls;
      if (titleEl && titleEl.textContent !== d.title) titleEl.textContent = d.title;
      if (detailEl && detailEl.textContent !== d.detail) detailEl.textContent = d.detail;

      if (actionsEl) {
        const existingBtn = actionsEl.querySelector('button[data-jump-tab]');
        const existingBadge = actionsEl.querySelector('span.tag-badge');
        const badgeCls = `tag-badge ${d.tone === 'ok' ? 'tag-ok' : (d.tone === 'warn' ? 'tag-warn' : 'tag-issue')}`;

        if (d.jumpTab) {
          if (existingBtn) {
            if (existingBtn.dataset.jumpTab !== d.jumpTab) existingBtn.dataset.jumpTab = d.jumpTab;
            if (existingBtn.textContent !== d.jumpLabel) existingBtn.textContent = d.jumpLabel;
          } else {
            actionsEl.innerHTML = `<button class="btn btn-ghost btn-xs" type="button" data-jump-tab="${escapeHtml(d.jumpTab)}">${escapeHtml(d.jumpLabel)}</button>`;
          }
        } else {
          if (existingBadge) {
            if (existingBadge.className !== badgeCls) existingBadge.className = badgeCls;
            if (existingBadge.textContent !== d.jumpLabel) existingBadge.textContent = d.jumpLabel;
          } else {
            actionsEl.innerHTML = `<span class="${badgeCls}">${escapeHtml(d.jumpLabel)}</span>`;
          }
        }
      }
    }
  }

  function renderHealthTab() {
    if (!scanData) return;
    const ctx = getHardwareContext();
    const { sys, hw, h } = ctx;
    if (!h) {
      patchOverallGauge(document.getElementById('healthOverallGauge'), sys.healthScore || 50);
      return;
    }

    const subs = h.subsystems || {};
    const overall = typeof h.overallScore === 'number' ? h.overallScore : (sys.healthScore || 50);
    const overallTone = scoreTone(overall);
    const optScore = typeof sys.healthScore === 'number' ? sys.healthScore : overall;

    document.getElementById('healthSubtitle').textContent =
      `${ctx.cpuShort} • ${ctx.gpuShort} • ${ctx.ramLabel} • ${formatCompactDisk(ctx.diskRaw)}`;

    patchOverallGauge(document.getElementById('healthOverallGauge'), overall);
    const statusEl = document.getElementById('healthOverallStatus');
    statusEl.className = `tag-badge ${overallTone === 'ok' ? 'tag-ok' : (overallTone === 'warn' ? 'tag-warn' : 'tag-issue')}`;
    statusEl.textContent = overall >= 85 ? 'Optimal' : (overall >= 65 ? 'Good' : 'Needs Attention');
    document.getElementById('healthOptSummary').textContent = `Optimization score: ${optScore}%`;

    const gpuMetrics = resolveGpuMetrics(h.gpu, hw.gpu);
    const subRows = [
      {
        label: 'CPU',
        score: subs.cpu ?? 85,
        detail: `${h.cpu?.loadPct ?? 0}% load • Power: ${h.os?.powerPlan || sys.powerPlan || 'Balanced'}`
      },
      {
        label: 'GPU',
        score: subs.gpu ?? 85,
        detail: gpuMetrics.tempC !== null
          ? `${gpuMetrics.tempC.toFixed(1)}°C • ${gpuMetrics.vramUsedMB ?? 0}/${gpuMetrics.vramTotalMB ?? 0} MB VRAM`
          : (gpuMetrics.loadPct !== null
            ? `${Math.round(gpuMetrics.loadPct)}% PDH load • ${ctx.gpuShort}`
            : ctx.gpuShort)
      },
      {
        label: 'Memory',
        score: subs.memory ?? 85,
        detail: `${((h.memory?.usedMB || 0) / 1024).toFixed(1)} / ${((h.memory?.totalMB || ctx.ramTotalMB || 0) / 1024).toFixed(1)} GB (${h.memory?.usedPct ?? 0}% used)`
      },
      {
        label: 'Storage',
        score: subs.storage ?? 85,
        detail: `${h.storage?.healthStatus || hw.storage?.healthStatus || 'Healthy'} • ${h.storage?.usedPct ?? 0}% used on C:`
      },
      {
        label: 'Cleanliness',
        score: subs.cleanliness ?? 85,
        detail: `${h.os?.startupCount ?? 0} startup entries • Edge ${scanData.edge?.locked ? 'locked' : 'present'}`
      },
      {
        label: 'Privacy & Security',
        score: subs.privacy ?? 85,
        detail: `Defender: ${h.os?.defenderRunning ? 'Active' : 'Stopped'} • ${h.os?.rebootPending ? 'Reboot pending' : 'Up to date'}`
      }
    ];

    patchSubsystemsList(document.getElementById('healthSubsystemsList'), subRows);

    // Card 1: CPU
    const cpuLoad = Math.min(100, Math.max(0, Math.round(Number(h.cpu?.loadPct) || 0)));
    const cpuTone = cpuLoad >= 85 ? 'danger' : (cpuLoad >= 65 ? 'warn' : 'ok');
    const cpuClock = h.cpu?.clockMHz || hw.cpu?.maxClockMHz || h.cpu?.maxClockMHz || '--';
    const cpuMaxClock = h.cpu?.maxClockMHz || hw.cpu?.maxClockMHz || '--';
    const cpuCores = h.cpu?.cores || hw.cpu?.cores || '--';
    const cpuThreads = h.cpu?.threads || h.cpu?.threadCount || hw.cpu?.threads || '--';

    document.getElementById('healthCpuLoad').textContent = `${cpuLoad}%`;
    const cpuBadge = document.getElementById('healthCpuBadge');
    cpuBadge.className = `tag-badge ${cpuTone === 'ok' ? 'tag-ok' : (cpuTone === 'warn' ? 'tag-warn' : 'tag-issue')}`;
    cpuBadge.textContent = `${cpuClock} MHz`;

    patchInteractiveChart(document.getElementById('healthCpuChart'), 'cpu', healthHistory.cpu, {
      maxVal: 100,
      toneColor: 'var(--accent-text)',
      primaryLabel: 'CPU',
      formatValue: (v) => `${Math.round(v)}%`,
      formatAxis: (v) => `${Math.round(v)}%`,
      ariaLabel: `CPU load history, current ${cpuLoad} percent`,
      footerLeft: (stats) => stats
        ? `Min ${Math.round(stats.minV)}% · Avg ${Math.round(stats.avgV)}% · Peak ${Math.round(stats.maxV)}%`
        : 'Sampling...',
      footerRight: `${cpuCores}C / ${cpuThreads}T · ${h.cpu?.processCount || sys.processCount || '--'} procs`
    });
    renderPerCoreMatrix(h.cpu?.perCorePct);
    patchMetaGrid(document.getElementById('healthCpuMeta'), [
      ['Clock', `${cpuClock} / ${cpuMaxClock} MHz`],
      ['Topology', `${cpuCores} Cores / ${cpuThreads} Threads`],
      ['Uptime', formatUptime(h.cpu?.uptimeMinutes)],
      ['Power Plan', h.os?.powerPlan || sys.powerPlan || 'Balanced']
    ]);

    // Card 2: GPU
    const gpu = h.gpu || {};
    const gpuTone = gpuMetrics.tempC === null ? 'ok' : (gpuMetrics.tempC >= 85 ? 'danger' : (gpuMetrics.tempC >= 76 ? 'warn' : 'ok'));
    document.getElementById('healthGpuTemp').textContent = gpuMetrics.tempC !== null
      ? `${gpuMetrics.tempC.toFixed(1)}°C`
      : (gpuMetrics.loadPct !== null ? `${Math.round(gpuMetrics.loadPct)}%` : 'Active');
    const gpuBadge = document.getElementById('healthGpuBadge');
    gpuBadge.className = `tag-badge ${gpuTone === 'ok' ? 'tag-ok' : (gpuTone === 'warn' ? 'tag-warn' : 'tag-issue')}`;
    if (gpuMetrics.tempC !== null && gpuMetrics.loadPct !== null) {
      gpuBadge.textContent = `${Math.round(gpuMetrics.loadPct)}% Load`;
    } else if (gpuMetrics.isPdh) {
      gpuBadge.textContent = 'WDDM · PDH';
    } else {
      gpuBadge.textContent = hw.gpu?.isDiscrete === false ? 'iGPU · WDDM' : 'WDDM GPU';
    }

    const useTempPrimary = gpuMetrics.hasLiveSmi && healthHistory.gpuTemp.length > 0;
    const gpuPrimarySeries = useTempPrimary ? healthHistory.gpuTemp : healthHistory.gpuLoad;
    const gpuSecSeries = useTempPrimary && healthHistory.gpuLoad.length ? healthHistory.gpuLoad : null;
    const gpuLegendRight = useTempPrimary
      ? 'Solid: Temp · Dashed: Load'
      : (gpuMetrics.isPdh ? 'Windows PDH Engine Load' : ctx.gpuShort);

    patchInteractiveChart(document.getElementById('healthGpuChart'), 'gpu', gpuPrimarySeries, {
      maxVal: 100,
      toneColor: useTempPrimary ? toneColorVar(gpuTone) : 'var(--accent-text)',
      secondarySeries: gpuSecSeries,
      secondaryColor: 'var(--accent-text)',
      primaryLabel: useTempPrimary ? 'Temp' : 'Load',
      secondaryLabel: useTempPrimary ? 'Load' : '',
      formatValue: (v) => useTempPrimary ? `${v.toFixed(1)}°C` : `${Math.round(v)}%`,
      formatSecondaryValue: (v) => `${Math.round(v)}%`,
      formatAxis: (v) => `${Math.round(v)}${useTempPrimary ? '°' : '%'}`,
      ariaLabel: 'GPU thermal and utilization history',
      emptyText: 'WDDM active — live GPU utilization sensors unavailable',
      footerLeft: (stats) => stats
        ? (useTempPrimary
          ? `Min ${stats.minV.toFixed(0)}°C · Avg ${stats.avgV.toFixed(0)}°C · Peak ${stats.maxV.toFixed(0)}°C`
          : `Min ${Math.round(stats.minV)}% · Avg ${Math.round(stats.avgV)}% · Peak ${Math.round(stats.maxV)}%`)
        : 'No sensor history',
      footerRight: gpuLegendRight
    });
    renderGpuVramBar(gpuMetrics, hw.gpu);

    const powerStr = gpu.powerDrawW !== null && gpu.powerDrawW !== undefined
      ? `${gpu.powerDrawW}W / ${gpu.powerLimitW ?? '--'}W`
      : (gpu.powerLimitW ? `Limit ${gpu.powerLimitW}W` : (hw.gpu?.supportsHags ? 'HAGS Ready' : '--'));
    const clockOrRefresh = gpu.clockCoreMHz
      ? `${gpu.clockCoreMHz} / ${gpu.clockMemMHz ?? '--'} MHz`
      : (hw.gpu?.refreshHz ? `${hw.gpu.refreshHz} Hz display` : '--');

    patchMetaGrid(document.getElementById('healthGpuMeta'), [
      ['Adapter', ctx.gpuShort],
      [gpu.clockCoreMHz ? 'Clocks' : 'Display', clockOrRefresh],
      [gpu.fanPct !== null && gpu.fanPct !== undefined ? 'Fan Speed' : 'Power / HAGS',
        gpu.fanPct !== null && gpu.fanPct !== undefined ? `${gpu.fanPct}%` : powerStr],
      ['Driver', gpu.driverVersion || hw.gpu?.driverVersion || '--']
    ]);

    // Card 3: Memory
    const mem = h.memory || {};
    const memTotal = Math.max(1, Number(mem.totalMB || ctx.ramTotalMB) || 1);
    const memUsed = Math.max(0, Number(mem.usedMB) || 0);
    const rawMemUsedPct = typeof mem.usedPct === 'number' ? mem.usedPct : Math.round((memUsed / memTotal) * 100);
    const memUsedPct = Math.min(100, Math.max(0, Math.round(Number(rawMemUsedPct) || 0)));
    const memCacheMB = Math.max(0, Number(mem.cacheMB) || 0);
    const memCachePct = Math.min(Math.max(0, 100 - memUsedPct), (memCacheMB / memTotal) * 100);
    const memTone = memUsedPct >= 88 ? 'danger' : (memUsedPct >= 75 ? 'warn' : 'ok');

    document.getElementById('healthRamPct').textContent = `${memUsedPct}%`;
    const ramBadge = document.getElementById('healthRamBadge');
    ramBadge.className = `tag-badge ${memTone === 'ok' ? 'tag-ok' : (memTone === 'warn' ? 'tag-warn' : 'tag-issue')}`;
    ramBadge.textContent = `${(memUsed / 1024).toFixed(1)} / ${(memTotal / 1024).toFixed(1)} GB`;

    patchRamChartCard(document.getElementById('healthRamChart'), {
      memUsedPct,
      memCachePct,
      memUsed,
      memCacheMB,
      memFreeMB: Number(mem.freeMB) || 0,
      series: healthHistory.ram
    });

    const ramConfigValue = ctx.hw.ram?.configLabel
      || (ctx.ramSpeed
        ? `${ctx.ddrType ? `${ctx.ddrType}-` : ''}${ctx.ramSpeed}${ctx.ddrType ? '' : ' MHz'}`
        : '--');
    patchMetaGrid(document.getElementById('healthRamMeta'), [
      ['Available', `${((Number(mem.availableMB) || 0) / 1024).toFixed(1)} GB`],
      ['Non-Paged Pool', `${mem.nonPagedPoolMB ?? 0} MB`],
      ['Committed', `${((Number(mem.committedMB) || 0) / 1024).toFixed(1)} / ${((Number(mem.commitLimitMB) || 0) / 1024).toFixed(1)} GB`],
      ['Config', ramConfigValue]
    ]);
    renderTopProcsCardList(h.topProcesses || sys.topRamProcs);

    // Card 4: Storage & All Drives
    const st = h.storage || {};
    const stFree = Math.max(0, Number(st.freeBytes ?? sys.diskFree) || 0);
    const stJunk = Math.max(0, Number(st.junkBytes ?? h.os?.junkBytes) || 0);
    const stHealth = st.healthStatus || hw.storage?.healthStatus || 'Healthy';
    const stHealthy = String(stHealth) === 'Healthy';

    document.getElementById('healthDiskFree').textContent = `${formatBytes(stFree)} Free`;
    const diskBadge = document.getElementById('healthDiskBadge');
    diskBadge.className = `tag-badge ${stHealthy ? 'tag-ok' : 'tag-issue'}`;
    diskBadge.textContent = hw.storage?.osBusType ? `${stHealth} · ${hw.storage.osBusType}` : stHealth;

    renderDrivesList(st.drives || hw.storage?.drives, st, sys);

    const diskMaxVal = niceScaleMax(healthHistory.diskRead, healthHistory.diskWrite, 2);
    const peakWrite = healthHistory.diskWrite.length
      ? Math.max(...healthHistory.diskWrite.map((p) => Number(p.val) || 0))
      : 0;
    patchInteractiveChart(document.getElementById('healthDiskChart'), 'disk', healthHistory.diskRead, {
      maxVal: diskMaxVal,
      toneColor: 'var(--accent-text)',
      secondarySeries: healthHistory.diskWrite,
      secondaryColor: 'var(--warning)',
      primaryLabel: 'Read',
      secondaryLabel: 'Write',
      formatValue: formatRateMBps,
      formatSecondaryValue: formatRateMBps,
      formatAxis: (v) => (v >= 10 || v === 0 ? `${Math.round(v)}` : v.toFixed(1)),
      ariaLabel: 'Disk read and write throughput history in MB per second',
      footerLeft: (stats) => stats
        ? `Read Avg ${formatRateMBps(stats.avgV)} · Peak R ${formatRateMBps(stats.maxV)} / W ${formatRateMBps(peakWrite)}`
        : 'Sampling I/O...',
      footerRight: 'Solid: Read · Dashed: Write'
    });
    patchMetaGrid(document.getElementById('healthDiskMeta'), [
      ['OS Drive', formatCompactDisk(ctx.diskRaw)],
      ['Disk Active', `${st.activePct ?? 0}%`],
      ['Throughput', `R ${formatRateMBps(st.readMBps)} / W ${formatRateMBps(st.writeMBps)}`],
      ['Reclaimable', formatBytes(stJunk)]
    ]);

    // Card 5: Network Real-Time
    const net = h.network || {};
    const rxKBps = Number(net.rxKBps) || 0;
    const txKBps = Number(net.txKBps) || 0;
    const netConnType = hw.network?.connectionType || net.connectionType || net.status || 'Up';
    const netLinkSpeed = hw.network?.linkSpeed || net.linkSpeed || '--';

    document.getElementById('healthNetSpeed').textContent = `↓ ${formatRateKBps(rxKBps)} · ↑ ${formatRateKBps(txKBps)}`;
    const netBadge = document.getElementById('healthNetBadge');
    netBadge.className = `tag-badge ${/up|connected/i.test(String(net.status || hw.network?.status || 'Up')) ? 'tag-ok' : 'tag-warn'}`;
    netBadge.textContent = `${netConnType} · ${netLinkSpeed}`;

    const netMaxVal = niceScaleMax(healthHistory.netRx, healthHistory.netTx, 16);
    const peakTx = healthHistory.netTx.length
      ? Math.max(...healthHistory.netTx.map((p) => Number(p.val) || 0))
      : 0;
    patchInteractiveChart(document.getElementById('healthNetChart'), 'net', healthHistory.netRx, {
      maxVal: netMaxVal,
      toneColor: 'var(--accent-text)',
      secondarySeries: healthHistory.netTx,
      secondaryColor: 'var(--warning)',
      primaryLabel: 'Down',
      secondaryLabel: 'Up',
      formatValue: formatRateKBps,
      formatSecondaryValue: formatRateKBps,
      formatAxis: (v) => {
        if (v <= 0) return '0';
        if (v >= 1024) return `${(v / 1024).toFixed(v % 1024 === 0 ? 0 : 1)}M`;
        return `${Math.round(v)}K`;
      },
      ariaLabel: 'Network receive and transmit throughput history',
      footerLeft: (stats) => stats
        ? `Avg ↓ ${formatRateKBps(stats.avgV)} · Peak ↓ ${formatRateKBps(stats.maxV)} / ↑ ${formatRateKBps(peakTx)}`
        : 'Sampling network...',
      footerRight: 'Solid: Down (Rx) · Dashed: Up (Tx)'
    });
    patchMetaGrid(document.getElementById('healthNetMeta'), [
      ['Adapter', shortNicName(ctx.netAdapter)],
      ['Link', `${netConnType} (${netLinkSpeed})`],
      ['Download', formatRateKBps(rxKBps)],
      ['Upload', formatRateKBps(txKBps)]
    ]);

    // Card 6: Battery (laptops only)
    renderBatteryCard(hw, h);

    // Radar Chart
    patchRadarChart(document.getElementById('healthRadarChart'), subs);

    // Diagnostics Checklist (includes VBS / Core Isolation check)
    const unappliedPerf = (scanData.performance || []).filter((p) => p.recommended && !p.applied).length;
    const unappliedTweaks = (scanData.tweaks || []).filter((t) => t.recommended && !t.applied).length;
    const recEdgeCount = (scanData.edge?.components || []).filter((c) => c.recommended && c.installed).length;
    const recBloatCount = (scanData.bloat || []).filter((b) => b.recommended && b.installed).length;

    const vbsStatus = h.os?.vbsStatus ?? hw.os?.vbsStatus;
    const vbsLabel = h.os?.vbsLabel || hw.os?.vbsLabel || '';
    let vbsTone = 'ok';
    let vbsDetail = 'Virtualization-Based Security status unavailable.';
    let vbsBadge = '--';
    if (vbsStatus !== undefined && vbsStatus !== null || vbsLabel) {
      const vbsActive = typeof vbsStatus === 'boolean'
        ? vbsStatus
        : (typeof vbsStatus === 'number'
          ? vbsStatus > 0
          : !/off|disabled|not\s+enabled|none|^0$/i.test(String(vbsLabel || vbsStatus)));
      if (vbsActive) {
        vbsTone = 'warn';
        vbsDetail = `${vbsLabel || 'VBS / Memory Integrity enabled'} — hypervisor isolation adds ~5% latency overhead in games.`;
        vbsBadge = vbsLabel || 'Enabled';
      } else {
        vbsTone = 'ok';
        vbsDetail = `${vbsLabel || 'Disabled'} — zero hypervisor scheduling overhead for lower latency.`;
        vbsBadge = vbsLabel || 'Off';
      }
    }

    const diagItems = [
      {
        tone: h.os?.defenderRunning ? 'ok' : 'danger',
        title: 'Windows Security (Defender)',
        detail: h.os?.defenderRunning ? 'Real-time protection service is running.' : 'WinDefend service is not running.',
        jumpTab: null,
        jumpLabel: h.os?.defenderRunning ? 'Active' : 'Check OS'
      },
      {
        tone: vbsTone,
        title: 'VBS / Core Isolation (Memory Integrity)',
        detail: vbsDetail,
        jumpTab: null,
        jumpLabel: vbsBadge
      },
      {
        tone: stHealthy && (st.usedPct || 0) < 88 ? 'ok' : ((st.usedPct || 0) >= 92 || !stHealthy ? 'danger' : 'warn'),
        title: 'Drive Health & Free Headroom',
        detail: `${ctx.diskShort} reports ${stHealth} (${st.usedPct ?? 0}% full, ${formatBytes(stJunk)} cleanable).`,
        jumpTab: stJunk > 25 * 1024 * 1024 ? 'tab-space' : null,
        jumpLabel: stJunk > 25 * 1024 * 1024 ? 'Clean Junk' : 'Healthy'
      },
      {
        tone: gpuTone,
        title: 'GPU Thermal & Driver Headroom',
        detail: gpuMetrics.tempC !== null
          ? `${ctx.gpuShort} running at ${gpuMetrics.tempC.toFixed(1)}°C${gpu.fanPct !== null && gpu.fanPct !== undefined ? ` (fan ${gpu.fanPct}%)` : ''}.`
          : (gpuMetrics.loadPct !== null
            ? `${ctx.gpuShort} at ${Math.round(gpuMetrics.loadPct)}% PDH utilization.`
            : `${ctx.gpuShort} active (WDDM telemetry).`),
        jumpTab: null,
        jumpLabel: gpuMetrics.tempC === null ? (gpuMetrics.isPdh ? 'PDH Live' : 'WDDM') : (gpuMetrics.tempC >= 85 ? 'Hot' : (gpuMetrics.tempC >= 76 ? 'Warm' : 'Normal'))
      },
      {
        tone: h.os?.rebootPending ? 'warn' : 'ok',
        title: 'Windows Kernel & Update State',
        detail: h.os?.rebootPending
          ? 'A Windows restart is pending to finalize kernel/update changes.'
          : 'No pending system restart required.',
        jumpTab: null,
        jumpLabel: h.os?.rebootPending ? 'Reboot Pending' : 'Clean'
      },
      {
        tone: (h.os?.startupCount || 0) > 10 ? 'warn' : 'ok',
        title: 'Startup & Background Bloat',
        detail: `${h.os?.startupCount ?? 0} Run entries • ${recEdgeCount} Edge modules • ${recBloatCount} slop apps remaining.`,
        jumpTab: recEdgeCount > 0 ? 'tab-edge' : (recBloatCount > 0 ? 'tab-bloat' : null),
        jumpLabel: recEdgeCount > 0 ? 'Open Edge' : (recBloatCount > 0 ? 'Open Apps' : 'Clean')
      },
      {
        tone: unappliedPerf === 0 && unappliedTweaks === 0 ? 'ok' : 'warn',
        title: 'Adaptive Profile Optimization',
        detail: `${unappliedPerf} performance boosts & ${unappliedTweaks} privacy tweaks available.`,
        jumpTab: unappliedPerf > 0 ? 'tab-perf' : (unappliedTweaks > 0 ? 'tab-tweaks' : null),
        jumpLabel: unappliedPerf > 0 ? 'Optimize' : (unappliedTweaks > 0 ? 'Review Tweaks' : `${optScore}% Optimized`)
      }
    ];

    patchDiagList(document.getElementById('healthDiagList'), diagItems);
    applyStaggerIndices(document.querySelector('.health-charts-grid'));

    // Preserve active hover crosshair & tooltip seamlessly across 1Hz re-renders
    if (hoveredChart) {
      updateChartHoverOverlay(hoveredChart.chartId, hoveredChart.clientX);
    }
  }

  /* SSE 1Hz Stream Controller */
  function setStreamPill(mode) {
    const pill = document.getElementById('healthStreamPill');
    if (!pill) return;
    if (mode === 'live') {
      pill.className = 'stream-pill is-live';
      pill.textContent = 'LIVE 1Hz';
    } else if (mode === 'connecting') {
      pill.className = 'stream-pill is-connecting';
      pill.textContent = 'CONNECTING';
    } else if (mode === 'paused') {
      pill.className = 'stream-pill is-paused';
      pill.textContent = 'PAUSED';
    } else {
      pill.className = 'stream-pill is-snapshot';
      pill.textContent = 'SNAPSHOT';
    }
  }

  function closeTelemetryStream() {
    if (telemetryEventSource) {
      telemetryEventSource.close();
      telemetryEventSource = null;
    }
  }

  function handleTelemetryFrame(frame) {
    if (!frame || typeof frame !== 'object') return;
    setStreamPill('live');

    if (!scanData) {
      const tsMs = frame.timestamp ? Date.parse(frame.timestamp) : Date.now();
      const safeTs = Number.isFinite(tsMs) ? tsMs : Date.now();
      pushHistory(healthHistory.cpu, frame.cpu?.loadPct, safeTs, 100);
      pushHistory(healthHistory.ram, frame.memory?.usedPct, safeTs, 100);
      pushHistory(healthHistory.diskRead, frame.storage?.readMBps, safeTs);
      pushHistory(healthHistory.diskWrite, frame.storage?.writeMBps, safeTs);
      pushHistory(healthHistory.netRx, frame.network?.rxKBps, safeTs);
      pushHistory(healthHistory.netTx, frame.network?.txKBps, safeTs);
      updateLiveStripOnly(frame);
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
      const sampleMsText = typeof frame.sampleMs === 'number' ? ` (${Math.round(frame.sampleMs)}ms)` : '';
      lbl.textContent = `Live • ${new Date().toTimeString().slice(0, 8)}${sampleMsText}`;
    }

    updateTelemetryCounters();
    if (document.getElementById('tab-health')?.classList.contains('active')) {
      renderHealthTab();
    } else if (document.getElementById('tab-perf')?.classList.contains('active')) {
      renderTopRamPills();
    }
  }

  function syncHealthStream() {
    const liveChecked = Boolean(document.getElementById('chkHealthLive')?.checked);
    const isVisible = document.visibilityState === 'visible';

    if (!supportsLiveStream) {
      closeTelemetryStream();
      setStreamPill('snapshot');
      return;
    }

    if (liveChecked && isVisible) {
      if (telemetryEventSource && telemetryEventSource.readyState !== EventSource.CLOSED) {
        return;
      }

      setStreamPill('connecting');
      const es = new EventSource('/api/telemetry/stream');
      telemetryEventSource = es;

      const onFrameEvent = (e) => {
        if (!e?.data || e.data[0] !== '{') return;
        try {
          const parsed = JSON.parse(e.data);
          sseHasConnected = true;
          handleTelemetryFrame(parsed);
        } catch (_) {}
      };

      es.onopen = () => {
        sseHasConnected = true;
        setStreamPill('live');
      };
      es.onmessage = onFrameEvent;
      es.addEventListener('telemetry', onFrameEvent);

      es.onerror = () => {
        if (telemetryEventSource !== es) return;
        if (es.readyState === EventSource.CLOSED) {
          closeTelemetryStream();
          if (!sseHasConnected) {
            supportsLiveStream = false;
            const banner = document.getElementById('serverUpgradeBanner');
            if (banner) banner.hidden = false;
            setStreamPill('snapshot');
            const lbl = document.getElementById('healthLastUpdated');
            if (lbl) lbl.textContent = 'Snapshot mode';
          } else {
            setStreamPill('paused');
          }
        } else if (es.readyState === EventSource.CONNECTING) {
          setStreamPill('connecting');
        }
      };
    } else {
      closeTelemetryStream();
      setStreamPill('paused');
    }
  }

  async function checkServerCapabilities() {
    let info = null;
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      info = await res.json();
      const serverVersion = Number(info?.serverVersion) || 0;
      supportsLiveStream = Boolean(info?.ok && serverVersion >= 2);
      if (typeof info?.isAdmin === 'boolean') {
        serverIsAdmin = info.isAdmin;
        if (!scanData) updateAdminBanner(info.isAdmin);
      }
      const inlineToken = info?.sessionToken || info?.token || '';
      if (inlineToken) sessionToken = String(inlineToken);
    } catch (_) {
      supportsLiveStream = false;
    }

    await ensureSessionToken();

    const banner = document.getElementById('serverUpgradeBanner');
    if (banner) {
      banner.hidden = supportsLiveStream;
    }

    if (!supportsLiveStream) {
      const lbl = document.getElementById('healthLastUpdated');
      if (lbl && lbl.textContent === 'Snapshot loaded') {
        lbl.textContent = 'Snapshot mode (upgrade server for 1Hz)';
      }
    }

    syncHealthStream();
  }

  /**
   * Relaunch the backend via POST /api/relaunch-admin and poll /api/health until ready.
   */
  async function relaunchAndPollHealth({
    btn,
    setLabel,
    idleText,
    busyText,
    timerKey,
    maxAttempts = 10,
    isReady,
    onReady
  }) {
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
              updateAdminBanner(info.isAdmin);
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
      idleText: 'Enable 1Hz Live Stream',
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
    const labelEl = document.getElementById('btnElevateAdminText');
    return relaunchAndPollHealth({
      btn,
      setLabel: (txt) => { if (labelEl) labelEl.textContent = txt; },
      idleText: 'Elevate WinPurge',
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

  function renderAll() {
    renderProfileSection();
    renderPerfTab();
    renderEdgeTab();
    renderSpaceTab();
    renderBloatTab();
    renderTweaksTab();
    renderHealthTab();
    updateTelemetryCounters();
  }

  /* RAM Flush */
  async function flushRamNow() {
    const btnTop = document.getElementById('btnFlushRamTop');
    const btnTopText = document.getElementById('btnFlushRamTopText');
    const btnPanel = document.getElementById('btnFlushRamPanel');
    const btnPanelText = document.getElementById('btnFlushRamPanelText');
    const btnHealth = document.getElementById('btnFlushRamHealth');
    const btnHealthText = document.getElementById('btnFlushRamHealthText');

    if (flushResetTimer) {
      clearTimeout(flushResetTimer);
      flushResetTimer = null;
    }

    btnTop.disabled = true;
    btnPanel.disabled = true;
    if (btnHealth) btnHealth.disabled = true;
    btnTopText.textContent = 'Freeing...';
    btnPanelText.textContent = 'Freeing...';
    if (btnHealthText) btnHealthText.textContent = 'Freeing...';

    try {
      const res = await apiPost('/api/flush-ram', {});
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);

      if (scanData && scanData.system) {
        if (data.usedAfterMB !== undefined) scanData.system.ramUsedMB = data.usedAfterMB;
        if (data.freeAfterMB !== undefined) scanData.system.ramFreeMB = data.freeAfterMB;
        if (data.procsAfter !== undefined) scanData.system.processCount = data.procsAfter;
        if (scanData.health && scanData.health.memory) {
          if (data.usedAfterMB !== undefined) scanData.health.memory.usedMB = data.usedAfterMB;
          if (data.freeAfterMB !== undefined) scanData.health.memory.freeMB = data.freeAfterMB;
          const total = Math.max(1, Number(scanData.health.memory.totalMB) || 1);
          scanData.health.memory.usedPct = Math.min(100, Math.max(0, Math.round((scanData.health.memory.usedMB / total) * 100)));
          recomputeLiveSubsystems();
          recordHealthSnapshot(scanData.health, new Date().toISOString());
        }
        renderPerfTab();
        renderHealthTab();
        updateTelemetryCounters();
      }

      const label = data.freedMB > 0 ? `+${data.freedMB} MB freed` : `Trimmed ${data.trimmedProcs}`;
      btnTopText.textContent = label;
      btnPanelText.textContent = label;
      if (btnHealthText) btnHealthText.textContent = label;
      triggerFlushPulse();
    } catch (_) {
      btnTopText.textContent = 'Failed';
      btnPanelText.textContent = 'Failed';
      if (btnHealthText) btnHealthText.textContent = 'Failed';
    } finally {
      btnTop.disabled = false;
      btnPanel.disabled = false;
      if (btnHealth) btnHealth.disabled = false;
      flushResetTimer = setTimeout(() => {
        btnTopText.textContent = 'Free RAM';
        btnPanelText.textContent = 'Free RAM';
        if (btnHealthText) btnHealthText.textContent = 'Free RAM';
      }, 3500);
    }
  }

  /* System Scan */
  async function loadSystemScan(force = false) {
    const btnRescan = document.getElementById('btnRescan');
    const btnRescanText = document.getElementById('btnRescanText');
    const btnHealthRefresh = document.getElementById('btnRefreshHealth');
    const btnHealthRefreshText = document.getElementById('btnRefreshHealthText');
    btnRescan.disabled = true;
    btnRescanText.textContent = 'Scanning';
    if (btnHealthRefresh) btnHealthRefresh.disabled = true;
    if (btnHealthRefreshText) btnHealthRefreshText.textContent = 'Scanning...';

    try {
      const res = await fetch(`/api/scan${force ? '?refresh=1' : ''}`);
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      scanData = data;
      if (scanData.health) {
        recordHealthSnapshot(scanData.health, scanData.timestamp);
        const lbl = document.getElementById('healthLastUpdated');
        if (lbl && !telemetryEventSource) {
          lbl.textContent = `Updated • ${new Date().toTimeString().slice(0, 8)}`;
        }
      }
      if (!initialDefaultsApplied) {
        initialDefaultsApplied = true;
        applyRecommendedDefaults();
      } else {
        pruneCompletedSelections();
        renderAll();
      }
      triggerScanPulse();
    } catch (err) {
      document.getElementById('sysOsLabel').textContent = `Scan error: ${err.message}`;
    } finally {
      btnRescan.disabled = false;
      btnRescanText.textContent = 'Rescan';
      if (btnHealthRefresh) btnHealthRefresh.disabled = false;
      if (btnHealthRefreshText) btnHealthRefreshText.textContent = 'Refresh';
    }
  }

  /* Execution Log Dialog */
  function openConsole() {
    const dlg = document.getElementById('consoleModal');
    if (!dlg.open) dlg.showModal();
  }

  function appendConsoleLog(evt) {
    const list = document.getElementById('consoleLogList');
    const row = document.createElement('div');
    const type = evt.type || 'info';
    row.className = `log-line log-${type}`;
    row.innerHTML = `
      <span class="log-ts">${escapeHtml(evt.ts || '--:--:--')}</span>
      <span class="log-badge">${escapeHtml(type.toUpperCase())}</span>
      <span class="log-msg">${escapeHtml(evt.msg || '')}</span>
    `;
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;

    if (typeof evt.progress === 'number') {
      document.getElementById('consoleProgressBar').value = Math.min(100, Math.max(0, evt.progress));
    }
    if (typeof evt.freedBytes === 'number') {
      document.getElementById('consoleFreedVal').textContent = formatBytes(evt.freedBytes);
    }
  }

  function showConsoleNotice(title, msg) {
    openConsole();
    setConsoleNavActive(false);
    document.getElementById('consoleTitle').textContent = title;
    document.getElementById('consolePulse').classList.remove('running');
    const modeTag = document.getElementById('consoleModeTag');
    modeTag.className = 'status-badge status-ok';
    modeTag.textContent = 'UP TO DATE';
    document.getElementById('consoleProgressBar').value = 100;
    document.getElementById('consoleFreedVal').textContent = '0 MB';
    document.getElementById('consoleLogList').innerHTML = '';
    appendConsoleLog({
      ts: new Date().toTimeString().slice(0, 8),
      type: 'done',
      msg
    });
  }

  async function runJobInConsole(title, dryRun, requestFn) {
    if (activeJobTimer) {
      clearInterval(activeJobTimer);
      activeJobTimer = null;
    }

    openConsole();
    const modeTag = document.getElementById('consoleModeTag');
    document.getElementById('consoleTitle').textContent = title;
    document.getElementById('consoleLogList').innerHTML = '';
    document.getElementById('consoleProgressBar').value = 2;
    document.getElementById('consoleFreedVal').textContent = '0 MB';
    document.getElementById('consolePulse').classList.add('running');
    setConsoleNavActive(true);
    modeTag.className = 'status-badge';
    modeTag.textContent = dryRun ? 'DRY-RUN' : 'RUNNING';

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
            document.getElementById('consolePulse').classList.remove('running');
            setConsoleNavActive(false);
            const isAdmin = Boolean(
              jData.isAdmin ??
              data?.isAdmin ??
              scanData?.system?.isAdmin ??
              serverIsAdmin
            );
            if (jData.error) {
              modeTag.className = 'status-badge status-danger';
              modeTag.textContent = 'FAILED';
            } else if (hasErrors || hasWarnings) {
              modeTag.className = 'status-badge status-warn';
              modeTag.textContent = isAdmin
                ? 'PARTIALLY COMPLETED (PENDING REBOOT)'
                : 'NEEDS ADMIN / PARTIAL';
            } else {
              modeTag.className = 'status-badge status-ok';
              modeTag.textContent = 'COMPLETED';
            }
            document.getElementById('consoleProgressBar').value = 100;
            await loadSystemScan(true);
          }
        } catch (pollErr) {
          console.error('Poll error:', pollErr);
        }
      }, 250);
    } catch (err) {
      document.getElementById('consolePulse').classList.remove('running');
      setConsoleNavActive(false);
      modeTag.className = 'status-badge status-danger';
      modeTag.textContent = 'FAILED';
      appendConsoleLog({
        ts: new Date().toTimeString().slice(0, 8),
        type: 'error',
        msg: `Execution failed: ${err.message}`,
        progress: 100
      });
    }
  }

  async function executePayload(customSets = null, consoleTitle = 'Execution Log') {
    const dryRun = Boolean(document.getElementById('chkDryRun')?.checked);
    const createRestorePoint = Boolean(document.getElementById('chkRestorePoint')?.checked);
    const showTerminal = Boolean(document.getElementById('chkShowTerminal')?.checked);

    const payload = {
      dryRun,
      createRestorePoint,
      showTerminal,
      params: (scanData?.profile?.params && typeof scanData.profile.params === 'object') ? scanData.profile.params : {},
      edge: customSets?.edge ? Array.from(customSets.edge) : Array.from(selected.edge),
      space: customSets?.space ? Array.from(customSets.space) : Array.from(selected.space),
      bloat: customSets?.bloat ? Array.from(customSets.bloat) : Array.from(selected.bloat),
      performance: customSets?.performance ? Array.from(customSets.performance) : Array.from(selected.performance),
      tweaks: customSets?.tweaks ? Array.from(customSets.tweaks) : Array.from(selected.tweaks)
    };

    const totalCount =
      payload.edge.length +
      payload.space.length +
      payload.bloat.length +
      payload.performance.length +
      payload.tweaks.length;
    if (totalCount === 0) return;

    await runJobInConsole(consoleTitle, dryRun, () => apiPost('/api/execute', payload));
  }

  async function runBestConfig(options = {}) {
    const dryRun = Boolean(document.getElementById('chkDryRun')?.checked);
    const createRestorePoint = Boolean(document.getElementById('chkRestorePoint')?.checked);
    const showTerminal = Boolean(document.getElementById('chkShowTerminal')?.checked);
    const profile = scanData?.profile;
    const profileArgs = {};
    if (Array.isArray(profile?.recommendedPerfIds) && profile.recommendedPerfIds.length > 0) {
      profileArgs.performance = profile.recommendedPerfIds;
    }
    if (Array.isArray(profile?.recommendedTweakIds) && profile.recommendedTweakIds.length > 0) {
      profileArgs.tweaks = profile.recommendedTweakIds;
    }
    const body = { dryRun, createRestorePoint, showTerminal, ...profileArgs, ...options };
    const title = options.includeSpace || options.includeEdge || options.includeBloat
      ? 'Full PC Optimization & Cleanup'
      : (profile?.name ? `Apply Profile: ${profile.name}` : 'Best Hardware & Efficiency Config');

    await runJobInConsole(title, dryRun, () => apiPost('/api/best-config', body));
  }

  function makeEmptySets(overrides) {
    return {
      edge: new Set(),
      space: new Set(),
      bloat: new Set(),
      performance: new Set(),
      tweaks: new Set(),
      ...overrides
    };
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    syncAllStaticSwitches();
    initDialogFallbacks();
    initSafetyPopover();
    updateSafetySummaryBadge();
    applyStaggerIndices(document.querySelector('.domain-matrix'));
    initChartHoverDelegation();

    initTablistKeyboardNav(document.getElementById('mainNavTabs'), '.nav-tab', (el) => el.dataset.tab, switchTab);

    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', (e) => switchTab(btn.dataset.tab, { focusHeading: e.detail === 0 }));
    });

    document.getElementById('btnThemeToggle').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      applyTheme(next);
    });
    window.addEventListener('storage', (e) => {
      if (e.key === 'winpurge-theme') {
        applyTheme(e.newValue === 'light' ? 'light' : 'dark');
      }
    });

    document.getElementById('adminBadge')?.addEventListener('click', () => {
      if ((scanData?.system?.isAdmin ?? serverIsAdmin) !== false) return;
      elevateAdminNow();
    });
    document.getElementById('btnElevateAdmin')?.addEventListener('click', elevateAdminNow);
    document.getElementById('btnUpgradeServer').addEventListener('click', triggerServerUpgrade);

    document.getElementById('btnFlushRamTop').addEventListener('click', flushRamNow);
    document.getElementById('btnFlushRamPanel').addEventListener('click', flushRamNow);
    document.getElementById('btnFlushRamHealth').addEventListener('click', flushRamNow);
    document.getElementById('btnOpenHealthFromOverview').addEventListener('click', (e) => switchTab('tab-health', { focusHeading: e.detail === 0 }));
    document.getElementById('btnRefreshHealth').addEventListener('click', () => loadSystemScan(true));
    document.getElementById('chkHealthLive').addEventListener('change', (e) => {
      syncSwitchControl(e.target);
      syncHealthStream();
    });
    document.addEventListener('visibilitychange', syncHealthStream);
    window.addEventListener('beforeunload', closeTelemetryStream);

    document.getElementById('healthDiagList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-jump-tab]');
      if (btn && btn.dataset.jumpTab) {
        switchTab(btn.dataset.jumpTab, { focusHeading: e.detail === 0 });
      }
    });
    document.getElementById('btnRescan').addEventListener('click', () => loadSystemScan(true));
    document.getElementById('btnOpenConsole').addEventListener('click', openConsole);

    const consoleDialog = document.getElementById('consoleModal');
    document.getElementById('btnCloseConsole').addEventListener('click', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeTopLayer(consoleDialog);
      }
    });
    consoleDialog.addEventListener('cancel', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeTopLayer(consoleDialog);
      }
    });

    const revertDialog = document.getElementById('revertConfirmDialog');
    document.getElementById('btnRevertDefaults').addEventListener('click', () => {
      revertDialog.returnValue = '';
      revertDialog.showModal();
    });
    revertDialog.addEventListener('close', () => {
      const choice = revertDialog.returnValue;
      revertDialog.returnValue = '';
      if (choice !== 'confirm') return;
      const dryRun = Boolean(document.getElementById('chkDryRun')?.checked);
      const showTerminal = Boolean(document.getElementById('chkShowTerminal')?.checked);
      runJobInConsole('Restore Windows Defaults', dryRun, () =>
        apiPost('/api/revert', { dryRun, showTerminal })
      );
    });

    // Overview 1-Click Actions
    document.getElementById('btnOptimizeEverythingNow').addEventListener('click', () => {
      const includeWebView2 = Boolean(document.getElementById('chkHomeIncludeWebView2')?.checked);
      runBestConfig({
        includeEdge: true,
        includeWebView2,
        includeSpace: true,
        includeBloat: true
      });
    });

    document.getElementById('btnApplyProfileTop').addEventListener('click', () => {
      runBestConfig();
    });

    document.getElementById('btnOneClickBestConfig').addEventListener('click', () => {
      runBestConfig();
    });

    document.getElementById('chkHomeIncludeWebView2').addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked);
      syncSwitchControl(e.target);
      if (checked) {
        selected.edge.add('edge-webview2');
      } else {
        selected.edge.delete('edge-webview2');
      }
      renderEdgeTab();
      updateTelemetryCounters();
    });

    document.getElementById('btnOneClickCleanSpace').addEventListener('click', () => {
      if (!scanData) return;
      const spaceIds = new Set();
      (scanData.space || []).forEach((s) => {
        if ((Number(s.size) || 0) > 0) spaceIds.add(s.id);
      });
      if (spaceIds.size === 0) {
        showConsoleNotice('Disk Cleanup', 'All tracked temporary folders and shader caches are already clean.');
        return;
      }
      executePayload(makeEmptySets({ space: spaceIds }), 'Clean All Junk');
    });

    document.getElementById('btnOneClickRemoveEdge').addEventListener('click', () => {
      if (!scanData) return;
      const edgeIds = new Set();
      (scanData.edge?.components || []).forEach((c) => {
        if (c.installed && c.recommended) edgeIds.add(c.id);
      });
      if (document.getElementById('chkHomeIncludeWebView2')?.checked) {
        edgeIds.add('edge-webview2');
      } else {
        edgeIds.delete('edge-webview2');
      }
      if (edgeIds.size === 0) {
        showConsoleNotice('Microsoft Edge', 'Microsoft Edge components are already removed.');
        return;
      }
      executePayload(makeEmptySets({ edge: edgeIds }), 'Remove Microsoft Edge');
    });

    document.getElementById('btnOneClickRemoveBloat').addEventListener('click', () => {
      if (!scanData) return;
      const bloatIds = new Set();
      (scanData.bloat || []).forEach((b) => {
        if (b.installed && b.recommended) bloatIds.add(b.id);
      });
      if (bloatIds.size === 0) {
        showConsoleNotice('Windows Bloatware', 'All recommended bloatware apps are already removed.');
        return;
      }
      executePayload(makeEmptySets({ bloat: bloatIds }), 'Remove Windows Slop');
    });

    document.getElementById('btnCustomizePerf').addEventListener('click', (e) => switchTab('tab-perf', { focusHeading: e.detail === 0 }));
    document.getElementById('btnCustomizeSpace').addEventListener('click', (e) => switchTab('tab-space', { focusHeading: e.detail === 0 }));
    document.getElementById('btnCustomizeEdge').addEventListener('click', (e) => switchTab('tab-edge', { focusHeading: e.detail === 0 }));
    document.getElementById('btnCustomizeBloat').addEventListener('click', (e) => switchTab('tab-bloat', { focusHeading: e.detail === 0 }));

    // Performance Filters & Apply
    document.querySelectorAll('#perfCategoryPills .filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        activePerfCategory = btn.dataset.pcat;
        document.querySelectorAll('#perfCategoryPills .filter-pill').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderPerfTab();
      });
    });

    document.getElementById('btnApplyPerfNow').addEventListener('click', () => {
      if (!scanData) return;
      if (selected.performance.size === 0) {
        (scanData.performance || []).forEach((p) => {
          if (!p.applied && p.recommended) selected.performance.add(p.id);
        });
        renderPerfTab();
        updateTelemetryCounters();
      }
      if (selected.performance.size === 0) {
        showConsoleNotice('Performance', 'All recommended hardware optimizations are already active.');
        return;
      }
      executePayload(makeEmptySets({ performance: selected.performance }), 'Apply Performance Optimizations');
    });

    // Edge Tab Apply
    document.getElementById('btnNukeEdgeNow').addEventListener('click', () => {
      if (!scanData) return;
      if (selected.edge.size === 0 && scanData.edge?.components) {
        scanData.edge.components.forEach((c) => {
          if (c.recommended) selected.edge.add(c.id);
        });
        renderEdgeTab();
        updateTelemetryCounters();
      }
      if (selected.edge.size === 0) {
        showConsoleNotice('Microsoft Edge', 'Select at least one Edge component to remove.');
        return;
      }
      executePayload(makeEmptySets({ edge: selected.edge }), 'Remove Microsoft Edge');
    });

    // Space Tab Apply
    document.getElementById('btnSelectAllSpace').addEventListener('click', () => {
      (scanData?.space || []).forEach((s) => {
        if ((Number(s.size) || 0) > 0) selected.space.add(s.id);
      });
      renderSpaceTab();
      updateTelemetryCounters();
    });

    document.getElementById('btnCleanSpaceNow').addEventListener('click', () => {
      if (!scanData) return;
      if (selected.space.size === 0) {
        (scanData.space || []).forEach((s) => {
          if ((Number(s.size) || 0) > 0) selected.space.add(s.id);
        });
        renderSpaceTab();
        updateTelemetryCounters();
      }
      if (selected.space.size === 0) {
        showConsoleNotice('Disk Cleanup', 'No reclaimable cache folders found.');
        return;
      }
      executePayload(makeEmptySets({ space: selected.space }), 'Disk Cleanup');
    });

    // Bloatware Apps & Privacy & System UI Tabs
    document.getElementById('bloatSearchInput').addEventListener('input', (e) => {
      bloatSearchQuery = e.target.value.trim();
      renderBloatTab();
    });

    document.getElementById('chkShowInstalledOnly').addEventListener('change', (e) => {
      syncSwitchControl(e.target);
      showInstalledOnly = e.target.checked;
      renderBloatTab();
    });

    document.querySelectorAll('#bloatCategoryPills .filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeBloatCategory = btn.dataset.cat;
        document.querySelectorAll('#bloatCategoryPills .filter-pill').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderBloatTab();
      });
    });

    document.getElementById('btnSelectAllBloat')?.addEventListener('click', () => {
      if (!scanData) return;
      getFilteredBloatItems().forEach((b) => {
        if (b.installed) selected.bloat.add(b.id);
      });
      renderBloatTab();
      updateTelemetryCounters();
    });

    document.getElementById('btnRemoveSelectedBloat')?.addEventListener('click', () => {
      if (!scanData) return;
      if (selected.bloat.size === 0) {
        (scanData.bloat || []).forEach((b) => {
          if (b.installed && b.recommended) selected.bloat.add(b.id);
        });
        renderBloatTab();
        updateTelemetryCounters();
      }
      if (selected.bloat.size === 0) {
        showConsoleNotice('Bloatware Apps', 'No removable bloatware apps selected or found.');
        return;
      }
      executePayload(makeEmptySets({ bloat: selected.bloat }), 'Remove Selected Apps');
    });

    document.getElementById('btnSelectUnappliedTweaks').addEventListener('click', () => {
      selected.tweaks.clear();
      (scanData?.tweaks || []).forEach((t) => {
        if (!t.applied) selected.tweaks.add(t.id);
      });
      renderTweaksTab();
      updateTelemetryCounters();
    });

    document.getElementById('btnSelectAllTweaks').addEventListener('click', () => {
      (scanData?.tweaks || []).forEach((t) => selected.tweaks.add(t.id));
      renderTweaksTab();
      updateTelemetryCounters();
    });

    document.getElementById('btnApplyTweaksNow').addEventListener('click', () => {
      if (!scanData) return;
      if (selected.tweaks.size === 0) {
        (scanData.tweaks || []).forEach((t) => {
          if (!t.applied && t.recommended) selected.tweaks.add(t.id);
        });
        renderTweaksTab();
        updateTelemetryCounters();
      }
      if (selected.tweaks.size === 0) {
        showConsoleNotice('Privacy & System UI', 'All recommended privacy tweaks are already active.');
        return;
      }
      executePayload(makeEmptySets({ tweaks: selected.tweaks }), 'Apply Privacy & UI Tweaks');
    });

    // Safety Options Popover & Contextual Queue Dock
    document.getElementById('chkRestorePoint').addEventListener('change', (e) => {
      syncSwitchControl(e.target);
      updateSafetySummaryBadge();
    });
    document.getElementById('chkShowTerminal').addEventListener('change', (e) => {
      syncSwitchControl(e.target);
      updateSafetySummaryBadge();
    });
    document.getElementById('chkDryRun').addEventListener('change', (e) => {
      syncSwitchControl(e.target);
      updateSafetySummaryBadge();
      updateTelemetryCounters();
    });
    document.getElementById('btnClearSelectionQueue')?.addEventListener('click', clearSelectionQueue);
    document.getElementById('btnExecuteAll').addEventListener('click', () => executePayload());

    checkServerCapabilities();
    loadSystemScan(false);
  });
})();
