/**
 * Lichess.org DOM Adapter (adapters/lichess.js)
 * Classic MV3 content-script adapter implementing the shared adapter contract.
 * Registers at `globalThis.ChessAnalyzerAdapters.lichess`.
 */

(() => {
  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const ROLE_MAP = {
    king: 'k',
    queen: 'q',
    rook: 'r',
    bishop: 'b',
    knight: 'n',
    pawn: 'p',
  };

  function parseTransformXY(el, boardRect) {
    const styleTransform = el.style?.transform || '';
    const inlineMatch = styleTransform.match(
      /translate(?:3d)?\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px/
    );
    if (inlineMatch) {
      return {
        x: parseFloat(inlineMatch[1]),
        y: parseFloat(inlineMatch[2]),
      };
    }

    if (typeof getComputedStyle === 'function') {
      const computed = getComputedStyle(el).transform;
      if (computed && computed !== 'none') {
        try {
          const matrix = new DOMMatrix(computed);
          return { x: matrix.m41, y: matrix.m42 };
        } catch {
          // Fallback to bounding rect below
        }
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

  function cleanSanToken(raw) {
    if (!raw) return '';
    return raw
      .replace(/^\d+\.{1,3}\s*/, '')
      .replace(/[!?+#]+$/g, (m) => (m.includes('#') ? '#' : m.includes('+') ? '+' : ''))
      .replace(/[!?]+/g, '')
      .trim();
  }

  function matchesUrl(urlString) {
    const policy = globalThis.ChessAnalyzerPolicy;
    return policy ? policy.resolveSiteFromUrl(urlString) === 'lichess' : false;
  }

  function findBoardElement(doc) {
    return doc?.querySelector('cg-board') || null;
  }

  function getObserveTargets(doc, boardEl) {
    const targets = [];
    if (!doc) return targets;
    if (boardEl) {
      const wrap = boardEl.closest('.cg-wrap');
      if (wrap) targets.push({ el: wrap, options: { attributes: true, attributeFilter: ['class'] } });
    }
    const moveContainer = doc.querySelector('l4x, .tview2, .rmoves, .round__app');
    if (moveContainer) {
      targets.push({
        el: moveContainer,
        options: { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] },
      });
    }
    const statusContainer = doc.querySelector('.result-wrap, .round__app .result, .status');
    if (statusContainer && statusContainer !== moveContainer) {
      targets.push({
        el: statusContainer,
        options: { childList: true, subtree: true, characterData: true },
      });
    }
    return targets;
  }

  function getBoardOrientation(cgBoard, doc) {
    const wrap = cgBoard?.closest('.cg-wrap') || doc?.querySelector('.cg-wrap');
    return wrap?.classList.contains('orientation-black') ? 'black' : 'white';
  }

  function extractMoveList(doc) {
    // 1. Live / post-game move list (<l4x><kwdb>...)
    const l4x = doc.querySelector('l4x');
    if (l4x) {
      const moves = [];
      for (const node of l4x.querySelectorAll('kwdb')) {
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
    const tview = doc.querySelector('.tview2');
    if (tview) {
      const moves = [];
      const activeMove = tview.querySelector('move.active');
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
    const rmoves = doc.querySelector('.rmoves');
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

  function inferExplicitTurn(doc, orientation) {
    const bottomClock = doc.querySelector('.rclock-bottom');
    const topClock = doc.querySelector('.rclock-top');
    if (
      bottomClock?.classList.contains('running') ||
      bottomClock?.classList.contains('rclock-turn')
    ) {
      return orientation === 'white' ? 'w' : 'b';
    }
    if (topClock?.classList.contains('running') || topClock?.classList.contains('rclock-turn')) {
      return orientation === 'white' ? 'b' : 'w';
    }

    const turnInput = doc.querySelector('select.color, .turn .active');
    if (turnInput) {
      const txt = (turnInput.value || turnInput.textContent || '').toLowerCase();
      if (txt.includes('black')) return 'b';
      if (txt.includes('white')) return 'w';
    }

    return null;
  }

  function extractBoard(cgBoard, doc) {
    if (!cgBoard || !doc) return null;
    const boardRect = cgBoard.getBoundingClientRect();
    if (!boardRect.width || !boardRect.height) return null;

    const orientation = getBoardOrientation(cgBoard, doc);
    const sqW = boardRect.width / 8;
    const sqH = boardRect.height / 8;
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const pieces = [];

    for (const el of cgBoard.querySelectorAll('piece')) {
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
      const square = coordsToSquare(col, row, orientation);
      if (!square) continue;

      const fileIdx = FILES.indexOf(square[0]);
      const rankIdx = 8 - parseInt(square[1], 10);
      const fenChar = color === 'w' ? roleChar.toUpperCase() : roleChar;

      grid[rankIdx][fileIdx] = fenChar;
      pieces.push({ square, piece: fenChar, color, role: roleChar });
    }

    if (pieces.length === 0) return null;

    const lastMoveSquares = [];
    for (const sqEl of cgBoard.querySelectorAll('square.last-move')) {
      const { x, y } = parseTransformXY(sqEl, boardRect);
      const col = Math.round(x / sqW);
      const row = Math.round(y / sqH);
      const square = coordsToSquare(col, row, orientation);
      if (square && !lastMoveSquares.includes(square)) {
        lastMoveSquares.push(square);
      }
    }

    return {
      orientation,
      grid,
      pieces,
      lastMoveSquares,
      moves: extractMoveList(doc),
      explicitTurn: inferExplicitTurn(doc, orientation),
    };
  }

  function extractResultStatus(doc) {
    const resultEl = doc?.querySelector('.result-wrap, .round__app .result, .status');
    const resultText = (resultEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const isAborted = /\baborted\b/i.test(resultText);
    const isDraw =
      /\b(draw|stalemate|½-½|1\/2-1\/2|threefold|fifty[- ]move|insufficient material)\b/i.test(
        resultText
      );
    const isStalemateText = /\bstalemate\b/i.test(resultText);
    const isCheckmateText = /\bcheckmate\b/i.test(resultText);
    const hasPostGameResult = Boolean(doc?.querySelector('.result-wrap .result, .result-wrap'));
    const gameEnded =
      hasPostGameResult ||
      isAborted ||
      isDraw ||
      isStalemateText ||
      isCheckmateText ||
      /\b(game over|resigned|time out|victory|white wins|black wins|1-0|0-1)\b/i.test(resultText);

    return {
      gameEnded,
      isAborted,
      isDraw,
      resultText,
    };
  }

  function classifyRoute(urlString, doc) {
    let rawPath = '/';
    let path = '/';
    try {
      const parsed = new URL(urlString);
      rawPath = parsed.pathname || '/';
      path = rawPath.replace(/\/+$/, '') || '/';
      path = path.toLowerCase();
    } catch {
      return {
        modeKey: 'unknown',
        matchRule: 'error:invalid-url',
        diagnosticReason: 'Could not parse URL string.',
        pathname: rawPath,
      };
    }

    if (
      path === '/' ||
      path === '/lobby' ||
      /^\/(inbox|account|player|team|forum|blog|swiss|tournament|faq|contact|features)(\/|$)/.test(
        path
      )
    ) {
      return {
        modeKey: 'home',
        matchRule: path === '/' ? 'path:/' : 'path:home-section',
        diagnosticReason: 'Lichess homepage, lobby, or non-game route.',
        pathname: rawPath,
      };
    }
    if (path.startsWith('/analysis')) {
      return { modeKey: 'analysis', matchRule: 'path:/analysis', diagnosticReason: 'Lichess analysis board.', pathname: rawPath };
    }
    if (path.startsWith('/study')) {
      return { modeKey: 'study', matchRule: 'path:/study', diagnosticReason: 'Lichess study.', pathname: rawPath };
    }
    if (path.startsWith('/broadcast') || path.startsWith('/tv')) {
      return { modeKey: 'broadcast', matchRule: 'path:/broadcast-or-tv', diagnosticReason: 'Lichess broadcast or TV.', pathname: rawPath };
    }
    if (
      path.startsWith('/training') ||
      path.startsWith('/streak') ||
      path.startsWith('/storm') ||
      path.startsWith('/racer')
    ) {
      return { modeKey: 'puzzle', matchRule: 'path:/training-section', diagnosticReason: 'Lichess puzzle mode.', pathname: rawPath };
    }
    if (path.startsWith('/practice') || path.startsWith('/endgame')) {
      return { modeKey: 'endgame', matchRule: 'path:/practice-or-endgame', diagnosticReason: 'Lichess practice/endgame.', pathname: rawPath };
    }
    if (/^\/[a-z0-9]{8,12}(\/|$)/.test(path)) {
      return { modeKey: 'live', matchRule: 'path:/<gameId>', diagnosticReason: 'Matched Lichess game ID path.', pathname: rawPath };
    }
    if (Boolean(doc?.querySelector('.round__app .rclock, .round__app'))) {
      return { modeKey: 'live', matchRule: 'dom:.round__app', diagnosticReason: 'Active Lichess round DOM detected.', pathname: rawPath };
    }
    return {
      modeKey: 'unknown',
      matchRule: 'fallback:unrecognized-route',
      diagnosticReason: `Unrecognized Lichess pathname: ${rawPath}`,
      pathname: rawPath,
    };
  }

  function classifyUrl(urlString, doc) {
    return classifyRoute(urlString, doc).modeKey;
  }

  function detectMode(urlString, doc, fenInfo) {
    const route = classifyRoute(urlString, doc);
    const path = (route.pathname || '/').toLowerCase();

    const result = extractResultStatus(doc);
    const isCheckmate = Boolean(fenInfo?.isCheckmate);
    const isStalemate = Boolean(fenInfo?.isStalemate);
    const isDraw = Boolean(fenInfo?.isDraw || result.isDraw);
    const isAborted = Boolean(result.isAborted);

    // Canonical Lichess mode keys:
    // home | live | puzzle | study | broadcast | analysis | endgame | unknown
    const modeKey = route.modeKey;

    // In dedicated analysis/study/broadcast boards, a past game's result banner should not
    // mark the whole board ended unless the current FEN itself is terminal.
    const isReviewableMode =
      modeKey === 'analysis' || modeKey === 'study' || modeKey === 'broadcast';
    const gameEnded = isReviewableMode
      ? isCheckmate || isStalemate || Boolean(fenInfo?.isDraw)
      : result.gameEnded || isCheckmate || isStalemate || isDraw || isAborted;

    const metaText = (
      doc?.querySelector('.game__meta, .game__meta__infos')?.textContent || ''
    ).toLowerCase();
    const isRated = /\brated\b/.test(metaText);

    let gameStatus = 'Active Position';
    if (fenInfo?.invalidPosition) gameStatus = 'Invalid Position';
    else if (isCheckmate) gameStatus = 'Checkmate';
    else if (isStalemate) gameStatus = 'Stalemate';
    else if (isAborted) gameStatus = 'Aborted';
    else if (isDraw) gameStatus = 'Draw';
    else if (gameEnded) gameStatus = result.resultText || 'Game Over';
    else if (fenInfo?.inCheck) gameStatus = 'Check';

    const gameIdMatch = path.match(/^\/([a-z0-9]{8,12})/);
    return {
      modeKey,
      matchRule: route.matchRule,
      diagnosticReason: route.diagnosticReason,
      pathname: route.pathname,
      gameId: gameIdMatch ? gameIdMatch[1] : path,
      gameEnded,
      isAborted,
      isDraw,
      isRated,
      gameStatus,
    };
  }

  const adapter = Object.freeze({
    site: 'lichess',
    matchesUrl,
    findBoardElement,
    getObserveTargets,
    extractBoard,
    extractResultStatus,
    classifyRoute,
    classifyUrl,
    detectMode,
  });

  globalThis.ChessAnalyzerAdapters = globalThis.ChessAnalyzerAdapters || {};
  globalThis.ChessAnalyzerAdapters.lichess = adapter;
})();
