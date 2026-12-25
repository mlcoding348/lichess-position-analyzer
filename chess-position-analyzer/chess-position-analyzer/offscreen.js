import './policy.js';
import { Chess } from './vendor/chess.esm.js';
import { StockfishEngine } from './engine.js';

const PolicyApi = globalThis.ChessAnalyzerPolicy;
if (!PolicyApi) {
  throw new Error('[Chess Position Analyzer] Missing ChessAnalyzerPolicy in offscreen document.');
}

let latestEngineSnapshot = null;
let latestEngineStatus = 'idle';
let lastRequestedJobKey = '';
let stopped = true;
let activeGeneration = 0;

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
    // Hard guard: ignore any queued/late worker output after OFFSCREEN_STOP
    if (stopped || !snapshot || !lastRequestedJobKey) {
      return;
    }
    const expectedFen = lastRequestedJobKey.split('|')[0];
    if (snapshot.fen !== expectedFen) {
      return;
    }
    latestEngineSnapshot = snapshot;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_ENGINE_UPDATE',
        generation: activeGeneration,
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
    if (!fen || typeof fen !== 'string') {
      stopped = true;
      lastRequestedJobKey = '';
      latestEngineSnapshot = null;
      engine.stop();
      sendResponse({ ok: false, error: 'Missing FEN' });
      return false;
    }

    const jobKey = `${fen}|${depth}|${multiPv}`;
    if (!stopped && !force && jobKey === lastRequestedJobKey && latestEngineSnapshot?.fen === fen) {
      sendResponse({ ok: true, snapshot: latestEngineSnapshot, status: latestEngineStatus });
      return false;
    }

    activeGeneration += 1;
    stopped = false;
    lastRequestedJobKey = jobKey;
    const expectedGen = activeGeneration;
    engine
      .analyze(fen, { depth, multiPv })
      .then((analysisId) => {
        if (stopped || activeGeneration !== expectedGen) {
          engine.stop();
          sendResponse({ ok: false, cancelled: true });
          return;
        }
        sendResponse({ ok: true, analysisId, generation: expectedGen });
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Invalid FEN' }));
    return true;
  }

  if (message.type === 'OFFSCREEN_STOP') {
    activeGeneration += 1;
    stopped = true;
    lastRequestedJobKey = '';
    latestEngineSnapshot = null;
    engine.stop();
    sendResponse({ ok: true, stopped: true, status: latestEngineStatus });
    return false;
  }

  if (message.type === 'OFFSCREEN_RESTART') {
    activeGeneration += 1;
    stopped = true;
    lastRequestedJobKey = '';
    latestEngineSnapshot = null;
    const restartGen = activeGeneration;
    engine
      .restart()
      .then(() => {
        if (message.fen && restartGen === activeGeneration) {
          stopped = false;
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
      stopped,
      snapshot: stopped ? null : latestEngineSnapshot,
      status: latestEngineStatus,
    });
    return false;
  }

  return false;
});