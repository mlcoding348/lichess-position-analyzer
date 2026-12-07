import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess, type Square } from 'chess.js';
import { RotateCcw, ArrowLeftRight } from 'lucide-react';
import type { BoardOrientation, LichessContextMode } from '../types/chess';
import { ChessPieceSvg } from './ChessPieceSvg';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const ROLE_CLASS: Record<string, string> = {
  k: 'king',
  q: 'queen',
  r: 'rook',
  b: 'bishop',
  n: 'knight',
  p: 'pawn',
};

interface SimulatedLichessBoardProps {
  fen: string;
  orientation: BoardOrientation;
  lastMove: string[];
  bestMoveUci: string | null;
  engineAllowed: boolean;
  moves: string[];
  contextMode: LichessContextMode;
  onPlayMove: (from: string, to: string, promotion?: string) => void;
  onFlipOrientation: () => void;
  onResetBoard: () => void;
  onChangeContextMode: (mode: LichessContextMode) => void;
  onLoadCustomFen: (fen: string) => void;
  cgBoardRef: React.RefObject<HTMLDivElement | null>;
}

const CONTEXT_MODES: LichessContextMode[] = [
  'Analysis Board',
  'Lichess Study',
  'Board Editor',
  'Practice',
  'Tactical Puzzle',
  'Lichess TV',
  'Post-Game Review',
  'Stockfish AI Training',
  'Live Casual Game',
  'Live Rated Game',
  'Board View',
];

export const SimulatedLichessBoard: React.FC<SimulatedLichessBoardProps> = ({
  fen,
  orientation,
  lastMove,
  bestMoveUci,
  engineAllowed,
  moves,
  contextMode,
  onPlayMove,
  onFlipOrientation,
  onResetBoard,
  onChangeContextMode,
  onLoadCustomFen,
  cgBoardRef,
}) => {
  const [selectedSquare, setSelectedSquare] = useState<string | null>(null);
  const [boardSize, setBoardSize] = useState<number>(480);
  const [fenInput, setFenInput] = useState<string>(fen);
  const [fenError, setFenError] = useState<string>('');
  const [pendingPromotion, setPendingPromotion] = useState<{ from: string; to: string } | null>(null);
  const boardContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setFenInput(fen);
    setFenError('');
    setSelectedSquare(null);
    setPendingPromotion(null);
  }, [fen]);

  useEffect(() => {
    const el = boardContainerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) setBoardSize(rect.width);
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const chess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);

  const legalTargets = useMemo(() => {
    if (!selectedSquare) return new Map<string, boolean>();
    const map = new Map<string, boolean>();
    const legal = chess.moves({ square: selectedSquare as Square, verbose: true });
    for (const mv of legal) {
      map.set(mv.to, Boolean(mv.promotion));
    }
    return map;
  }, [chess, selectedSquare]);

  const pieceList = useMemo(() => {
    const out: { square: string; fenChar: string; colorClass: string; roleClass: string; col: number; row: number }[] = [];
    const board = chess.board();
    for (let r = 0; r < 8; r += 1) {
      for (let c = 0; c < 8; c += 1) {
        const cell = board[r][c];
        if (!cell) continue;
        const square = `${FILES[c]}${8 - r}`;
        const visualCol = orientation === 'black' ? 7 - c : c;
        const visualRow = orientation === 'black' ? 7 - r : r;
        const fenChar = cell.color === 'w' ? cell.type.toUpperCase() : cell.type;
        out.push({
          square,
          fenChar,
          colorClass: cell.color === 'w' ? 'white' : 'black',
          roleClass: ROLE_CLASS[cell.type] || 'pawn',
          col: visualCol,
          row: visualRow,
        });
      }
    }
    return out;
  }, [chess, orientation]);

  const sqSize = boardSize / 8;

  const squareToVisual = (sq: string) => {
    const fileIdx = FILES.indexOf(sq[0] as (typeof FILES)[number]);
    const rankIdx = 8 - parseInt(sq[1], 10);
    if (fileIdx < 0 || rankIdx < 0 || rankIdx > 7) return null;
    return {
      col: orientation === 'black' ? 7 - fileIdx : fileIdx,
      row: orientation === 'black' ? 7 - rankIdx : rankIdx,
    };
  };

  const handleSquareClick = (sq: string) => {
    if (pendingPromotion) return;

    if (selectedSquare && legalTargets.has(sq)) {
      const needsPromo = legalTargets.get(sq);
      if (needsPromo) {
        setPendingPromotion({ from: selectedSquare, to: sq });
      } else {
        onPlayMove(selectedSquare, sq);
        setSelectedSquare(null);
      }
      return;
    }

    const piece = chess.get(sq as Square);
    if (piece && piece.color === chess.turn()) {
      setSelectedSquare(sq === selectedSquare ? null : sq);
    } else {
      setSelectedSquare(null);
    }
  };

  const arrowCoords = useMemo(() => {
    if (!engineAllowed || !bestMoveUci || bestMoveUci.length < 4) return null;
    const p1 = squareToVisual(bestMoveUci.slice(0, 2));
    const p2 = squareToVisual(bestMoveUci.slice(2, 4));
    if (!p1 || !p2) return null;
    const x1 = p1.col * 100 + 50;
    const y1 = p1.row * 100 + 50;
    const x2 = p2.col * 100 + 50;
    const y2 = p2.row * 100 + 50;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    return {
      x1,
      y1,
      x2: x2 - (dx / len) * 20,
      y2: y2 - (dy / len) * 20,
    };
  }, [engineAllowed, bestMoveUci, orientation]);

  const handleApplyFen = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const validated = new Chess(fenInput.trim());
      setFenError('');
      onLoadCustomFen(validated.fen());
    } catch {
      setFenError('Invalid FEN string. Check piece placement, side to move, and king counts.');
    }
  };

  const movePairs = useMemo(() => {
    const pairs: { num: number; white?: string; black?: string }[] = [];
    for (let i = 0; i < moves.length; i += 2) {
      pairs.push({
        num: Math.floor(i / 2) + 1,
        white: moves[i],
        black: moves[i + 1],
      });
    }
    return pairs;
  }, [moves]);

  return (
    <div className="bg-[#11192C] border border-[#24324A] rounded-xl p-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Simulated Lichess Chessground Board</h2>
          <p className="text-xs text-slate-400">
            Live &lt;cg-board&gt; DOM nodes · Perspective: {orientation === 'white' ? 'White' : 'Black'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <span className="text-slate-400">Lichess Context</span>
            <select
              value={contextMode}
              onChange={(e) => onChangeContextMode(e.target.value as LichessContextMode)}
              className="bg-[#0B1120] border border-[#2C3B57] rounded-md px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              {CONTEXT_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={onFlipOrientation}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1B263B] hover:bg-[#24324A] text-slate-200 border border-[#2C3B57] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            <span>Flip</span>
          </button>

          <button
            type="button"
            onClick={onResetBoard}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1B263B] hover:bg-[#24324A] text-slate-200 border border-[#2C3B57] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,480px)_1fr] gap-5 items-start">
        <div className="relative w-full max-w-[480px] aspect-square mx-auto xl:mx-0">
          <div
            ref={boardContainerRef}
            className={`cg-wrap w-full h-full rounded-lg overflow-hidden border border-[#2C3B57] relative ${
              orientation === 'black' ? 'orientation-black' : 'orientation-white'
            }`}
          >
            {/* Visual 8x8 grid with coordinates and click handlers */}
            <div className="grid grid-cols-8 grid-rows-8 w-full h-full">
              {Array.from({ length: 64 }).map((_, idx) => {
                const visualRow = Math.floor(idx / 8);
                const visualCol = idx % 8;
                const rankIdx = orientation === 'black' ? 7 - visualRow : visualRow;
                const fileIdx = orientation === 'black' ? 7 - visualCol : visualCol;
                const sqName = `${FILES[fileIdx]}${8 - rankIdx}`;
                const isDark = (rankIdx + fileIdx) % 2 === 1;
                const isSelected = selectedSquare === sqName;
                const isLegal = legalTargets.has(sqName);
                const hasPieceOnSquare = Boolean(chess.get(sqName as Square));

                return (
                  <button
                    key={sqName}
                    type="button"
                    aria-label={`Square ${sqName}`}
                    onClick={() => handleSquareClick(sqName)}
                    className={`relative flex items-center justify-center focus:outline-none cursor-pointer ${
                      isDark ? 'bg-[#7A91A0]' : 'bg-[#DFE4E8]'
                    } ${isSelected ? 'ring-2 ring-inset ring-emerald-500 bg-emerald-400/35' : ''}`}
                  >
                    {visualCol === 0 && (
                      <span
                        className={`absolute top-0.5 left-1 text-[10px] font-mono font-semibold leading-none ${
                          isDark ? 'text-[#DFE4E8]' : 'text-[#5A707E]'
                        }`}
                      >
                        {8 - rankIdx}
                      </span>
                    )}
                    {visualRow === 7 && (
                      <span
                        className={`absolute bottom-0.5 right-1 text-[10px] font-mono font-semibold leading-none ${
                          isDark ? 'text-[#DFE4E8]' : 'text-[#5A707E]'
                        }`}
                      >
                        {FILES[fileIdx]}
                      </span>
                    )}
                    {isLegal && !hasPieceOnSquare && (
                      <span className="w-3 h-3 rounded-full bg-slate-900/30 pointer-events-none" />
                    )}
                    {isLegal && hasPieceOnSquare && (
                      <span className="absolute inset-1 rounded-full border-[3px] border-slate-900/35 pointer-events-none" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Real Chessground DOM (<cg-board>, <square.last-move>, <piece>) overlay read by DOM extractor */}
            <div className="absolute inset-0 pointer-events-none">
              <cg-board ref={cgBoardRef as React.RefObject<HTMLElement>}>
                {lastMove.map((sq) => {
                  const vis = squareToVisual(sq);
                  if (!vis) return null;
                  return (
                    <square
                      key={`lm-${sq}`}
                      className="last-move"
                      style={{
                        transform: `translate(${(vis.col * sqSize).toFixed(2)}px, ${(vis.row * sqSize).toFixed(2)}px)`,
                      }}
                    />
                  );
                })}
                {pieceList.map((p) => (
                  <piece
                    key={`${p.square}-${p.fenChar}`}
                    className={`${p.colorClass} ${p.roleClass}`}
                    style={{
                      transform: `translate(${(p.col * sqSize).toFixed(2)}px, ${(p.row * sqSize).toFixed(2)}px)`,
                    }}
                  >
                    <ChessPieceSvg piece={p.fenChar} className="w-[82%] h-[82%]" />
                  </piece>
                ))}
              </cg-board>
            </div>

            {/* Best move arrow overlay */}
            {arrowCoords && (
              <svg
                className="absolute inset-0 w-full h-full pointer-events-none"
                viewBox="0 0 800 800"
                preserveAspectRatio="none"
              >
                <defs>
                  <marker
                    id="sim-best-arrow"
                    markerWidth="5"
                    markerHeight="5"
                    refX="2.5"
                    refY="2.5"
                    orient="auto"
                  >
                    <polygon points="0,0 5,2.5 0,5" fill="#10B981" />
                  </marker>
                </defs>
                <line
                  x1={arrowCoords.x1}
                  y1={arrowCoords.y1}
                  x2={arrowCoords.x2}
                  y2={arrowCoords.y2}
                  stroke="#10B981"
                  strokeWidth="15"
                  strokeLinecap="round"
                  strokeOpacity="0.86"
                  markerEnd="url(#sim-best-arrow)"
                />
              </svg>
            )}

            {/* Promotion chooser */}
            {pendingPromotion && (
              <div className="absolute inset-0 bg-slate-950/75 flex items-center justify-center z-20">
                <div className="bg-[#162032] border border-[#2C3B57] rounded-lg p-3 flex flex-col gap-2 items-center">
                  <span className="text-xs font-medium text-slate-200">Select Promotion Piece</span>
                  <div className="flex gap-2">
                    {(['q', 'r', 'b', 'n'] as const).map((promo) => {
                      const char = chess.turn() === 'w' ? promo.toUpperCase() : promo;
                      return (
                        <button
                          key={promo}
                          type="button"
                          onClick={() => {
                            onPlayMove(pendingPromotion.from, pendingPromotion.to, promo);
                            setPendingPromotion(null);
                            setSelectedSquare(null);
                          }}
                          className="w-12 h-12 rounded-md bg-[#0B1120] hover:bg-[#1E293B] border border-[#2C3B57] flex items-center justify-center cursor-pointer"
                        >
                          <ChessPieceSvg piece={char} className="w-9 h-9" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Move History + Custom FEN loader */}
        <div className="flex flex-col gap-4 min-w-0">
          <div className="bg-[#0B1120] border border-[#24324A] rounded-lg p-3.5 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="font-medium text-slate-300">Move List (&lt;l4x&gt; Notation)</span>
              <span className="tabular-nums">{moves.length} plies</span>
            </div>
            {movePairs.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                Click any legal piece on the board to make moves and watch the DOM extractor & Stockfish worker react in real time.
              </p>
            ) : (
              <div className="max-h-44 overflow-y-auto grid grid-cols-[36px_1fr_1fr] gap-y-1 text-xs font-mono tabular-nums">
                {movePairs.map((pair) => (
                  <React.Fragment key={pair.num}>
                    <span className="text-slate-500">{pair.num}.</span>
                    <span className="text-slate-200">{pair.white || ''}</span>
                    <span className="text-slate-300">{pair.black || ''}</span>
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>

          <form onSubmit={handleApplyFen} className="flex flex-col gap-2">
            <label htmlFor="custom-fen-input" className="text-xs font-medium text-slate-300">
              Load Custom FEN Position
            </label>
            <div className="flex gap-2">
              <input
                id="custom-fen-input"
                type="text"
                value={fenInput}
                onChange={(e) => setFenInput(e.target.value)}
                className="flex-1 min-w-0 bg-[#0B1120] border border-[#2C3B57] rounded-md px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              />
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Load FEN
              </button>
            </div>
            {fenError && <p className="text-xs text-red-400">{fenError}</p>}
          </form>
        </div>
      </div>
    </div>
  );
};
