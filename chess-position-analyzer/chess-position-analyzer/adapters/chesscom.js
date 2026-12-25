/**
 * Chess.com DOM Adapter (adapters/chesscom.js)
 *
 * Explicitly classifies homepage/lobby/unverified embeds (`home`), live games
 * (`/game/live/<id>`, `/game/<id>`, `/play/online`, `/play/computer`, `/live`),
 * daily games, puzzles, analysis, lessons, broadcasts, and unknown routes.
 * Registers at `globalThis.ChessAnalyzerAdapters.chesscom`.
 */

(() => {
  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const VALID_ROLES = new Set(['k', 'q', 'r', 'b', 'n', 'p']);

  function matchesUrl(urlString) {
    const policy = globalThis.ChessAnalyzerPolicy;
    return policy ? policy.resolveSiteFromUrl(urlString) === 'chesscom' : false;
  }

  function findBoardElement(doc) {
    if (!doc) return null;
    return (
      doc.querySelector('wc-chess-board') ||
      doc.querySelector('chess-board') ||
      doc.querySelector('.board[id*="board"]') ||
      doc.querySelector('[data-board-id]') ||
      null
    );
  }

  function isEmbeddedHomepageBoard(boardEl) {
    if (!boardEl || typeof boardEl.closest !== 'function') return false;
    return Boolean(
      boardEl.closest(
        '.home-hero, .index-intro, .promo-board, .daily-puzzle-widget, .sidebar-mini-board, .mini-board-container'
      )
    );
  }

  function getObserveTargets(doc, boardEl) {
    const targets = [];
    if (!doc) return targets;
    if (boardEl && typeof boardEl.closest === 'function') {
      const wrap = boardEl.closest(
        '.board-layout-chessboard, .board-layout-main, [data-cy="board-layout"]'
      );
      if (wrap && wrap !== boardEl) {
        targets.push({
          el: wrap,
          options: { childList: true, subtree: false, attributes: true, attributeFilter: ['class'] },
        });
      }
    }
    const moveContainer = doc.querySelector(
      'wc-simple-move-list, vertical-move-list, .move-list, [data-cy="move-list"]'
    );
    if (moveContainer) {
      targets.push({
        el: moveContainer,
        options: { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] },
      });
    }
    const gameOverContainer = doc.querySelector(
      '.board-layout-sidebar, .game-over-modal, [data-cy="game-over-modal"]'
    );
    if (gameOverContainer && gameOverContainer !== moveContainer) {
      targets.push({
        el: gameOverContainer,
        options: { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] },
      });
    }
    return targets;
  }

  function getBoardOrientation(boardEl) {
    if (!boardEl) return 'white';
    if (boardEl.classList?.contains('flipped')) return 'black';
    const wrap = boardEl.closest?.('.board-layout-chessboard, [data-cy="board-layout"]');
    if (wrap?.classList?.contains('flipped')) return 'black';
    return 'white';
  }

  function parseSquareClass(el) {
    for (const cls of el.classList) {
      const m = cls.match(/^square-(\d)(\d)$/);
      if (m) {
        const f = parseInt(m[1], 10);
        const r = parseInt(m[2], 10);
        if (f >= 1 && f <= 8 && r >= 1 && r <= 8) {
          return `${FILES[f - 1]}${r}`;
        }
      }
    }
    return null;
  }

  function parseTransformSquare(el, boardRect, orientation) {
    const styleTransform = el.style?.transform || '';
    const m = styleTransform.match(/translate(?:3d)?\(\s*([-\d.]+)(px|%)\s*,\s*([-\d.]+)(px|%)/);
    let col = -1;
    let row = -1;

    if (m) {
      const vx = parseFloat(m[1]);
      const vy = parseFloat(m[3]);
      if (m[2] === '%') {
        col = Math.round(vx / 100);
        row = Math.round(vy / 100);
      } else if (boardRect.width > 0 && boardRect.height > 0) {
        col = Math.round(vx / (boardRect.width / 8));
        row = Math.round(vy / (boardRect.height / 8));
      }
    } else if (boardRect.width > 0 && boardRect.height > 0) {
      const rect = el.getBoundingClientRect();
      col = Math.round((rect.left - boardRect.left) / (boardRect.width / 8));
      row = Math.round((rect.top - boardRect.top) / (boardRect.height / 8));
    }

    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const fileIdx = orientation === 'black' ? 7 - col : col;
    const rankNum = orientation === 'black' ? row + 1 : 8 - row;
    return `${FILES[fileIdx]}${rankNum}`;
  }

  function parsePieceToken(el) {
    for (const cls of el.classList) {
      if (cls.length === 2 && (cls[0] === 'w' || cls[0] === 'b') && VALID_ROLES.has(cls[1])) {
        return { color: cls[0], role: cls[1] };
      }
    }
    const dataPiece = (el.getAttribute?.('data-piece') || '').toLowerCase();
    if (
      dataPiece.length === 2 &&
      (dataPiece[0] === 'w' || dataPiece[0] === 'b') &&
      VALID_ROLES.has(dataPiece[1])
    ) {
      return { color: dataPiece[0], role: dataPiece[1] };
    }
    return null;
  }

  function cleanSanToken(raw) {
    if (!raw) return '';
    return raw
      .replace(/^\d+\.{1,3}\s*/, '')
      .replace(/[!?+#]+$/g, (m) => (m.includes('#') ? '#' : m.includes('+') ? '+' : ''))
      .replace(/[!?]+/g, '')
      .trim();
  }

  function extractMoveList(doc) {
    const container = doc.querySelector(
      'wc-simple-move-list, vertical-move-list, .move-list, [data-cy="move-list"]'
    );
    if (!container) return [];

    const nodes = container.querySelectorAll('[data-ply], .node');
    const moves = [];
    for (const node of nodes) {
      if (
        node.classList.contains('white-move') ||
        node.classList.contains('black-move') ||
        node.classList.contains('node') ||
        node.hasAttribute('data-ply')
      ) {
        const textSource = node.querySelector('.node-highlight-content') || node;
        const text = cleanSanToken(textSource.textContent);
        if (
          text &&
          !/^(1-0|0-1|1\/2-1\/2|½-½|\*)$/.test(text) &&
          /^[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?[+#]?$|^O-O(-O)?[+#]?$/.test(text)
        ) {
          moves.push(text);
        }
        if (node.classList.contains('selected') || Boolean(node.querySelector('.selected'))) {
          break;
        }
      }
    }
    return moves;
  }

  function inferExplicitTurn(doc, orientation) {
    const bottomClock = doc.querySelector('.clock-bottom');
    const topClock = doc.querySelector('.clock-top');
    if (
      bottomClock?.classList.contains('clock-player-turn') ||
      bottomClock?.classList.contains('clock-running')
    ) {
      return orientation === 'white' ? 'w' : 'b';
    }
    if (
      topClock?.classList.contains('clock-player-turn') ||
      topClock?.classList.contains('clock-running')
    ) {
      return orientation === 'white' ? 'b' : 'w';
    }
    return null;
  }

  function extractBoard(boardEl, doc) {
    if (!boardEl || !doc) return null;
    const boardRect = boardEl.getBoundingClientRect();
    const orientation = getBoardOrientation(boardEl);
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const pieces = [];

    for (const el of boardEl.querySelectorAll('.piece')) {
      if (
        el.classList.contains('dragging') ||
        el.classList.contains('ghost') ||
        el.classList.contains('capture-hint')
      ) {
        continue;
      }

      const token = parsePieceToken(el);
      if (!token) continue;

      const square = parseSquareClass(el) || parseTransformSquare(el, boardRect, orientation);
      if (!square) continue;

      const fileIdx = FILES.indexOf(square[0]);
      const rankIdx = 8 - parseInt(square[1], 10);
      const fenChar = token.color === 'w' ? token.role.toUpperCase() : token.role;

      grid[rankIdx][fileIdx] = fenChar;
      pieces.push({ square, piece: fenChar, color: token.color, role: token.role });
    }

    if (pieces.length === 0) return null;

    const lastMoveSquares = [];
    for (const hl of boardEl.querySelectorAll('.highlight')) {
      const square = parseSquareClass(hl) || parseTransformSquare(hl, boardRect, orientation);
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
    const statusEl = doc?.querySelector(
      '[data-cy="game-over-modal"], .game-over-modal, .game-over-header-component, .game-over-modal-content, .header-title-component'
    );
    const resultText = (statusEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const hasGameOverModal = Boolean(
      doc?.querySelector('[data-cy="game-over-modal"], .game-over-modal, .game-over-header-component')
    );

    const isAborted = /\b(aborted|game aborted)\b/i.test(resultText);
    const isDraw =
      /\b(draw|drawn|stalemate|repetition|insufficient material|50-move|½-½|1\/2-1\/2)\b/i.test(
        resultText
      );
    const gameEnded =
      hasGameOverModal ||
      isAborted ||
      isDraw ||
      /\b(checkmate|won|lost|resigned|on time|game over|1-0|0-1)\b/i.test(resultText);

    return {
      gameEnded,
      isAborted,
      isDraw,
      resultText,
    };
  }

  const LOCALE_PREFIX_RE = /^\/[a-z]{2}(?:-[a-z]{2})?(?=\/(game|play|analysis|explorer|opening|openings|review|puzzles?|daily-chess-puzzle|puzzle-rush|puzzle-battle|lessons?|learn|practice|drills|courses|endgames|vision|events|watch|tv|tournaments?|live-broadcast|daily|live|home|lobby|dashboard)(?:\/|$))/i;
  const LIVE_GAME_ID_RE = /^\/game\/live\/\d+(?:\/(analysis|review))?(?:\/|$)/i;
  const LIVE_GAME_BASE_RE = /^\/game\/live(?:\/|$)/i;
  const NUMERIC_GAME_RE = /^\/game\/\d+(?:\/(analysis|review))?(?:\/|$)/i;
  const GENERIC_GAME_RE = /^\/game\/[a-z0-9-]+(?:\/(analysis|review))?(?:\/|$)/i;

  function hasDailyDomIndicator(doc, search) {
    return Boolean(
      doc?.querySelector('[data-game-type="daily"], .daily-game-badge, .game-type-daily') ||
        /[?&]type=daily(?:&|$)/i.test(search || '')
    );
  }

  function hasActiveLiveClockDom(doc) {
    return Boolean(
      doc?.querySelector(
        '.clock-running, .clock-player-turn, .clock-bottom, .clock-top, .clock-component, [data-cy="clock"]'
      )
    );
  }

  function hasReviewOrAnalysisDom(doc, search, pathSuffix) {
    if (pathSuffix === 'analysis' || pathSuffix === 'review') return true;
    if (/[?&]tab=(review|analysis)(?:&|$)/i.test(search || '')) return true;
    const hasRunningClock = Boolean(doc?.querySelector('.clock-running, .clock-player-turn'));
    if (hasRunningClock) return false;
    return Boolean(
      doc?.querySelector(
        '[data-cy="game-review-board"], .game-review-buttons-component, .analysis-view-component, .review-view-component, .analysis-board-component'
      )
    );
  }

  /**
   * Explicit URL + DOM route classifier returning `{ modeKey, matchRule, diagnosticReason, pathname }`.
   * Canonical Chess.com mode keys:
   *   'home' | 'live' | 'daily' | 'puzzle' | 'analysis' | 'lesson' | 'broadcast' | 'unknown'
   */
  function classifyRoute(urlString, doc) {
    let rawPath = '/';
    let path = '/';
    let hash = '';
    let search = '';
    try {
      const parsed = new URL(urlString);
      rawPath = parsed.pathname || '/';
      path = rawPath.replace(/\/+$/, '') || '/';
      path = path.toLowerCase();
      path = path.replace(LOCALE_PREFIX_RE, '') || '/';
      hash = (parsed.hash || '').toLowerCase();
      search = (parsed.search || '').toLowerCase();
    } catch {
      return {
        modeKey: 'unknown',
        matchRule: 'error:invalid-url',
        diagnosticReason: 'Could not parse URL string.',
        pathname: rawPath,
      };
    }

    // 1. Homepage, lobby, news, social, and unverified mini-board pages -> strictly 'home' (always false)
    if (
      path === '/' ||
      path === '/home' ||
      path === '/lobby' ||
      path === '/dashboard' ||
      /^\/(home|lobby|news|articles|blogs?|clubs?|forums?|members|settings|membership|shop|terms|about|coaches|leaderboard|stats)(\/|$)/i.test(
        path
      )
    ) {
      return {
        modeKey: 'home',
        matchRule: path === '/' ? 'path:/' : 'path:home-section',
        diagnosticReason: 'Homepage, lobby, or non-game Chess.com route.',
        pathname: rawPath,
      };
    }

    // 2. Analysis & explorer routes (also support /analysis/game/live/<id>)
    if (/^\/(analysis|explorer|opening|openings|review)(\/|$)/i.test(path)) {
      return {
        modeKey: 'analysis',
        matchRule: 'path:/analysis-section',
        diagnosticReason: 'Dedicated analysis/explorer/review route.',
        pathname: rawPath,
      };
    }

    // 3. Puzzle routes
    if (/^\/(puzzles?|daily-chess-puzzle|puzzle-rush|puzzle-battle)(\/|$)/i.test(path)) {
      return {
        modeKey: 'puzzle',
        matchRule: 'path:/puzzle-section',
        diagnosticReason: 'Chess.com puzzle route.',
        pathname: rawPath,
      };
    }

    // 4. Lessons / practice / drills
    if (/^\/(lessons?|learn|practice|drills|courses|endgames|vision)(\/|$)/i.test(path)) {
      return {
        modeKey: 'lesson',
        matchRule: 'path:/lesson-section',
        diagnosticReason: 'Chess.com lesson/practice route.',
        pathname: rawPath,
      };
    }

    // 5. Broadcast / events / spectating
    if (/^\/(events|watch|tv|tournaments?|live-broadcast)(\/|$)/i.test(path)) {
      return {
        modeKey: 'broadcast',
        matchRule: 'path:/broadcast-section',
        diagnosticReason: 'Chess.com broadcast/events route.',
        pathname: rawPath,
      };
    }

    // 6. Daily games
    if (/^\/(game\/daily|daily)(\/|$)/i.test(path)) {
      return {
        modeKey: 'daily',
        matchRule: 'path:/game/daily',
        diagnosticReason: 'Explicit daily game route.',
        pathname: rawPath,
      };
    }

    // 7. Explicit live game with numeric ID: /^\/game\/live\/\d+/i
    const liveIdMatch = path.match(LIVE_GAME_ID_RE);
    if (liveIdMatch) {
      const suffix = (liveIdMatch[1] || '').toLowerCase();
      if (hasReviewOrAnalysisDom(doc, search, suffix)) {
        return {
          modeKey: 'analysis',
          matchRule: 'path:/game/live/<id>+review-state',
          diagnosticReason: 'Explicit review/analysis state detected on /game/live/<id>.',
          pathname: rawPath,
        };
      }
      const status = extractResultStatus(doc);
      if (status.gameEnded) {
        return {
          modeKey: 'live',
          matchRule: 'path:/game/live/<id>+finished-dom',
          diagnosticReason: 'Finished game detected on /game/live/<id>; terminal lock also applies.',
          pathname: rawPath,
        };
      }
      return {
        modeKey: 'live',
        matchRule: 'path:/game/live/<id>',
        diagnosticReason: 'Matched /^\\/game\\/live\\/\\d+/i live game route.',
        pathname: rawPath,
      };
    }

    // 8. Explicit live game base route: /game/live
    if (LIVE_GAME_BASE_RE.test(path)) {
      return {
        modeKey: 'live',
        matchRule: 'path:/game/live',
        diagnosticReason: 'Matched /game/live route.',
        pathname: rawPath,
      };
    }

    // 9. Numeric game route without /live/: /^\/game\/\d+/i (e.g. /game/190720921268)
    const numericGameMatch = path.match(NUMERIC_GAME_RE);
    if (numericGameMatch) {
      const suffix = (numericGameMatch[1] || '').toLowerCase();
      if (hasDailyDomIndicator(doc, search)) {
        return {
          modeKey: 'daily',
          matchRule: 'path:/game/<id>+daily-dom',
          diagnosticReason: 'Daily game indicator detected on /game/<id>.',
          pathname: rawPath,
        };
      }
      if (hasReviewOrAnalysisDom(doc, search, suffix)) {
        return {
          modeKey: 'analysis',
          matchRule: 'path:/game/<id>+review-state',
          diagnosticReason: 'Explicit review/analysis state detected on /game/<id>.',
          pathname: rawPath,
        };
      }
      const status = extractResultStatus(doc);
      if (status.gameEnded) {
        return {
          modeKey: 'live',
          matchRule: 'path:/game/<id>+finished-dom',
          diagnosticReason: 'Finished game detected on /game/<id>; keeping live classification with terminal lock.',
          pathname: rawPath,
        };
      }
      if (hasActiveLiveClockDom(doc)) {
        return {
          modeKey: 'live',
          matchRule: 'path:/game/<id>+active-live-dom',
          diagnosticReason: 'Active live game clock/turn DOM detected on /game/<id>.',
          pathname: rawPath,
        };
      }
      return {
        modeKey: 'live',
        matchRule: 'path:/game/<id>+deterministic-live',
        diagnosticReason: 'Ambiguous /game/<id> DOM state; deterministically classified as live (never unknown).',
        pathname: rawPath,
      };
    }

    // 10. Non-numeric /game/<slug> fallback (e.g. legacy slugs)
    const genericGameMatch = path.match(GENERIC_GAME_RE);
    if (genericGameMatch) {
      const suffix = (genericGameMatch[1] || '').toLowerCase();
      if (hasDailyDomIndicator(doc, search)) {
        return {
          modeKey: 'daily',
          matchRule: 'path:/game/<slug>+daily-dom',
          diagnosticReason: 'Daily game indicator detected on /game/<slug>.',
          pathname: rawPath,
        };
      }
      if (hasReviewOrAnalysisDom(doc, search, suffix)) {
        return {
          modeKey: 'analysis',
          matchRule: 'path:/game/<slug>+review-state',
          diagnosticReason: 'Review/analysis state detected on /game/<slug>.',
          pathname: rawPath,
        };
      }
      return {
        modeKey: 'live',
        matchRule: 'path:/game/<slug>+deterministic-live',
        diagnosticReason: 'Matched /game/<slug> route; deterministically classified as live.',
        pathname: rawPath,
      };
    }

    // 11. /play, /play/online, /play/computer, /live, and legacy hash game routes
    if (/^\/play(\/(online|computer|coach|arena))?(\/|$)/i.test(path) || path === '/live' || /^\/live\//i.test(path)) {
      return {
        modeKey: 'live',
        matchRule: 'path:/play-or-live',
        diagnosticReason: 'Matched /play or /live route.',
        pathname: rawPath,
      };
    }
    if (hash.startsWith('#g=') || /^#\/\d+/.test(hash)) {
      return {
        modeKey: 'live',
        matchRule: 'hash:game-id',
        diagnosticReason: 'Matched legacy hash game route.',
        pathname: rawPath,
      };
    }

    // 12. Unrecognized route -> strictly 'unknown' (always false) with explicit diagnostic reason
    return {
      modeKey: 'unknown',
      matchRule: 'fallback:unrecognized-route',
      diagnosticReason: `Unrecognized Chess.com pathname: ${rawPath}`,
      pathname: rawPath,
    };
  }

  function classifyUrl(urlString, doc) {
    return classifyRoute(urlString, doc).modeKey;
  }

  function detectMode(urlString, doc, fenInfo) {
    const boardEl = findBoardElement(doc);
    const route = classifyRoute(urlString, doc);
    let modeKey = route.modeKey;
    let matchRule = route.matchRule;
    let diagnosticReason = route.diagnosticReason;

    // Defensive check: an embedded mini-board inside a homepage/promo widget can never be 'live'
    if (modeKey === 'live' && isEmbeddedHomepageBoard(boardEl)) {
      modeKey = 'home';
      matchRule = 'dom:embedded-homepage-board';
      diagnosticReason = 'Board element is nested inside a homepage/promo container.';
    }

    const result = extractResultStatus(doc);
    const isCheckmate = Boolean(fenInfo?.isCheckmate);
    const isStalemate = Boolean(fenInfo?.isStalemate);
    const isDraw = Boolean(fenInfo?.isDraw || result.isDraw);
    const isAborted = Boolean(result.isAborted);

    const isReviewableMode = modeKey === 'analysis' || modeKey === 'broadcast';
    const gameEnded = isReviewableMode
      ? isCheckmate || isStalemate || Boolean(fenInfo?.isDraw)
      : result.gameEnded || isCheckmate || isStalemate || isDraw || isAborted;

    const isRated = Boolean(
      doc?.querySelector('[data-cy="rated-icon"], .rated-icon') ||
        /\brated\b/i.test(
          doc?.querySelector('.game-over-header-component, .player-component')?.textContent || ''
        )
    );

    let gameStatus = 'Active Position';
    if (fenInfo?.invalidPosition) gameStatus = 'Invalid Position';
    else if (isCheckmate) gameStatus = 'Checkmate';
    else if (isStalemate) gameStatus = 'Stalemate';
    else if (isAborted) gameStatus = 'Aborted';
    else if (isDraw) gameStatus = 'Draw';
    else if (gameEnded) gameStatus = result.resultText || 'Game Over';
    else if (fenInfo?.inCheck) gameStatus = 'Check';

    let path = route.pathname || '/';
    try {
      path = new URL(urlString).pathname;
    } catch {
      path = route.pathname || '/';
    }
    const gameIdMatch = path.match(/\/game\/(?:live\/|daily\/)?(\d+)/i);

    return {
      modeKey,
      matchRule,
      diagnosticReason,
      pathname: path,
      gameId: gameIdMatch ? gameIdMatch[1] : path,
      gameEnded,
      isAborted,
      isDraw,
      isRated,
      gameStatus,
    };
  }

  const adapter = Object.freeze({
    site: 'chesscom',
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
  globalThis.ChessAnalyzerAdapters.chesscom = adapter;
})();
