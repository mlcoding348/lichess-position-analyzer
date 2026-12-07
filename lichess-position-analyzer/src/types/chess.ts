export type BoardOrientation = 'white' | 'black';

export type ModeKey =
  | 'analysisBoard'
  | 'study'
  | 'boardEditor'
  | 'practice'
  | 'puzzle'
  | 'tv'
  | 'postGame'
  | 'bot'
  | 'liveCasual'
  | 'liveRated'
  | 'otherBoard';

export type ModeBooleanKey =
  | 'allowAnalysisBoardEngine'
  | 'allowStudyEngine'
  | 'allowBoardEditorEngine'
  | 'allowPracticeEngine'
  | 'allowPuzzleEngine'
  | 'allowTvEngine'
  | 'allowPostGameEngine'
  | 'allowBotEngine'
  | 'allowLiveCasualEngine'
  | 'allowLiveRatedEngine'
  | 'allowOtherBoardEngine';

export type ModeEnginePolicy = Record<ModeBooleanKey, boolean>;

export type LichessContextMode =
  | 'Analysis Board'
  | 'Lichess Study'
  | 'Board Editor'
  | 'Practice'
  | 'Tactical Puzzle'
  | 'Lichess TV'
  | 'Post-Game Review'
  | 'Stockfish AI Training'
  | 'Live Casual Game'
  | 'Live Rated Game'
  | 'Board View';

export interface BoardSnapshot {
  seq: number;
  boardDetected: boolean;
  fen: string;
  turn: 'w' | 'b';
  orientation: BoardOrientation;
  lastMove: string[];
  moveCount: number;
  recentMoves: string[];
  inCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
  invalidPosition: boolean;
  modeKey: ModeKey;
  modeBooleanKey: ModeBooleanKey;
  modeLabel: LichessContextMode;
  gameMode: LichessContextMode;
  gameStatus: string;
  gameEnded: boolean;
  isRated: boolean;
  modeEngineEnabled: boolean;
  hasAnalyzableBoard: boolean;
  enginePaused: boolean;
  engineAllowed: boolean;
  engineLockReason: string;
  reconstructedFromHistory: boolean;
}

export interface EngineLine {
  multipv: number;
  depth: number;
  seldepth: number;
  scoreType: 'cp' | 'mate';
  rawScore: number;
  whiteScore: number;
  scoreText: string;
  isBound: boolean;
  uciMoves: string[];
  firstMoveUci: string;
  firstMoveSan: string;
  pvSan: string[];
  pvText: string;
  nodes: number;
  nps: number;
  time: number;
}

export interface EngineSnapshot {
  analysisId: number;
  fen: string;
  targetDepth: number;
  depth: number;
  nodes: number;
  nps: number;
  complete: boolean;
  status: string;
  bestMove: string | null;
  evaluation: {
    scoreType: 'cp' | 'mate';
    whiteScore: number;
    scoreText: string;
  } | null;
  lines: EngineLine[];
}

export interface PresetPosition {
  id: string;
  title: string;
  subtitle: string;
  fen: string;
  moves: string[];
  contextMode: LichessContextMode;
  orientation: BoardOrientation;
}

export interface ExtensionFileEntry {
  path: string;
  label: string;
  role: string;
  language: 'json' | 'javascript' | 'html' | 'css';
}
