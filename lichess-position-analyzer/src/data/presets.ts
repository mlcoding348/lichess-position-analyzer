import { Chess } from 'chess.js';
import type { PresetPosition } from '../types/chess';

function fenFromMoves(moves: string[]): string {
  const chess = new Chess();
  for (const m of moves) {
    chess.move(m);
  }
  return chess.fen();
}

const NAJDORF_MOVES = ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6'];
const KID_BLACK_MOVES = ['e4', 'd6', 'd4', 'Nf6', 'Nc3', 'g6', 'Be3', 'Bg7', 'Qd2', 'O-O', 'O-O-O', 'Nc6', 'f3', 'e5', 'Nge2'];

export const PRESET_POSITIONS: PresetPosition[] = [
  {
    id: 'startpos',
    title: 'Opening Position',
    subtitle: 'Standard start · Analysis Board',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    moves: [],
    contextMode: 'Analysis Board',
    orientation: 'white',
  },
  {
    id: 'najdorf',
    title: 'Sicilian Najdorf (B90)',
    subtitle: 'Move 6 · Post-Game Review',
    fen: fenFromMoves(NAJDORF_MOVES),
    moves: NAJDORF_MOVES,
    contextMode: 'Post-Game Review',
    orientation: 'white',
  },
  {
    id: 'mate-in-3',
    title: 'Smothered Mate Study',
    subtitle: 'Forced Mate in 3 · Lichess Study',
    fen: 'r1b2rk1/pppp1Npp/8/8/4P3/1Q2B3/PPPP1PPP/R3K2R w KQ - 0 1',
    moves: [],
    contextMode: 'Lichess Study',
    orientation: 'white',
  },
  {
    id: 'black-perspective',
    title: 'Pirc Defense (Black POV)',
    subtitle: 'Flipped board orientation test',
    fen: fenFromMoves(KID_BLACK_MOVES),
    moves: KID_BLACK_MOVES,
    contextMode: 'Analysis Board',
    orientation: 'black',
  },
  {
    id: 'live-rated',
    title: 'Live Rated Game (Fair-Play Lock)',
    subtitle: 'Verifies engine lock during competitive play',
    fen: fenFromMoves(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']),
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
    contextMode: 'Live Rated Game',
    orientation: 'white',
  },
];
