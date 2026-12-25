/**
 * Manifest V3 Service Worker (background.js)
 *
 * Central authority for:
 * - Global `enginePaused` state (shared across lichess.org and chess.com)
 * - Validated `policyOverrides` merged over canonical `DEFAULT_POLICY`
 * - Per-tab normalized board snapshots
 * - Authoritative `engineAllowed` recomputation using canonical `policy.js`
 * - Blocking `OFFSCREEN_ANALYZE` / `OFFSCREEN_RESTART` and sending `OFFSCREEN_STOP`
 *   whenever `engineAllowed === false`
 * - Clearing/suppressing stale engine output and updating action badges
 */

import './policy.js';

const {
  POLICY_CONFIG,
  DEFAULT_POLICY,
  SUPPORTED_SITES,
  NON_OVERRIDABLE_MODES,
  resolveSiteFromUrl,
  isSupportedUrl,
  getSiteModeKeys,
  sanitizePolicyOverrides,
  buildEffectivePolicy,
  computeEngineAllowed,
} = globalThis.ChessAnalyzerPolicy;

const SUPPORTED_TAB_PATTERNS = Object.freeze([
  '*://*.lichess.org/*',
  '*://*.chess.com/*',
]);

const USER_PREFERENCE_DEFAULTS = Object.freeze({
  depth: 16,
  multiPv: 3,
  panelVisible: true,
  panelMinimized: false,
  panelPosition: null, // { top, left }
  panelSize: null, // { width, height }
  enginePaused: false, // Global pause shared across lichess.org and chess.com
  policyOverrides: Object.freeze({ lichess: Object.freeze({}), chesscom: Object.freeze({}) }),
});

const tabStates = new Map();
const tabEngineSnapshots = new Map();
let activeAnalysisTabId = null;
let enginePaused = false;
let policyOverrides = { lichess: {}, chesscom: {} };
let runtimeHydrated = false;
let latestEngineStatus = 'idle';
let offscreenCreatePromise = null;

function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
}

function cloneOverrides(raw) {
  const clean = sanitizePolicyOverrides(raw);
  return {
    lichess: { ...clean.lichess },
    chesscom: { ...clean.chesscom },
  };
}

function countOverrides(overrides = policyOverrides) {
  let count = 0;
  for (const site of SUPPORTED_SITES) {
    if (overrides?.[site] && typeof overrides[site] === 'object') {
      count += Object.keys(overrides[site]).length;
    }
  }
  return count;
}

function getEffectiveConfig() {
  return POLICY_CONFIG;
}

function buildPublicSettings(stored = {}) {
  const depth = Math.max(8, Math.min(24, Number(stored.depth) || USER_PREFERENCE_DEFAULTS.depth));
  const multiPv = Math.max(1, Math.min(5, Number(stored.multiPv) || USER_PREFERENCE_DEFAULTS.multiPv));
  const panelVisible = stored.panelVisible !== false;
  const panelMinimized = Boolean(stored.panelMinimized);
  const panelPosition =
    stored.panelPosition &&
    typeof stored.panelPosition.left === 'number' &&
    typeof stored.panelPosition.top === 'number'
      ? { left: stored.panelPosition.left, top: stored.panelPosition.top }
      : null;
  const panelSize =
    stored.panelSize &&
    typeof stored.panelSize.width === 'number' &&
    typeof stored.panelSize.height === 'number'
      ? { width: stored.panelSize.width, height: stored.panelSize.height }
      : null;

  const cleanOverrides = cloneOverrides(policyOverrides);
  const config = getEffectiveConfig();
  const effectivePolicy = buildEffectivePolicy(cleanOverrides, config);

  return {
    depth,
    multiPv,
    panelVisible,
    panelMinimized,
    panelPosition,
    panelSize,
    enginePaused: Boolean(enginePaused),
    policyOverrides: cleanOverrides,
    policyConfig: effectivePolicy.config,
    effectivePolicy,
    policy: effectivePolicy.values,
  };
}

async function getSettings() {
  const stored = await chrome.storage.local.get(USER_PREFERENCE_DEFAULTS);
  if (!runtimeHydrated) {
    enginePaused = Boolean(stored.enginePaused);
    policyOverrides = cloneOverrides(stored.policyOverrides);
    runtimeHydrated = true;
  }
  return buildPublicSettings(stored);
}

async function saveSettings(partial = {}) {
  await getSettings();
  const sanitized = {};

  if (hasOwn(partial, 'depth')) {
    sanitized.depth = Math.max(8, Math.min(24, Number(partial.depth) || USER_PREFERENCE_DEFAULTS.depth));
  }
  if (hasOwn(partial, 'multiPv')) {
    sanitized.multiPv = Math.max(1, Math.min(5, Number(partial.multiPv) || USER_PREFERENCE_DEFAULTS.multiPv));
  }
  if (hasOwn(partial, 'panelVisible')) {
    sanitized.panelVisible = Boolean(partial.panelVisible);
  }
  if (hasOwn(partial, 'panelMinimized')) {
    sanitized.panelMinimized = Boolean(partial.panelMinimized);
  }
  if (hasOwn(partial, 'panelPosition')) {
    const pos = partial.panelPosition;
    sanitized.panelPosition =
      pos && typeof pos.left === 'number' && typeof pos.top === 'number'
        ? { left: Math.round(pos.left), top: Math.round(pos.top) }
        : null;
  }
  if (hasOwn(partial, 'panelSize')) {
    const size = partial.panelSize;
    sanitized.panelSize =
      size && typeof size.width === 'number' && typeof size.height === 'number'
        ? { width: Math.round(size.width), height: Math.round(size.height) }
        : null;
  }
  if (hasOwn(partial, 'enginePaused')) {
    enginePaused = Boolean(partial.enginePaused);
    runtimeHydrated = true;
    sanitized.enginePaused = enginePaused;
  }

  // Policy overrides are strictly routed through UPDATE_POLICY_OVERRIDES / RESET_POLICY_OVERRIDES.
  await chrome.storage.local.set(sanitized);
  const stored = await chrome.storage.local.get(USER_PREFERENCE_DEFAULTS);
  const next = buildPublicSettings(stored);
  await broadcastToSupportedTabs({ type: 'SETTINGS_UPDATED', settings: next });
  return next;
}

function mergePolicyOverrides(rawPartial) {
  const config = getEffectiveConfig();
  const allowOverrides =
    config.ALLOW_UI_OVERRIDES === true && config.LOCK_MODE_FLAGS !== true;
  const lockedModes = Array.isArray(config.LOCKED_MODES) ? config.LOCKED_MODES : [];
  const next = cloneOverrides(policyOverrides);
  const blocked = [];

  if (!rawPartial || typeof rawPartial !== 'object') {
    return { next, blocked: ['invalid_payload'] };
  }

  for (const site of SUPPORTED_SITES) {
    if (!hasOwn(rawPartial, site)) continue;
    const sitePatch = rawPartial[site];
    if (!sitePatch || typeof sitePatch !== 'object') {
      blocked.push(`${site}:invalid_site_object`);
      continue;
    }

    const overridableKeys = getSiteModeKeys(site, { includeSafetyModes: false });
    for (const [key, value] of Object.entries(sitePatch)) {
      const flagPath = `${site}.${key}`;
      if (NON_OVERRIDABLE_MODES.includes(key) || !overridableKeys.includes(key)) {
        blocked.push(flagPath);
        continue;
      }
      if (!allowOverrides || lockedModes.includes(flagPath)) {
        blocked.push(flagPath);
        continue;
      }
      if (value === null) {
        delete next[site][key];
        continue;
      }
      if (typeof value !== 'boolean') {
        blocked.push(flagPath);
        continue;
      }
      // Remove override if explicitly set back to default value so provenance cleanly reads `default`.
      if (value === DEFAULT_POLICY[site][key]) {
        delete next[site][key];
      } else {
        next[site][key] = value;
      }
    }
  }

  return { next: cloneOverrides(next), blocked };
}

function resolveAuthoritativeSite(state, tabUrl) {
  const fromTabUrl = resolveSiteFromUrl(tabUrl);
  if (fromTabUrl !== 'unknown') return fromTabUrl;
  const fromStateUrl = resolveSiteFromUrl(state?.url);
  if (fromStateUrl !== 'unknown') return fromStateUrl;
  if (state?.site && SUPPORTED_SITES.includes(state.site)) return state.site;
  return 'unknown';
}

function evaluateStateGate(state, tabUrl) {
  const site = resolveAuthoritativeSite(state, tabUrl);
  const config = getEffectiveConfig();
  if (!state || !state.boardDetected) {
    return computeEngineAllowed({
      site,
      modeKey: state?.modeKey || 'unknown',
      boardDetected: false,
      enginePaused,
      overrides: policyOverrides,
      config,
    });
  }
  return computeEngineAllowed({
    site,
    modeKey: state.modeKey || 'unknown',
    boardDetected: true,
    fen: state.fen,
    invalidPosition: Boolean(state.invalidPosition),
    isCheckmate: Boolean(state.isCheckmate),
    isStalemate: Boolean(state.isStalemate),
    isDraw: Boolean(state.isDraw),
    isAborted: Boolean(state.isAborted),
    gameEnded: Boolean(state.gameEnded),
    enginePaused,
    overrides: policyOverrides,
    config,
  });
}

function enrichStateWithGate(state, gate) {
  const base = state && typeof state === 'object' ? state : { boardDetected: false };
  const matchRule =
    typeof base.matchRule === 'string' && base.matchRule.length > 0
      ? base.matchRule.slice(0, 80)
      : '';
  const diagnosticReason =
    typeof base.diagnosticReason === 'string' && base.diagnosticReason.length > 0
      ? base.diagnosticReason.slice(0, 180)
      : '';
  const pathname =
    typeof base.pathname === 'string' && base.pathname.length > 0
      ? base.pathname.slice(0, 160)
      : '';
  return {
    ...base,
    boardDetected: Boolean(base.boardDetected),
    site: gate.site,
    siteLabel: gate.siteLabel,
    modeKey: gate.modeKey,
    modeLabel: gate.modeLabel,
    flagPath: gate.flagPath,
    modeKnown: gate.modeKnown,
    modeEnabled: gate.modeEnabled,
    modeEngineEnabled: gate.modeEngineEnabled,
    policySource: gate.policySource,
    policyLocked: gate.policyLocked,
    isValidBoard: gate.isValidBoard,
    isTerminal: gate.isTerminal,
    hasValidPosition: gate.hasValidPosition,
    hasAnalyzableBoard: gate.hasAnalyzableBoard,
    enginePaused: gate.enginePaused,
    engineAllowed: gate.engineAllowed,
    engineLockReason: gate.blockReason,
    matchRule,
    diagnosticReason,
    pathname,
  };
}

async function ensureOffscreenDocument() {
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL('offscreen.html')],
    });
    if (contexts.length > 0) return;
  }

  if (offscreenCreatePromise) {
    await offscreenCreatePromise;
    return;
  }

  offscreenCreatePromise = chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Host a single local Stockfish WASM Web Worker for chess position analysis.',
    })
    .catch((err) => {
      if (!String(err?.message || '').includes('Only a single offscreen')) {
        throw err;
      }
    })
    .finally(() => {
      offscreenCreatePromise = null;
    });

  await offscreenCreatePromise;
}

async function sendToOffscreen(payload) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ ...payload, target: 'offscreen' });
}

async function stopOffscreenAndClear(tabId, reason = '') {
  if (tabId) {
    tabEngineSnapshots.delete(tabId);
  } else {
    tabEngineSnapshots.clear();
  }
  await sendToOffscreen({ type: 'OFFSCREEN_STOP', reason }).catch(() => {});
}

async function querySupportedTabs() {
  return chrome.tabs.query({ url: [...SUPPORTED_TAB_PATTERNS] });
}

async function broadcastToSupportedTabs(message) {
  const tabs = await querySupportedTabs().catch(() => []);
  for (const tab of tabs) {
    if (tab.id) {
      chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  }
}

function updateBadgeForTab(tabId, state, gate) {
  if (!tabId) return;
  if (!state || !state.boardDetected || gate.site === 'unknown') {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  if (!gate.isValidBoard || gate.isTerminal) {
    chrome.action.setBadgeText({ tabId, text: 'END' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#475569' }).catch(() => {});
    return;
  }

  if (!gate.modeEnabled) {
    chrome.action.setBadgeText({ tabId, text: gate.policyLocked ? 'LOCK' : 'OFF' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#D97706' }).catch(() => {});
    return;
  }

  if (gate.enginePaused) {
    chrome.action.setBadgeText({ tabId, text: 'HOLD' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#475569' }).catch(() => {});
    return;
  }

  if (gate.engineAllowed === true) {
    chrome.action.setBadgeText({ tabId, text: 'ON' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#16A34A' }).catch(() => {});
    return;
  }

  chrome.action.setBadgeText({ tabId, text: 'OFF' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#D97706' }).catch(() => {});
}

function emitClearedEngineSync(tabId, gate) {
  const payload = {
    type: 'ENGINE_STATE_SYNC',
    tabId: tabId || null,
    snapshot: null,
    status: latestEngineStatus,
    paused: enginePaused,
    engineAllowed: false,
    modeEnabled: gate.modeEnabled,
    modeEngineEnabled: gate.modeEngineEnabled,
    policySource: gate.policySource,
    policyLocked: gate.policyLocked,
    blockReason: gate.blockReason,
  };
  chrome.runtime.sendMessage(payload).catch(() => {});
  if (tabId) {
    chrome.tabs.sendMessage(tabId, payload).catch(() => {});
  } else {
    broadcastToSupportedTabs(payload);
  }
}

async function syncEngineWithState(tabId, rawState, { tabUrl = '', force = false } = {}) {
  const settings = await getSettings();
  const gate = evaluateStateGate(rawState, tabUrl);
  const enriched = enrichStateWithGate(rawState, gate);

  const logEntry = {
    pathname: enriched.pathname || (() => {
      try {
        return new URL(tabUrl || enriched.url || 'https://invalid').pathname;
      } catch {
        return '/';
      }
    })(),
    detectedMode: gate.flagPath,
    matchRule: enriched.matchRule || 'unspecified',
    engineAllowed: gate.engineAllowed,
  };
  if (gate.modeKey === 'unknown' && enriched.diagnosticReason) {
    console.warn('[Chess Position Analyzer] background-gate', logEntry, enriched.diagnosticReason);
  } else {
    console.info('[Chess Position Analyzer] background-gate', logEntry);
  }

  if (tabId) {
    tabStates.set(tabId, {
      ...enriched,
      tabId,
      receivedAt: Date.now(),
    });
    updateBadgeForTab(tabId, enriched, gate);
  }

  if (!enriched.boardDetected) {
    tabEngineSnapshots.delete(tabId);
    if (tabId === activeAnalysisTabId || !activeAnalysisTabId) {
      await stopOffscreenAndClear(tabId, gate.blockReason);
      emitClearedEngineSync(tabId, gate);
    }
    return { gate, enriched, settings };
  }

  activeAnalysisTabId = tabId;

  // Centralized enforcement: NEVER dispatch OFFSCREEN_ANALYZE unless gate.engineAllowed === true
  if (gate.engineAllowed !== true) {
    await stopOffscreenAndClear(tabId, gate.blockReason);
    emitClearedEngineSync(tabId, gate);
    return { gate, enriched, settings };
  }

  await sendToOffscreen({
    type: 'OFFSCREEN_ANALYZE',
    tabId,
    site: gate.site,
    modeKey: gate.modeKey,
    fen: enriched.fen,
    depth: settings.depth,
    multiPv: settings.multiPv,
    force,
  }).catch(() => {});

  return { gate, enriched, settings };
}

async function reevaluateAllTabs(preferredTabId = null) {
  const settings = await getSettings();
  const targetTabId = preferredTabId || activeAnalysisTabId;
  let activeGate = evaluateStateGate(
    targetTabId ? tabStates.get(targetTabId) : null,
    targetTabId ? tabStates.get(targetTabId)?.url || '' : ''
  );
  let stoppedOffscreen = false;

  for (const [tid, st] of tabStates.entries()) {
    const gate = evaluateStateGate(st, st.url || '');
    const enriched = enrichStateWithGate(st, gate);
    tabStates.set(tid, { ...enriched, tabId: tid, receivedAt: Date.now() });
    updateBadgeForTab(tid, enriched, gate);

    if (gate.engineAllowed !== true) {
      tabEngineSnapshots.delete(tid);
      emitClearedEngineSync(tid, gate);
    }

    if (tid === targetTabId) {
      activeGate = gate;
      if (gate.engineAllowed === true) {
        await sendToOffscreen({
          type: 'OFFSCREEN_ANALYZE',
          tabId: tid,
          site: gate.site,
          modeKey: gate.modeKey,
          fen: enriched.fen,
          depth: settings.depth,
          multiPv: settings.multiPv,
          force: true,
        }).catch(() => {});
      } else {
        await stopOffscreenAndClear(tid, gate.blockReason);
        stoppedOffscreen = true;
      }
    }

    chrome.runtime
      .sendMessage({ type: 'POPUP_STATE_SYNC', tabId: tid, payload: enriched })
      .catch(() => {});
  }

  if (!stoppedOffscreen && (enginePaused || activeGate.engineAllowed !== true)) {
    await stopOffscreenAndClear(null, activeGate.blockReason);
    emitClearedEngineSync(null, activeGate);
  }

  const syncPayload = {
    type: 'ENGINE_STATUS_SYNC',
    status: latestEngineStatus,
    paused: enginePaused,
    engineAllowed: activeGate.engineAllowed,
    modeEnabled: activeGate.modeEnabled,
    modeEngineEnabled: activeGate.modeEngineEnabled,
    policySource: activeGate.policySource,
    policyLocked: activeGate.policyLocked,
    blockReason: activeGate.blockReason,
  };
  chrome.runtime.sendMessage(syncPayload).catch(() => {});
  await broadcastToSupportedTabs(syncPayload);

  return { activeGate, settings };
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(USER_PREFERENCE_DEFAULTS);
  const cleanOverrides = cloneOverrides(stored.policyOverrides);
  const nextPaused = Boolean(stored.enginePaused);
  enginePaused = nextPaused;
  policyOverrides = cleanOverrides;
  runtimeHydrated = true;

  // Clear legacy flat keys (such as allowAnalysisBoardEngine) while preserving validated settings.
  await chrome.storage.local.clear();
  await chrome.storage.local.set({
    depth: Number(stored.depth) || USER_PREFERENCE_DEFAULTS.depth,
    multiPv: Number(stored.multiPv) || USER_PREFERENCE_DEFAULTS.multiPv,
    panelVisible: stored.panelVisible !== false,
    panelMinimized: Boolean(stored.panelMinimized),
    panelPosition: stored.panelPosition || null,
    panelSize: stored.panelSize || null,
    enginePaused: nextPaused,
    policyOverrides: cleanOverrides,
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
  tabEngineSnapshots.delete(tabId);
  if (tabId === activeAnalysisTabId) {
    activeAnalysisTabId = null;
    sendToOffscreen({ type: 'OFFSCREEN_STOP', reason: 'Tab closed' }).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !isSupportedUrl(changeInfo.url)) {
    tabStates.delete(tabId);
    tabEngineSnapshots.delete(tabId);
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    if (tabId === activeAnalysisTabId) {
      activeAnalysisTabId = null;
      sendToOffscreen({ type: 'OFFSCREEN_STOP', reason: 'Navigated away from supported site' }).catch(() => {});
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type || message.target === 'offscreen') return false;

  if (message.type === 'BOARD_STATE_UPDATE' || message.type === 'LICHESS_STATE_UPDATE') {
    const tabId = sender.tab?.id;
    const tabUrl = sender.tab?.url || message.payload?.url || '';
    (async () => {
      if (tabId) {
        const { enriched, gate } = await syncEngineWithState(tabId, message.payload, {
          tabUrl,
          force: false,
        });
        chrome.runtime
          .sendMessage({
            type: 'POPUP_STATE_SYNC',
            tabId,
            payload: enriched,
          })
          .catch(() => {});
        sendResponse({ ok: true, gate, state: enriched });
      } else {
        sendResponse({ ok: false, error: 'Missing sender tab id' });
      }
    })();
    return true;
  }

  if (message.type === 'OFFSCREEN_ENGINE_UPDATE') {
    (async () => {
      await getSettings();
      const targetTabId = activeAnalysisTabId;
      const activeState = targetTabId ? tabStates.get(targetTabId) : null;
      const gate = evaluateStateGate(activeState, activeState?.url || '');
      const snapshot = message.snapshot || null;

      if (
        gate.engineAllowed !== true ||
        !activeState ||
        !snapshot ||
        snapshot.fen !== activeState.fen
      ) {
        // Suppress stale/disallowed engine output and ensure worker stops
        if (targetTabId) tabEngineSnapshots.delete(targetTabId);
        if (gate.engineAllowed !== true) {
          await sendToOffscreen({ type: 'OFFSCREEN_STOP', reason: gate.blockReason }).catch(() => {});
        }
        return;
      }

      tabEngineSnapshots.set(targetTabId, snapshot);
      const payload = {
        type: 'ENGINE_STATE_SYNC',
        tabId: targetTabId,
        snapshot,
        status: latestEngineStatus,
        paused: enginePaused,
        engineAllowed: true,
        modeEnabled: gate.modeEnabled,
        modeEngineEnabled: gate.modeEngineEnabled,
        policySource: gate.policySource,
        policyLocked: gate.policyLocked,
      };
      chrome.runtime.sendMessage(payload).catch(() => {});
      chrome.tabs.sendMessage(targetTabId, payload).catch(() => {});
    })();
    return false;
  }

  if (message.type === 'OFFSCREEN_ENGINE_STATUS') {
    latestEngineStatus = message.status || 'idle';
    (async () => {
      await getSettings();
      const targetTabId = activeAnalysisTabId;
      const activeState = targetTabId ? tabStates.get(targetTabId) : null;
      const gate = evaluateStateGate(activeState, activeState?.url || '');
      const payload = {
        type: 'ENGINE_STATUS_SYNC',
        tabId: targetTabId || null,
        status: latestEngineStatus,
        detail: message.detail || '',
        paused: enginePaused,
        engineAllowed: gate.engineAllowed,
        modeEnabled: gate.modeEnabled,
        modeEngineEnabled: gate.modeEngineEnabled,
        policySource: gate.policySource,
        policyLocked: gate.policyLocked,
        blockReason: gate.blockReason,
      };
      chrome.runtime.sendMessage(payload).catch(() => {});
      await broadcastToSupportedTabs(payload);
    })();
    return false;
  }

  if (message.type === 'GET_PANEL_BOOTSTRAP') {
    (async () => {
      const settings = await getSettings();
      const tabId = sender.tab?.id || activeAnalysisTabId;
      const rawState = tabId ? tabStates.get(tabId) || null : null;
      const gate = evaluateStateGate(rawState, sender.tab?.url || rawState?.url || '');
      const state = rawState ? enrichStateWithGate(rawState, gate) : null;
      const snapshot =
        gate.engineAllowed === true && tabId ? tabEngineSnapshots.get(tabId) || null : null;

      sendResponse({
        ok: true,
        settings,
        state,
        engineSnapshot: snapshot,
        engineStatus: latestEngineStatus,
        paused: enginePaused,
        policyOverrides: settings.policyOverrides,
        policyConfig: settings.policyConfig,
        effectivePolicy: settings.effectivePolicy,
        policy: settings.policy,
      });
    })();
    return true;
  }

  if (message.type === 'GET_ACTIVE_TAB_STATE') {
    (async () => {
      const settings = await getSettings();
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!activeTab?.id || !isSupportedUrl(activeTab.url || '')) {
        sendResponse({
          ok: true,
          supportedSite: false,
          site: resolveSiteFromUrl(activeTab?.url || ''),
          state: null,
          settings,
          engineSnapshot: null,
          engineStatus: latestEngineStatus,
          paused: enginePaused,
          policyOverrides: settings.policyOverrides,
          policyConfig: settings.policyConfig,
          effectivePolicy: settings.effectivePolicy,
          policy: settings.policy,
        });
        return;
      }

      try {
        const fresh = await chrome.tabs.sendMessage(activeTab.id, { type: 'REQUEST_SNAPSHOT' });
        if (fresh?.payload) {
          await syncEngineWithState(activeTab.id, fresh.payload, {
            tabUrl: activeTab.url || '',
            force: false,
          });
        }
      } catch {
        // Content script may still be initializing after navigation
      }

      const currentState = tabStates.get(activeTab.id) || null;
      const gate = evaluateStateGate(currentState, activeTab.url || '');
      const enrichedState = currentState ? enrichStateWithGate(currentState, gate) : null;
      const snapshot =
        gate.engineAllowed === true ? tabEngineSnapshots.get(activeTab.id) || null : null;

      sendResponse({
        ok: true,
        supportedSite: true,
        site: gate.site,
        state: enrichedState,
        settings,
        engineSnapshot: snapshot,
        engineStatus: latestEngineStatus,
        paused: enginePaused,
        policyOverrides: settings.policyOverrides,
        policyConfig: settings.policyConfig,
        effectivePolicy: settings.effectivePolicy,
        policy: settings.policy,
      });
    })();
    return true;
  }

  if (message.type === 'ENGINE_SET_PAUSED') {
    (async () => {
      await getSettings();
      enginePaused = Boolean(message.paused);
      runtimeHydrated = true;
      await chrome.storage.local.set({ enginePaused });

      if (enginePaused) {
        await stopOffscreenAndClear(null, 'Engine globally paused by user.');
      }

      const { activeGate } = await reevaluateAllTabs(sender.tab?.id || activeAnalysisTabId);

      sendResponse({
        ok: true,
        paused: enginePaused,
        engineAllowed: activeGate.engineAllowed,
        modeEnabled: activeGate.modeEnabled,
        modeEngineEnabled: activeGate.modeEngineEnabled,
        policySource: activeGate.policySource,
        policyLocked: activeGate.policyLocked,
      });
    })();
    return true;
  }

  if (message.type === 'UPDATE_POLICY_OVERRIDES') {
    (async () => {
      await getSettings();
      const { next, blocked } = mergePolicyOverrides(message.overrides);
      policyOverrides = next;
      runtimeHydrated = true;
      await chrome.storage.local.set({ policyOverrides: next });

      const stored = await chrome.storage.local.get(USER_PREFERENCE_DEFAULTS);
      const settings = buildPublicSettings(stored);
      const policyMsg = {
        type: 'POLICY_UPDATED',
        policyOverrides: settings.policyOverrides,
        policyConfig: settings.policyConfig,
        effectivePolicy: settings.effectivePolicy,
        settings,
      };
      chrome.runtime.sendMessage(policyMsg).catch(() => {});
      await broadcastToSupportedTabs(policyMsg);

      const { activeGate } = await reevaluateAllTabs(sender.tab?.id || activeAnalysisTabId);

      sendResponse({
        ok: blocked.length === 0,
        blocked,
        overrideCount: countOverrides(next),
        policyOverrides: settings.policyOverrides,
        policyConfig: settings.policyConfig,
        effectivePolicy: settings.effectivePolicy,
        engineAllowed: activeGate.engineAllowed,
      });
    })();
    return true;
  }

  if (message.type === 'RESET_POLICY_OVERRIDES') {
    (async () => {
      await getSettings();
      policyOverrides = { lichess: {}, chesscom: {} };
      runtimeHydrated = true;
      await chrome.storage.local.set({ policyOverrides });

      const stored = await chrome.storage.local.get(USER_PREFERENCE_DEFAULTS);
      const settings = buildPublicSettings(stored);
      const policyMsg = {
        type: 'POLICY_UPDATED',
        policyOverrides: settings.policyOverrides,
        policyConfig: settings.policyConfig,
        effectivePolicy: settings.effectivePolicy,
        settings,
      };
      chrome.runtime.sendMessage(policyMsg).catch(() => {});
      await broadcastToSupportedTabs(policyMsg);

      const { activeGate } = await reevaluateAllTabs(sender.tab?.id || activeAnalysisTabId);

      sendResponse({
        ok: true,
        overrideCount: 0,
        policyOverrides: settings.policyOverrides,
        policyConfig: settings.policyConfig,
        effectivePolicy: settings.effectivePolicy,
        engineAllowed: activeGate.engineAllowed,
      });
    })();
    return true;
  }

  if (message.type === 'ENGINE_RESTART') {
    (async () => {
      const settings = await getSettings();
      const targetTabId = sender.tab?.id || activeAnalysisTabId;
      const state = targetTabId ? tabStates.get(targetTabId) : null;
      const gate = evaluateStateGate(state, sender.tab?.url || state?.url || '');

      // Centralized enforcement: BLOCK OFFSCREEN_RESTART whenever engineAllowed !== true
      if (gate.engineAllowed !== true || !state?.fen) {
        await stopOffscreenAndClear(targetTabId, gate.blockReason);
        emitClearedEngineSync(targetTabId, gate);
        sendResponse({
          ok: false,
          blocked: true,
          engineAllowed: false,
          modeEnabled: gate.modeEnabled,
          modeEngineEnabled: gate.modeEngineEnabled,
          policySource: gate.policySource,
          policyLocked: gate.policyLocked,
          reason: gate.blockReason,
        });
        return;
      }

      tabEngineSnapshots.delete(targetTabId);
      await sendToOffscreen({
        type: 'OFFSCREEN_RESTART',
        tabId: targetTabId,
        fen: state.fen,
        depth: settings.depth,
        multiPv: settings.multiPv,
      }).catch(() => {});

      sendResponse({
        ok: true,
        blocked: false,
        engineAllowed: true,
        modeEnabled: gate.modeEnabled,
        modeEngineEnabled: gate.modeEngineEnabled,
        policySource: gate.policySource,
        policyLocked: gate.policyLocked,
      });
    })();
    return true;
  }

  if (message.type === 'GET_SETTINGS') {
    getSettings().then((settings) => sendResponse({ ok: true, settings }));
    return true;
  }

  if (message.type === 'UPDATE_SETTINGS') {
    (async () => {
      const next = await saveSettings(message.settings || {});
      const targetTabId = sender.tab?.id || activeAnalysisTabId;
      const state = targetTabId ? tabStates.get(targetTabId) : null;
      if (state) {
        const { enriched } = await syncEngineWithState(targetTabId, state, {
          tabUrl: sender.tab?.url || state.url || '',
          force: true,
        });
        chrome.runtime
          .sendMessage({
            type: 'POPUP_STATE_SYNC',
            tabId: targetTabId,
            payload: enriched,
          })
          .catch(() => {});
      }
      sendResponse({ ok: true, settings: next });
    })();
    return true;
  }

  if (message.type === 'TOGGLE_FLOATING_PANEL') {
    (async () => {
      const current = await getSettings();
      const next = await saveSettings({
        panelVisible: typeof message.visible === 'boolean' ? message.visible : !current.panelVisible,
      });
      sendResponse({ ok: true, settings: next });
    })();
    return true;
  }

  return false;
});
