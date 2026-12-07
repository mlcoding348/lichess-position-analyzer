import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { Download } from 'lucide-react';
import { PRESET_POSITIONS } from './data/presets';
import { extractSnapshotFromChessgroundDom } from './lib/chessgroundExtractor';
import { MODE_DEFINITIONS, MODE_ENGINE_POLICY } from './lib/enginePolicy';
import { downloadExtensionZip } from './lib/extensionPackager';
import { LocalStockfishClient } from './lib/stockfishClient';
import { SimulatedLichessBoard } from './components/SimulatedLichessBoard';
import { ExtensionPopupPreview } from './components/ExtensionPopupPreview';
import { SourceExplorer } from './components/SourceExplorer';
import { InstallAndTestSuite } from './components/InstallAndTestSuite';
import type {
  BoardOrientation,
  BoardSnapshot,
  EngineSnapshot,
  LichessContextMode,
  ModeBooleanKey,
  ModeEnginePolicy,
  PresetPosition,
} from './types/chess';

type ActiveTab = 'simulator' | 'source' | 'install';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('simulator');
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');

  // Simulator board state
  const [activePresetId, setActivePresetId] = useState<string>(PRESET_POSITIONS[1].id);
  const [baseFen, setBaseFen] = useState<string | undefined>(undefined);
  const [fen, setFen] = useState<string>(PRESET_POSITIONS[1].fen);
  const [moves, setMoves] = useState<string[]>(PRESET_POSITIONS[1].moves);
  const [lastMove, setLastMove] = useState<string[]>(['a7', 'a6']);
  const [orientation, setOrientation] = useState<BoardOrientation>(PRESET_POSITIONS[1].orientation);
  const [contextMode, setContextMode] = useState<LichessContextMode>(PRESET_POSITIONS[1].contextMode);

  // Extension settings & explicit per-mode boolean flags (all false by default)
  const [depth, setDepth] = useState<number>(14);
  const [multiPv, setMultiPv] = useState<number>(3);
  const [paused, setPaused] = useState<boolean>(false);
  const [policySettings, setPolicySettings] = useState<ModeEnginePolicy>({ ...MODE_ENGINE_POLICY });
  const [boardSnapshot, setBoardSnapshot] = useState<BoardSnapshot | null>(null);
  const [engineSnapshot, setEngineSnapshot] = useState<EngineSnapshot | null>(null);
  const [engineStatus, setEngineStatus] = useState<string>('idle');

  const cgBoardRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<LocalStockfishClient | null>(null);
  const seqRef = useRef<number>(0);
  const lastJobKeyRef = useRef<string>('');
  const engineAllowedRef = useRef<boolean>(false);

  // Initialize local Stockfish WASM Web Worker
  useEffect(() => {
    const client = new LocalStockfishClient({
      workerUrl: '/extension/engine/stockfish-19-lite-single.js',
      onStatus: (status) => setEngineStatus(status),
      onUpdate: (snap) => {
        if (!engineAllowedRef.current) return;
        setEngineSnapshot(snap);
      },
    });
    engineRef.current = client;
    client.init().catch(() => {
      setEngineStatus('error');
    });

    return () => {
      client.terminate();
      engineRef.current = null;
    };
  }, []);

  // Run real DOM extraction from <cg-board> whenever board DOM, context, or policy flags update
  const syncDomSnapshot = useCallback(() => {
    const cgBoard = cgBoardRef.current;
    if (!cgBoard) return;
    seqRef.current += 1;
    const snap = extractSnapshotFromChessgroundDom({
      cgBoard,
      orientation,
      moves,
      baseFen,
      contextMode,
      enginePaused: paused,
      policySettings,
      seq: seqRef.current,
    });
    if (snap) {
      engineAllowedRef.current = snap.engineAllowed;
      setBoardSnapshot(snap);
    }
  }, [orientation, moves, baseFen, contextMode, paused, policySettings]);

  useEffect(() => {
    const frameId = requestAnimationFrame(() => syncDomSnapshot());
    const cgBoard = cgBoardRef.current;
    if (!cgBoard) return () => cancelAnimationFrame(frameId);

    const observer = new MutationObserver(() => {
      requestAnimationFrame(() => syncDomSnapshot());
    });
    observer.observe(cgBoard, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });

    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [syncDomSnapshot, fen, orientation, activeTab]);

  // Trigger Stockfish analysis ONLY when boardSnapshot.engineAllowed === true
  useEffect(() => {
    const client = engineRef.current;
    if (!client || !boardSnapshot) return;

    engineAllowedRef.current = boardSnapshot.engineAllowed;

    if (boardSnapshot.engineAllowed !== true) {
      client.stop();
      lastJobKeyRef.current = '';
      setEngineSnapshot(null);
      return;
    }

    const jobKey = `${boardSnapshot.fen}|${depth}|${multiPv}`;
    if (jobKey === lastJobKeyRef.current) return;
    lastJobKeyRef.current = jobKey;

    client.analyze(boardSnapshot.fen, { depth, multiPv }).catch(() => {});
  }, [boardSnapshot, depth, multiPv]);

  const handleLoadPreset = (preset: PresetPosition) => {
    setActivePresetId(preset.id);
    setBaseFen(preset.moves.length === 0 ? preset.fen : undefined);
    setFen(preset.fen);
    setMoves(preset.moves);
    setOrientation(preset.orientation);
    setContextMode(preset.contextMode);
    setLastMove([]);
    lastJobKeyRef.current = '';
  };

  const handlePlayMove = (from: string, to: string, promotion?: string) => {
    try {
      const chess = new Chess(fen);
      const moveObj = chess.move({ from, to, promotion: promotion || 'q' });
      if (!moveObj) return;
      setFen(chess.fen());
      setMoves((prev) => [...prev, moveObj.san]);
      setLastMove([from, to]);
      setActivePresetId('');
    } catch {
      // Ignore illegal moves
    }
  };

  const handleLoadCustomFen = (nextFen: string) => {
    setBaseFen(nextFen);
    setFen(nextFen);
    setMoves([]);
    setLastMove([]);
    setActivePresetId('');
    lastJobKeyRef.current = '';
  };

  const handleResetBoard = () => {
    handleLoadPreset(PRESET_POSITIONS[0]);
  };

  const handleRestartEngine = async () => {
    const client = engineRef.current;
    if (!client) return;
    lastJobKeyRef.current = '';
    setEngineSnapshot(null);
    await client.restart();
    if (boardSnapshot && boardSnapshot.engineAllowed === true) {
      lastJobKeyRef.current = `${boardSnapshot.fen}|${depth}|${multiPv}`;
      client.analyze(boardSnapshot.fen, { depth, multiPv }).catch(() => {});
    }
  };

  const handleDownloadZip = async () => {
    if (downloading) return;
    setDownloading(true);
    setDownloadError('');
    try {
      await downloadExtensionZip();
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Failed to package extension ZIP.');
    } finally {
      setDownloading(false);
    }
  };

  const toggleSimulatedFlag = (key: ModeBooleanKey) => {
    lastJobKeyRef.current = '';
    setPolicySettings((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const bestMoveUci =
    boardSnapshot?.engineAllowed && engineSnapshot?.fen === boardSnapshot?.fen
      ? engineSnapshot?.bestMove || engineSnapshot?.lines?.[0]?.firstMoveUci || null
      : null;

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-[#1E2B42] bg-[#0D1526]">
        <div className="max-w-[1320px] mx-auto px-6 py-3.5 flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('simulator');
            }}
            className="text-lg font-display font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
          >
            Lichess Position Analyzer
          </a>

          <nav className="flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('simulator')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'simulator'
                  ? 'border-emerald-500 text-slate-50'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Simulator
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('source')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'source'
                  ? 'border-emerald-500 text-slate-50'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Architecture & Source
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('install')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'install'
                  ? 'border-emerald-500 text-slate-50'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Install & Tests
            </button>
          </nav>

          <button
            type="button"
            onClick={handleDownloadZip}
            disabled={downloading}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloading ? 'Packaging...' : 'Download Extension'}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-6 py-6 flex flex-col gap-6">
        {downloadError && (
          <div className="bg-rose-500/10 border border-rose-500/40 rounded-lg px-4 py-2.5 text-xs text-rose-300">
            {downloadError}
          </div>
        )}

        {activeTab === 'simulator' && (
          <>
            {/* Compact Hero + Preset Switcher */}
            <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-2 border-b border-[#1E2B42]">
              <div className="max-w-2xl">
                <h1 className="text-2xl font-display font-bold tracking-tight text-slate-50 [text-wrap:balance]">
                  Real-Time Stockfish WASM Analysis for Lichess
                </h1>
                <p className="text-sm text-slate-400 mt-1">
                  Manifest V3 extension reading Chessground DOM positions via chess.js with local UCI Web Worker evaluation gated by explicit per-mode booleans (all false by default).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_POSITIONS.map((preset) => {
                  const selected = preset.id === activePresetId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleLoadPreset(preset)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        selected
                          ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                          : 'bg-[#11192C] border-[#24324A] text-slate-300 hover:bg-[#19243D]'
                      }`}
                    >
                      {preset.title}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Primary 2-Column Simulator Split */}
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_440px] gap-6 items-start">
              <div className="flex flex-col gap-5">
                <SimulatedLichessBoard
                  fen={fen}
                  orientation={orientation}
                  lastMove={lastMove}
                  bestMoveUci={bestMoveUci}
                  engineAllowed={Boolean(boardSnapshot?.engineAllowed)}
                  moves={moves}
                  contextMode={contextMode}
                  onPlayMove={handlePlayMove}
                  onFlipOrientation={() =>
                    setOrientation((prev) => (prev === 'white' ? 'black' : 'white'))
                  }
                  onResetBoard={handleResetBoard}
                  onChangeContextMode={(mode) => setContextMode(mode)}
                  onLoadCustomFen={handleLoadCustomFen}
                  cgBoardRef={cgBoardRef}
                />

                {/* Simulator Test Bench for Code-Controlled engine-policy.js Flags */}
                <section className="bg-[#11192C] border border-[#24324A] rounded-xl p-4 flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-slate-100">
                        Simulated engine-policy.js Gate Matrix (Extension Defaults: All false)
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Toggle flags here to test how <code className="font-mono text-emerald-400">computeEngineAllowed()</code> gates Stockfish per Lichess mode. Production extension flags are code-only in <code className="font-mono text-slate-300">engine-policy.js</code>.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        lastJobKeyRef.current = '';
                        setPolicySettings({ ...MODE_ENGINE_POLICY });
                      }}
                      className="px-2.5 py-1 text-[11px] font-medium bg-[#1B263B] hover:bg-[#24324A] text-slate-200 border border-[#2C3B57] rounded transition-colors cursor-pointer"
                    >
                      Reset All False
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                    {Object.entries(MODE_DEFINITIONS).map(([key, def]) => {
                      const activeMode = boardSnapshot?.modeKey === key;
                      const enabled = policySettings[def.booleanKey];
                      return (
                        <button
                          key={def.booleanKey}
                          type="button"
                          onClick={() => toggleSimulatedFlag(def.booleanKey)}
                          className={`text-left px-2.5 py-2 rounded-md border text-[11px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            activeMode
                              ? 'border-emerald-500/60 bg-emerald-500/10'
                              : 'border-[#24324A] bg-[#0B1120] hover:bg-[#152036]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-slate-200 truncate">{def.label}</div>
                            <div className="font-mono text-[10px] text-slate-400 truncate">
                              {def.booleanKey}
                            </div>
                          </div>
                          <span
                            className={`font-mono font-semibold shrink-0 ${
                              enabled ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          >
                            {String(enabled)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              </div>

              <ExtensionPopupPreview
                boardSnapshot={boardSnapshot}
                engineSnapshot={engineSnapshot}
                engineStatus={engineStatus}
                depth={depth}
                multiPv={multiPv}
                paused={paused}
                onChangeDepth={(d) => {
                  lastJobKeyRef.current = '';
                  setDepth(d);
                }}
                onChangeMultiPv={(pv) => {
                  lastJobKeyRef.current = '';
                  setMultiPv(pv);
                }}
                onTogglePaused={() => {
                  lastJobKeyRef.current = '';
                  setPaused((p) => !p);
                }}
                onRestartEngine={handleRestartEngine}
              />
            </div>
          </>
        )}

        {activeTab === 'source' && <SourceExplorer />}

        {activeTab === 'install' && (
          <InstallAndTestSuite onDownloadZip={handleDownloadZip} downloading={downloading} />
        )}
      </main>
    </div>
  );
}
