/**
 * Unified Multi-Site Content Script (content.js)
 * Supports both lichess.org and chess.com via site adapters:
 *   - adapters/lichess.js
 *   - adapters/chesscom.js
 *
 * Responsibilities:
 * - Dispatch active DOM & mode extraction to the matching site adapter
 * - Validate every reconstructed FEN via chess.js
 * - Evaluate hard-locked `engineAllowed` via canonical `policy.js`
 * - Report normalized state to `background.js` (authoritative gate keeper)
 * - Render an identical, XSS-safe Shadow DOM floating sidebar on both sites
 * - Track SPA navigation with debounced MutationObserver + history hooks
 */

(() => {
  if (window.__CPA_INITIALIZED__) return;

  const ChessCtor = globalThis.ChessJS?.Chess;
  const PolicyApi = globalThis.ChessAnalyzerPolicy;
  const Adapters = globalThis.ChessAnalyzerAdapters || {};

  if (!ChessCtor || !PolicyApi) {
    console.warn('[Chess Position Analyzer] Required vendor/policy script missing.');
    return;
  }

  const {
    POLICY_CONFIG,
    resolveSiteFromUrl,
    getSiteLabel,
    sanitizePolicyOverrides,
    computeEngineAllowed,
  } = PolicyApi;

  const activeSite = resolveSiteFromUrl(location.href);
  const adapter = Adapters[activeSite] || null;
  if (!adapter) {
    return;
  }

  window.__CPA_INITIALIZED__ = true;

  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const UNICODE_PIECES = {
    K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
    k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
  };

  let settings = {
    depth: 16,
    multiPv: 3,
    panelVisible: true,
    panelMinimized: false,
    panelPosition: null,
    panelSize: null,
    enginePaused: false,
  };

  let stateSeq = 0;
  let lastSerializedKey = '';
  let captureDebounceTimer = null;
  let rootDebounceTimer = null;
  let rafId = null;
  let observedBoardEl = null;
  let boardObserver = null;
  let auxObservers = [];
  let lastUrl = location.href;

  let currentBoardState = null;
  let currentEngineSnapshot = null;
  let currentEngineStatus = 'idle';
  let currentEnginePaused = false;
  let policyOverrides = { lichess: {}, chesscom: {} };
  let policyConfig = POLICY_CONFIG;
  let flippedOverride = null;
  let shadowRefs = null;

  function gridToPlacement(grid) {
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

  function inferSideToMove(boardData) {
    if (boardData.moves.length > 0) {
      return boardData.moves.length % 2 === 0 ? 'w' : 'b';
    }
    if (boardData.explicitTurn === 'w' || boardData.explicitTurn === 'b') {
      return boardData.explicitTurn;
    }
    if (boardData.lastMoveSquares.length > 0) {
      for (const sq of boardData.lastMoveSquares) {
        const found = boardData.pieces.find((p) => p.square === sq);
        if (found) {
          return found.color === 'w' ? 'b' : 'w';
        }
      }
    }
    return 'w';
  }

  function inferCastling(pieces) {
    const hasPiece = (sq, fenChar) => pieces.some((p) => p.square === sq && p.piece === fenChar);
    let castling = '';
    if (hasPiece('e1', 'K')) {
      if (hasPiece('h1', 'R')) castling += 'K';
      if (hasPiece('a1', 'R')) castling += 'Q';
    }
    if (hasPiece('e8', 'k')) {
      if (hasPiece('h8', 'r')) castling += 'k';
      if (hasPiece('a8', 'r')) castling += 'q';
    }
    return castling || '-';
  }

  function inferEnPassant(pieces, lastMoveSquares, turn) {
    if (lastMoveSquares.length !== 2) return '-';
    const [sqA, sqB] = lastMoveSquares;
    const pieceAtA = pieces.find((p) => p.square === sqA);
    const pieceAtB = pieces.find((p) => p.square === sqB);
    const dest = pieceAtA ? sqA : pieceAtB ? sqB : null;
    const orig = dest === sqA ? sqB : sqA;
    const movedPiece = pieceAtA || pieceAtB;
    if (!dest || !movedPiece || movedPiece.role !== 'p') return '-';
    if (dest[0] !== orig[0]) return '-';

    const origRank = parseInt(orig[1], 10);
    const destRank = parseInt(dest[1], 10);
    if (movedPiece.color === 'w' && origRank === 2 && destRank === 4 && turn === 'b') {
      return `${dest[0]}3`;
    }
    if (movedPiece.color === 'b' && origRank === 7 && destRank === 5 && turn === 'w') {
      return `${dest[0]}6`;
    }
    return '-';
  }

  function buildValidatedFen(boardData) {
    const observedPlacement = gridToPlacement(boardData.grid);

    if (boardData.moves.length > 0) {
      try {
        const chess = new ChessCtor();
        let allOk = true;
        for (const san of boardData.moves) {
          const mv = chess.move(san);
          if (!mv) {
            allOk = false;
            break;
          }
        }
        if (allOk && chess.fen().split(' ')[0] === observedPlacement) {
          return {
            fen: chess.fen(),
            turn: chess.turn(),
            inCheck: chess.inCheck(),
            isCheckmate: chess.isCheckmate(),
            isStalemate: chess.isStalemate(),
            isDraw: chess.isDraw(),
            reconstructedFromHistory: true,
            invalidPosition: false,
          };
        }
      } catch {
        // Fall back to direct DOM placement below
      }
    }

    const turn = inferSideToMove(boardData);
    const castling = inferCastling(boardData.pieces);
    const enPassant = inferEnPassant(boardData.pieces, boardData.lastMoveSquares, turn);
    const fullmove = boardData.moves.length > 0 ? Math.floor(boardData.moves.length / 2) + 1 : 1;
    const candidateFen = `${observedPlacement} ${turn} ${castling} ${enPassant} 0 ${fullmove}`;

    for (const fenAttempt of [
      candidateFen,
      `${observedPlacement} ${turn} ${castling} - 0 ${fullmove}`,
    ]) {
      try {
        const chess = new ChessCtor(fenAttempt);
        return {
          fen: chess.fen(),
          turn: chess.turn(),
          inCheck: chess.inCheck(),
          isCheckmate: chess.isCheckmate(),
          isStalemate: chess.isStalemate(),
          isDraw: chess.isDraw(),
          reconstructedFromHistory: false,
          invalidPosition: false,
        };
      } catch {
        // Try next candidate
      }
    }

    return {
      fen: `${observedPlacement} ${turn} ${castling} - 0 ${fullmove}`,
      turn,
      inCheck: false,
      isCheckmate: false,
      isStalemate: false,
      isDraw: false,
      reconstructedFromHistory: false,
      invalidPosition: true,
    };
  }

  function clearEngineOutput() {
    currentEngineSnapshot = null;
  }

  function logDiagnostic(trigger, info) {
    const entry = {
      pathname: info.pathname || location.pathname,
      detectedMode: info.detectedMode || 'unknown',
      matchRule: info.matchRule || 'unspecified',
      engineAllowed: Boolean(info.engineAllowed),
    };
    if (entry.detectedMode.endsWith('.unknown') && info.diagnosticReason) {
      console.warn(`[Chess Position Analyzer] ${trigger}`, entry, info.diagnosticReason);
    } else {
      console.info(`[Chess Position Analyzer] ${trigger}`, entry);
    }
  }

  function captureAndPublish(force = false, trigger = 'board-mutation') {
    const boardEl = adapter.findBoardElement(document);
    if (!boardEl) {
      const urlRoute =
        typeof adapter.classifyRoute === 'function'
          ? adapter.classifyRoute(location.href, document)
          : {
              modeKey:
                typeof adapter.classifyUrl === 'function'
                  ? adapter.classifyUrl(location.href, document)
                  : 'unknown',
              matchRule: 'fallback:classifyUrl',
              diagnosticReason: 'No board element detected.',
              pathname: location.pathname,
            };
      const noBoardKey = `NO_BOARD:${urlRoute.modeKey}:${urlRoute.matchRule}`;
      if (lastSerializedKey !== noBoardKey || force) {
        lastSerializedKey = noBoardKey;
        stateSeq += 1;
        const gate = computeEngineAllowed({
          site: activeSite,
          modeKey: urlRoute.modeKey,
          boardDetected: false,
          enginePaused: currentEnginePaused,
          overrides: policyOverrides,
          config: policyConfig,
        });
        const payload = {
          seq: stateSeq,
          boardDetected: false,
          url: location.href,
          pathname: urlRoute.pathname || location.pathname,
          site: gate.site,
          siteLabel: gate.siteLabel,
          modeKey: gate.modeKey,
          modeLabel: gate.modeLabel,
          flagPath: gate.flagPath,
          modeKnown: gate.modeKnown,
          matchRule: urlRoute.matchRule,
          diagnosticReason: urlRoute.diagnosticReason,
          modeEnabled: gate.modeEnabled,
          modeEngineEnabled: gate.modeEngineEnabled,
          policySource: gate.policySource,
          policyLocked: gate.policyLocked,
          isValidBoard: false,
          isTerminal: false,
          hasValidPosition: false,
          hasAnalyzableBoard: false,
          enginePaused: gate.enginePaused,
          engineAllowed: false,
          engineLockReason: gate.blockReason,
          timestamp: Date.now(),
        };
        currentBoardState = payload;
        clearEngineOutput();
        renderPanelState();
        logDiagnostic(trigger, {
          pathname: payload.pathname,
          detectedMode: gate.flagPath,
          matchRule: payload.matchRule,
          engineAllowed: gate.engineAllowed,
          diagnosticReason: payload.diagnosticReason,
        });
        chrome.runtime.sendMessage({ type: 'BOARD_STATE_UPDATE', payload }).catch(() => {});
        return payload;
      }
      return null;
    }

    const boardData = adapter.extractBoard(boardEl, document);
    if (!boardData || boardData.pieces.length === 0) return null;

    const fenInfo = buildValidatedFen(boardData);
    const context = adapter.detectMode(location.href, document, fenInfo);
    const gate = computeEngineAllowed({
      site: activeSite,
      modeKey: context.modeKey,
      boardDetected: true,
      fen: fenInfo.fen,
      invalidPosition: fenInfo.invalidPosition,
      isCheckmate: fenInfo.isCheckmate,
      isStalemate: fenInfo.isStalemate,
      isDraw: Boolean(fenInfo.isDraw || context.isDraw),
      isAborted: Boolean(context.isAborted),
      gameEnded: Boolean(context.gameEnded),
      enginePaused: currentEnginePaused,
      overrides: policyOverrides,
      config: policyConfig,
    });

    const serializedKey = JSON.stringify([
      activeSite,
      fenInfo.fen,
      boardData.orientation,
      gate.modeKey,
      context.gameStatus,
      gate.modeEnabled,
      gate.policySource,
      gate.engineAllowed,
      gate.enginePaused,
      gate.isTerminal,
      boardData.lastMoveSquares,
      boardData.moves.length,
    ]);

    if (!force && serializedKey === lastSerializedKey) {
      return null;
    }

    lastSerializedKey = serializedKey;
    stateSeq += 1;

    if (gate.engineAllowed !== true) {
      clearEngineOutput();
    }

    const payload = {
      seq: stateSeq,
      boardDetected: true,
      url: location.href,
      site: gate.site,
      siteLabel: gate.siteLabel,
      gameId: context.gameId,
      fen: fenInfo.fen,
      turn: fenInfo.turn,
      orientation: boardData.orientation,
      lastMove: boardData.lastMoveSquares,
      moveCount: boardData.moves.length,
      recentMoves: boardData.moves.slice(-10),
      inCheck: fenInfo.inCheck,
      isCheckmate: fenInfo.isCheckmate,
      isStalemate: fenInfo.isStalemate,
      isDraw: Boolean(fenInfo.isDraw || context.isDraw),
      isAborted: Boolean(context.isAborted),
      invalidPosition: fenInfo.invalidPosition,
      reconstructedFromHistory: fenInfo.reconstructedFromHistory,
      modeKey: gate.modeKey,
      modeLabel: gate.modeLabel,
      flagPath: gate.flagPath,
      modeKnown: gate.modeKnown,
      pathname: context.pathname || location.pathname,
      matchRule: context.matchRule || 'unspecified',
      diagnosticReason: context.diagnosticReason || '',
      gameStatus: context.gameStatus,
      gameEnded: Boolean(context.gameEnded),
      isRated: Boolean(context.isRated),
      modeEnabled: gate.modeEnabled,
      modeEngineEnabled: gate.modeEngineEnabled,
      policySource: gate.policySource,
      policyLocked: gate.policyLocked,
      isValidBoard: gate.isValidBoard,
      isTerminal: gate.isTerminal,
      hasValidPosition: gate.hasValidPosition,
      hasAnalyzableBoard: gate.hasAnalyzableBoard,
      enginePaused: gate.enginePaused,
      engineAllowed: gate.engineAllowed,
      engineLockReason: gate.blockReason,
      timestamp: Date.now(),
    };

    currentBoardState = payload;
    renderPanelState();
    logDiagnostic(trigger, {
      pathname: payload.pathname,
      detectedMode: gate.flagPath,
      matchRule: payload.matchRule,
      engineAllowed: gate.engineAllowed,
      diagnosticReason: payload.diagnosticReason,
    });
    chrome.runtime.sendMessage({ type: 'BOARD_STATE_UPDATE', payload }).catch(() => {});
    return payload;
  }

  // ---------------------------------------------------------------------------
  // Unified Shadow DOM Floating Sidebar (identical on lichess.org & chess.com)
  // ---------------------------------------------------------------------------

  const SHADOW_HOST_ID = 'cpa-shadow-host';

  const PANEL_CSS = `
    :host {
      all: initial;
      position: fixed;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      overflow: visible;
      z-index: 2147483640;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    .hidden {
      display: none !important;
    }
    .tabular {
      font-variant-numeric: tabular-nums;
    }
    .cpa-panel {
      position: fixed;
      top: 64px;
      right: 16px;
      width: 356px;
      max-height: calc(100vh - 80px);
      background: #0f172a;
      color: #f1f5f9;
      border: 1px solid #263449;
      border-radius: 10px;
      box-shadow: 0 18px 42px rgba(2, 6, 23, 0.55);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      pointer-events: auto;
      font-size: 12px;
      line-height: 1.4;
      user-select: none;
    }
    .cpa-panel.cpa-minimized {
      height: auto !important;
      min-height: 0 !important;
    }
    .cpa-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      background: #131f38;
      border-bottom: 1px solid #24324a;
      cursor: grab;
      touch-action: none;
    }
    .cpa-header:active {
      cursor: grabbing;
    }
    .cpa-panel.cpa-minimized .cpa-header {
      border-bottom: none;
    }
    .cpa-brand {
      display: flex;
      align-items: baseline;
      gap: 7px;
      min-width: 0;
      overflow: hidden;
    }
    .cpa-title {
      font-size: 12.5px;
      font-weight: 700;
      color: #f8fafc;
      white-space: nowrap;
    }
    .cpa-status {
      font-size: 10.5px;
      color: #94a3b8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cpa-mini-summary {
      display: none;
      align-items: center;
      gap: 6px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: #fbbf24;
      font-weight: 700;
      white-space: nowrap;
    }
    .cpa-mini-summary.cpa-active {
      color: #34d399;
    }
    .cpa-panel.cpa-minimized .cpa-mini-summary {
      display: inline-flex;
    }
    .cpa-header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .cpa-hbtn {
      background: #1e293b;
      color: #cbd5e1;
      border: 1px solid #334155;
      border-radius: 4px;
      min-width: 22px;
      height: 22px;
      padding: 0 6px;
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .cpa-hbtn:hover {
      background: #2b3a52;
      color: #f8fafc;
    }
    .cpa-body {
      padding: 10px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow-y: auto;
      flex: 1 1 auto;
      user-select: text;
    }
    .cpa-empty {
      padding: 20px 10px;
      text-align: center;
      color: #94a3b8;
      font-size: 12px;
    }
    .cpa-empty-title {
      color: #f8fafc;
      font-weight: 600;
      margin-bottom: 4px;
    }
    .cpa-lock-banner {
      background: rgba(217, 119, 6, 0.14);
      border: 1px solid rgba(217, 119, 6, 0.45);
      border-radius: 6px;
      padding: 7px 9px;
    }
    .cpa-lock-banner.cpa-lock-muted {
      background: rgba(51, 65, 85, 0.35);
      border-color: rgba(100, 116, 139, 0.5);
    }
    .cpa-lock-title {
      font-size: 11px;
      font-weight: 700;
      color: #fbbf24;
      margin-bottom: 2px;
    }
    .cpa-lock-banner.cpa-lock-muted .cpa-lock-title {
      color: #e2e8f0;
    }
    .cpa-lock-desc {
      font-size: 11px;
      color: #fde68a;
      margin: 0;
    }
    .cpa-lock-banner.cpa-lock-muted .cpa-lock-desc {
      color: #cbd5e1;
    }
    .cpa-board-row {
      display: grid;
      grid-template-columns: 20px 144px 1fr;
      gap: 8px;
      align-items: stretch;
    }
    .cpa-eval-bar {
      position: relative;
      width: 20px;
      height: 144px;
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 4px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
    }
    .cpa-eval-white {
      width: 100%;
      background: #f8fafc;
      transition: height 160ms ease;
    }
    .cpa-eval-bar-score {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 3px;
      text-align: center;
      font-size: 8px;
      font-weight: 700;
      color: #ffffff;
      mix-blend-mode: difference;
    }
    .cpa-mini-wrap {
      position: relative;
      width: 144px;
      height: 144px;
      border: 1px solid #334155;
      border-radius: 4px;
      overflow: hidden;
      flex-shrink: 0;
    }
    .cpa-mini-board {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      grid-template-rows: repeat(8, 1fr);
      width: 100%;
      height: 100%;
    }
    .cpa-sq {
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      line-height: 1;
      user-select: none;
    }
    .cpa-sq-light { background: #dee3e6; }
    .cpa-sq-dark { background: #8ca2ad; }
    .cpa-sq-last { box-shadow: inset 0 0 0 99px rgba(250, 204, 21, 0.34); }
    .cpa-sq-best { box-shadow: inset 0 0 0 99px rgba(16, 185, 129, 0.28); }
    .cpa-pw { color: #ffffff; text-shadow: 0 1px 2px rgba(15, 23, 42, 0.9); }
    .cpa-pb { color: #0f172a; }
    .cpa-arrow-layer {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .cpa-metrics {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      background: #162036;
      border: 1px solid #24324a;
      border-radius: 6px;
      padding: 6px 8px;
      min-width: 0;
    }
    .cpa-metric {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 4px;
    }
    .cpa-mlabel {
      font-size: 10.5px;
      color: #94a3b8;
    }
    .cpa-mval {
      font-size: 11.5px;
      font-weight: 700;
      color: #f8fafc;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cpa-mval-sm {
      font-size: 10.5px;
      font-weight: 600;
      color: #cbd5e1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cpa-section-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
      color: #94a3b8;
      margin-bottom: 4px;
    }
    .cpa-pv-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .cpa-pv-row {
      display: grid;
      grid-template-columns: 22px 48px 46px 1fr;
      align-items: baseline;
      gap: 5px;
      padding: 5px 7px;
      background: #162036;
      border: 1px solid #24324a;
      border-radius: 5px;
      font-size: 11.5px;
    }
    .cpa-pv-best {
      border-color: rgba(16, 185, 129, 0.5);
      background: rgba(16, 185, 129, 0.09);
    }
    .cpa-pv-rank { color: #64748b; font-size: 10.5px; }
    .cpa-pv-score { font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .cpa-spos { color: #34d399; }
    .cpa-sneg { color: #f87171; }
    .cpa-seven { color: #cbd5e1; }
    .cpa-pv-first { font-weight: 700; color: #f8fafc; }
    .cpa-pv-moves {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10.5px;
      color: #94a3b8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cpa-pv-empty {
      padding: 9px 10px;
      text-align: center;
      font-size: 11px;
      color: #94a3b8;
      background: #162036;
      border: 1px solid #24324a;
      border-radius: 5px;
    }
    .cpa-fen-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10.5px;
      color: #94a3b8;
      margin-bottom: 3px;
    }
    .cpa-copy-btn {
      background: transparent;
      border: none;
      color: #34d399;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      padding: 0;
    }
    .cpa-copy-btn:hover { text-decoration: underline; }
    .cpa-fen-box {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      color: #cbd5e1;
      background: #0b1120;
      border: 1px solid #24324a;
      border-radius: 5px;
      padding: 5px 7px;
      word-break: break-all;
    }
    .cpa-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding-top: 8px;
      border-top: 1px solid #24324a;
      font-size: 11px;
    }
    .cpa-ctl-group {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .cpa-ctl-item {
      display: flex;
      align-items: center;
      gap: 4px;
      color: #94a3b8;
    }
    .cpa-ctl-item select {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #334155;
      border-radius: 4px;
      padding: 2px 5px;
      font-size: 11px;
    }
    .cpa-btn {
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #334155;
      border-radius: 4px;
      padding: 3px 7px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }
    .cpa-btn:hover { background: #2b3a52; }
    .cpa-btn-paused {
      border-color: #d97706;
      color: #fde68a;
    }
    .cpa-btn-enabled {
      border-color: #10b981;
      color: #6ee7b7;
    }
    .cpa-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .cpa-policy-note {
      width: 100%;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      color: #94a3b8;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .cpa-resize-br {
      position: absolute;
      right: 2px;
      bottom: 2px;
      width: 12px;
      height: 12px;
      cursor: nwse-resize;
      opacity: 0.6;
      background: linear-gradient(135deg, transparent 50%, #64748b 50%, #64748b 62%, transparent 62%, transparent 78%, #64748b 78%);
    }
    .cpa-resize-bl {
      position: absolute;
      left: 2px;
      bottom: 2px;
      width: 12px;
      height: 12px;
      cursor: nesw-resize;
      opacity: 0.6;
      background: linear-gradient(225deg, transparent 50%, #64748b 50%, #64748b 62%, transparent 62%, transparent 78%, #64748b 78%);
    }
    .cpa-panel.cpa-minimized .cpa-resize-br,
    .cpa-panel.cpa-minimized .cpa-resize-bl {
      display: none;
    }
    .cpa-reopen-tab {
      position: fixed;
      top: 80px;
      right: 12px;
      pointer-events: auto;
      background: #0f172a;
      color: #f8fafc;
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 12px;
      font-weight: 600;
      box-shadow: 0 10px 26px rgba(2, 6, 23, 0.5);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .cpa-reopen-tab:hover {
      background: #1e293b;
      border-color: #10b981;
    }
    .cpa-reopen-score {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #fbbf24;
      font-weight: 700;
    }
    .cpa-reopen-score.cpa-active {
      color: #34d399;
    }
  `;

  function persistPanelSettings(partial) {
    settings = { ...settings, ...partial };
    chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', settings: partial }).catch(() => {});
  }

  function clampPanelPosition(left, top, width, height) {
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - Math.min(height, 48) - 8);
    return {
      left: Math.max(8, Math.min(maxLeft, left)),
      top: Math.max(8, Math.min(maxTop, top)),
    };
  }

  function applyPanelGeometry() {
    if (!shadowRefs) return;
    const { panel, reopenTab } = shadowRefs;
    const isVisible = settings.panelVisible !== false;
    const isMin = Boolean(settings.panelMinimized);

    panel.classList.toggle('hidden', !isVisible);
    reopenTab.classList.toggle('hidden', isVisible);
    panel.classList.toggle('cpa-minimized', isMin);
    shadowRefs.btnMin.textContent = isMin ? '+' : '−';
    shadowRefs.btnMin.title = isMin ? 'Maximize panel' : 'Minimize panel';
    shadowRefs.body.classList.toggle('hidden', isMin);

    if (settings.panelSize) {
      const w = Math.max(296, Math.min(560, settings.panelSize.width));
      panel.style.width = `${w}px`;
      if (!isMin && settings.panelSize.height) {
        const h = Math.max(240, Math.min(window.innerHeight - 24, settings.panelSize.height));
        panel.style.height = `${h}px`;
      } else {
        panel.style.height = '';
      }
    }

    if (settings.panelPosition && typeof settings.panelPosition.left === 'number') {
      const rect = panel.getBoundingClientRect();
      const clamped = clampPanelPosition(
        settings.panelPosition.left,
        settings.panelPosition.top,
        rect.width || 356,
        rect.height || 440
      );
      panel.style.left = `${clamped.left}px`;
      panel.style.top = `${clamped.top}px`;
      panel.style.right = 'auto';
    } else {
      panel.style.left = 'auto';
      panel.style.right = '16px';
      panel.style.top = '64px';
    }
  }

  function ensureFloatingPanel() {
    let host = document.getElementById(SHADOW_HOST_ID);
    if (host && shadowRefs) return;

    if (!host) {
      host = document.createElement('div');
      host.id = SHADOW_HOST_ID;
      document.documentElement.appendChild(host);
    }

    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>${PANEL_CSS}</style>
      <div class="cpa-panel" id="cpa-panel">
        <div class="cpa-header" id="cpa-header">
          <div class="cpa-brand">
            <span class="cpa-title">Chess Analyzer</span>
            <span class="cpa-status" id="cpa-status">Ready</span>
          </div>
          <span class="cpa-mini-summary tabular" id="cpa-mini-summary">LOCK</span>
          <div class="cpa-header-actions">
            <button type="button" class="cpa-hbtn" id="cpa-btn-flip" title="Flip mini-board">Flip</button>
            <button type="button" class="cpa-hbtn" id="cpa-btn-min" title="Minimize panel">−</button>
            <button type="button" class="cpa-hbtn" id="cpa-btn-close" title="Close sidebar">×</button>
          </div>
        </div>
        <div class="cpa-body" id="cpa-body">
          <div class="cpa-empty hidden" id="cpa-empty">
            <div class="cpa-empty-title">No active chessboard detected</div>
            <div id="cpa-empty-desc">Open a board on lichess.org or chess.com to inspect position state.</div>
          </div>
          <div id="cpa-content" style="display:flex;flex-direction:column;gap:9px;">
            <div class="cpa-lock-banner hidden" id="cpa-lock-banner">
              <div class="cpa-lock-title" id="cpa-lock-title">Engine Locked</div>
              <p class="cpa-lock-desc" id="cpa-lock-desc"></p>
            </div>
            <div class="cpa-board-row">
              <div class="cpa-eval-bar">
                <div class="cpa-eval-white" id="cpa-eval-white" style="height:50%"></div>
                <span class="cpa-eval-bar-score tabular" id="cpa-eval-bar-score">--</span>
              </div>
              <div class="cpa-mini-wrap">
                <div class="cpa-mini-board" id="cpa-mini-board"></div>
                <svg class="cpa-arrow-layer" id="cpa-arrow-layer" viewBox="0 0 800 800" preserveAspectRatio="none"></svg>
              </div>
              <div class="cpa-metrics">
                <div class="cpa-metric"><span class="cpa-mlabel">Site</span><span class="cpa-mval-sm" id="cpa-site">--</span></div>
                <div class="cpa-metric"><span class="cpa-mlabel">Mode</span><span class="cpa-mval-sm" id="cpa-mode">--</span></div>
                <div class="cpa-metric"><span class="cpa-mlabel">Eval</span><span class="cpa-mval tabular" id="cpa-eval-main">--</span></div>
                <div class="cpa-metric"><span class="cpa-mlabel">Turn</span><span class="cpa-mval-sm" id="cpa-turn">White</span></div>
                <div class="cpa-metric"><span class="cpa-mlabel">Depth</span><span class="cpa-mval-sm tabular" id="cpa-depth">--</span></div>
                <div class="cpa-metric"><span class="cpa-mlabel">Speed</span><span class="cpa-mval-sm tabular" id="cpa-nps">0 nps</span></div>
              </div>
            </div>
            <div id="cpa-pv-section">
              <div class="cpa-section-hdr">
                <span>Top Candidate Moves</span>
                <span id="cpa-game-status">Active</span>
              </div>
              <div class="cpa-pv-list" id="cpa-pv-list"></div>
            </div>
            <div>
              <div class="cpa-fen-hdr">
                <span>FEN</span>
                <button type="button" class="cpa-copy-btn" id="cpa-btn-copy">Copy FEN</button>
              </div>
              <div class="cpa-fen-box" id="cpa-fen">--</div>
            </div>
            <div class="cpa-controls">
              <div class="cpa-ctl-group">
                <label class="cpa-ctl-item">
                  <span>Depth</span>
                  <select id="cpa-sel-depth">
                    <option value="10">10</option>
                    <option value="12">12</option>
                    <option value="14">14</option>
                    <option value="16" selected>16</option>
                    <option value="18">18</option>
                    <option value="20">20</option>
                  </select>
                </label>
                <label class="cpa-ctl-item">
                  <span>Lines</span>
                  <select id="cpa-sel-pv">
                    <option value="1">1</option>
                    <option value="2">2</option>
                    <option value="3" selected>3</option>
                  </select>
                </label>
              </div>
              <div class="cpa-ctl-group">
                <button type="button" class="cpa-btn" id="cpa-btn-pause">Pause All</button>
                <button type="button" class="cpa-btn" id="cpa-btn-restart">Restart</button>
              </div>
              <div class="cpa-policy-note">
                <span id="cpa-policy-flag">policy.js: default</span>
                <button type="button" class="cpa-btn" id="cpa-btn-mode-toggle">Enable Mode</button>
              </div>
              <div class="cpa-policy-note">
                <span id="cpa-policy-source">source: default</span>
                <span id="cpa-pause-state">global: active</span>
              </div>
            </div>
          </div>
        </div>
        <div class="cpa-resize-bl" id="cpa-resize-bl" title="Resize panel"></div>
        <div class="cpa-resize-br" id="cpa-resize-br" title="Resize panel"></div>
      </div>
      <button type="button" class="cpa-reopen-tab hidden" id="cpa-reopen-tab" title="Reopen Chess Analyzer">
        <span>Analyzer</span>
        <span class="cpa-reopen-score tabular" id="cpa-reopen-score">LOCK</span>
      </button>
    `;

    const q = (id) => shadow.getElementById(id);
    shadowRefs = {
      panel: q('cpa-panel'),
      header: q('cpa-header'),
      body: q('cpa-body'),
      status: q('cpa-status'),
      miniSummary: q('cpa-mini-summary'),
      empty: q('cpa-empty'),
      emptyDesc: q('cpa-empty-desc'),
      content: q('cpa-content'),
      lockBanner: q('cpa-lock-banner'),
      lockTitle: q('cpa-lock-title'),
      lockDesc: q('cpa-lock-desc'),
      evalWhite: q('cpa-eval-white'),
      evalBarScore: q('cpa-eval-bar-score'),
      miniBoard: q('cpa-mini-board'),
      arrowLayer: q('cpa-arrow-layer'),
      site: q('cpa-site'),
      mode: q('cpa-mode'),
      evalMain: q('cpa-eval-main'),
      turn: q('cpa-turn'),
      depth: q('cpa-depth'),
      nps: q('cpa-nps'),
      gameStatus: q('cpa-game-status'),
      pvSection: q('cpa-pv-section'),
      pvList: q('cpa-pv-list'),
      fen: q('cpa-fen'),
      btnCopy: q('cpa-btn-copy'),
      btnFlip: q('cpa-btn-flip'),
      btnMin: q('cpa-btn-min'),
      btnClose: q('cpa-btn-close'),
      btnPause: q('cpa-btn-pause'),
      btnRestart: q('cpa-btn-restart'),
      btnModeToggle: q('cpa-btn-mode-toggle'),
      selDepth: q('cpa-sel-depth'),
      selPv: q('cpa-sel-pv'),
      policyFlag: q('cpa-policy-flag'),
      policySource: q('cpa-policy-source'),
      pauseState: q('cpa-pause-state'),
      resizeBr: q('cpa-resize-br'),
      resizeBl: q('cpa-resize-bl'),
      reopenTab: q('cpa-reopen-tab'),
      reopenScore: q('cpa-reopen-score'),
    };

    // Dragging via header
    let dragState = null;
    shadowRefs.header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const rect = shadowRefs.panel.getBoundingClientRect();
      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origLeft: rect.left,
        origTop: rect.top,
        width: rect.width,
        height: rect.height,
      };
      shadowRefs.header.setPointerCapture(e.pointerId);
    });
    shadowRefs.header.addEventListener('pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      const next = clampPanelPosition(
        dragState.origLeft + dx,
        dragState.origTop + dy,
        dragState.width,
        dragState.height
      );
      shadowRefs.panel.style.left = `${next.left}px`;
      shadowRefs.panel.style.top = `${next.top}px`;
      shadowRefs.panel.style.right = 'auto';
    });
    const finishDrag = (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const rect = shadowRefs.panel.getBoundingClientRect();
      dragState = null;
      persistPanelSettings({
        panelPosition: { left: Math.round(rect.left), top: Math.round(rect.top) },
      });
    };
    shadowRefs.header.addEventListener('pointerup', finishDrag);
    shadowRefs.header.addEventListener('pointercancel', finishDrag);

    // Resizing via bottom-left and bottom-right handles
    const attachResize = (handleEl, edge) => {
      let resizeState = null;
      handleEl.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        const rect = shadowRefs.panel.getBoundingClientRect();
        resizeState = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origLeft: rect.left,
          origTop: rect.top,
          origWidth: rect.width,
          origHeight: rect.height,
        };
        handleEl.setPointerCapture(e.pointerId);
      });
      handleEl.addEventListener('pointermove', (e) => {
        if (!resizeState || e.pointerId !== resizeState.pointerId) return;
        const dx = e.clientX - resizeState.startX;
        const dy = e.clientY - resizeState.startY;
        const maxH = Math.max(260, window.innerHeight - resizeState.origTop - 12);
        const nextH = Math.max(240, Math.min(maxH, resizeState.origHeight + dy));

        if (edge === 'br') {
          const maxW = Math.max(296, window.innerWidth - resizeState.origLeft - 8);
          const nextW = Math.max(296, Math.min(Math.min(560, maxW), resizeState.origWidth + dx));
          shadowRefs.panel.style.width = `${Math.round(nextW)}px`;
          shadowRefs.panel.style.height = `${Math.round(nextH)}px`;
        } else {
          const nextW = Math.max(296, Math.min(560, resizeState.origWidth - dx));
          const actualDelta = resizeState.origWidth - nextW;
          const nextLeft = Math.max(8, resizeState.origLeft + actualDelta);
          shadowRefs.panel.style.left = `${Math.round(nextLeft)}px`;
          shadowRefs.panel.style.top = `${Math.round(resizeState.origTop)}px`;
          shadowRefs.panel.style.right = 'auto';
          shadowRefs.panel.style.width = `${Math.round(nextW)}px`;
          shadowRefs.panel.style.height = `${Math.round(nextH)}px`;
        }
      });
      const finishResize = (e) => {
        if (!resizeState || e.pointerId !== resizeState.pointerId) return;
        const rect = shadowRefs.panel.getBoundingClientRect();
        resizeState = null;
        persistPanelSettings({
          panelSize: { width: Math.round(rect.width), height: Math.round(rect.height) },
          panelPosition: { left: Math.round(rect.left), top: Math.round(rect.top) },
        });
      };
      handleEl.addEventListener('pointerup', finishResize);
      handleEl.addEventListener('pointercancel', finishResize);
    };
    attachResize(shadowRefs.resizeBr, 'br');
    attachResize(shadowRefs.resizeBl, 'bl');

    // Control handlers
    shadowRefs.btnMin.addEventListener('click', () => {
      persistPanelSettings({ panelMinimized: !settings.panelMinimized });
      applyPanelGeometry();
    });
    shadowRefs.btnClose.addEventListener('click', () => {
      persistPanelSettings({ panelVisible: false });
      applyPanelGeometry();
    });
    shadowRefs.reopenTab.addEventListener('click', () => {
      persistPanelSettings({ panelVisible: true });
      applyPanelGeometry();
    });
    shadowRefs.btnFlip.addEventListener('click', () => {
      const eff = flippedOverride || currentBoardState?.orientation || 'white';
      flippedOverride = eff === 'white' ? 'black' : 'white';
      renderPanelState();
    });
    shadowRefs.btnCopy.addEventListener('click', async () => {
      if (!currentBoardState?.fen) return;
      try {
        await navigator.clipboard.writeText(currentBoardState.fen);
        shadowRefs.btnCopy.textContent = 'Copied';
        setTimeout(() => {
          if (shadowRefs) shadowRefs.btnCopy.textContent = 'Copy FEN';
        }, 1400);
      } catch {
        shadowRefs.btnCopy.textContent = 'Copy Failed';
      }
    });
    shadowRefs.btnPause.addEventListener('click', () => {
      currentEnginePaused = !currentEnginePaused;
      if (currentEnginePaused) {
        clearEngineOutput();
      }
      chrome.runtime
        .sendMessage({ type: 'ENGINE_SET_PAUSED', paused: currentEnginePaused })
        .catch(() => {});
      captureAndPublish(true);
    });
    shadowRefs.btnRestart.addEventListener('click', () => {
      clearEngineOutput();
      renderPanelState();
      chrome.runtime.sendMessage({ type: 'ENGINE_RESTART' }).catch(() => {});
    });
    shadowRefs.btnModeToggle.addEventListener('click', () => {
      if (!currentBoardState) return;
      const gate = computeEngineAllowed({
        site: currentBoardState.site || activeSite,
        modeKey: currentBoardState.modeKey || 'unknown',
        boardDetected: Boolean(currentBoardState.boardDetected),
        fen: currentBoardState.fen,
        invalidPosition: Boolean(currentBoardState.invalidPosition),
        isCheckmate: Boolean(currentBoardState.isCheckmate),
        isStalemate: Boolean(currentBoardState.isStalemate),
        isDraw: Boolean(currentBoardState.isDraw),
        isAborted: Boolean(currentBoardState.isAborted),
        gameEnded: Boolean(currentBoardState.gameEnded),
        enginePaused: currentEnginePaused,
        overrides: policyOverrides,
        config: policyConfig,
      });
      if (gate.policyLocked || gate.site === 'unknown' || !gate.modeKnown) return;
      const nextEnabled = !gate.modeEnabled;
      const patch = { [gate.site]: { [gate.modeKey]: nextEnabled } };
      chrome.runtime.sendMessage({ type: 'UPDATE_POLICY_OVERRIDES', overrides: patch }, (res) => {
        if (res?.policyOverrides) {
          policyOverrides = sanitizePolicyOverrides(res.policyOverrides);
        }
        if (res?.policyConfig) {
          policyConfig = res.policyConfig;
        }
        captureAndPublish(true);
      });
    });
    shadowRefs.selDepth.addEventListener('change', () => {
      persistPanelSettings({ depth: parseInt(shadowRefs.selDepth.value, 10) });
    });
    shadowRefs.selPv.addEventListener('change', () => {
      persistPanelSettings({ multiPv: parseInt(shadowRefs.selPv.value, 10) });
    });

    window.addEventListener('resize', () => applyPanelGeometry());

    syncSettingsControls();
    applyPanelGeometry();
    renderPanelState();
  }

  function syncSettingsControls() {
    if (!shadowRefs) return;
    shadowRefs.selDepth.value = String(settings.depth || 16);
    shadowRefs.selPv.value = String(settings.multiPv || 3);
  }

  function setEmptyPvMessage(text) {
    if (!shadowRefs) return;
    shadowRefs.pvList.innerHTML = '';
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'cpa-pv-empty';
    emptyDiv.textContent = text;
    shadowRefs.pvList.appendChild(emptyDiv);
  }

  function renderPanelMiniBoard(fen, bestMoveUci, lastMove = []) {
    if (!shadowRefs) return;
    const orientation = flippedOverride || currentBoardState?.orientation || 'white';
    const placement = (fen || '8/8/8/8/8/8/8/8').split(' ')[0];
    const rows = placement.split('/');
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));

    rows.forEach((rowStr, rIdx) => {
      if (rIdx > 7) return;
      let cIdx = 0;
      for (const ch of rowStr) {
        if (/\d/.test(ch)) cIdx += parseInt(ch, 10);
        else if (cIdx < 8) {
          grid[rIdx][cIdx] = ch;
          cIdx += 1;
        }
      }
    });

    const bestFrom = bestMoveUci ? bestMoveUci.slice(0, 2) : null;
    const bestTo = bestMoveUci ? bestMoveUci.slice(2, 4) : null;

    shadowRefs.miniBoard.innerHTML = '';
    for (let vRow = 0; vRow < 8; vRow += 1) {
      for (let vCol = 0; vCol < 8; vCol += 1) {
        const rankIdx = orientation === 'black' ? 7 - vRow : vRow;
        const fileIdx = orientation === 'black' ? 7 - vCol : vCol;
        const sqName = `${FILES[fileIdx]}${8 - rankIdx}`;
        const isDark = (rankIdx + fileIdx) % 2 === 1;
        const pieceChar = grid[rankIdx][fileIdx];

        const sq = document.createElement('div');
        sq.className = `cpa-sq ${isDark ? 'cpa-sq-dark' : 'cpa-sq-light'}`;
        if (lastMove.includes(sqName)) sq.classList.add('cpa-sq-last');
        if (sqName === bestFrom || sqName === bestTo) sq.classList.add('cpa-sq-best');

        if (pieceChar) {
          const span = document.createElement('span');
          span.className = pieceChar === pieceChar.toUpperCase() ? 'cpa-pw' : 'cpa-pb';
          span.textContent = UNICODE_PIECES[pieceChar] || '';
          sq.appendChild(span);
        }
        shadowRefs.miniBoard.appendChild(sq);
      }
    }

    shadowRefs.arrowLayer.innerHTML = '';
    if (!bestFrom || !bestTo) return;
    const sqCenter = (sq) => {
      const f = FILES.indexOf(sq[0]);
      const r = 8 - parseInt(sq[1], 10);
      if (f < 0 || r < 0 || r > 7) return null;
      const col = orientation === 'black' ? 7 - f : f;
      const row = orientation === 'black' ? 7 - r : r;
      return { x: col * 100 + 50, y: row * 100 + 50 };
    };
    const p1 = sqCenter(bestFrom);
    const p2 = sqCenter(bestTo);
    if (!p1 || !p2) return;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const endX = p2.x - (dx / len) * 22;
    const endY = p2.y - (dy / len) * 22;

    const ns = 'http://www.w3.org/2000/svg';
    const defs = document.createElementNS(ns, 'defs');
    const marker = document.createElementNS(ns, 'marker');
    marker.setAttribute('id', 'cpa-arrow-head');
    marker.setAttribute('markerWidth', '5');
    marker.setAttribute('markerHeight', '5');
    marker.setAttribute('refX', '2.5');
    marker.setAttribute('refY', '2.5');
    marker.setAttribute('orient', 'auto');
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', '0,0 5,2.5 0,5');
    poly.setAttribute('fill', '#10b981');
    marker.appendChild(poly);
    defs.appendChild(marker);

    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', String(p1.x));
    line.setAttribute('y1', String(p1.y));
    line.setAttribute('x2', String(endX));
    line.setAttribute('y2', String(endY));
    line.setAttribute('stroke', '#10b981');
    line.setAttribute('stroke-width', '16');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-opacity', '0.9');
    line.setAttribute('marker-end', 'url(#cpa-arrow-head)');

    shadowRefs.arrowLayer.appendChild(defs);
    shadowRefs.arrowLayer.appendChild(line);
  }

  function evalToWhitePercent(evaluation) {
    if (!evaluation) return 50;
    if (evaluation.scoreType === 'mate') return evaluation.whiteScore > 0 ? 100 : 0;
    const cp = Math.max(-1200, Math.min(1200, evaluation.whiteScore));
    return 50 + 50 * (2 / (1 + Math.exp(-0.004 * cp)) - 1);
  }

  function renderPanelState() {
    if (!shadowRefs) return;
    const state = currentBoardState;
    const snap = currentEngineSnapshot;

    shadowRefs.btnPause.textContent = currentEnginePaused ? 'Resume All' : 'Pause All';
    shadowRefs.btnPause.classList.toggle('cpa-btn-paused', currentEnginePaused);
    shadowRefs.pauseState.textContent = currentEnginePaused ? 'global: paused' : 'global: active';

    if (!state || !state.boardDetected) {
      shadowRefs.empty.classList.remove('hidden');
      shadowRefs.content.classList.add('hidden');
      shadowRefs.emptyDesc.textContent = `Open an active board on ${getSiteLabel(activeSite)} to inspect FEN and mode status.`;
      shadowRefs.status.textContent = 'No Board';
      shadowRefs.miniSummary.textContent = '--';
      shadowRefs.miniSummary.classList.remove('cpa-active');
      shadowRefs.reopenScore.textContent = '--';
      shadowRefs.reopenScore.classList.remove('cpa-active');
      return;
    }

    const gate = computeEngineAllowed({
      site: state.site || activeSite,
      modeKey: state.modeKey || 'unknown',
      boardDetected: true,
      fen: state.fen,
      invalidPosition: Boolean(state.invalidPosition),
      isCheckmate: Boolean(state.isCheckmate),
      isStalemate: Boolean(state.isStalemate),
      isDraw: Boolean(state.isDraw),
      isAborted: Boolean(state.isAborted),
      gameEnded: Boolean(state.gameEnded),
      enginePaused: currentEnginePaused,
      overrides: policyOverrides,
      config: policyConfig,
    });

    shadowRefs.empty.classList.add('hidden');
    shadowRefs.content.classList.remove('hidden');
    shadowRefs.site.textContent = gate.siteLabel;
    shadowRefs.mode.textContent = gate.modeLabel;
    shadowRefs.turn.textContent = state.turn === 'b' ? 'Black' : 'White';
    shadowRefs.gameStatus.textContent = state.gameStatus || 'Active';
    shadowRefs.fen.textContent = state.fen || '--';
    shadowRefs.policyFlag.textContent = `${gate.flagPath} = ${String(gate.modeEnabled)}`;
    shadowRefs.policySource.textContent = `source: ${gate.policySource}`;

    if (gate.policyLocked) {
      shadowRefs.btnModeToggle.textContent = 'Locked';
      shadowRefs.btnModeToggle.disabled = true;
      shadowRefs.btnModeToggle.classList.remove('cpa-btn-enabled');
    } else if (gate.modeEnabled) {
      shadowRefs.btnModeToggle.textContent = 'Disable Mode';
      shadowRefs.btnModeToggle.disabled = false;
      shadowRefs.btnModeToggle.classList.add('cpa-btn-enabled');
    } else {
      shadowRefs.btnModeToggle.textContent = 'Enable Mode';
      shadowRefs.btnModeToggle.disabled = false;
      shadowRefs.btnModeToggle.classList.remove('cpa-btn-enabled');
    }

    if (gate.engineAllowed !== true) {
      clearEngineOutput();
      shadowRefs.lockBanner.classList.remove('hidden');
      shadowRefs.lockBanner.classList.toggle('cpa-lock-muted', gate.modeEnabled);
      shadowRefs.miniSummary.classList.remove('cpa-active');
      shadowRefs.reopenScore.classList.remove('cpa-active');

      if (!gate.isValidBoard || gate.isTerminal) {
        shadowRefs.lockTitle.textContent = state.invalidPosition
          ? 'Invalid Position'
          : `${state.gameStatus || 'Game Ended'} (Terminal)`;
        shadowRefs.lockDesc.textContent = gate.blockReason;
        shadowRefs.status.textContent = state.invalidPosition ? 'Invalid FEN' : 'Ended';
        shadowRefs.miniSummary.textContent = 'END';
        shadowRefs.reopenScore.textContent = 'END';
        setEmptyPvMessage(gate.blockReason);
      } else if (!gate.modeEnabled) {
        const badgeText = gate.policyLocked ? 'LOCK' : 'OFF';
        const titlePrefix = gate.policyLocked ? 'Locked' : 'Disabled';
        shadowRefs.lockTitle.textContent = `${titlePrefix} (${gate.siteLabel} · ${gate.modeLabel})`;
        shadowRefs.lockDesc.textContent = gate.blockReason;
        shadowRefs.status.textContent = titlePrefix;
        shadowRefs.miniSummary.textContent = badgeText;
        shadowRefs.reopenScore.textContent = badgeText;
        setEmptyPvMessage(
          gate.policyLocked
            ? 'Candidate lines hidden while mode is locked in policy.js.'
            : `Candidate lines hidden while ${gate.flagPath} is false (${gate.policySource}).`
        );
      } else {
        shadowRefs.lockTitle.textContent = 'Engine Globally Paused';
        shadowRefs.lockDesc.textContent = gate.blockReason;
        shadowRefs.status.textContent = 'Paused';
        shadowRefs.miniSummary.textContent = 'HOLD';
        shadowRefs.reopenScore.textContent = 'HOLD';
        setEmptyPvMessage('Candidate lines hidden while globally paused.');
      }

      // Always clear numeric eval & eval bar when disallowed (no stale engine data)
      shadowRefs.evalMain.textContent = '--';
      shadowRefs.evalBarScore.textContent = '--';
      shadowRefs.evalWhite.style.height = '50%';
      shadowRefs.depth.textContent = '--';
      shadowRefs.nps.textContent = '0 nps';
      shadowRefs.pvSection.classList.add('hidden');
      renderPanelMiniBoard(state.fen, null, state.lastMove || []);
      return;
    }

    shadowRefs.lockBanner.classList.add('hidden');
    shadowRefs.pvSection.classList.remove('hidden');
    shadowRefs.miniSummary.classList.add('cpa-active');
    shadowRefs.reopenScore.classList.add('cpa-active');

    const matchingSnap = snap && snap.fen === state.fen ? snap : null;
    const bestMoveUci = matchingSnap?.bestMove || matchingSnap?.lines?.[0]?.firstMoveUci || null;
    const bestSan = matchingSnap?.lines?.[0]?.firstMoveSan || '';
    const scoreText = matchingSnap?.evaluation?.scoreText || '--';

    const statusMap = {
      idle: 'Idle',
      initializing: 'Loading WASM',
      ready: 'Complete',
      analyzing: 'Analyzing',
      stopping: 'Updating',
      terminated: 'Stopped',
      error: 'Error',
    };
    shadowRefs.status.textContent = statusMap[currentEngineStatus] || currentEngineStatus;
    shadowRefs.miniSummary.textContent = bestSan ? `${scoreText} · ${bestSan}` : scoreText;
    shadowRefs.reopenScore.textContent = scoreText;
    shadowRefs.evalMain.textContent = scoreText;
    shadowRefs.evalBarScore.textContent = scoreText;
    shadowRefs.evalWhite.style.height = `${evalToWhitePercent(matchingSnap?.evaluation).toFixed(1)}%`;
    shadowRefs.depth.textContent = matchingSnap
      ? `${matchingSnap.depth || 0} / ${matchingSnap.targetDepth || settings.depth}`
      : `0 / ${settings.depth}`;
    const nps = matchingSnap?.nps || 0;
    shadowRefs.nps.textContent = nps >= 1000 ? `${Math.round(nps / 1000)}k nps` : `${nps} nps`;

    renderPanelMiniBoard(state.fen, bestMoveUci, state.lastMove || []);

    shadowRefs.pvList.innerHTML = '';
    if (!matchingSnap || !matchingSnap.lines || matchingSnap.lines.length === 0) {
      setEmptyPvMessage('Calculating Stockfish WASM lines...');
      return;
    }

    matchingSnap.lines.forEach((line, idx) => {
      const row = document.createElement('div');
      row.className = `cpa-pv-row ${idx === 0 ? 'cpa-pv-best' : ''}`;

      const rank = document.createElement('span');
      rank.className = 'cpa-pv-rank tabular';
      rank.textContent = `#${line.multipv}`;

      const score = document.createElement('span');
      score.className = `cpa-pv-score tabular ${
        line.whiteScore > 25 ? 'cpa-spos' : line.whiteScore < -25 ? 'cpa-sneg' : 'cpa-seven'
      }`;
      score.textContent = line.scoreText;

      const first = document.createElement('span');
      first.className = 'cpa-pv-first';
      first.textContent = line.firstMoveSan;

      const pv = document.createElement('span');
      pv.className = 'cpa-pv-moves';
      pv.textContent = line.pvText;
      pv.title = line.pvText;

      row.append(rank, score, first, pv);
      shadowRefs.pvList.appendChild(row);
    });
  }

  function scheduleCapture(delayMs = 90) {
    if (captureDebounceTimer) clearTimeout(captureDebounceTimer);
    if (rafId) cancelAnimationFrame(rafId);

    captureDebounceTimer = setTimeout(() => {
      rafId = requestAnimationFrame(() => {
        captureAndPublish(false);
      });
    }, delayMs);
  }

  function disconnectAuxObservers() {
    for (const obs of auxObservers) {
      obs.disconnect();
    }
    auxObservers = [];
  }

  function attachBoardObservers(forceCapture = false, trigger = 'observer-attach') {
    ensureFloatingPanel();
    const boardEl = adapter.findBoardElement(document);
    if (boardEl !== observedBoardEl || forceCapture) {
      if (boardObserver) {
        boardObserver.disconnect();
        boardObserver = null;
      }
      disconnectAuxObservers();
      observedBoardEl = boardEl;

      if (boardEl) {
        boardObserver = new MutationObserver(() => scheduleCapture(80));
        boardObserver.observe(boardEl, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'data-piece'],
        });

        for (const target of adapter.getObserveTargets(document, boardEl)) {
          const obs = new MutationObserver(() => scheduleCapture(90));
          obs.observe(target.el, target.options);
          auxObservers.push(obs);
        }
      }

      captureAndPublish(true, trigger);
    }
  }

  function handleRouteChange() {
    lastUrl = location.href;
    lastSerializedKey = '';
    if (boardObserver) {
      boardObserver.disconnect();
      boardObserver = null;
    }
    disconnectAuxObservers();
    observedBoardEl = null;
    clearEngineOutput();
    attachBoardObservers(true, 'spa-route-change');
  }

  // Debounced root observer catches SPA route switches & dynamically mounted Chess.com boards
  const rootObserver = new MutationObserver(() => {
    if (rootDebounceTimer) clearTimeout(rootDebounceTimer);
    rootDebounceTimer = setTimeout(() => {
      if (!document.getElementById(SHADOW_HOST_ID)) {
        shadowRefs = null;
        ensureFloatingPanel();
      }
      if (location.href !== lastUrl) {
        handleRouteChange();
      } else {
        attachBoardObservers(false);
      }
    }, 120);
  });

  rootObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  // Hook SPA history transitions once
  if (!window.__CPA_HISTORY_HOOKED__) {
    window.__CPA_HISTORY_HOOKED__ = true;
    const origPushState = history.pushState;
    history.pushState = function (...args) {
      const result = origPushState.apply(this, args);
      setTimeout(handleRouteChange, 80);
      return result;
    };
    const origReplaceState = history.replaceState;
    history.replaceState = function (...args) {
      const result = origReplaceState.apply(this, args);
      setTimeout(handleRouteChange, 80);
      return result;
    };
    window.addEventListener('popstate', () => setTimeout(handleRouteChange, 80));
    window.addEventListener('hashchange', () => setTimeout(handleRouteChange, 80));
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;
    if (message.type === 'REQUEST_SNAPSHOT') {
      attachBoardObservers(false);
      const payload = captureAndPublish(true);
      sendResponse({ ok: true, payload });
      return false;
    }
    if (message.type === 'SETTINGS_UPDATED') {
      if (message.settings) {
        settings = {
          ...settings,
          depth: message.settings.depth ?? settings.depth,
          multiPv: message.settings.multiPv ?? settings.multiPv,
          panelVisible: message.settings.panelVisible ?? settings.panelVisible,
          panelMinimized: message.settings.panelMinimized ?? settings.panelMinimized,
          panelPosition:
            message.settings.panelPosition !== undefined
              ? message.settings.panelPosition
              : settings.panelPosition,
          panelSize:
            message.settings.panelSize !== undefined
              ? message.settings.panelSize
              : settings.panelSize,
          enginePaused: Boolean(message.settings.enginePaused),
        };
        currentEnginePaused = Boolean(message.settings.enginePaused);
        if (message.settings.policyOverrides) {
          policyOverrides = sanitizePolicyOverrides(message.settings.policyOverrides);
        }
        if (message.settings.policyConfig) {
          policyConfig = message.settings.policyConfig;
        }
      }
      syncSettingsControls();
      applyPanelGeometry();
      captureAndPublish(true);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'POLICY_UPDATED') {
      if (message.policyOverrides) {
        policyOverrides = sanitizePolicyOverrides(message.policyOverrides);
      }
      if (message.policyConfig) {
        policyConfig = message.policyConfig;
      }
      clearEngineOutput();
      captureAndPublish(true);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'ENGINE_STATE_SYNC') {
      if (typeof message.paused === 'boolean') currentEnginePaused = message.paused;
      if (message.status) currentEngineStatus = message.status;
      if (message.engineAllowed === false) {
        clearEngineOutput();
      } else if (message.snapshot && currentBoardState?.fen === message.snapshot.fen) {
        currentEngineSnapshot = message.snapshot;
      }
      renderPanelState();
      return false;
    }
    if (message.type === 'ENGINE_STATUS_SYNC') {
      if (message.status) currentEngineStatus = message.status;
      if (typeof message.paused === 'boolean') currentEnginePaused = message.paused;
      if (message.engineAllowed === false) {
        clearEngineOutput();
      }
      renderPanelState();
      return false;
    }
    return false;
  });

  chrome.runtime.sendMessage({ type: 'GET_PANEL_BOOTSTRAP' }, (res) => {
    if (res?.settings) {
      settings = {
        ...settings,
        depth: res.settings.depth ?? settings.depth,
        multiPv: res.settings.multiPv ?? settings.multiPv,
        panelVisible: res.settings.panelVisible ?? settings.panelVisible,
        panelMinimized: res.settings.panelMinimized ?? settings.panelMinimized,
        panelPosition: res.settings.panelPosition ?? settings.panelPosition,
        panelSize: res.settings.panelSize ?? settings.panelSize,
        enginePaused: Boolean(res.settings.enginePaused),
      };
    }
    if (res?.policyOverrides || res?.settings?.policyOverrides) {
      policyOverrides = sanitizePolicyOverrides(res.policyOverrides || res.settings.policyOverrides);
    }
    if (res?.policyConfig || res?.settings?.policyConfig) {
      policyConfig = res.policyConfig || res.settings.policyConfig;
    }
    if (typeof res?.paused === 'boolean') currentEnginePaused = res.paused;
    if (res?.engineStatus) currentEngineStatus = res.engineStatus;
    if (res?.engineSnapshot) currentEngineSnapshot = res.engineSnapshot;
    ensureFloatingPanel();
    attachBoardObservers(true);
  });
})();
