/**
 * Manifest V3 Service Worker (background.js)
 * Coordinates live board snapshots per tab, settings persistence,
 * explicit per-mode boolean policy evaluation (`engineAllowed`),
 * the single offscreen Stockfish WASM engine host, and Shadow DOM panel / popup sync.
 */

import './engine-policy.js';

const {
  MODE_ENGINE_POLICY,
  computeEngineAllowed,
} = globalThis.LichessEnginePolicy;

const USER_PREFERENCE_DEFAULTS = Object.freeze({
  depth: 16,
  multiPv: 3,
  autoAnalyze: true,
  panelVisible: true,
  panelMinimized: false,
  panelPosition: null, // { top, left }
  panelSize: null, // { width, height }
});

const DEFAULT_SETTINGS = Object.freeze({
  ...USER_PREFERENCE_DEFAULTS,
  ...MODE_ENGINE_POLICY,
});

const tabStates = new Map();
let activeAnalysisTabId = null;
let enginePaused = false;
let latestEngineSnapshot = null;
let latestEngineStatus = 'idle';
let offscreenCreatePromise = null;

async function getSettings() {
  const stored = await chrome.storage.local.get(USER_PREFERENCE_DEFAULTS);
  // Code-controlled MODE_ENGINE_POLICY always overrides any stale storage keys
  return {
    ...USER_PREFERENCE_DEFAULTS,
    ...stored,
    ...MODE_ENGINE_POLICY,
  };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const sanitized = {};
  for (const key of Object.keys(USER_PREFERENCE_DEFAULTS)) {
    if (partial && Object.prototype.hasOwnProperty.call(partial, key)) {
      sanitized[key] = partial[key];
    }
  }
  const next = {
    ...current,
    ...sanitized,
    ...MODE_ENGINE_POLICY,
  };
  await chrome.storage.local.set(sanitized);

  const tabs = await chrome.tabs.query({ url: 'https://lichess.org/*' });
  for (const tab of tabs) {
    if (tab.id) {
      chrome.tabs
        .sendMessage(tab.id, { type: 'SETTINGS_UPDATED', settings: next })
        .catch(() => {});
    }
  }
  return next;
}

function evaluateStateGate(state, settings) {
  if (!state || !state.boardDetected) {
    return computeEngineAllowed({
      boardDetected: false,
      enginePaused,
      settings,
    });
  }
  return computeEngineAllowed({
    boardDetected: state.boardDetected,
    fen: state.fen,
    invalidPosition: state.invalidPosition,
    isCheckmate: state.isCheckmate,
    isStalemate: state.isStalemate,
    enginePaused,
    modeKey: state.modeKey,
    settings,
  });
}

function enrichStateWithGate(state, gate) {
  if (!state || !state.boardDetected) {
    return {
      ...(state || { boardDetected: false }),
      modeKey: gate.modeKey,
      modeBooleanKey: gate.modeBooleanKey,
      modeLabel: gate.modeLabel,
      modeEngineEnabled: false,
      hasAnalyzableBoard: false,
      enginePaused: gate.enginePaused,
      engineAllowed: false,
      engineLockReason: gate.blockReason,
    };
  }

  return {
    ...state,
    modeKey: gate.modeKey,
    modeBooleanKey: gate.modeBooleanKey,
    modeLabel: gate.modeLabel,
    modeEngineEnabled: gate.modeEngineEnabled,
    hasAnalyzableBoard: gate.hasAnalyzableBoard,
    enginePaused: gate.enginePaused,
    engineAllowed: gate.engineAllowed,
    engineLockReason: gate.blockReason,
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
      justification: 'Host a single local Stockfish WASM Web Worker for Lichess analysis.',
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

async function broadcastToLichessTabs(message) {
  const tabs = await chrome.tabs.query({ url: 'https://lichess.org/*' });
  for (const tab of tabs) {
    if (tab.id) {
      chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  }
}

function updateBadgeForTab(tabId, state, gate) {
  if (!tabId) return;
  if (!state || !state.boardDetected) {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  if (!gate.modeEngineEnabled) {
    chrome.action.setBadgeText({ tabId, text: 'OFF' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#D97706' }).catch(() => {});
    return;
  }

  if (!gate.engineAllowed) {
    chrome.action.setBadgeText({ tabId, text: 'HOLD' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#475569' }).catch(() => {});
    return;
  }

  chrome.action.setBadgeText({ tabId, text: 'ON' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#16A34A' }).catch(() => {});
}

async function syncEngineWithState(tabId, state, force = false) {
  const settings = await getSettings();
  const gate = evaluateStateGate(state, settings);
  const enriched = enrichStateWithGate(state, gate);

  if (tabId && state) {
    tabStates.set(tabId, {
      ...enriched,
      tabId,
      receivedAt: Date.now(),
    });
    updateBadgeForTab(tabId, enriched, gate);
  }

  if (!state || !state.boardDetected) {
    latestEngineSnapshot = null;
    if (tabId === activeAnalysisTabId) {
      await sendToOffscreen({ type: 'OFFSCREEN_STOP' }).catch(() => {});
    }
    return { gate, enriched };
  }

  activeAnalysisTabId = tabId;

  if (gate.engineAllowed !== true) {
    latestEngineSnapshot = null;
    await sendToOffscreen({ type: 'OFFSCREEN_STOP' }).catch(() => {});
    return { gate, enriched };
  }

  await sendToOffscreen({
    type: 'OFFSCREEN_ANALYZE',
    fen: enriched.fen,
    depth: settings.depth,
    multiPv: settings.multiPv,
    force,
  }).catch(() => {});

  return { gate, enriched };
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(USER_PREFERENCE_DEFAULTS);
  await chrome.storage.local.set({
    ...USER_PREFERENCE_DEFAULTS,
    ...stored,
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
  if (tabId === activeAnalysisTabId) {
    activeAnalysisTabId = null;
    latestEngineSnapshot = null;
    sendToOffscreen({ type: 'OFFSCREEN_STOP' }).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !changeInfo.url.startsWith('https://lichess.org/')) {
    tabStates.delete(tabId);
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    if (tabId === activeAnalysisTabId) {
      activeAnalysisTabId = null;
      latestEngineSnapshot = null;
      sendToOffscreen({ type: 'OFFSCREEN_STOP' }).catch(() => {});
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type || message.target === 'offscreen') return false;

  if (message.type === 'LICHESS_STATE_UPDATE') {
    const tabId = sender.tab?.id;
    (async () => {
      if (tabId) {
        const { enriched } = await syncEngineWithState(tabId, message.payload, false);
        chrome.runtime
          .sendMessage({
            type: 'POPUP_STATE_SYNC',
            tabId,
            payload: enriched,
          })
          .catch(() => {});
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'OFFSCREEN_ENGINE_UPDATE') {
    (async () => {
      const settings = await getSettings();
      const activeState = activeAnalysisTabId ? tabStates.get(activeAnalysisTabId) : null;
      const gate = evaluateStateGate(activeState, settings);
      if (gate.engineAllowed !== true) {
        // Discard late/in-flight UCI lines when engine is disallowed
        latestEngineSnapshot = null;
        return;
      }
      latestEngineSnapshot = message.snapshot;
      const payload = {
        type: 'ENGINE_STATE_SYNC',
        snapshot: latestEngineSnapshot,
        status: latestEngineStatus,
        paused: enginePaused,
        engineAllowed: true,
        modeEngineEnabled: gate.modeEngineEnabled,
      };
      chrome.runtime.sendMessage(payload).catch(() => {});
      broadcastToLichessTabs(payload);
    })();
    return false;
  }

  if (message.type === 'OFFSCREEN_ENGINE_STATUS') {
    latestEngineStatus = message.status;
    (async () => {
      const settings = await getSettings();
      const activeState = activeAnalysisTabId ? tabStates.get(activeAnalysisTabId) : null;
      const gate = evaluateStateGate(activeState, settings);
      const payload = {
        type: 'ENGINE_STATUS_SYNC',
        status: latestEngineStatus,
        detail: message.detail || '',
        paused: enginePaused,
        engineAllowed: gate.engineAllowed,
        modeEngineEnabled: gate.modeEngineEnabled,
      };
      chrome.runtime.sendMessage(payload).catch(() => {});
      broadcastToLichessTabs(payload);
    })();
    return false;
  }

  if (message.type === 'GET_PANEL_BOOTSTRAP') {
    (async () => {
      await ensureOffscreenDocument().catch(() => {});
      const settings = await getSettings();
      const tabId = sender.tab?.id || activeAnalysisTabId;
      const rawState = tabId ? tabStates.get(tabId) || null : null;
      const gate = evaluateStateGate(rawState, settings);
      const state = rawState ? enrichStateWithGate(rawState, gate) : null;
      sendResponse({
        ok: true,
        settings,
        state,
        engineSnapshot: gate.engineAllowed ? latestEngineSnapshot : null,
        engineStatus: latestEngineStatus,
        paused: enginePaused,
      });
    })();
    return true;
  }

  if (message.type === 'GET_ACTIVE_TAB_STATE') {
    (async () => {
      await ensureOffscreenDocument().catch(() => {});
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const settings = await getSettings();

      if (!activeTab?.id) {
        sendResponse({
          ok: true,
          state: null,
          settings,
          isLichess: false,
          engineSnapshot: null,
          engineStatus: latestEngineStatus,
          paused: enginePaused,
        });
        return;
      }

      const isLichess = Boolean(activeTab.url && activeTab.url.startsWith('https://lichess.org/'));
      if (!isLichess) {
        sendResponse({
          ok: true,
          state: null,
          settings,
          isLichess: false,
          engineSnapshot: null,
          engineStatus: latestEngineStatus,
          paused: enginePaused,
        });
        return;
      }

      try {
        const fresh = await chrome.tabs.sendMessage(activeTab.id, { type: 'REQUEST_SNAPSHOT' });
        if (fresh?.payload) {
          await syncEngineWithState(activeTab.id, fresh.payload, false);
        }
      } catch {
        // Content script may still be initializing
      }

      const currentState = tabStates.get(activeTab.id) || null;
      const gate = evaluateStateGate(currentState, settings);
      const enrichedState = currentState ? enrichStateWithGate(currentState, gate) : null;

      sendResponse({
        ok: true,
        state: enrichedState,
        settings,
        isLichess: true,
        engineSnapshot: gate.engineAllowed ? latestEngineSnapshot : null,
        engineStatus: latestEngineStatus,
        paused: enginePaused,
      });
    })();
    return true;
  }

  if (message.type === 'ENGINE_SET_PAUSED') {
    (async () => {
      enginePaused = Boolean(message.paused);
      const targetTabId = sender.tab?.id || activeAnalysisTabId;
      const state = targetTabId ? tabStates.get(targetTabId) : null;
      const settings = await getSettings();

      let gate = evaluateStateGate(state, settings);
      if (state) {
        const result = await syncEngineWithState(targetTabId, state, true);
        gate = result.gate;
      } else if (enginePaused || gate.engineAllowed !== true) {
        latestEngineSnapshot = null;
        await sendToOffscreen({ type: 'OFFSCREEN_STOP' }).catch(() => {});
      }

      const syncPayload = {
        type: 'ENGINE_STATUS_SYNC',
        status: latestEngineStatus,
        paused: enginePaused,
        engineAllowed: gate.engineAllowed,
        modeEngineEnabled: gate.modeEngineEnabled,
      };
      chrome.runtime.sendMessage(syncPayload).catch(() => {});
      broadcastToLichessTabs(syncPayload);

      if (targetTabId && tabStates.has(targetTabId)) {
        const updatedState = tabStates.get(targetTabId);
        chrome.runtime
          .sendMessage({
            type: 'POPUP_STATE_SYNC',
            tabId: targetTabId,
            payload: updatedState,
          })
          .catch(() => {});
      }

      sendResponse({
        ok: true,
        paused: enginePaused,
        engineAllowed: gate.engineAllowed,
        modeEngineEnabled: gate.modeEngineEnabled,
      });
    })();
    return true;
  }

  if (message.type === 'ENGINE_RESTART') {
    (async () => {
      const targetTabId = sender.tab?.id || activeAnalysisTabId;
      const state = targetTabId ? tabStates.get(targetTabId) : null;
      const settings = await getSettings();
      const gate = evaluateStateGate(state, settings);

      latestEngineSnapshot = null;
      if (gate.engineAllowed === true && state?.fen) {
        await sendToOffscreen({
          type: 'OFFSCREEN_RESTART',
          fen: state.fen,
          depth: settings.depth,
          multiPv: settings.multiPv,
        }).catch(() => {});
      } else {
        await sendToOffscreen({
          type: 'OFFSCREEN_RESTART',
          fen: null,
          depth: settings.depth,
          multiPv: settings.multiPv,
        }).catch(() => {});
      }

      sendResponse({
        ok: true,
        engineAllowed: gate.engineAllowed,
        modeEngineEnabled: gate.modeEngineEnabled,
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
        const { enriched } = await syncEngineWithState(targetTabId, state, true);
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
      const settings = await saveSettings({
        panelVisible: typeof message.visible === 'boolean' ? message.visible : !(await getSettings()).panelVisible,
      });
      sendResponse({ ok: true, settings });
    })();
    return true;
  }

  return false;
});
