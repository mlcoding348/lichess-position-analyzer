/**
 * Lichess Content Script (content.js)
 * Detects active Chessground boards, extracts piece positions & orientation,
 * reconstructs exact legal FEN via chess.js, tracks SPA navigation & rapid moves,
 * and evaluates explicit per-mode engineAllowed gates via LichessEnginePolicy.
 */

(() => {
  if (window.__LPA_INITIALIZED__) return;
  window.__LPA_INITIALIZED__ = true;

  const ChessCtor = globalThis.ChessJS?.Chess;
  if (!ChessCtor) {
    console.warn('[Lichess Position Analyzer] chess.js failed to load.');
    return;
  }

  const PolicyApi = globalThis.LichessEnginePolicy || null;
  const MODE_ENGINE_POLICY = PolicyApi?.MODE_ENGINE_POLICY || Object.freeze({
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

  const computeEngineAllowed =
    PolicyApi?.computeEngineAllowed ||
    (() => ({
      modeKey: 'otherBoard',
      modeBooleanKey: 'allowOtherBoardEngine',
      modeLabel: 'Board View',
      modeEngineEnabled: false,
      hasAnalyzableBoard: false,
      enginePaused: true,
      engineAllowed: false,
      blockReason: 'Engine policy module unavailable.',
    }));

  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const ROLE_MAP = {
    king: 'k',
    queen: 'q',
    rook: 'r',
    bishop: 'b',
    knight: 'n',
    pawn: 'p',
  };
  const UNICODE_PIECES = {
    K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
    k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
  };

  let settings = {
    depth: 16,
    multiPv: 3,
    autoAnalyze: true,
    panelVisible: true,
    panelMinimized: false,
    panelPosition: null,
    panelSize: null,
    ...MODE_ENGINE_POLICY,
  };

  let stateSeq = 0;
  let lastSerializedKey = '';
  let debounceTimer = null;
  let rafId = null;
  let observedBoardEl = null;
  let boardObserver = null;
  let moveListObserver = null;
  let lastUrl = location.href;

  let currentBoardState = null;
  let currentEngineSnapshot = null;
  let currentEngineStatus = 'idle';
  let currentEnginePaused = false;
  let flippedOverride = null;
  let shadowRefs = null;

  function parseTransformXY(el, boardRect) {
    const styleTransform = el.style?.transform || '';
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

  function coordsToSquare(col, row, orientation) {
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const fileIdx = orientation === 'black' ? 7 - col : col;
    const rankNum = orientation === 'black' ? row + 1 : 8 - row;
    return `${FILES[fileIdx]}${rankNum}`;
  }

  function getBoardOrientation(cgBoard) {
    const wrap = cgBoard.closest('.cg-wrap') || document.querySelector('.cg-wrap');
    if (wrap?.classList.contains('orientation-black')) return 'black';
    return 'white';
  }

  function readBoardGrid(cgBoard, orientation) {
    const boardRect = cgBoard.getBoundingClientRect();
    if (!boardRect.width || !boardRect.height) return null;

    const sqW = boardRect.width / 8;
    const sqH = boardRect.height / 8;
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const pieces = [];

    const pieceEls = cgBoard.querySelectorAll('piece');
    for (const el of pieceEls) {
      if (el.classList.contains('ghost') || el.classList.contains('dragging')) continue;

      let color = null;
      if (el.classList.contains('white')) color = 'w';
      else if (el.classList.contains('black')) color = 'b';
      if (!color) continue;

      let roleChar = null;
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
      if (col < 0 || col > 7 || row < 0 || row > 7) continue;

      const square = coordsToSquare(col, row, orientation);
      const fileIdx = FILES.indexOf(square[0]);
      const rankIdx = 8 - parseInt(square[1], 10);
      const fenChar = color === 'w' ? roleChar.toUpperCase() : roleChar;

      grid[rankIdx][fileIdx] = fenChar;
      pieces.push({ square, piece: fenChar, color, role: roleChar });
    }

    const lastMoveSquares = [];
    const lastMoveEls = cgBoard.querySelectorAll('square.last-move');
    for (const sqEl of lastMoveEls) {
      const { x, y } = parseTransformXY(sqEl, boardRect);
      const col = Math.round(x / sqW);
      const row = Math.round(y / sqH);
      const square = coordsToSquare(col, row, orientation);
      if (square && !lastMoveSquares.includes(square)) {
        lastMoveSquares.push(square);
      }
    }

    return { grid, pieces, lastMoveSquares };
  }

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

  function cleanSanToken(raw) {
    if (!raw) return '';
    return raw
      .replace(/^\d+\.{1,3}\s*/, '')
      .replace(/[!?+#]+$/g, (m) => (m.includes('+') || m.includes('#') ? (m.includes('#') ? '#' : '+') : ''))
      .replace(/[!?]+/g, '')
      .trim();
  }

  function extractMoveList() {
    // 1. Live / Post-game move list (<l4x><kwdb>...)
    const l4x = document.querySelector('l4x');
    if (l4x) {
      const moves = [];
      const nodes = l4x.querySelectorAll('kwdb');
      for (const node of nodes) {
        const text = cleanSanToken(node.textContent);
        if (text && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(text)) {
          moves.push(text);
        }
        if (node.classList.contains('a1t') || node.classList.contains('active')) {
          break;
        }
      }
      if (moves.length > 0) return moves;
    }

    // 2. Analysis / Study move tree (.tview2)
    const tview = document.querySelector('.tview2');
    if (tview) {
      const moves = [];
      const activeMove = tview.querySelector('move.active');
      const moveEls = tview.querySelectorAll(':scope > move, :scope > index + move');
      // Collect main-line <move> children directly inside .tview2
      const directMoves = Array.from(tview.children).filter((el) => el.tagName === 'MOVE');
      for (const mv of directMoves) {
        if (mv.classList.contains('empty')) continue;
        const sanEl = mv.querySelector('san') || mv;
        const text = cleanSanToken(sanEl.textContent);
        if (text && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(text)) {
          moves.push(text);
        }
        if (activeMove && (mv === activeMove || mv.contains(activeMove))) {
          break;
        }
      }
      if (moves.length > 0) return moves;
    }

    // 3. Generic .rmoves fallback
    const rmoves = document.querySelector('.rmoves');
    if (rmoves) {
      const moves = [];
      for (const node of rmoves.querySelectorAll('move, kwdb')) {
        const text = cleanSanToken(node.textContent);
        if (text && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(text)) {
          moves.push(text);
        }
        if (node.classList.contains('active') || node.classList.contains('a1t')) break;
      }
      return moves;
    }

    return [];
  }

  function inferSideToMove(pieces, lastMoveSquares, moveCount) {
    // 1. If move list is present and matches board, parity tells turn
    if (moveCount > 0) {
      return moveCount % 2 === 0 ? 'w' : 'b';
    }

    // 2. Running clock indicator on Lichess
    const bottomClock = document.querySelector('.rclock-bottom');
    const topClock = document.querySelector('.rclock-top');
    const orientation = document.querySelector('.cg-wrap.orientation-black') ? 'black' : 'white';
    if (bottomClock?.classList.contains('running') || bottomClock?.classList.contains('rclock-turn')) {
      return orientation === 'white' ? 'w' : 'b';
    }
    if (topClock?.classList.contains('running') || topClock?.classList.contains('rclock-turn')) {
      return orientation === 'white' ? 'b' : 'w';
    }

    // 3. Last-move destination piece color -> opposite side moves next
    if (lastMoveSquares.length > 0) {
      for (const sq of lastMoveSquares) {
        const found = pieces.find((p) => p.square === sq);
        if (found) {
          return found.color === 'w' ? 'b' : 'w';
        }
      }
    }

    // 4. Lichess editor / analysis turn indicator
    const turnInput = document.querySelector('select.color, .turn .active');
    if (turnInput) {
      const txt = (turnInput.value || turnInput.textContent || '').toLowerCase();
      if (txt.includes('black')) return 'b';
      if (txt.includes('white')) return 'w';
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

  function buildValidatedFen(boardData, moves) {
    const observedPlacement = gridToPlacement(boardData.grid);

    // Try replaying full move history first for exact castling, en passant, and clocks
    if (moves.length > 0) {
      try {
        const chess = new ChessCtor();
        let allOk = true;
        for (const san of moves) {
          const mv = chess.move(san);
          if (!mv) {
            allOk = false;
            break;
          }
        }
        if (allOk) {
          const replayFen = chess.fen();
          if (replayFen.split(' ')[0] === observedPlacement) {
            return {
              fen: replayFen,
              turn: chess.turn(),
              inCheck: chess.inCheck(),
              isCheckmate: chess.isCheckmate(),
              isStalemate: chess.isStalemate(),
              isDraw: chess.isDraw(),
              legalMoveCount: chess.moves().length,
              reconstructedFromHistory: true,
            };
          }
        }
      } catch {
        // Fall through to direct board-state FEN construction
      }
    }

    // Direct FEN construction from observed Chessground DOM
    const turn = inferSideToMove(boardData.pieces, boardData.lastMoveSquares, moves.length);
    const castling = inferCastling(boardData.pieces);
    const enPassant = inferEnPassant(boardData.pieces, boardData.lastMoveSquares, turn);
    const fullmove = moves.length > 0 ? Math.floor(moves.length / 2) + 1 : 1;
    const candidateFen = `${observedPlacement} ${turn} ${castling} ${enPassant} 0 ${fullmove}`;

    try {
      const chess = new ChessCtor(candidateFen);
      return {
        fen: chess.fen(),
        turn: chess.turn(),
        inCheck: chess.inCheck(),
        isCheckmate: chess.isCheckmate(),
        isStalemate: chess.isStalemate(),
        isDraw: chess.isDraw(),
        legalMoveCount: chess.moves().length,
        reconstructedFromHistory: false,
      };
    } catch {
      // Retry without en passant in case a non-standard board state rejected it
      const fallbackFen = `${observedPlacement} ${turn} ${castling} - 0 ${fullmove}`;
      try {
        const chess = new ChessCtor(fallbackFen);
        return {
          fen: chess.fen(),
          turn: chess.turn(),
          inCheck: chess.inCheck(),
          isCheckmate: chess.isCheckmate(),
          isStalemate: chess.isStalemate(),
          isDraw: chess.isDraw(),
          legalMoveCount: chess.moves().length,
          reconstructedFromHistory: false,
        };
      } catch {
        return {
          fen: fallbackFen,
          turn,
          inCheck: false,
          isCheckmate: false,
          isStalemate: false,
          isDraw: false,
          legalMoveCount: 0,
          reconstructedFromHistory: false,
          invalidPosition: true,
        };
      }
    }
  }

  function detectGameContext(fenInfo) {
    const path = location.pathname;
    const isDedicatedModePath =
      path.startsWith('/analysis') ||
      path.startsWith('/study') ||
      path.startsWith('/editor') ||
      path.startsWith('/practice') ||
      path.startsWith('/training') ||
      path.startsWith('/streak') ||
      path.startsWith('/storm') ||
      path.startsWith('/racer') ||
      path.startsWith('/tv');

    const resultEl = document.querySelector('.result-wrap, .round__app .result, .status');
    const resultText = (resultEl?.textContent || '').trim();
    const hasPostGameAnalysisBtn = Boolean(document.querySelector('.rcontrols a[href*="/analysis"], .follow-up a[href*="/analysis"]'));
    const domGameOver =
      Boolean(document.querySelector('.result-wrap')) ||
      /game over|checkmate|stalemate|resigned|time out|draw|victory|aborted|1-0|0-1|½-½/i.test(resultText) ||
      hasPostGameAnalysisBtn;

    const gameEnded = domGameOver || Boolean(fenInfo?.isCheckmate) || Boolean(fenInfo?.isStalemate);

    const metaText = (document.querySelector('.game__meta, .game__meta__infos')?.textContent || '').toLowerCase();
    const isRated = /\brated\b/.test(metaText);
    const playersText = (document.querySelector('.game__meta__players, .round__app')?.textContent || '').toLowerCase();
    const isBotGame = /stockfish\s+level|\bai\s+level\b|\bbot\b/.test(playersText);

    const hasLiveClocks = Boolean(document.querySelector('.rclock'));
    const isLiveCompetitive = !isDedicatedModePath && !gameEnded && !isBotGame && (hasLiveClocks || Boolean(document.querySelector('.round__app')));

    let modeKey = 'otherBoard';
    let gameMode = 'Board View';

    if (path.startsWith('/analysis')) {
      modeKey = 'analysisBoard';
      gameMode = 'Analysis Board';
    } else if (path.startsWith('/study')) {
      modeKey = 'study';
      gameMode = 'Lichess Study';
    } else if (path.startsWith('/editor')) {
      modeKey = 'boardEditor';
      gameMode = 'Board Editor';
    } else if (path.startsWith('/practice')) {
      modeKey = 'practice';
      gameMode = 'Practice';
    } else if (
      path.startsWith('/training') ||
      path.startsWith('/streak') ||
      path.startsWith('/storm') ||
      path.startsWith('/racer')
    ) {
      modeKey = 'puzzle';
      gameMode = 'Tactical Puzzle';
    } else if (path.startsWith('/tv')) {
      modeKey = 'tv';
      gameMode = 'Lichess TV';
    } else if (gameEnded) {
      modeKey = 'postGame';
      gameMode = 'Post-Game Review';
    } else if (isBotGame) {
      modeKey = 'bot';
      gameMode = 'Stockfish AI Training';
    } else if (isLiveCompetitive) {
      modeKey = isRated ? 'liveRated' : 'liveCasual';
      gameMode = isRated ? 'Live Rated Game' : 'Live Casual Game';
    }

    let gameStatus = 'Active Position';
    if (fenInfo?.invalidPosition) gameStatus = 'Invalid Position';
    else if (fenInfo?.isCheckmate) gameStatus = 'Checkmate';
    else if (fenInfo?.isStalemate) gameStatus = 'Stalemate';
    else if (fenInfo?.isDraw) gameStatus = 'Draw';
    else if (gameEnded) gameStatus = resultText || 'Game Over';
    else if (fenInfo?.inCheck) gameStatus = 'Check';

    const gameIdMatch = path.match(/^\/([a-zA-Z0-9]{8,12})/);
    const gameId = gameIdMatch ? gameIdMatch[1] : path;

    return {
      gameId,
      modeKey,
      gameMode,
      gameStatus,
      gameEnded,
      isRated,
      isLiveCompetitive,
    };
  }

  function captureAndPublish(force = false) {
    const cgBoard = document.querySelector('cg-board');
    if (!cgBoard) {
      if (lastSerializedKey !== 'NO_BOARD' || force) {
        lastSerializedKey = 'NO_BOARD';
        stateSeq += 1;
        const gate = computeEngineAllowed({
          boardDetected: false,
          enginePaused: currentEnginePaused,
          settings,
        });
        const payload = {
          seq: stateSeq,
          boardDetected: false,
          url: location.href,
          modeKey: gate.modeKey,
          modeBooleanKey: gate.modeBooleanKey,
          modeLabel: gate.modeLabel,
          modeEngineEnabled: gate.modeEngineEnabled,
          hasAnalyzableBoard: gate.hasAnalyzableBoard,
          enginePaused: gate.enginePaused,
          engineAllowed: gate.engineAllowed,
          engineLockReason: gate.blockReason,
          timestamp: Date.now(),
        };
        currentBoardState = payload;
        currentEngineSnapshot = null;
        renderPanelState();
        chrome.runtime.sendMessage({ type: 'LICHESS_STATE_UPDATE', payload }).catch(() => {});
        return payload;
      }
      return null;
    }

    const orientation = getBoardOrientation(cgBoard);
    const boardData = readBoardGrid(cgBoard, orientation);
    if (!boardData || boardData.pieces.length === 0) return null;

    const moves = extractMoveList();
    const fenInfo = buildValidatedFen(boardData, moves);
    const context = detectGameContext(fenInfo);
    const gate = computeEngineAllowed({
      boardDetected: true,
      fen: fenInfo.fen,
      invalidPosition: Boolean(fenInfo.invalidPosition),
      isCheckmate: Boolean(fenInfo.isCheckmate),
      isStalemate: Boolean(fenInfo.isStalemate),
      enginePaused: currentEnginePaused,
      modeKey: context.modeKey,
      settings,
    });

    const serializedKey = JSON.stringify([
      fenInfo.fen,
      orientation,
      gate.modeKey,
      context.gameStatus,
      gate.modeEngineEnabled,
      gate.engineAllowed,
      gate.enginePaused,
      boardData.lastMoveSquares,
      moves.length,
    ]);

    if (!force && serializedKey === lastSerializedKey) {
      return null;
    }

    lastSerializedKey = serializedKey;
    stateSeq += 1;

    if (gate.engineAllowed !== true) {
      currentEngineSnapshot = null;
    }

    const payload = {
      seq: stateSeq,
      boardDetected: true,
      url: location.href,
      gameId: context.gameId,
      fen: fenInfo.fen,
      turn: fenInfo.turn,
      orientation,
      lastMove: boardData.lastMoveSquares,
      moveCount: moves.length,
      recentMoves: moves.slice(-10),
      inCheck: fenInfo.inCheck,
      isCheckmate: fenInfo.isCheckmate,
      isStalemate: fenInfo.isStalemate,
      invalidPosition: Boolean(fenInfo.invalidPosition),
      modeKey: gate.modeKey,
      modeBooleanKey: gate.modeBooleanKey,
      modeLabel: gate.modeLabel,
      gameMode: context.gameMode || gate.modeLabel,
      gameStatus: context.gameStatus,
      gameEnded: context.gameEnded,
      isRated: context.isRated,
      modeEngineEnabled: gate.modeEngineEnabled,
      hasAnalyzableBoard: gate.hasAnalyzableBoard,
      enginePaused: gate.enginePaused,
      engineAllowed: gate.engineAllowed,
      engineLockReason: gate.blockReason,
      timestamp: Date.now(),
    };

    currentBoardState = payload;
    renderPanelState();
    chrome.runtime.sendMessage({ type: 'LICHESS_STATE_UPDATE', payload }).catch(() => {});
    return payload;
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Persistent Floating Sidebar
  // ---------------------------------------------------------------------------

  const SHADOW_HOST_ID = 'lpa-shadow-host';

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
    .lpa-panel {
      position: fixed;
      top: 64px;
      right: 16px;
      width: 348px;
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
    .lpa-panel.lpa-minimized {
      height: auto !important;
      min-height: 0 !important;
    }
    .lpa-header {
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
    .lpa-header:active {
      cursor: grabbing;
    }
    .lpa-panel.lpa-minimized .lpa-header {
      border-bottom: none;
    }
    .lpa-brand {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
      overflow: hidden;
    }
    .lpa-title {
      font-size: 12.5px;
      font-weight: 700;
      color: #f8fafc;
      white-space: nowrap;
    }
    .lpa-status {
      font-size: 11px;
      color: #94a3b8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lpa-mini-summary {
      display: none;
      align-items: center;
      gap: 6px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: #34d399;
      font-weight: 700;
      white-space: nowrap;
    }
    .lpa-panel.lpa-minimized .lpa-mini-summary {
      display: inline-flex;
    }
    .lpa-header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .lpa-hbtn {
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
    .lpa-hbtn:hover {
      background: #2b3a52;
      color: #f8fafc;
    }
    .lpa-body {
      padding: 10px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow-y: auto;
      flex: 1 1 auto;
      user-select: text;
    }
    .lpa-empty {
      padding: 20px 10px;
      text-align: center;
      color: #94a3b8;
      font-size: 12px;
    }
    .lpa-empty-title {
      color: #f8fafc;
      font-weight: 600;
      margin-bottom: 4px;
    }
    .lpa-lock-banner {
      background: rgba(217, 119, 6, 0.14);
      border: 1px solid rgba(217, 119, 6, 0.45);
      border-radius: 6px;
      padding: 7px 9px;
    }
    .lpa-lock-banner.lpa-lock-muted {
      background: rgba(51, 65, 85, 0.35);
      border-color: rgba(100, 116, 139, 0.5);
    }
    .lpa-lock-title {
      font-size: 11px;
      font-weight: 700;
      color: #fbbf24;
      margin-bottom: 2px;
    }
    .lpa-lock-banner.lpa-lock-muted .lpa-lock-title {
      color: #e2e8f0;
    }
    .lpa-lock-desc {
      font-size: 11px;
      color: #fde68a;
      margin: 0;
    }
    .lpa-lock-banner.lpa-lock-muted .lpa-lock-desc {
      color: #cbd5e1;
    }
    .lpa-board-row {
      display: grid;
      grid-template-columns: 20px 144px 1fr;
      gap: 8px;
      align-items: stretch;
    }
    .lpa-eval-bar {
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
    .lpa-eval-white {
      width: 100%;
      background: #f8fafc;
      transition: height 160ms ease;
    }
    .lpa-eval-bar-score {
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
    .lpa-mini-wrap {
      position: relative;
      width: 144px;
      height: 144px;
      border: 1px solid #334155;
      border-radius: 4px;
      overflow: hidden;
      flex-shrink: 0;
    }
    .lpa-mini-board {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      grid-template-rows: repeat(8, 1fr);
      width: 100%;
      height: 100%;
    }
    .lpa-sq {
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      line-height: 1;
      user-select: none;
    }
    .lpa-sq-light { background: #dee3e6; }
    .lpa-sq-dark { background: #8ca2ad; }
    .lpa-sq-last { box-shadow: inset 0 0 0 99px rgba(250, 204, 21, 0.34); }
    .lpa-sq-best { box-shadow: inset 0 0 0 99px rgba(16, 185, 129, 0.28); }
    .lpa-pw { color: #ffffff; text-shadow: 0 1px 2px rgba(15, 23, 42, 0.9); }
    .lpa-pb { color: #0f172a; }
    .lpa-arrow-layer {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .lpa-metrics {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      background: #162036;
      border: 1px solid #24324a;
      border-radius: 6px;
      padding: 6px 8px;
      min-width: 0;
    }
    .lpa-metric {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 4px;
    }
    .lpa-mlabel {
      font-size: 10.5px;
      color: #94a3b8;
    }
    .lpa-mval {
      font-size: 12px;
      font-weight: 700;
      color: #f8fafc;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lpa-mval-sm {
      font-size: 10.5px;
      font-weight: 600;
      color: #cbd5e1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lpa-section-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
      color: #94a3b8;
      margin-bottom: 4px;
    }
    .lpa-pv-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .lpa-pv-row {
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
    .lpa-pv-best {
      border-color: rgba(16, 185, 129, 0.5);
      background: rgba(16, 185, 129, 0.09);
    }
    .lpa-pv-rank { color: #64748b; font-size: 10.5px; }
    .lpa-pv-score { font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .lpa-spos { color: #34d399; }
    .lpa-sneg { color: #f87171; }
    .lpa-seven { color: #cbd5e1; }
    .lpa-pv-first { font-weight: 700; color: #f8fafc; }
    .lpa-pv-moves {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10.5px;
      color: #94a3b8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lpa-pv-empty {
      padding: 10px;
      text-align: center;
      font-size: 11px;
      color: #94a3b8;
      background: #162036;
      border: 1px solid #24324a;
      border-radius: 5px;
    }
    .lpa-fen-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10.5px;
      color: #94a3b8;
      margin-bottom: 3px;
    }
    .lpa-copy-btn {
      background: transparent;
      border: none;
      color: #34d399;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      padding: 0;
    }
    .lpa-copy-btn:hover { text-decoration: underline; }
    .lpa-fen-box {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      color: #cbd5e1;
      background: #0b1120;
      border: 1px solid #24324a;
      border-radius: 5px;
      padding: 5px 7px;
      word-break: break-all;
    }
    .lpa-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding-top: 8px;
      border-top: 1px solid #24324a;
      font-size: 11px;
    }
    .lpa-ctl-group {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .lpa-ctl-item {
      display: flex;
      align-items: center;
      gap: 4px;
      color: #94a3b8;
    }
    .lpa-ctl-item select {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #334155;
      border-radius: 4px;
      padding: 2px 5px;
      font-size: 11px;
    }
    .lpa-btn {
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #334155;
      border-radius: 4px;
      padding: 3px 7px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }
    .lpa-btn:hover { background: #2b3a52; }
    .lpa-policy-note {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      color: #94a3b8;
    }
    .lpa-resize-br {
      position: absolute;
      right: 2px;
      bottom: 2px;
      width: 12px;
      height: 12px;
      cursor: nwse-resize;
      opacity: 0.6;
      background: linear-gradient(135deg, transparent 50%, #64748b 50%, #64748b 62%, transparent 62%, transparent 78%, #64748b 78%);
    }
    .lpa-resize-bl {
      position: absolute;
      left: 2px;
      bottom: 2px;
      width: 12px;
      height: 12px;
      cursor: nesw-resize;
      opacity: 0.6;
      background: linear-gradient(225deg, transparent 50%, #64748b 50%, #64748b 62%, transparent 62%, transparent 78%, #64748b 78%);
    }
    .lpa-panel.lpa-minimized .lpa-resize-br,
    .lpa-panel.lpa-minimized .lpa-resize-bl {
      display: none;
    }
    .lpa-reopen-tab {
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
    .lpa-reopen-tab:hover {
      background: #1e293b;
      border-color: #10b981;
    }
    .lpa-reopen-score {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #34d399;
      font-weight: 700;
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
    panel.classList.toggle('lpa-minimized', isMin);
    shadowRefs.btnMin.textContent = isMin ? '+' : '−';
    shadowRefs.btnMin.title = isMin ? 'Maximize panel' : 'Minimize panel';
    shadowRefs.body.classList.toggle('hidden', isMin);

    if (settings.panelSize) {
      const w = Math.max(290, Math.min(560, settings.panelSize.width));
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
        rect.width || 348,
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
      <div class="lpa-panel" id="lpa-panel">
        <div class="lpa-header" id="lpa-header">
          <div class="lpa-brand">
            <span class="lpa-title">Lichess Analyzer</span>
            <span class="lpa-status" id="lpa-status">Ready</span>
          </div>
          <span class="lpa-mini-summary tabular" id="lpa-mini-summary">0.00</span>
          <div class="lpa-header-actions">
            <button type="button" class="lpa-hbtn" id="lpa-btn-flip" title="Flip mini-board">Flip</button>
            <button type="button" class="lpa-hbtn" id="lpa-btn-min" title="Minimize panel">−</button>
            <button type="button" class="lpa-hbtn" id="lpa-btn-close" title="Close sidebar">×</button>
          </div>
        </div>
        <div class="lpa-body" id="lpa-body">
          <div class="lpa-empty hidden" id="lpa-empty">
            <div class="lpa-empty-title">No active chessboard detected</div>
            <div>Open an Analysis Board, Study, Puzzle, or completed game on Lichess.</div>
          </div>
          <div id="lpa-content" style="display:flex;flex-direction:column;gap:9px;">
            <div class="lpa-lock-banner hidden" id="lpa-lock-banner">
              <div class="lpa-lock-title" id="lpa-lock-title">Engine Locked</div>
              <p class="lpa-lock-desc" id="lpa-lock-desc"></p>
            </div>
            <div class="lpa-board-row">
              <div class="lpa-eval-bar">
                <div class="lpa-eval-white" id="lpa-eval-white" style="height:50%"></div>
                <span class="lpa-eval-bar-score tabular" id="lpa-eval-bar-score">--</span>
              </div>
              <div class="lpa-mini-wrap">
                <div class="lpa-mini-board" id="lpa-mini-board"></div>
                <svg class="lpa-arrow-layer" id="lpa-arrow-layer" viewBox="0 0 800 800" preserveAspectRatio="none"></svg>
              </div>
              <div class="lpa-metrics">
                <div class="lpa-metric"><span class="lpa-mlabel">Eval</span><span class="lpa-mval tabular" id="lpa-eval-main">--</span></div>
                <div class="lpa-metric"><span class="lpa-mlabel">Turn</span><span class="lpa-mval" id="lpa-turn">White</span></div>
                <div class="lpa-metric"><span class="lpa-mlabel">Depth</span><span class="lpa-mval tabular" id="lpa-depth">0 / 16</span></div>
                <div class="lpa-metric"><span class="lpa-mlabel">Mode</span><span class="lpa-mval-sm" id="lpa-mode">Board</span></div>
                <div class="lpa-metric"><span class="lpa-mlabel">Speed</span><span class="lpa-mval-sm tabular" id="lpa-nps">0 nps</span></div>
              </div>
            </div>
            <div>
              <div class="lpa-section-hdr">
                <span>Top Candidate Moves</span>
                <span id="lpa-game-status">Active</span>
              </div>
              <div class="lpa-pv-list" id="lpa-pv-list">
                <div class="lpa-pv-empty">Waiting for engine gate...</div>
              </div>
            </div>
            <div>
              <div class="lpa-fen-hdr">
                <span>FEN</span>
                <button type="button" class="lpa-copy-btn" id="lpa-btn-copy">Copy FEN</button>
              </div>
              <div class="lpa-fen-box" id="lpa-fen">rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1</div>
            </div>
            <div class="lpa-controls">
              <div class="lpa-ctl-group">
                <label class="lpa-ctl-item">
                  <span>Depth</span>
                  <select id="lpa-sel-depth">
                    <option value="10">10</option>
                    <option value="12">12</option>
                    <option value="14">14</option>
                    <option value="16" selected>16</option>
                    <option value="18">18</option>
                    <option value="20">20</option>
                  </select>
                </label>
                <label class="lpa-ctl-item">
                  <span>Lines</span>
                  <select id="lpa-sel-pv">
                    <option value="1">1</option>
                    <option value="2">2</option>
                    <option value="3" selected>3</option>
                  </select>
                </label>
              </div>
              <div class="lpa-ctl-group">
                <button type="button" class="lpa-btn" id="lpa-btn-pause">Pause</button>
                <button type="button" class="lpa-btn" id="lpa-btn-restart">Restart</button>
              </div>
              <span class="lpa-policy-note" id="lpa-policy-note">Code policy: locked</span>
            </div>
          </div>
        </div>
        <div class="lpa-resize-bl" id="lpa-resize-bl" title="Resize panel"></div>
        <div class="lpa-resize-br" id="lpa-resize-br" title="Resize panel"></div>
      </div>
      <button type="button" class="lpa-reopen-tab hidden" id="lpa-reopen-tab" title="Reopen Lichess Analyzer">
        <span>Analyzer</span>
        <span class="lpa-reopen-score tabular" id="lpa-reopen-score"></span>
      </button>
    `;

    const q = (id) => shadow.getElementById(id);
    shadowRefs = {
      panel: q('lpa-panel'),
      header: q('lpa-header'),
      body: q('lpa-body'),
      status: q('lpa-status'),
      miniSummary: q('lpa-mini-summary'),
      empty: q('lpa-empty'),
      content: q('lpa-content'),
      lockBanner: q('lpa-lock-banner'),
      lockTitle: q('lpa-lock-title'),
      lockDesc: q('lpa-lock-desc'),
      evalWhite: q('lpa-eval-white'),
      evalBarScore: q('lpa-eval-bar-score'),
      miniBoard: q('lpa-mini-board'),
      arrowLayer: q('lpa-arrow-layer'),
      evalMain: q('lpa-eval-main'),
      turn: q('lpa-turn'),
      depth: q('lpa-depth'),
      mode: q('lpa-mode'),
      nps: q('lpa-nps'),
      gameStatus: q('lpa-game-status'),
      pvList: q('lpa-pv-list'),
      fen: q('lpa-fen'),
      btnCopy: q('lpa-btn-copy'),
      btnFlip: q('lpa-btn-flip'),
      btnMin: q('lpa-btn-min'),
      btnClose: q('lpa-btn-close'),
      btnPause: q('lpa-btn-pause'),
      btnRestart: q('lpa-btn-restart'),
      selDepth: q('lpa-sel-depth'),
      selPv: q('lpa-sel-pv'),
      policyNote: q('lpa-policy-note'),
      resizeBr: q('lpa-resize-br'),
      resizeBl: q('lpa-resize-bl'),
      reopenTab: q('lpa-reopen-tab'),
      reopenScore: q('lpa-reopen-score'),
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
      persistPanelSettings({ panelPosition: { left: Math.round(rect.left), top: Math.round(rect.top) } });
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
          const maxW = Math.max(290, window.innerWidth - resizeState.origLeft - 8);
          const nextW = Math.max(290, Math.min(Math.min(560, maxW), resizeState.origWidth + dx));
          shadowRefs.panel.style.width = `${Math.round(nextW)}px`;
          shadowRefs.panel.style.height = `${Math.round(nextH)}px`;
        } else {
          const nextW = Math.max(290, Math.min(560, resizeState.origWidth - dx));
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

    // Panel button handlers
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
      await navigator.clipboard.writeText(currentBoardState.fen);
      shadowRefs.btnCopy.textContent = 'Copied';
      setTimeout(() => {
        if (shadowRefs) shadowRefs.btnCopy.textContent = 'Copy FEN';
      }, 1400);
    });
    shadowRefs.btnPause.addEventListener('click', () => {
      currentEnginePaused = !currentEnginePaused;
      if (currentEnginePaused) {
        currentEngineSnapshot = null;
      }
      shadowRefs.btnPause.textContent = currentEnginePaused ? 'Resume' : 'Pause';
      chrome.runtime.sendMessage({ type: 'ENGINE_SET_PAUSED', paused: currentEnginePaused }).catch(() => {});
      captureAndPublish(true);
    });
    shadowRefs.btnRestart.addEventListener('click', () => {
      currentEngineSnapshot = null;
      shadowRefs.status.textContent = 'Restarting';
      chrome.runtime.sendMessage({ type: 'ENGINE_RESTART' }).catch(() => {});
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
        sq.className = `lpa-sq ${isDark ? 'lpa-sq-dark' : 'lpa-sq-light'}`;
        if (lastMove.includes(sqName)) sq.classList.add('lpa-sq-last');
        if (sqName === bestFrom || sqName === bestTo) sq.classList.add('lpa-sq-best');

        if (pieceChar) {
          const span = document.createElement('span');
          span.className = pieceChar === pieceChar.toUpperCase() ? 'lpa-pw' : 'lpa-pb';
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
    marker.setAttribute('id', 'lpa-arrow-head');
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
    line.setAttribute('marker-end', 'url(#lpa-arrow-head)');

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

    shadowRefs.btnPause.textContent = currentEnginePaused ? 'Resume' : 'Pause';

    if (!state || !state.boardDetected) {
      shadowRefs.empty.classList.remove('hidden');
      shadowRefs.content.classList.add('hidden');
      shadowRefs.status.textContent = 'No Board';
      shadowRefs.miniSummary.textContent = '--';
      shadowRefs.reopenScore.textContent = '';
      return;
    }

    shadowRefs.empty.classList.add('hidden');
    shadowRefs.content.classList.remove('hidden');
    shadowRefs.turn.textContent = state.turn === 'b' ? 'Black' : 'White';
    shadowRefs.mode.textContent = state.gameMode || state.modeLabel || 'Board';
    shadowRefs.gameStatus.textContent = state.gameStatus || 'Active';
    shadowRefs.fen.textContent = state.fen;

    const gate = computeEngineAllowed({
      boardDetected: true,
      fen: state.fen,
      invalidPosition: Boolean(state.invalidPosition),
      isCheckmate: Boolean(state.isCheckmate),
      isStalemate: Boolean(state.isStalemate),
      enginePaused: currentEnginePaused,
      modeKey: state.modeKey || 'otherBoard',
      settings,
    });

    if (shadowRefs.policyNote) {
      shadowRefs.policyNote.textContent = `${gate.modeBooleanKey}=${String(gate.modeEngineEnabled)}`;
    }

    if (gate.engineAllowed !== true) {
      shadowRefs.lockBanner.classList.remove('hidden');
      shadowRefs.lockBanner.classList.toggle('lpa-lock-muted', gate.modeEngineEnabled);

      if (!gate.modeEngineEnabled) {
        shadowRefs.lockTitle.textContent = `Engine Disabled (${gate.modeLabel})`;
        shadowRefs.lockDesc.textContent = `${gate.blockReason} Set ${gate.modeBooleanKey}: true in engine-policy.js to enable.`;
        shadowRefs.status.textContent = 'Mode Locked';
        shadowRefs.miniSummary.textContent = 'Mode Off';
        shadowRefs.reopenScore.textContent = 'OFF';
        shadowRefs.pvList.innerHTML = `<div class="lpa-pv-empty">Analysis disabled for ${gate.modeLabel}.</div>`;
      } else if (gate.enginePaused) {
        shadowRefs.lockTitle.textContent = 'Engine Paused';
        shadowRefs.lockDesc.textContent = 'Local Stockfish worker is paused. Click Resume to analyze.';
        shadowRefs.status.textContent = 'Paused';
        shadowRefs.miniSummary.textContent = 'Paused';
        shadowRefs.reopenScore.textContent = 'PAUSE';
        shadowRefs.pvList.innerHTML = '<div class="lpa-pv-empty">Analysis paused. Click Resume to continue.</div>';
      } else {
        shadowRefs.lockTitle.textContent = state.invalidPosition ? 'Invalid Position' : state.gameStatus || 'Game Ended';
        shadowRefs.lockDesc.textContent = gate.blockReason;
        shadowRefs.status.textContent = state.invalidPosition ? 'Invalid FEN' : state.gameStatus || 'Ended';
        shadowRefs.miniSummary.textContent = state.invalidPosition ? 'Invalid' : state.gameStatus || '--';
        shadowRefs.reopenScore.textContent = '--';
        shadowRefs.pvList.innerHTML = `<div class="lpa-pv-empty">${gate.blockReason}</div>`;
      }

      shadowRefs.evalMain.textContent = '--';
      shadowRefs.evalBarScore.textContent = '--';
      shadowRefs.evalWhite.style.height = '50%';
      shadowRefs.depth.textContent = '--';
      shadowRefs.nps.textContent = '0 nps';
      renderPanelMiniBoard(state.fen, null, state.lastMove || []);
      return;
    }

    shadowRefs.lockBanner.classList.add('hidden');
    const matchingSnap = snap && snap.fen === state.fen ? snap : null;
    const bestMoveUci = matchingSnap?.bestMove || matchingSnap?.lines?.[0]?.firstMoveUci || null;
    const bestSan = matchingSnap?.lines?.[0]?.firstMoveSan || '';
    const scoreText = matchingSnap?.evaluation?.scoreText || '0.00';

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
    shadowRefs.depth.textContent = `${matchingSnap?.depth || 0} / ${matchingSnap?.targetDepth || settings.depth}`;
    const nps = matchingSnap?.nps || 0;
    shadowRefs.nps.textContent = nps >= 1000 ? `${Math.round(nps / 1000)}k nps` : `${nps} nps`;

    renderPanelMiniBoard(state.fen, bestMoveUci, state.lastMove || []);

    shadowRefs.pvList.innerHTML = '';
    if (!matchingSnap || !matchingSnap.lines || matchingSnap.lines.length === 0) {
      shadowRefs.pvList.innerHTML = '<div class="lpa-pv-empty">Calculating Stockfish WASM lines...</div>';
      return;
    }

    matchingSnap.lines.forEach((line, idx) => {
      const row = document.createElement('div');
      row.className = `lpa-pv-row ${idx === 0 ? 'lpa-pv-best' : ''}`;

      const rank = document.createElement('span');
      rank.className = 'lpa-pv-rank tabular';
      rank.textContent = `#${line.multipv}`;

      const score = document.createElement('span');
      score.className = `lpa-pv-score tabular ${line.whiteScore > 25 ? 'lpa-spos' : line.whiteScore < -25 ? 'lpa-sneg' : 'lpa-seven'}`;
      score.textContent = line.scoreText;

      const first = document.createElement('span');
      first.className = 'lpa-pv-first';
      first.textContent = line.firstMoveSan;

      const pv = document.createElement('span');
      pv.className = 'lpa-pv-moves';
      pv.textContent = line.pvText;
      pv.title = line.pvText;

      row.append(rank, score, first, pv);
      shadowRefs.pvList.appendChild(row);
    });
  }

  function scheduleCapture() {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (rafId) cancelAnimationFrame(rafId);

    debounceTimer = setTimeout(() => {
      rafId = requestAnimationFrame(() => {
        captureAndPublish(false);
      });
    }, 45);
  }

  function attachBoardObservers() {
    ensureFloatingPanel();
    const cgBoard = document.querySelector('cg-board');
    if (cgBoard !== observedBoardEl) {
      if (boardObserver) boardObserver.disconnect();
      if (moveListObserver) moveListObserver.disconnect();
      observedBoardEl = cgBoard;

      if (cgBoard) {
        boardObserver = new MutationObserver(() => scheduleCapture());
        boardObserver.observe(cgBoard, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class'],
        });

        const wrap = cgBoard.closest('.cg-wrap');
        if (wrap) {
          boardObserver.observe(wrap, {
            attributes: true,
            attributeFilter: ['class'],
          });
        }

        const moveContainer = document.querySelector('l4x, .tview2, .rmoves, .round__app');
        if (moveContainer) {
          moveListObserver = new MutationObserver(() => scheduleCapture());
          moveListObserver.observe(moveContainer, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class'],
          });
        }

        captureAndPublish(true);
      } else {
        captureAndPublish(true);
      }
    }
  }

  // Watch DOM for Lichess SPA navigation and dynamic board mounting
  const rootObserver = new MutationObserver(() => {
    if (!document.getElementById(SHADOW_HOST_ID)) {
      shadowRefs = null;
      ensureFloatingPanel();
    }
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      lastSerializedKey = '';
      observedBoardEl = null;
    }
    attachBoardObservers();
  });

  rootObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  // Hook SPA history transitions
  const origPushState = history.pushState;
  history.pushState = function (...args) {
    origPushState.apply(this, args);
    lastSerializedKey = '';
    setTimeout(() => attachBoardObservers(), 60);
  };
  const origReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    origReplaceState.apply(this, args);
    lastSerializedKey = '';
    setTimeout(() => attachBoardObservers(), 60);
  };
  window.addEventListener('popstate', () => {
    lastSerializedKey = '';
    setTimeout(() => attachBoardObservers(), 60);
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;
    if (message.type === 'REQUEST_SNAPSHOT') {
      attachBoardObservers();
      const payload = captureAndPublish(true);
      sendResponse({ ok: true, payload });
      return false;
    }
    if (message.type === 'SETTINGS_UPDATED') {
      settings = { ...settings, ...(message.settings || {}), ...MODE_ENGINE_POLICY };
      syncSettingsControls();
      applyPanelGeometry();
      captureAndPublish(true);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'ENGINE_STATE_SYNC') {
      currentEngineSnapshot = message.engineAllowed === false ? null : message.snapshot || null;
      if (message.status) currentEngineStatus = message.status;
      if (typeof message.paused === 'boolean') currentEnginePaused = message.paused;
      renderPanelState();
      return false;
    }
    if (message.type === 'ENGINE_STATUS_SYNC') {
      if (message.status) currentEngineStatus = message.status;
      if (typeof message.paused === 'boolean') currentEnginePaused = message.paused;
      if (message.engineAllowed === false) {
        currentEngineSnapshot = null;
      }
      renderPanelState();
      return false;
    }
    return false;
  });

  chrome.runtime.sendMessage({ type: 'GET_PANEL_BOOTSTRAP' }, (res) => {
    if (res?.settings) {
      settings = { ...settings, ...res.settings, ...MODE_ENGINE_POLICY };
    }
    if (res?.engineSnapshot) currentEngineSnapshot = res.engineSnapshot;
    if (res?.engineStatus) currentEngineStatus = res.engineStatus;
    if (typeof res?.paused === 'boolean') currentEnginePaused = res.paused;
    ensureFloatingPanel();
    attachBoardObservers();
  });
})();
