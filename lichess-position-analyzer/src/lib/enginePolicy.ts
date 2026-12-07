import type {
  LichessContextMode,
  ModeBooleanKey,
  ModeEnginePolicy,
  ModeKey,
} from '../types/chess';

/**
 * TypeScript parity mirror of /extension/engine-policy.js.
 * All per-mode booleans default strictly to `false`.
 */
export const MODE_ENGINE_POLICY: Readonly<ModeEnginePolicy> = Object.freeze({
  allowAnalysisBoardEngine: false,
  allowStudyEngine: false,
  allowBoardEditorEngine: false,
  allowPracticeEngine: false,
  allowPuzzleEngine: false,
  allowTvEngine: false,
  allowPostGameEngine: false,
  allowBotEngine: false,
  allowLiveCasualEngine: false,
  allowLiveRatedEngine: false,
  allowOtherBoardEngine: false,
});

export const MODE_DEFINITIONS: Readonly<
  Record<ModeKey, { booleanKey: ModeBooleanKey; label: LichessContextMode }>
> = Object.freeze({
  analysisBoard: { booleanKey: 'allowAnalysisBoardEngine', label: 'Analysis Board' },
  study: { booleanKey: 'allowStudyEngine', label: 'Lichess Study' },
  boardEditor: { booleanKey: 'allowBoardEditorEngine', label: 'Board Editor' },
  practice: { booleanKey: 'allowPracticeEngine', label: 'Practice' },
  puzzle: { booleanKey: 'allowPuzzleEngine', label: 'Tactical Puzzle' },
  tv: { booleanKey: 'allowTvEngine', label: 'Lichess TV' },
  postGame: { booleanKey: 'allowPostGameEngine', label: 'Post-Game Review' },
  bot: { booleanKey: 'allowBotEngine', label: 'Stockfish AI Training' },
  liveCasual: { booleanKey: 'allowLiveCasualEngine', label: 'Live Casual Game' },
  liveRated: { booleanKey: 'allowLiveRatedEngine', label: 'Live Rated Game' },
  otherBoard: { booleanKey: 'allowOtherBoardEngine', label: 'Board View' },
});

export function contextModeToModeKey(contextMode: LichessContextMode): ModeKey {
  for (const [key, def] of Object.entries(MODE_DEFINITIONS)) {
    if (def.label === contextMode) return key as ModeKey;
  }
  return 'otherBoard';
}

export function resolveModeDefinition(modeKey?: ModeKey) {
  if (modeKey && Object.prototype.hasOwnProperty.call(MODE_DEFINITIONS, modeKey)) {
    return MODE_DEFINITIONS[modeKey];
  }
  return MODE_DEFINITIONS.otherBoard;
}

export function isModeEngineAllowed(
  modeKey: ModeKey,
  settings: Partial<ModeEnginePolicy> = MODE_ENGINE_POLICY
): boolean {
  const { booleanKey } = resolveModeDefinition(modeKey);
  if (settings && Object.prototype.hasOwnProperty.call(settings, booleanKey)) {
    return Boolean(settings[booleanKey]);
  }
  return Boolean(MODE_ENGINE_POLICY[booleanKey]);
}

export interface EngineGateResult {
  modeKey: ModeKey;
  modeBooleanKey: ModeBooleanKey;
  modeLabel: LichessContextMode;
  modeEngineEnabled: boolean;
  hasAnalyzableBoard: boolean;
  enginePaused: boolean;
  engineAllowed: boolean;
  blockReason: string;
}

export function computeEngineAllowed(params: {
  boardDetected?: boolean;
  fen?: string;
  invalidPosition?: boolean;
  isCheckmate?: boolean;
  isStalemate?: boolean;
  enginePaused?: boolean;
  modeKey?: ModeKey;
  settings?: Partial<ModeEnginePolicy>;
} = {}): EngineGateResult {
  const {
    boardDetected = false,
    fen = '',
    invalidPosition = false,
    isCheckmate = false,
    isStalemate = false,
    enginePaused = false,
    modeKey = 'otherBoard',
    settings = MODE_ENGINE_POLICY,
  } = params;

  const resolvedKey: ModeKey =
    modeKey && Object.prototype.hasOwnProperty.call(MODE_DEFINITIONS, modeKey)
      ? modeKey
      : 'otherBoard';
  const def = resolveModeDefinition(resolvedKey);
  const modeEngineEnabled = isModeEngineAllowed(resolvedKey, settings);
  const hasAnalyzableBoard = Boolean(
    boardDetected &&
      typeof fen === 'string' &&
      fen.trim().length > 0 &&
      !invalidPosition &&
      !isCheckmate &&
      !isStalemate
  );
  const paused = Boolean(enginePaused);
  const engineAllowed = Boolean(hasAnalyzableBoard && !paused && modeEngineEnabled);

  let blockReason = '';
  if (!boardDetected) {
    blockReason = 'No active Lichess board detected.';
  } else if (invalidPosition || !fen) {
    blockReason = 'Invalid board position — engine analysis stopped.';
  } else if (isCheckmate) {
    blockReason = 'Checkmate reached — engine analysis stopped.';
  } else if (isStalemate) {
    blockReason = 'Stalemate reached — engine analysis stopped.';
  } else if (!modeEngineEnabled) {
    blockReason = `Engine disabled for ${def.label} (${def.booleanKey} = false).`;
  } else if (paused) {
    blockReason = 'Engine analysis paused by user.';
  }

  return {
    modeKey: resolvedKey,
    modeBooleanKey: def.booleanKey,
    modeLabel: def.label,
    modeEngineEnabled,
    hasAnalyzableBoard,
    enginePaused: paused,
    engineAllowed,
    blockReason,
  };
}
