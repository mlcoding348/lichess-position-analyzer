/**
 * Shared Engine Policy & Gate Evaluator (engine-policy.js)
 * Works identically in Chrome MV3 classic content scripts, ES module service workers,
 * offscreen documents, and the extension popup (zero `window` assumptions).
 *
 * SECURITY / FAIR-PLAY DEFAULT:
 * Every per-mode engine boolean below defaults to `false`.
 * Engine analysis is strictly opt-in via explicit code edits here.
 */

(() => {
  const MODE_ENGINE_POLICY = Object.freeze({
    allowAnalysisBoardEngine: false, // /analysis
    allowStudyEngine: false,         // /study
    allowBoardEditorEngine: false,   // /editor
    allowPracticeEngine: false,      // /practice
    allowPuzzleEngine: false,        // /training, /streak, /storm, /racer
    allowTvEngine: false,            // /tv
    allowPostGameEngine: false,      // Completed / ended games
    allowBotEngine: false,           // Stockfish / AI / bot games
    allowLiveCasualEngine: false,    // Unrated live games in progress
    allowLiveRatedEngine: false,     // Rated live games in progress
    allowOtherBoardEngine: false,    // Fallback for any other detected board view
  });

  const MODE_DEFINITIONS = Object.freeze({
    analysisBoard: Object.freeze({
      booleanKey: 'allowAnalysisBoardEngine',
      label: 'Analysis Board',
    }),
    study: Object.freeze({
      booleanKey: 'allowStudyEngine',
      label: 'Lichess Study',
    }),
    boardEditor: Object.freeze({
      booleanKey: 'allowBoardEditorEngine',
      label: 'Board Editor',
    }),
    practice: Object.freeze({
      booleanKey: 'allowPracticeEngine',
      label: 'Practice',
    }),
    puzzle: Object.freeze({
      booleanKey: 'allowPuzzleEngine',
      label: 'Tactical Puzzle',
    }),
    tv: Object.freeze({
      booleanKey: 'allowTvEngine',
      label: 'Lichess TV',
    }),
    postGame: Object.freeze({
      booleanKey: 'allowPostGameEngine',
      label: 'Post-Game Review',
    }),
    bot: Object.freeze({
      booleanKey: 'allowBotEngine',
      label: 'Stockfish AI Training',
    }),
    liveCasual: Object.freeze({
      booleanKey: 'allowLiveCasualEngine',
      label: 'Live Casual Game',
    }),
    liveRated: Object.freeze({
      booleanKey: 'allowLiveRatedEngine',
      label: 'Live Rated Game',
    }),
    otherBoard: Object.freeze({
      booleanKey: 'allowOtherBoardEngine',
      label: 'Board View',
    }),
  });

  function resolveModeDefinition(modeKey) {
    if (modeKey && Object.prototype.hasOwnProperty.call(MODE_DEFINITIONS, modeKey)) {
      return MODE_DEFINITIONS[modeKey];
    }
    return MODE_DEFINITIONS.otherBoard;
  }

  function resolveModeBooleanKey(modeKey) {
    return resolveModeDefinition(modeKey).booleanKey;
  }

  function resolveModeLabel(modeKey) {
    return resolveModeDefinition(modeKey).label;
  }

  function isModeEngineAllowed(modeKey, settings) {
    const booleanKey = resolveModeBooleanKey(modeKey);
    const source = settings && typeof settings === 'object' ? settings : MODE_ENGINE_POLICY;
    if (Object.prototype.hasOwnProperty.call(source, booleanKey)) {
      return Boolean(source[booleanKey]);
    }
    return Boolean(MODE_ENGINE_POLICY[booleanKey]);
  }

  function computeEngineAllowed({
    boardDetected = false,
    fen = '',
    invalidPosition = false,
    isCheckmate = false,
    isStalemate = false,
    enginePaused = false,
    modeKey = 'otherBoard',
    settings = MODE_ENGINE_POLICY,
  } = {}) {
    const resolvedKey =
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

  globalThis.LichessEnginePolicy = Object.freeze({
    MODE_ENGINE_POLICY,
    MODE_DEFINITIONS,
    resolveModeDefinition,
    resolveModeBooleanKey,
    resolveModeLabel,
    isModeEngineAllowed,
    computeEngineAllowed,
  });
})();
