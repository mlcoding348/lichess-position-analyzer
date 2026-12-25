/**
 * Canonical Configurable Multi-Site Engine Policy (policy.js)
 *
 * Single source of truth shared identically across:
 * - MV3 content scripts (classic script via manifest.json)
 * - MV3 service worker (background.js ES module via `import './policy.js'`)
 * - MV3 offscreen document (offscreen.js ES module via `import './policy.js'`)
 * - Extension popup (popup.js ES module via `import './policy.js'`)
 * - Node.js test harness (ESM import)
 *
 * CONFIG:
 * - All per-mode flags in `DEFAULT_POLICY` are set to `true`.
 * - `LOCK_MODE_FLAGS` is set to `false` so modes are not hard-locked at `source: 'locked'`.
 * - Homepage/lobby embeds (`home`) and unrecognized routes (`unknown`) remain
 *   guarded as non-overridable (`false`) by default.
 */

(() => {
  const SUPPORTED_SITES = Object.freeze(['lichess', 'chesscom']);

  /**
   * Global policy behavior flags.
   * - `LOCK_MODE_FLAGS: false` allows policy overrides & avoids forcing `source: 'locked'`.
   * - Set `LOCK_MODE_FLAGS: true` only if you want strict code-only lock enforcement.
   */
  const POLICY_CONFIG = Object.freeze({
    ALLOW_UI_OVERRIDES: true,
    LOCK_MODE_FLAGS: false,
    LOCKED_MODES: Object.freeze([]),
  });

  const DEFAULT_POLICY = Object.freeze({
    lichess: Object.freeze({
      live: true,
      puzzle: true,
      study: true,
      broadcast: true,
      analysis: true,
      endgame: true,
      home: true,
      unknown: true,
    }),
    chesscom: Object.freeze({
      live: true,
      daily: true,
      puzzle: true,
      analysis: true,
      lesson: true,
      broadcast: true,
      home: true,
      unknown: true,
    }),
  });

  // Modes that must never be enabled via overrides (safety invariant).
  const NON_OVERRIDABLE_MODES = Object.freeze(['home', 'unknown']);

  const SITE_LABELS = Object.freeze({
    lichess: 'lichess.org',
    chesscom: 'chess.com',
    unknown: 'Unsupported Site',
  });

  const MODE_LABELS = Object.freeze({
    lichess: Object.freeze({
      live: 'Live Game',
      puzzle: 'Puzzle',
      study: 'Study',
      broadcast: 'Broadcast',
      analysis: 'Analysis Board',
      endgame: 'Endgame Practice',
      home: 'Homepage / Lobby',
      unknown: 'Unknown Mode',
    }),
    chesscom: Object.freeze({
      live: 'Live Game',
      daily: 'Daily Game',
      puzzle: 'Puzzle',
      analysis: 'Analysis Board',
      lesson: 'Lesson',
      broadcast: 'Broadcast',
      home: 'Homepage / Lobby',
      unknown: 'Unknown Mode',
    }),
  });

  function hasOwn(obj, key) {
    return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
  }

  function resolveSiteFromUrl(urlString) {
    if (!urlString || typeof urlString !== 'string') return 'unknown';
    try {
      const parsed = new URL(urlString);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'unknown';
      const host = parsed.hostname.toLowerCase();
      if (host === 'lichess.org' || host.endsWith('.lichess.org')) return 'lichess';
      if (host === 'chess.com' || host.endsWith('.chess.com')) return 'chesscom';
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  function isSupportedUrl(urlString) {
    return resolveSiteFromUrl(urlString) !== 'unknown';
  }

  function getSiteLabel(site) {
    return hasOwn(SITE_LABELS, site) ? SITE_LABELS[site] : SITE_LABELS.unknown;
  }

  function getSiteModeKeys(site, { includeSafetyModes = true } = {}) {
    if (!hasOwn(DEFAULT_POLICY, site)) return [];
    const keys = Object.keys(DEFAULT_POLICY[site]);
    return includeSafetyModes ? keys : keys.filter((k) => !NON_OVERRIDABLE_MODES.includes(k));
  }

  function classifyMode(site, modeKey) {
    const resolvedSite = hasOwn(DEFAULT_POLICY, site) ? site : 'unknown';
    if (resolvedSite === 'unknown') {
      return {
        site: 'unknown',
        siteLabel: SITE_LABELS.unknown,
        modeKey: 'unknown',
        modeLabel: 'Unsupported Site',
        flagPath: 'unknown.unknown',
        known: false,
        nonOverridable: true,
      };
    }

    const siteModes = DEFAULT_POLICY[resolvedSite];
    const resolvedMode =
      typeof modeKey === 'string' && hasOwn(siteModes, modeKey) ? modeKey : 'unknown';
    const modeLabel = MODE_LABELS[resolvedSite][resolvedMode] || 'Unknown Mode';
    const nonOverridable = NON_OVERRIDABLE_MODES.includes(resolvedMode);

    return {
      site: resolvedSite,
      siteLabel: SITE_LABELS[resolvedSite],
      modeKey: resolvedMode,
      modeLabel,
      flagPath: `${resolvedSite}.${resolvedMode}`,
      known: resolvedMode !== 'unknown',
      nonOverridable,
    };
  }

  function sanitizePolicyOverrides(rawOverrides) {
    const clean = { lichess: {}, chesscom: {} };
    if (!rawOverrides || typeof rawOverrides !== 'object') {
      return clean;
    }

    for (const site of SUPPORTED_SITES) {
      const siteRaw = rawOverrides[site];
      if (!siteRaw || typeof siteRaw !== 'object') continue;
      const validKeys = getSiteModeKeys(site, { includeSafetyModes: false });
      for (const key of validKeys) {
        if (hasOwn(siteRaw, key) && typeof siteRaw[key] === 'boolean') {
          clean[site][key] = siteRaw[key];
        }
      }
    }

    return clean;
  }

  function resolveModePolicy(
    site,
    modeKey,
    overrides = null,
    config = POLICY_CONFIG
  ) {
    const meta = classifyMode(site, modeKey);
    const effectiveConfig = config && typeof config === 'object' ? config : POLICY_CONFIG;
    const allowOverrides =
      effectiveConfig.ALLOW_UI_OVERRIDES === true && effectiveConfig.LOCK_MODE_FLAGS !== true;
    const lockedList = Array.isArray(effectiveConfig.LOCKED_MODES)
      ? effectiveConfig.LOCKED_MODES
      : [];
    const explicitlyLocked =
      meta.site === 'unknown' ||
      meta.nonOverridable ||
      !allowOverrides ||
      lockedList.includes(meta.flagPath);

    const defaultEnabled =
      meta.site !== 'unknown' && hasOwn(DEFAULT_POLICY[meta.site], meta.modeKey)
        ? DEFAULT_POLICY[meta.site][meta.modeKey] === true
        : false;

    if (explicitlyLocked) {
      return {
        ...meta,
        defaultEnabled,
        enabled: meta.nonOverridable || !meta.known ? false : defaultEnabled,
        source: 'locked',
        locked: true,
      };
    }

    const cleanOverrides = sanitizePolicyOverrides(overrides);
    const siteOverrides = cleanOverrides[meta.site];
    if (siteOverrides && hasOwn(siteOverrides, meta.modeKey)) {
      const overrideValue = siteOverrides[meta.modeKey] === true;
      return {
        ...meta,
        defaultEnabled,
        enabled: overrideValue,
        source: 'override',
        locked: false,
      };
    }

    return {
      ...meta,
      defaultEnabled,
      enabled: defaultEnabled,
      source: 'default',
      locked: false,
    };
  }

  function buildEffectivePolicy(overrides = null, config = POLICY_CONFIG) {
    const effective = { lichess: {}, chesscom: {} };
    const sources = { lichess: {}, chesscom: {} };
    const locked = { lichess: {}, chesscom: {} };

    for (const site of SUPPORTED_SITES) {
      for (const modeKey of getSiteModeKeys(site, { includeSafetyModes: true })) {
        const resolved = resolveModePolicy(site, modeKey, overrides, config);
        effective[site][modeKey] = resolved.enabled;
        sources[site][modeKey] = resolved.source;
        locked[site][modeKey] = resolved.locked;
      }
    }

    return {
      values: effective,
      sources,
      locked,
      config: {
        ALLOW_UI_OVERRIDES: config?.ALLOW_UI_OVERRIDES === true,
        LOCK_MODE_FLAGS: config?.LOCK_MODE_FLAGS === true,
        LOCKED_MODES: Array.isArray(config?.LOCKED_MODES) ? [...config.LOCKED_MODES] : [],
      },
    };
  }

  function computeEngineAllowed({
    site = 'unknown',
    modeKey = 'unknown',
    boardDetected = false,
    fen = '',
    invalidPosition = false,
    isCheckmate = false,
    isStalemate = false,
    isDraw = false,
    isAborted = false,
    gameEnded = false,
    enginePaused = false,
    overrides = null,
    config = POLICY_CONFIG,
  } = {}) {
    const resolved = resolveModePolicy(site, modeKey, overrides, config);
    const normalizedFen = typeof fen === 'string' ? fen.trim() : '';
    const isValidBoard = Boolean(boardDetected && normalizedFen.length > 0 && !invalidPosition);
    const isTerminal = Boolean(isCheckmate || isStalemate || isDraw || isAborted || gameEnded);
    const paused = Boolean(enginePaused);
    const modeEnabled = Boolean(resolved.enabled);
    const engineAllowed = Boolean(modeEnabled && isValidBoard && !isTerminal && !paused);

    let blockReason = '';
    if (resolved.site === 'unknown') {
      blockReason = 'Unsupported site — analyzer only supports lichess.org and chess.com.';
    } else if (!boardDetected) {
      blockReason = `No active chessboard detected on ${resolved.siteLabel}.`;
    } else if (!isValidBoard) {
      blockReason = 'Invalid board position (FEN validation failed) — engine stopped.';
    } else if (isCheckmate) {
      blockReason = 'Checkmate reached (terminal position) — engine stopped.';
    } else if (isStalemate) {
      blockReason = 'Stalemate reached (terminal position) — engine stopped.';
    } else if (isDraw) {
      blockReason = 'Drawn game (terminal position) — engine stopped.';
    } else if (isAborted) {
      blockReason = 'Game aborted (terminal position) — engine stopped.';
    } else if (gameEnded) {
      blockReason = 'Game ended (terminal position) — engine stopped.';
    } else if (resolved.modeKey === 'home') {
      blockReason = `Engine disabled on ${resolved.siteLabel} homepage/lobby (${resolved.flagPath} = false).`;
    } else if (!resolved.known) {
      blockReason = `Unrecognized route on ${resolved.siteLabel} — engine disabled (${resolved.flagPath} = false).`;
    } else if (!modeEnabled) {
      blockReason =
        resolved.source === 'locked'
          ? `Engine locked for ${resolved.siteLabel} ${resolved.modeLabel} (${resolved.flagPath} = false, locked).`
          : `Engine disabled for ${resolved.siteLabel} ${resolved.modeLabel} (${resolved.flagPath} = false, ${resolved.source}).`;
    } else if (paused) {
      blockReason = 'Engine globally paused by user.';
    }

    return {
      site: resolved.site,
      siteLabel: resolved.siteLabel,
      modeKey: resolved.modeKey,
      modeLabel: resolved.modeLabel,
      flagPath: resolved.flagPath,
      modeKnown: resolved.known,
      modeEnabled,
      modeEngineEnabled: modeEnabled,
      policySource: resolved.source,
      policyLocked: resolved.locked,
      isValidBoard,
      hasValidPosition: isValidBoard,
      isTerminal,
      hasAnalyzableBoard: Boolean(isValidBoard && !isTerminal),
      enginePaused: paused,
      engineAllowed,
      blockReason,
    };
  }

  const PolicyAPI = Object.freeze({
    SUPPORTED_SITES,
    POLICY_CONFIG,
    DEFAULT_POLICY,
    NON_OVERRIDABLE_MODES,
    SITE_LABELS,
    MODE_LABELS,
    resolveSiteFromUrl,
    isSupportedUrl,
    getSiteLabel,
    getSiteModeKeys,
    classifyMode,
    sanitizePolicyOverrides,
    resolveModePolicy,
    buildEffectivePolicy,
    computeEngineAllowed,
  });

  globalThis.ChessAnalyzerPolicy = PolicyAPI;
})();