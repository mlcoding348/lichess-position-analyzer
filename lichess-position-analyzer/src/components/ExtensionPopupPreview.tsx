import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Check,
  Pause,
  Play,
  RotateCw,
  ShieldAlert,
  Minus,
  Plus,
  X,
  PanelRight,
  Move,
} from 'lucide-react';
import type { BoardOrientation, BoardSnapshot, EngineSnapshot } from '../types/chess';
import { ChessPieceSvg } from './ChessPieceSvg';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

interface ExtensionPopupPreviewProps {
  boardSnapshot: BoardSnapshot | null;
  engineSnapshot: EngineSnapshot | null;
  engineStatus: string;
  depth: number;
  multiPv: number;
  paused: boolean;
  onChangeDepth: (depth: number) => void;
  onChangeMultiPv: (multiPv: number) => void;
  onTogglePaused: () => void;
  onRestartEngine: () => void;
}

export const ExtensionPopupPreview: React.FC<ExtensionPopupPreviewProps> = ({
  boardSnapshot,
  engineSnapshot,
  engineStatus,
  depth,
  multiPv,
  paused,
  onChangeDepth,
  onChangeMultiPv,
  onTogglePaused,
  onRestartEngine,
}) => {
  const [flippedOverride, setFlippedOverride] = useState<BoardOrientation | null>(null);
  const [copiedFen, setCopiedFen] = useState(false);

  // Persistent floating sidebar simulation states
  const [floatingMode, setFloatingMode] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [panelVisible, setPanelVisible] = useState(true);
  const [floatingPos, setFloatingPos] = useState<{ left: number; top: number } | null>(null);
  const [floatingSize, setFloatingSize] = useState<{ width: number; height: number | null }>({
    width: 368,
    height: null,
  });

  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onResize = () => {
      if (!floatingPos || !panelRef.current) return;
      const rect = panelRef.current.getBoundingClientRect();
      setFloatingPos((prev) =>
        prev
          ? {
              left: Math.max(8, Math.min(window.innerWidth - rect.width - 8, prev.left)),
              top: Math.max(8, Math.min(window.innerHeight - 52, prev.top)),
            }
          : null
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [floatingPos]);

  const effectiveOrientation: BoardOrientation =
    flippedOverride || boardSnapshot?.orientation || 'white';

  const engineAllowed = Boolean(boardSnapshot?.engineAllowed);
  const modeEngineEnabled = Boolean(boardSnapshot?.modeEngineEnabled);

  const evalWhitePercent = useMemo(() => {
    if (!engineAllowed || !engineSnapshot?.evaluation) return 50;
    const { scoreType, whiteScore } = engineSnapshot.evaluation;
    if (scoreType === 'mate') return whiteScore > 0 ? 100 : 0;
    const cp = Math.max(-1200, Math.min(1200, whiteScore));
    return 50 + 50 * (2 / (1 + Math.exp(-0.004 * cp)) - 1);
  }, [engineAllowed, engineSnapshot]);

  const miniGrid = useMemo(() => {
    const placement = (boardSnapshot?.fen || '8/8/8/8/8/8/8/8').split(' ')[0];
    const rows = placement.split('/');
    const grid: (string | null)[][] = Array.from({ length: 8 }, () => Array(8).fill(null));
    rows.forEach((rowStr, rIdx) => {
      if (rIdx > 7) return;
      let cIdx = 0;
      for (const ch of rowStr) {
        if (/\d/.test(ch)) {
          cIdx += parseInt(ch, 10);
        } else if (cIdx < 8) {
          grid[rIdx][cIdx] = ch;
          cIdx += 1;
        }
      }
    });
    return grid;
  }, [boardSnapshot?.fen]);

  const bestMoveUci =
    engineAllowed && engineSnapshot?.fen === boardSnapshot?.fen
      ? engineSnapshot?.bestMove || engineSnapshot?.lines?.[0]?.firstMoveUci || null
      : null;

  const miniArrow = useMemo(() => {
    if (!bestMoveUci || bestMoveUci.length < 4) return null;
    const toCoords = (sq: string) => {
      const f = FILES.indexOf(sq[0] as (typeof FILES)[number]);
      const r = 8 - parseInt(sq[1], 10);
      if (f < 0 || r < 0 || r > 7) return null;
      const col = effectiveOrientation === 'black' ? 7 - f : f;
      const row = effectiveOrientation === 'black' ? 7 - r : r;
      return { x: col * 100 + 50, y: row * 100 + 50 };
    };
    const p1 = toCoords(bestMoveUci.slice(0, 2));
    const p2 = toCoords(bestMoveUci.slice(2, 4));
    if (!p1 || !p2) return null;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    return {
      x1: p1.x,
      y1: p1.y,
      x2: p2.x - (dx / len) * 20,
      y2: p2.y - (dy / len) * 20,
    };
  }, [bestMoveUci, effectiveOrientation]);

  const statusLabel = useMemo(() => {
    if (!boardSnapshot?.boardDetected) return 'No Board';
    if (!modeEngineEnabled) return 'Mode Locked';
    if (paused) return 'Paused';
    if (!boardSnapshot.hasAnalyzableBoard) {
      return boardSnapshot.invalidPosition ? 'Invalid FEN' : boardSnapshot.gameStatus;
    }
    const map: Record<string, string> = {
      idle: 'Idle',
      initializing: 'Loading WASM',
      ready: 'Complete',
      analyzing: 'Analyzing',
      stopping: 'Switching',
      terminated: 'Terminated',
      error: 'Error',
    };
    return map[engineStatus] || engineStatus;
  }, [boardSnapshot, modeEngineEnabled, paused, engineStatus]);

  const handleCopyFen = async () => {
    if (!boardSnapshot?.fen) return;
    await navigator.clipboard.writeText(boardSnapshot.fen);
    setCopiedFen(true);
    setTimeout(() => setCopiedFen(false), 1400);
  };

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!floatingMode || (e.target as HTMLElement).closest('button')) return;
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origLeft = rect.left;
    const origTop = rect.top;

    const onMove = (ev: PointerEvent) => {
      const nextLeft = Math.max(8, Math.min(window.innerWidth - rect.width - 8, origLeft + (ev.clientX - startX)));
      const nextTop = Math.max(8, Math.min(window.innerHeight - 48, origTop + (ev.clientY - startY)));
      setFloatingPos({ left: Math.round(nextLeft), top: Math.round(nextTop) });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResizePointerDown = (edge: 'bl' | 'br') => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!floatingMode) return;
    e.stopPropagation();
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origLeft = rect.left;
    const origWidth = rect.width;
    const origHeight = rect.height;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const nextH = Math.max(260, Math.min(window.innerHeight - rect.top - 12, origHeight + dy));
      if (edge === 'br') {
        const nextW = Math.max(300, Math.min(560, origWidth + dx));
        setFloatingSize({ width: Math.round(nextW), height: Math.round(nextH) });
      } else {
        const nextW = Math.max(300, Math.min(560, origWidth - dx));
        const delta = origWidth - nextW;
        setFloatingPos({ left: Math.max(8, Math.round(origLeft + delta)), top: Math.round(rect.top) });
        setFloatingSize({ width: Math.round(nextW), height: Math.round(nextH) });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const nps = engineSnapshot?.nps || 0;
  const npsText = nps >= 1000 ? `${Math.round(nps / 1000)}k nps` : `${nps} nps`;
  const topScore = engineAllowed
    ? engineSnapshot?.evaluation?.scoreText || '0.00'
    : !modeEngineEnabled
    ? 'OFF'
    : paused
    ? 'PAUSE'
    : '--';
  const topMoveSan = engineAllowed ? engineSnapshot?.lines?.[0]?.firstMoveSan || '' : '';

  if (!panelVisible) {
    return (
      <>
        <div className="bg-[#11192C] border border-[#24324A] rounded-xl p-5 flex flex-col items-center justify-center text-center gap-3 min-h-[180px]">
          <p className="text-xs text-slate-400">
            Floating Sidebar closed. Use the right-edge <strong className="text-slate-200">Analyzer</strong> tab or button below to reopen without reloading.
          </p>
          <button
            type="button"
            onClick={() => setPanelVisible(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-md transition-colors cursor-pointer"
          >
            <PanelRight className="w-3.5 h-3.5" />
            <span>Reopen Floating Sidebar</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setPanelVisible(true)}
          className="fixed top-24 right-4 z-50 bg-[#0F172A] hover:bg-[#1E293B] border border-[#334155] hover:border-emerald-500 text-slate-100 px-3 py-2 rounded-lg shadow-xl text-xs font-semibold flex items-center gap-2 cursor-pointer"
        >
          <span>Analyzer</span>
          <span className="font-mono text-emerald-400 tabular-nums">{topScore}</span>
        </button>
      </>
    );
  }

  const floatingStyles: React.CSSProperties = floatingMode
    ? {
        position: 'fixed',
        top: floatingPos ? floatingPos.top : 72,
        left: floatingPos ? floatingPos.left : 'auto',
        right: floatingPos ? 'auto' : 16,
        width: floatingSize.width,
        height: !minimized && floatingSize.height ? floatingSize.height : 'auto',
        maxHeight: 'calc(100vh - 88px)',
        zIndex: 50,
      }
    : {};

  return (
    <>
      {floatingMode && (
        <div className="bg-[#11192C] border border-[#24324A] rounded-xl p-5 flex flex-col items-center justify-center text-center gap-3 min-h-[180px]">
          <p className="text-xs text-slate-300">
            Persistent Floating Sidebar is pinned on the right side of the viewport. Drag its header, resize from bottom corners, or click the chessboard to play moves while it stays open.
          </p>
          <button
            type="button"
            onClick={() => {
              setFloatingMode(false);
              setFloatingPos(null);
            }}
            className="px-3 py-1.5 text-xs font-medium bg-[#1B263B] hover:bg-[#24324A] text-slate-200 border border-[#2C3B57] rounded-md transition-colors cursor-pointer"
          >
            Dock Back Into Grid
          </button>
        </div>
      )}

      <div
        ref={panelRef}
        style={floatingStyles}
        className={`bg-[#11192C] border border-[#24324A] rounded-xl overflow-hidden flex flex-col ${
          floatingMode ? 'shadow-2xl' : ''
        }`}
      >
        {/* Header (Draggable in Floating Mode) */}
        <div
          onPointerDown={handleHeaderPointerDown}
          className={`px-3.5 py-2.5 bg-[#152036] border-b border-[#24324A] flex items-center justify-between gap-2 select-none ${
            floatingMode ? 'cursor-grab active:cursor-grabbing' : ''
          }`}
        >
          <div className="flex items-baseline gap-2 min-w-0">
            {floatingMode && <Move className="w-3.5 h-3.5 text-slate-400 shrink-0 self-center" />}
            <h2 className="text-sm font-semibold text-slate-100 whitespace-nowrap">Floating Sidebar</h2>
            <span className="text-xs text-slate-400 truncate">{statusLabel}</span>
          </div>

          {minimized && (
            <span className="font-mono text-xs font-bold text-emerald-400 tabular-nums whitespace-nowrap">
              {topMoveSan ? `${topScore} · ${topMoveSan}` : topScore}
            </span>
          )}

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setFloatingMode((v) => !v);
                setFloatingPos(null);
              }}
              title={floatingMode ? 'Dock sidebar' : 'Float sidebar on right edge'}
              className="px-2 py-1 text-[11px] font-medium bg-[#1E293B] hover:bg-[#2A3950] text-slate-200 border border-[#334155] rounded transition-colors cursor-pointer"
            >
              {floatingMode ? 'Dock' : 'Float'}
            </button>
            <button
              type="button"
              onClick={() => setFlippedOverride(effectiveOrientation === 'white' ? 'black' : 'white')}
              className="px-2 py-1 text-[11px] font-medium bg-[#1E293B] hover:bg-[#2A3950] text-slate-200 border border-[#334155] rounded transition-colors cursor-pointer"
            >
              Flip
            </button>
            <button
              type="button"
              onClick={() => setMinimized((m) => !m)}
              title={minimized ? 'Maximize panel' : 'Minimize panel'}
              className="w-6 h-6 inline-flex items-center justify-center bg-[#1E293B] hover:bg-[#2A3950] text-slate-200 border border-[#334155] rounded transition-colors cursor-pointer"
            >
              {minimized ? <Plus className="w-3.5 h-3.5" /> : <Minus className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setPanelVisible(false)}
              title="Close sidebar"
              className="w-6 h-6 inline-flex items-center justify-center bg-[#1E293B] hover:bg-[#2A3950] text-slate-200 border border-[#334155] rounded transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {!minimized && (
          <div className="p-4 flex flex-col gap-3.5 overflow-y-auto">
            {/* Explicit Engine Gate Notice */}
            {!engineAllowed && boardSnapshot && (
              <div
                className={`border rounded-lg p-3 flex items-start gap-2.5 ${
                  modeEngineEnabled
                    ? 'bg-slate-700/25 border-slate-600/60'
                    : 'bg-amber-500/10 border-amber-500/40'
                }`}
              >
                <ShieldAlert
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    modeEngineEnabled ? 'text-slate-300' : 'text-amber-400'
                  }`}
                />
                <div className="flex flex-col gap-0.5">
                  <span
                    className={`text-xs font-semibold ${
                      modeEngineEnabled ? 'text-slate-200' : 'text-amber-300'
                    }`}
                  >
                    {!modeEngineEnabled
                      ? `Engine Disabled (${boardSnapshot.modeLabel})`
                      : paused
                      ? 'Engine Paused'
                      : boardSnapshot.invalidPosition
                      ? 'Invalid Position'
                      : boardSnapshot.gameStatus}
                  </span>
                  <p
                    className={`text-xs leading-relaxed ${
                      modeEngineEnabled ? 'text-slate-300' : 'text-amber-100/90'
                    }`}
                  >
                    {boardSnapshot.engineLockReason}
                  </p>
                </div>
              </div>
            )}

            {/* Eval Bar + Mini Board + Telemetry */}
            <div className="grid grid-cols-[22px_164px_1fr] gap-2.5 items-stretch">
              <div
                className="relative w-[22px] h-[164px] bg-[#1E293B] border border-[#334155] rounded overflow-hidden flex flex-col justify-end"
                aria-label="Evaluation bar"
              >
                <div
                  className="w-full bg-slate-50 transition-all duration-200"
                  style={{ height: `${evalWhitePercent.toFixed(1)}%` }}
                />
                <span className="absolute inset-x-0 bottom-1 text-center text-[9px] font-mono font-bold text-white mix-blend-difference tabular-nums">
                  {engineAllowed ? engineSnapshot?.evaluation?.scoreText || '0.00' : '--'}
                </span>
              </div>

              <div className="relative w-[164px] h-[164px] border border-[#334155] rounded overflow-hidden shrink-0">
                <div className="grid grid-cols-8 grid-rows-8 w-full h-full">
                  {Array.from({ length: 64 }).map((_, idx) => {
                    const vRow = Math.floor(idx / 8);
                    const vCol = idx % 8;
                    const rIdx = effectiveOrientation === 'black' ? 7 - vRow : vRow;
                    const fIdx = effectiveOrientation === 'black' ? 7 - vCol : vCol;
                    const sqName = `${FILES[fIdx]}${8 - rIdx}`;
                    const isDark = (rIdx + fIdx) % 2 === 1;
                    const pieceChar = miniGrid[rIdx]?.[fIdx];
                    const isLast = boardSnapshot?.lastMove?.includes(sqName);
                    const isBest =
                      bestMoveUci &&
                      (bestMoveUci.slice(0, 2) === sqName || bestMoveUci.slice(2, 4) === sqName);

                    return (
                      <div
                        key={sqName}
                        className={`relative flex items-center justify-center ${
                          isDark ? 'bg-[#7A91A0]' : 'bg-[#DFE4E8]'
                        } ${isLast ? 'shadow-[inset_0_0_0_99px_rgba(250,204,21,0.34)]' : ''} ${
                          isBest ? 'shadow-[inset_0_0_0_99px_rgba(16,185,129,0.28)]' : ''
                        }`}
                      >
                        {pieceChar && <ChessPieceSvg piece={pieceChar} className="w-[86%] h-[86%]" />}
                      </div>
                    );
                  })}
                </div>

                {miniArrow && (
                  <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 800 800">
                    <defs>
                      <marker id="popup-arrow-head" markerWidth="5" markerHeight="5" refX="2.5" refY="2.5" orient="auto">
                        <polygon points="0,0 5,2.5 0,5" fill="#10B981" />
                      </marker>
                    </defs>
                    <line
                      x1={miniArrow.x1}
                      y1={miniArrow.y1}
                      x2={miniArrow.x2}
                      y2={miniArrow.y2}
                      stroke="#10B981"
                      strokeWidth="18"
                      strokeLinecap="round"
                      strokeOpacity="0.9"
                      markerEnd="url(#popup-arrow-head)"
                    />
                  </svg>
                )}
              </div>

              <div className="bg-[#0B1120] border border-[#24324A] rounded-lg px-2.5 py-2 flex flex-col justify-between min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-slate-400">Eval</span>
                  <span className="text-sm font-mono font-bold text-slate-100 tabular-nums">
                    {engineAllowed ? engineSnapshot?.evaluation?.scoreText || '0.00' : '--'}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-slate-400">Turn</span>
                  <span className="text-xs font-semibold text-slate-200">
                    {boardSnapshot?.turn === 'b' ? 'Black' : 'White'}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-slate-400">Depth</span>
                  <span className="text-xs font-mono font-semibold text-slate-200 tabular-nums">
                    {engineAllowed ? `${engineSnapshot?.depth || 0} / ${depth}` : '--'}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-slate-400">Mode</span>
                  <span className="text-[11px] font-medium text-slate-300 text-right truncate">
                    {boardSnapshot?.gameMode || 'Analysis Board'}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-slate-400">Speed</span>
                  <span className="text-[11px] font-mono text-slate-300 tabular-nums">
                    {engineAllowed ? npsText : '0 nps'}
                  </span>
                </div>
              </div>
            </div>

            {/* Top Candidate Moves */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-medium text-slate-300">Top Candidate Moves (MultiPV {multiPv})</span>
                <span>{boardSnapshot?.gameStatus || 'Active'}</span>
              </div>

              {!engineAllowed ? (
                <div className="bg-[#0B1120] border border-[#24324A] rounded-lg px-3 py-3.5 text-center text-xs text-slate-400">
                  {!modeEngineEnabled
                    ? `Analysis disabled for ${boardSnapshot?.modeLabel || 'this mode'}.`
                    : paused
                    ? 'Engine paused. Click Resume to continue.'
                    : boardSnapshot?.engineLockReason || 'Analysis unavailable for this position.'}
                </div>
              ) : !engineSnapshot?.lines?.length ? (
                <div className="bg-[#0B1120] border border-[#24324A] rounded-lg px-3 py-3.5 text-center text-xs text-slate-400">
                  Calculating Stockfish WASM lines...
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {engineSnapshot.lines.map((line, index) => (
                    <div
                      key={line.multipv}
                      className={`grid grid-cols-[22px_54px_52px_1fr] items-baseline gap-2 px-2.5 py-1.5 rounded-md border text-xs ${
                        index === 0
                          ? 'bg-emerald-500/10 border-emerald-500/40'
                          : 'bg-[#0B1120] border-[#24324A]'
                      }`}
                    >
                      <span className="text-slate-500 font-mono tabular-nums">#{line.multipv}</span>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          line.whiteScore > 25
                            ? 'text-emerald-400'
                            : line.whiteScore < -25
                            ? 'text-rose-400'
                            : 'text-slate-200'
                        }`}
                      >
                        {line.scoreText}
                      </span>
                      <span className="font-semibold text-slate-100">{line.firstMoveSan}</span>
                      <span className="font-mono text-[11px] text-slate-400 truncate" title={line.pvText}>
                        {line.pvText}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Extracted FEN */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400 font-medium">
                  FEN {boardSnapshot?.reconstructedFromHistory ? '· Verified via SAN Replay' : '· Extracted from DOM'}
                </span>
                <button
                  type="button"
                  onClick={handleCopyFen}
                  className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                >
                  {copiedFen ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedFen ? 'Copied' : 'Copy FEN'}</span>
                </button>
              </div>
              <div className="bg-[#0B1120] border border-[#24324A] rounded-md px-2.5 py-1.5 font-mono text-[11px] text-slate-300 break-all">
                {boardSnapshot?.fen || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'}
              </div>
            </div>

            {/* Engine Controls */}
            <div className="pt-2.5 border-t border-[#24324A] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-slate-300">
                  <span className="text-slate-400">Depth</span>
                  <select
                    value={depth}
                    onChange={(e) => onChangeDepth(Number(e.target.value))}
                    className="bg-[#0B1120] border border-[#2C3B57] rounded px-1.5 py-1 text-xs text-slate-100 tabular-nums"
                  >
                    {[10, 12, 14, 16, 18, 20].map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1.5 text-slate-300">
                  <span className="text-slate-400">Lines</span>
                  <select
                    value={multiPv}
                    onChange={(e) => onChangeMultiPv(Number(e.target.value))}
                    className="bg-[#0B1120] border border-[#2C3B57] rounded px-1.5 py-1 text-xs text-slate-100 tabular-nums"
                  >
                    {[1, 2, 3].map((pv) => (
                      <option key={pv} value={pv}>
                        {pv}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onTogglePaused}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#1E293B] hover:bg-[#2A3950] text-slate-200 border border-[#334155] rounded transition-colors cursor-pointer"
                >
                  {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                  <span>{paused ? 'Resume' : 'Pause'}</span>
                </button>
                <button
                  type="button"
                  onClick={onRestartEngine}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#1E293B] hover:bg-[#2A3950] text-slate-200 border border-[#334155] rounded transition-colors cursor-pointer"
                >
                  <RotateCw className="w-3 h-3" />
                  <span>Restart</span>
                </button>
              </div>

              <span className="font-mono text-[11px] text-slate-400">
                {boardSnapshot
                  ? `${boardSnapshot.modeBooleanKey}=${String(boardSnapshot.modeEngineEnabled)}`
                  : 'Code policy: locked'}
              </span>
            </div>
          </div>
        )}

        {/* Resize handles when in Floating Mode */}
        {floatingMode && !minimized && (
          <>
            <div
              onPointerDown={handleResizePointerDown('bl')}
              title="Resize panel"
              className="absolute left-0.5 bottom-0.5 w-3 h-3 cursor-nesw-resize opacity-60 hover:opacity-100"
              style={{
                background:
                  'linear-gradient(225deg, transparent 50%, #94a3b8 50%, #94a3b8 62%, transparent 62%, transparent 78%, #94a3b8 78%)',
              }}
            />
            <div
              onPointerDown={handleResizePointerDown('br')}
              title="Resize panel"
              className="absolute right-0.5 bottom-0.5 w-3 h-3 cursor-nwse-resize opacity-60 hover:opacity-100"
              style={{
                background:
                  'linear-gradient(135deg, transparent 50%, #94a3b8 50%, #94a3b8 62%, transparent 62%, transparent 78%, #94a3b8 78%)',
              }}
            />
          </>
        )}
      </div>
    </>
  );
};
