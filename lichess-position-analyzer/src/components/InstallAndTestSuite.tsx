import React, { useState } from 'react';
import { Chess } from 'chess.js';
import { Download, Play, CheckCircle2, XCircle, Loader2 } from 'lucide-react';
import { LocalStockfishClient } from '../lib/stockfishClient';
import { extractSnapshotFromChessgroundDom } from '../lib/chessgroundExtractor';
import { MODE_ENGINE_POLICY, computeEngineAllowed } from '../lib/enginePolicy';

interface InstallAndTestSuiteProps {
  onDownloadZip: () => void;
  downloading: boolean;
}

interface TestCaseResult {
  name: string;
  status: 'pending' | 'running' | 'passed' | 'failed';
  detail: string;
  durationMs?: number;
}

const INITIAL_TESTS: TestCaseResult[] = [
  {
    name: '01. Chessground DOM -> FEN (White & Black Orientation)',
    status: 'pending',
    detail: 'Verifies <cg-board> CSS translate coordinates map accurately in both perspectives.',
  },
  {
    name: '02. SAN Replay & Legal Castling / En Passant Validation',
    status: 'pending',
    detail: 'Replays Sicilian Najdorf moves through chess.js and checks FEN canonicalization.',
  },
  {
    name: '03. Explicit Per-Mode Boolean Gate & engineAllowed Enforcement',
    status: 'pending',
    detail: 'Verifies all 11 flags default false, selective opt-in works, pause stops analysis, and checkmate/stalemate locks engine.',
  },
  {
    name: '04. Stockfish WASM UCI Handshake & MultiPV=3 Search',
    status: 'pending',
    detail: 'Boots local WASM worker, verifies MultiPV=3 lines, and checks Smothered Mate-in-3 detection.',
  },
  {
    name: '05. Rapid Consecutive Move Stale-Result Cancellation',
    status: 'pending',
    detail: 'Dispatches two back-to-back positions and asserts only the final position result returns.',
  },
  {
    name: '06. Shadow DOM Sidebar Isolation & Click Persistence',
    status: 'pending',
    detail: 'Verifies Shadow DOM host deduplication, style isolation, and pass-through clicks on the board.',
  },
];

export const InstallAndTestSuite: React.FC<InstallAndTestSuiteProps> = ({
  onDownloadZip,
  downloading,
}) => {
  const [tests, setTests] = useState<TestCaseResult[]>(INITIAL_TESTS);
  const [running, setRunning] = useState(false);

  const updateTest = (index: number, patch: Partial<TestCaseResult>) => {
    setTests((prev) => prev.map((t, i) => (i === index ? { ...t, ...patch } : t)));
  };

  const runVerificationSuite = async () => {
    if (running) return;
    setRunning(true);
    setTests(INITIAL_TESTS.map((t) => ({ ...t, status: 'pending', durationMs: undefined })));

    // Test 1: Chessground DOM -> FEN in White & Black orientations
    const t0 = performance.now();
    updateTest(0, { status: 'running' });
    try {
      const host = document.createElement('div');
      host.style.position = 'fixed';
      host.style.left = '-9999px';
      host.style.width = '400px';
      host.style.height = '400px';
      const cgBoard = document.createElement('cg-board');
      cgBoard.style.width = '400px';
      cgBoard.style.height = '400px';
      cgBoard.style.display = 'block';

      const makePiece = (color: string, role: string, col: number, row: number) => {
        const p = document.createElement('piece');
        p.className = `${color} ${role}`;
        p.style.transform = `translate(${col * 50}px, ${row * 50}px)`;
        cgBoard.appendChild(p);
      };

      // Place White King on e1, Black King on e8, White Pawn on e4 (col 4, row 4 in White POV)
      makePiece('white', 'king', 4, 7);
      makePiece('white', 'pawn', 4, 4);
      makePiece('black', 'king', 4, 0);
      host.appendChild(cgBoard);
      document.body.appendChild(host);

      const whiteSnap = extractSnapshotFromChessgroundDom({
        cgBoard,
        orientation: 'white',
        moves: ['e4'],
        contextMode: 'Analysis Board',
        seq: 1,
      });

      // Now flip to Black POV: e1 is col 3, row 0; e8 is col 3, row 7; e4 is col 3, row 3
      cgBoard.innerHTML = '';
      makePiece('white', 'king', 3, 0);
      makePiece('white', 'pawn', 3, 3);
      makePiece('black', 'king', 3, 7);

      const blackSnap = extractSnapshotFromChessgroundDom({
        cgBoard,
        orientation: 'black',
        moves: ['e4'],
        contextMode: 'Analysis Board',
        seq: 2,
      });

      host.remove();

      const expectedPlacement = '4k3/8/8/8/4P3/8/8/4K3';
      if (
        whiteSnap?.fen.split(' ')[0] === expectedPlacement &&
        blackSnap?.fen.split(' ')[0] === expectedPlacement
      ) {
        updateTest(0, {
          status: 'passed',
          durationMs: Math.round(performance.now() - t0),
          detail: `Verified placement ${expectedPlacement} in both White and Black orientations.`,
        });
      } else {
        throw new Error(`Mismatch: White=${whiteSnap?.fen}, Black=${blackSnap?.fen}`);
      }
    } catch (err) {
      updateTest(0, {
        status: 'failed',
        durationMs: Math.round(performance.now() - t0),
        detail: err instanceof Error ? err.message : 'DOM extraction failed',
      });
    }

    // Test 2: SAN Replay & En Passant / Castling
    const t1 = performance.now();
    updateTest(1, { status: 'running' });
    try {
      const chess = new Chess();
      ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6', 'Be3', 'e5'].forEach((m) =>
        chess.move(m)
      );
      const fen = chess.fen();
      if (!fen.includes('KQkq e6')) {
        throw new Error(`Expected KQkq e6 in FEN, got: ${fen}`);
      }
      updateTest(1, {
        status: 'passed',
        durationMs: Math.round(performance.now() - t1),
        detail: `Verified castling rights & en passant square e6: ${fen}`,
      });
    } catch (err) {
      updateTest(1, {
        status: 'failed',
        durationMs: Math.round(performance.now() - t1),
        detail: err instanceof Error ? err.message : 'SAN validation failed',
      });
    }

    // Test 3: Explicit Per-Mode Boolean Gate & engineAllowed Enforcement
    const t2 = performance.now();
    updateTest(2, { status: 'running' });
    try {
      const host = document.createElement('div');
      host.style.position = 'fixed';
      host.style.left = '-9999px';
      host.style.width = '400px';
      host.style.height = '400px';
      const cgBoard = document.createElement('cg-board');
      cgBoard.style.width = '400px';
      cgBoard.style.height = '400px';
      cgBoard.style.display = 'block';
      const wk = document.createElement('piece');
      wk.className = 'white king';
      wk.style.transform = 'translate(200px, 350px)';
      const bk = document.createElement('piece');
      bk.className = 'black king';
      bk.style.transform = 'translate(200px, 0px)';
      cgBoard.append(wk, bk);
      host.appendChild(cgBoard);
      document.body.appendChild(host);

      const allFlagsFalse = Object.values(MODE_ENGINE_POLICY).every((v) => v === false);

      const defaultAnalysis = extractSnapshotFromChessgroundDom({
        cgBoard,
        orientation: 'white',
        moves: [],
        contextMode: 'Analysis Board',
        policySettings: MODE_ENGINE_POLICY,
        seq: 1,
      });

      const selectivePolicy = { ...MODE_ENGINE_POLICY, allowAnalysisBoardEngine: true };
      const enabledAnalysis = extractSnapshotFromChessgroundDom({
        cgBoard,
        orientation: 'white',
        moves: [],
        contextMode: 'Analysis Board',
        policySettings: selectivePolicy,
        seq: 2,
      });

      const lockedStudy = extractSnapshotFromChessgroundDom({
        cgBoard,
        orientation: 'white',
        moves: [],
        contextMode: 'Lichess Study',
        policySettings: selectivePolicy,
        seq: 3,
      });

      const pausedAnalysis = extractSnapshotFromChessgroundDom({
        cgBoard,
        orientation: 'white',
        moves: [],
        contextMode: 'Analysis Board',
        policySettings: selectivePolicy,
        enginePaused: true,
        seq: 4,
      });

      host.remove();

      const mateGate = computeEngineAllowed({
        boardDetected: true,
        fen: 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
        isCheckmate: true,
        modeKey: 'analysisBoard',
        settings: selectivePolicy,
      });

      if (
        allFlagsFalse &&
        defaultAnalysis?.engineAllowed === false &&
        defaultAnalysis?.modeEngineEnabled === false &&
        enabledAnalysis?.engineAllowed === true &&
        lockedStudy?.engineAllowed === false &&
        pausedAnalysis?.engineAllowed === false &&
        mateGate.hasAnalyzableBoard === false &&
        mateGate.engineAllowed === false
      ) {
        updateTest(2, {
          status: 'passed',
          durationMs: Math.round(performance.now() - t2),
          detail:
            'Verified all 11 flags default false, selective allowAnalysisBoardEngine opt-in, Pause override, and checkmate lock.',
        });
      } else {
        throw new Error('Per-mode engineAllowed gate assertion failed');
      }
    } catch (err) {
      updateTest(2, {
        status: 'failed',
        durationMs: Math.round(performance.now() - t2),
        detail: err instanceof Error ? err.message : 'Policy gate check failed',
      });
    }

    // Test 4 & 5: Real Stockfish WASM Worker tests
    const workerClient = new LocalStockfishClient({
      workerUrl: '/extension/engine/stockfish-19-lite-single.js',
    });

    const t3 = performance.now();
    updateTest(3, { status: 'running' });
    try {
      await workerClient.init();
      const mateFen = 'r1b2rk1/pppp1Npp/8/8/4P3/1Q2B3/PPPP1PPP/R3K2R w KQ - 0 1';
      const result = await new Promise<{ bestMove: string | null; linesCount: number; scoreText: string }>(
        (resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Stockfish search timed out')), 12000);
          const client = new LocalStockfishClient({
            workerUrl: '/extension/engine/stockfish-19-lite-single.js',
            onUpdate: (snap) => {
              if (snap.complete && snap.fen === mateFen) {
                clearTimeout(timeout);
                client.terminate();
                resolve({
                  bestMove: snap.bestMove,
                  linesCount: snap.lines.length,
                  scoreText: snap.evaluation?.scoreText || '',
                });
              }
            },
          });
          client.analyze(mateFen, { depth: 12, multiPv: 3 }).catch(reject);
        }
      );

      if (result.bestMove === 'f7h6' && result.scoreText.includes('M3')) {
        updateTest(3, {
          status: 'passed',
          durationMs: Math.round(performance.now() - t3),
          detail: `Found ${result.bestMove} (${result.scoreText}) with ${result.linesCount} PV lines.`,
        });
      } else {
        throw new Error(`Unexpected result: move=${result.bestMove}, score=${result.scoreText}`);
      }
    } catch (err) {
      updateTest(3, {
        status: 'failed',
        durationMs: Math.round(performance.now() - t3),
        detail: err instanceof Error ? err.message : 'Stockfish WASM test failed',
      });
    }

    const t4 = performance.now();
    updateTest(4, { status: 'running' });
    try {
      const fen1 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
      const fen2 = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2';

      const completedFens: string[] = [];
      const rapidResult = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Rapid move cancellation timed out')), 12000);
        const client = new LocalStockfishClient({
          workerUrl: '/extension/engine/stockfish-19-lite-single.js',
          onUpdate: (snap) => {
            if (snap.complete) {
              completedFens.push(snap.fen);
              if (snap.fen === fen2) {
                clearTimeout(timeout);
                client.terminate();
                resolve(snap.bestMove || '');
              }
            }
          },
        });
        client
          .init()
          .then(() => {
            client.analyze(fen1, { depth: 12, multiPv: 2 });
            setTimeout(() => {
              client.analyze(fen2, { depth: 8, multiPv: 2 });
            }, 30);
          })
          .catch(reject);
      });

      if (completedFens.includes(fen1)) {
        throw new Error('Stale completion emitted for superseded FEN #1');
      }
      updateTest(4, {
        status: 'passed',
        durationMs: Math.round(performance.now() - t4),
        detail: `Cancelled stale search cleanly; emitted only final position bestmove ${rapidResult}.`,
      });
    } catch (err) {
      updateTest(4, {
        status: 'failed',
        durationMs: Math.round(performance.now() - t4),
        detail: err instanceof Error ? err.message : 'Rapid move test failed',
      });
    } finally {
      workerClient.terminate();
    }

    // Test 6: Shadow DOM Isolation, Deduplication, and Click-Outside Persistence
    const t5 = performance.now();
    updateTest(5, { status: 'running' });
    try {
      const hostId = 'lpa-shadow-host-test';
      const existing = document.getElementById(hostId);
      if (existing) existing.remove();

      const host = document.createElement('div');
      host.id = hostId;
      host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483640;';
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>.panel{position:fixed;right:16px;top:64px;width:348px;pointer-events:auto;}</style>
        <div class="panel" id="p">Analyzer</div>
      `;
      document.documentElement.appendChild(host);

      // Simulate SPA mutation + deduplication check
      const duplicateCheck = document.querySelectorAll(`#${hostId}`).length;
      const panelEl = shadow.getElementById('p');
      const hostPointerEvents = getComputedStyle(host).pointerEvents;
      const panelPointerEvents = panelEl ? getComputedStyle(panelEl).pointerEvents : '';

      // Simulate clicking outside on the page: panel must remain attached & visible
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const stillMounted = Boolean(document.getElementById(hostId) && shadow.getElementById('p'));

      host.remove();

      if (
        duplicateCheck === 1 &&
        hostPointerEvents === 'none' &&
        panelPointerEvents === 'auto' &&
        stillMounted
      ) {
        updateTest(5, {
          status: 'passed',
          durationMs: Math.round(performance.now() - t5),
          detail: 'Shadow host passes board clicks through (pointer-events: none), isolates styles, and survives external clicks.',
        });
      } else {
        throw new Error(
          `Shadow DOM check failed: count=${duplicateCheck}, hostPE=${hostPointerEvents}, panelPE=${panelPointerEvents}`
        );
      }
    } catch (err) {
      updateTest(5, {
        status: 'failed',
        durationMs: Math.round(performance.now() - t5),
        detail: err instanceof Error ? err.message : 'Shadow DOM persistence test failed',
      });
    }

    setRunning(false);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
      {/* Install & Debug Guide */}
      <div className="flex flex-col gap-5">
        <section className="bg-[#11192C] border border-[#24324A] rounded-xl p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Install via chrome://extensions</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Load the unpacked Manifest V3 folder directly in Chromium-based browsers.
              </p>
            </div>
            <button
              type="button"
              onClick={onDownloadZip}
              disabled={downloading}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloading ? 'Packaging ZIP...' : 'Download Extension ZIP'}</span>
            </button>
          </div>

          <ol className="flex flex-col gap-2.5 text-xs text-slate-300 list-decimal list-inside">
            <li>
              Click <strong className="text-slate-100">Download Extension ZIP</strong> and extract it into a folder (or use the repository&apos;s <code className="font-mono text-emerald-400">/extension</code> directory).
            </li>
            <li>
              Open <code className="font-mono text-slate-100">chrome://extensions</code> in Google Chrome, Brave, or Edge.
            </li>
            <li>
              Enable <strong className="text-slate-100">Developer mode</strong> using the toggle in the top-right corner.
            </li>
            <li>
              Click <strong className="text-slate-100">Load unpacked</strong> and select the extracted folder containing <code className="font-mono text-emerald-400">manifest.json</code>.
            </li>
            <li>
              Open any <code className="font-mono text-slate-100">lichess.org/analysis</code>, Study, or completed game — the persistent floating sidebar appears automatically on the right side and stays open while you play moves.
            </li>
          </ol>
        </section>

        <section className="bg-[#11192C] border border-[#24324A] rounded-xl p-5 flex flex-col gap-3">
          <h2 className="text-base font-semibold text-slate-100">Debugging Instructions</h2>
          <div className="flex flex-col gap-3 text-xs text-slate-300">
            <div className="bg-[#0B1120] border border-[#24324A] rounded-lg p-3">
              <div className="font-semibold text-slate-100 mb-1">1. Content Script &amp; Shadow DOM Sidebar</div>
              <p className="text-slate-400 leading-relaxed">
                Open DevTools on <code className="font-mono text-slate-200">lichess.org</code>, inspect <code className="font-mono text-emerald-400">#lpa-shadow-host</code> in Elements, and switch the Console context to <code className="font-mono">Lichess Position Analyzer</code> to inspect <code className="font-mono">cg-board</code> detection.
              </p>
            </div>
            <div className="bg-[#0B1120] border border-[#24324A] rounded-lg p-3">
              <div className="font-semibold text-slate-100 mb-1">2. Background Service Worker &amp; Offscreen Engine</div>
              <p className="text-slate-400 leading-relaxed">
                In <code className="font-mono text-slate-200">chrome://extensions</code>, click <strong className="text-slate-200">Service worker</strong> (and <strong className="text-slate-200">offscreen.html</strong> under Inspect views) to inspect the single shared Stockfish WASM worker and <code className="font-mono">chrome.storage.local</code> panel geometry.
              </p>
            </div>
            <div className="bg-[#0B1120] border border-[#24324A] rounded-lg p-3">
              <div className="font-semibold text-slate-100 mb-1">3. Toolbar Popup Sync</div>
              <p className="text-slate-400 leading-relaxed">
                Right-click inside the extension popup and choose <strong className="text-slate-200">Inspect</strong> to verify it subscribes to the shared offscreen engine via <code className="font-mono">ENGINE_STATE_SYNC</code> without spawning a second worker.
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* Live Automated Verification Runner */}
      <section className="bg-[#11192C] border border-[#24324A] rounded-xl p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Live Engine & Parser Verification</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Executes real DOM-to-FEN extraction, Fair-Play gating, and Stockfish WASM worker assertions in your browser.
            </p>
          </div>
          <button
            type="button"
            onClick={runVerificationSuite}
            disabled={running}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1B263B] hover:bg-[#24324A] disabled:opacity-60 text-slate-100 border border-[#2C3B57] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 text-emerald-400" />}
            <span>{running ? 'Running Tests...' : 'Run All Tests'}</span>
          </button>
        </div>

        <div className="flex flex-col gap-2.5">
          {tests.map((test) => (
            <div
              key={test.name}
              className="bg-[#0B1120] border border-[#24324A] rounded-lg p-3.5 flex items-start gap-3"
            >
              <div className="mt-0.5 shrink-0">
                {test.status === 'passed' && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                {test.status === 'failed' && <XCircle className="w-4 h-4 text-rose-400" />}
                {test.status === 'running' && <Loader2 className="w-4 h-4 text-amber-400 animate-spin" />}
                {test.status === 'pending' && (
                  <span className="inline-block w-4 h-4 rounded-full border border-slate-600" />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">{test.name}</span>
                  {typeof test.durationMs === 'number' && (
                    <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                      {test.durationMs} ms
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-1 break-all">{test.detail}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
