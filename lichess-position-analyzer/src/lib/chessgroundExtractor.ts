import { Chess } from 'chess.js';
import type {
  BoardOrientation,
  BoardSnapshot,
  LichessContextMode,
  ModeEnginePolicy,
} from '../types/chess';
import {
  MODE_ENGINE_POLICY,
  computeEngineAllowed,
  contextModeToModeKey,
} from './enginePolicy';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const ROLE_MAP: Record<string, string> = {
  king: 'k',
  queen: 'q',
  rook: 'r',
  bishop: 'b',
  knight: 'n',
  pawn: 'p',
};

function parseTransformXY(el: Element, boardRect: DOMRect): { x: number; y: number } {
  const styleTransform = (el as HTMLElement).style?.transform || '';
  const inlineMatch = styleTransform.match(/translate(?:3d)?\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px/);
  if (inlineMatch) {
    return {
      x: parseFloat(inlineMatch[1]),
      y: parseFloat(inlineMatch[2]),
    };
  }

  const computed = getComputedStyle(el).transform;
  if (computed && computed !== 'none') {
    try {
      const matrix = new DOMMatrix(computed);
      return { x: matrix.m41, y: matrix.m42 };
    } catch {
      // Fallback below
    }
  }

  const rect = el.getBoundingClientRect();
  return {
    x: rect.left - boardRect.left,
    y: rect.top - boardRect.top,
  };
}

function coordsToSquare(col: number, row: number, orientation: BoardOrientation): string | null {
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  const fileIdx = orientation === 'black' ? 7 - col : col;
  const rankNum = orientation === 'black' ? row + 1 : 8 - row;
  return `${FILES[fileIdx]}${rankNum}`;
}

export function gridToPlacement(grid: (string | null)[][]): string {
  return grid
    .map((row) => {
      let out = '';
      let empty = 0;
      for (const cell of row) {
        if (!cell) {
          empty += 1;
        } else {
          if (empty > 0) {
            out += String(empty);
            empty = 0;
          }
          out += cell;
        }
      }
      if (empty > 0) out += String(empty);
      return out;
    })
    .join('/');
}

/**
 * Mirrors extension/content.js DOM-to-FEN extraction against a live <cg-board> DOM node.
 */
export function extractSnapshotFromChessgroundDom(options: {
  cgBoard: HTMLElement | null;
  orientation: BoardOrientation;
  moves: string[];
  baseFen?: string;
  contextMode: LichessContextMode;
  enginePaused?: boolean;
  policySettings?: Partial<ModeEnginePolicy>;
  seq: number;
}): BoardSnapshot | null {
  const {
    cgBoard,
    orientation,
    moves,
    baseFen,
    contextMode,
    enginePaused = false,
    policySettings = MODE_ENGINE_POLICY,
    seq,
  } = options;
  if (!cgBoard) return null;

  const boardRect = cgBoard.getBoundingClientRect();
  if (!boardRect.width || !boardRect.height) return null;

  const sqW = boardRect.width / 8;
  const sqH = boardRect.height / 8;
  const grid: (string | null)[][] = Array.from({ length: 8 }, () => Array(8).fill(null));
  const pieces: { square: string; piece: string; color: 'w' | 'b'; role: string }[] = [];

  const pieceEls = cgBoard.querySelectorAll('piece');
  for (const el of Array.from(pieceEls)) {
    if (el.classList.contains('ghost') || el.classList.contains('dragging')) continue;

    const color: 'w' | 'b' | null = el.classList.contains('white')
      ? 'w'
      : el.classList.contains('black')
      ? 'b'
      : null;
    if (!color) continue;

    let roleChar: string | null = null;
    for (const [roleName, char] of Object.entries(ROLE_MAP)) {
      if (el.classList.contains(roleName)) {
        roleChar = char;
        break;
      }
    }
    if (!roleChar) continue;

    const { x, y } = parseTransformXY(el, boardRect);
    const col = Math.round(x / sqW);
    const row = Math.round(y / sqH);
    const square = coordsToSquare(col, row, orientation);
    if (!square) continue;

    const fileIdx = FILES.indexOf(square[0] as (typeof FILES)[number]);
    const rankIdx = 8 - parseInt(square[1], 10);
    const fenChar = color === 'w' ? roleChar.toUpperCase() : roleChar;

    grid[rankIdx][fileIdx] = fenChar;
    pieces.push({ square, piece: fenChar, color, role: roleChar });
  }

  const lastMoveSquares: string[] = [];
  for (const sqEl of Array.from(cgBoard.querySelectorAll('square.last-move'))) {
    const { x, y } = parseTransformXY(sqEl, boardRect);
    const col = Math.round(x / sqW);
    const row = Math.round(y / sqH);
    const square = coordsToSquare(col, row, orientation);
    if (square && !lastMoveSquares.includes(square)) {
      lastMoveSquares.push(square);
    }
  }

  const observedPlacement = gridToPlacement(grid);
  let resolvedChess: Chess | null = null;
  let reconstructedFromHistory = false;
  let invalidPosition = false;
  let fallbackFen = '';

  if (moves.length > 0) {
    try {
      const replay = baseFen ? new Chess(baseFen) : new Chess();
      let ok = true;
      for (const san of moves) {
        if (!replay.move(san)) {
          ok = false;
          break;
        }
      }
      if (ok && replay.fen().split(' ')[0] === observedPlacement) {
        resolvedChess = replay;
        reconstructedFromHistory = true;
      }
    } catch {
      resolvedChess = null;
    }
  }

  if (!resolvedChess && baseFen) {
    try {
      const candidate = new Chess(baseFen);
      if (candidate.fen().split(' ')[0] === observedPlacement) {
        resolvedChess = candidate;
      }
    } catch {
      resolvedChess = null;
    }
  }

  if (!resolvedChess) {
    const turn: 'w' | 'b' = moves.length % 2 === 1 ? 'b' : 'w';
    const hasPiece = (sq: string, fenChar: string) => pieces.some((p) => p.square === sq && p.piece === fenChar);
    let castling = '';
    if (hasPiece('e1', 'K')) {
      if (hasPiece('h1', 'R')) castling += 'K';
      if (hasPiece('a1', 'R')) castling += 'Q';
    }
    if (hasPiece('e8', 'k')) {
      if (hasPiece('h8', 'r')) castling += 'k';
      if (hasPiece('a8', 'r')) castling += 'q';
    }
    fallbackFen = `${observedPlacement} ${turn} ${castling || '-'} - 0 ${Math.floor(moves.length / 2) + 1}`;
    try {
      resolvedChess = new Chess(fallbackFen);
    } catch {
      invalidPosition = true;
    }
  }

  const fen = resolvedChess ? resolvedChess.fen() : fallbackFen;
  const turn: 'w' | 'b' = resolvedChess ? resolvedChess.turn() : moves.length % 2 === 1 ? 'b' : 'w';
  const inCheck = resolvedChess ? resolvedChess.inCheck() : false;
  const isCheckmate = resolvedChess ? resolvedChess.isCheckmate() : false;
  const isStalemate = resolvedChess ? resolvedChess.isStalemate() : false;
  const isDraw = resolvedChess ? resolvedChess.isDraw() : false;
  const gameEnded = isCheckmate || isStalemate || isDraw || contextMode === 'Post-Game Review';
  const isRated = contextMode === 'Live Rated Game';

  const modeKey = contextModeToModeKey(contextMode);
  const gate = computeEngineAllowed({
    boardDetected: true,
    fen,
    invalidPosition,
    isCheckmate,
    isStalemate,
    enginePaused,
    modeKey,
    settings: policySettings,
  });

  let gameStatus = 'Active Position';
  if (invalidPosition) gameStatus = 'Invalid Position';
  else if (isCheckmate) gameStatus = 'Checkmate';
  else if (isStalemate) gameStatus = 'Stalemate';
  else if (isDraw) gameStatus = 'Draw';
  else if (contextMode === 'Post-Game Review') gameStatus = 'Game Over · Review';
  else if (inCheck) gameStatus = 'Check';

  return {
    seq,
    boardDetected: true,
    fen,
    turn,
    orientation,
    lastMove: lastMoveSquares,
    moveCount: moves.length,
    recentMoves: moves.slice(-10),
    inCheck,
    isCheckmate,
    isStalemate,
    isDraw,
    invalidPosition,
    modeKey: gate.modeKey,
    modeBooleanKey: gate.modeBooleanKey,
    modeLabel: gate.modeLabel,
    gameMode: contextMode,
    gameStatus,
    gameEnded,
    isRated,
    modeEngineEnabled: gate.modeEngineEnabled,
    hasAnalyzableBoard: gate.hasAnalyzableBoard,
    enginePaused: gate.enginePaused,
    engineAllowed: gate.engineAllowed,
    engineLockReason: gate.blockReason,
    reconstructedFromHistory,
  };
}
