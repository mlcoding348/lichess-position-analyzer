import { Chess } from './vendor/chess.esm.js';
import { StockfishEngine } from './engine.js';

let latestEngineSnapshot = null;
let latestEngineStatus = 'idle';
let lastRequestedJobKey = '';

const engine = new StockfishEngine({
  workerUrl: chrome.runtime.getURL('engine/stockfish-19-lite-single.js'),
  ChessClass: Chess,
  onStatus: (status, detail) => {
    latestEngineStatus = status;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_ENGINE_STATUS',
        status,
        detail: detail || '',
      })
      .catch(() => {});
  },
  onUpdate: (snapshot) => {
    latestEngineSnapshot = snapshot;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_ENGINE_UPDATE',
        snapshot,
      })
      .catch(() => {});
  },
});

engine.init().catch(() => {});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') return false;

  if (message.type === 'OFFSCREEN_ANALYZE') {
    const { fen, depth, multiPv, force } = message;
    const jobKey = `${fen}|${depth}|${multiPv}`;
    if (!force && jobKey === lastRequestedJobKey && latestEngineSnapshot?.fen === fen) {
      sendResponse({ ok: true, snapshot: latestEngineSnapshot, status: latestEngineStatus });
      return false;
    }
    lastRequestedJobKey = jobKey;
    engine
      .analyze(fen, { depth, multiPv })
      .then((analysisId) => sendResponse({ ok: true, analysisId }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Invalid FEN' }));
    return true;
  }

  if (message.type === 'OFFSCREEN_STOP') {
    lastRequestedJobKey = '';
    latestEngineSnapshot = null;
    engine.stop();
    sendResponse({ ok: true, status: latestEngineStatus });
    return false;
  }

  if (message.type === 'OFFSCREEN_RESTART') {
    lastRequestedJobKey = '';
    latestEngineSnapshot = null;
    engine
      .restart()
      .then(() => {
        if (message.fen) {
          lastRequestedJobKey = `${message.fen}|${message.depth}|${message.multiPv}`;
          return engine.analyze(message.fen, {
            depth: message.depth,
            multiPv: message.multiPv,
          });
        }
        return null;
      })
      .then(() => sendResponse({ ok: true, status: latestEngineStatus }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Restart failed' }));
    return true;
  }

  if (message.type === 'OFFSCREEN_GET_STATE') {
    sendResponse({
      ok: true,
      snapshot: latestEngineSnapshot,
      status: latestEngineStatus,
    });
    return false;
  }

  return false;
});
