import './policy.js';

const {
  POLICY_CONFIG,
  sanitizePolicyOverrides,
  computeEngineAllowed,
} = globalThis.ChessAnalyzerPolicy;

const UNICODE_PIECES = {
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
};

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

const el = {
  statusText: document.getElementById('status-text'),
  noBoardView: document.getElementById('no-board-view'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDesc: document.getElementById('empty-desc'),
  emptySiteMode: document.getElementById('empty-site-mode'),
  emptyPauseStatus: document.getElementById('empty-pause-status'),
  btnEmptyPause: document.getElementById('btn-empty-pause'),
  btnEmptyResetOverrides: document.getElementById('btn-empty-reset-overrides'),
  analysisView: document.getElementById('analysis-view'),
  engineLockBanner: document.getElementById('engine-lock-banner'),
  engineLockTitle: document.getElementById('engine-lock-title'),
  engineLockReason: document.getElementById('engine-lock-reason'),
  evalBarWhite: document.getElementById('eval-bar-white'),
  evalBarScore: document.getElementById('eval-bar-score'),
  miniBoard: document.getElementById('mini-board'),
  moveArrowLayer: document.getElementById('move-arrow-layer'),
  siteLabel: document.getElementById('site-label'),
  gameContext: document.getElementById('game-context'),
  evalMain: document.getElementById('eval-main'),
  sideToMove: document.getElementById('side-to-move'),
  searchDepth: document.getElementById('search-depth'),
  engineNps: document.getElementById('engine-nps'),
  pvSection: document.getElementById('pv-section'),
  gameStatus: document.getElementById('game-status'),
  pvList: document.getElementById('pv-list'),
  fenDisplay: document.getElementById('fen-display'),
  btnCopyFen: document.getElementById('btn-copy-fen'),
  btnToggleSidebar: document.getElementById('btn-toggle-sidebar'),
  btnFlip: document.getElementById('btn-flip'),
  btnToggleRun: document.getElementById('btn-toggle-run'),
  btnRestart: document.getElementById('btn-restart'),
  btnToggleMode: document.getElementById('btn-toggle-mode'),
  btnResetOverrides: document.getElementById('btn-reset-overrides'),
  selectDepth: document.getElementById('select-depth'),
  selectMultiPv: document.getElementById('select-multipv'),
  policyNote: document.getElementById('policy-note'),
  policyLockBadge: document.getElementById('policy-lock-badge'),
  globalPauseNote: document.getElementById('global-pause-note'),
};

let currentState = null;
let supportedSite = false;
let settings = {
  depth: 16,
  multiPv: 3,
  panelVisible: true,
  enginePaused: false,
};
let policyOverrides = { lichess: {}, chesscom: {} };
let policyConfig = POLICY_CONFIG;
let flippedOverride = null;
let paused = false;
let engineStatus = 'idle';
let latestEvalSnapshot = null;

function countOverrides(overrides = policyOverrides) {
  return (
    Object.keys(overrides?.lichess || {}).length +
    Object.keys(overrides?.chesscom || {}).length
  );
}

function getEffectiveOrientation() {
  if (flippedOverride) return flippedOverride;
  return currentState?.orientation || 'white';
}

function getCurrentGate(state = currentState) {
  if (!state || !state.boardDetected) {
    return computeEngineAllowed({
      site: state?.site || 'unknown',
      modeKey: state?.modeKey || 'unknown',
      boardDetected: false,
      enginePaused: paused,
      overrides: policyOverrides,
      config: policyConfig,
    });
  }
  return computeEngineAllowed({
    site: state.site || 'unknown',
    modeKey: state.modeKey || 'unknown',
    boardDetected: true,
    fen: state.fen,
    invalidPosition: Boolean(state.invalidPosition),
    isCheckmate: Boolean(state.isCheckmate),
    isStalemate: Boolean(state.isStalemate),
    isDraw: Boolean(state.isDraw),
    isAborted: Boolean(state.isAborted),
    gameEnded: Boolean(state.gameEnded),
    enginePaused: paused,
    overrides: policyOverrides,
    config: policyConfig,
  });
}

function renderMiniBoard(fen, bestMoveUci, lastMove = []) {
  const orientation = getEffectiveOrientation();
  const placement = (fen || '8/8/8/8/8/8/8/8').split(' ')[0];
  const rows = placement.split('/');
  const grid = Array.from({ length: 8 }, () => Array(8).fill(null));

  rows.forEach((rowStr, rIdx) => {
    if (rIdx > 7) return;
    let cIdx = 0;
    for (const ch of rowStr) {
      if (/\d/.test(ch)) {
        cIdx += parseInt(ch, 10);
      } else if (cIdx < 8) {
        grid[rIdx][cIdx] = ch;
        cIdx += 1;
      }
    }
  });

  const bestFrom = bestMoveUci ? bestMoveUci.slice(0, 2) : null;
  const bestTo = bestMoveUci ? bestMoveUci.slice(2, 4) : null;

  el.miniBoard.innerHTML = '';
  for (let visualRow = 0; visualRow < 8; visualRow += 1) {
    for (let visualCol = 0; visualCol < 8; visualCol += 1) {
      const rankIdx = orientation === 'black' ? 7 - visualRow : visualRow;
      const fileIdx = orientation === 'black' ? 7 - visualCol : visualCol;
      const sqName = `${FILES[fileIdx]}${8 - rankIdx}`;
      const isDark = (rankIdx + fileIdx) % 2 === 1;
      const pieceChar = grid[rankIdx][fileIdx];

      const sq = document.createElement('div');
      sq.className = `sq ${isDark ? 'sq-dark' : 'sq-light'}`;
      if (lastMove.includes(sqName)) sq.classList.add('sq-last');
      if (sqName === bestFrom || sqName === bestTo) sq.classList.add('sq-best');

      if (pieceChar) {
        const span = document.createElement('span');
        span.className = `piece-glyph ${pieceChar === pieceChar.toUpperCase() ? 'piece-w' : 'piece-b'}`;
        span.textContent = UNICODE_PIECES[pieceChar] || '';
        sq.appendChild(span);
      }
      el.miniBoard.appendChild(sq);
    }
  }

  renderArrow(bestFrom, bestTo, orientation);
}

function squareCenter(sq, orientation) {
  if (!sq || sq.length < 2) return null;
  const fileIdx = FILES.indexOf(sq[0]);
  const rankIdx = 8 - parseInt(sq[1], 10);
  if (fileIdx < 0 || rankIdx < 0 || rankIdx > 7) return null;
  const visualCol = orientation === 'black' ? 7 - fileIdx : fileIdx;
  const visualRow = orientation === 'black' ? 7 - rankIdx : rankIdx;
  return {
    x: visualCol * 100 + 50,
    y: visualRow * 100 + 50,
  };
}

function renderArrow(fromSq, toSq, orientation) {
  el.moveArrowLayer.innerHTML = '';
  if (!fromSq || !toSq) return;
  const p1 = squareCenter(fromSq, orientation);
  const p2 = squareCenter(toSq, orientation);
  if (!p1 || !p2) return;

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len;
  const uy = dy / len;
  const endX = p2.x - ux * 22;
  const endY = p2.y - uy * 22;

  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
  marker.setAttribute('id', 'best-arrow-head');
  marker.setAttribute('markerWidth', '5');
  marker.setAttribute('markerHeight', '5');
  marker.setAttribute('refX', '2.5');
  marker.setAttribute('refY', '2.5');
  marker.setAttribute('orient', 'auto');
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  poly.setAttribute('points', '0,0 5,2.5 0,5');
  poly.setAttribute('fill', '#10b981');
  marker.appendChild(poly);
  defs.appendChild(marker);

  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', String(p1.x));
  line.setAttribute('y1', String(p1.y));
  line.setAttribute('x2', String(endX));
  line.setAttribute('y2', String(endY));
  line.setAttribute('stroke', '#10b981');
  line.setAttribute('stroke-width', '16');
  line.setAttribute('stroke-linecap', 'round');
  line.setAttribute('stroke-opacity', '0.88');
  line.setAttribute('marker-end', 'url(#best-arrow-head)');

  el.moveArrowLayer.appendChild(defs);
  el.moveArrowLayer.appendChild(line);
}

function evalToWhitePercent(evaluation) {
  if (!evaluation) return 50;
  if (evaluation.scoreType === 'mate') {
    return evaluation.whiteScore > 0 ? 100 : 0;
  }
  const cp = Math.max(-1200, Math.min(1200, evaluation.whiteScore));
  return 50 + 50 * (2 / (1 + Math.exp(-0.004 * cp)) - 1);
}

function updateStatusLabel(gate = getCurrentGate()) {
  if (!supportedSite) {
    el.statusText.textContent = 'Unsupported';
    return;
  }
  if (!currentState || !currentState.boardDetected) {
    el.statusText.textContent = 'No Board';
    return;
  }
  if (!gate.isValidBoard || gate.isTerminal) {
    el.statusText.textContent = currentState.invalidPosition ? 'Invalid FEN' : 'Ended';
    return;
  }
  if (!gate.modeEnabled) {
    el.statusText.textContent = gate.policyLocked ? 'Locked' : 'Disabled';
    return;
  }
  if (gate.enginePaused) {
    el.statusText.textContent = 'Paused';
    return;
  }
  const labelMap = {
    idle: 'Idle',
    initializing: 'Loading Engine',
    ready: 'Complete',
    analyzing: 'Analyzing',
    stopping: 'Updating',
    terminated: 'Stopped',
    error: 'Engine Error',
  };
  el.statusText.textContent = labelMap[engineStatus] || engineStatus;
}

function setEmptyPvMessage(text) {
  el.pvList.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'pv-empty';
  div.textContent = text;
  el.pvList.appendChild(div);
}

function renderEngineSnapshot(snapshot) {
  const gate = getCurrentGate();
  if (!currentState || !currentState.boardDetected || gate.engineAllowed !== true) return;
  const matching = snapshot && snapshot.fen === currentState.fen ? snapshot : null;

  const scoreText = matching?.evaluation?.scoreText || '--';
  const pct = evalToWhitePercent(matching?.evaluation);
  el.evalBarWhite.style.height = `${pct.toFixed(1)}%`;
  el.evalBarScore.textContent = scoreText;
  el.evalMain.textContent = scoreText;
  el.searchDepth.textContent = matching
    ? `${matching.depth || 0} / ${matching.targetDepth || settings.depth}`
    : `0 / ${settings.depth}`;

  const nps = matching?.nps || 0;
  el.engineNps.textContent = nps >= 1000 ? `${Math.round(nps / 1000)}k nps` : `${nps} nps`;

  const bestUci = matching?.bestMove || matching?.lines?.[0]?.firstMoveUci || null;
  renderMiniBoard(currentState.fen, bestUci, currentState.lastMove || []);

  el.pvList.innerHTML = '';
  if (!matching || !matching.lines || matching.lines.length === 0) {
    setEmptyPvMessage('Calculating candidate lines...');
    return;
  }

  matching.lines.forEach((line, idx) => {
    const row = document.createElement('div');
    row.className = `pv-row ${idx === 0 ? 'pv-row-best' : ''}`;

    const rank = document.createElement('span');
    rank.className = 'pv-rank tabular';
    rank.textContent = `#${line.multipv}`;

    const score = document.createElement('span');
    score.className = `pv-score tabular ${
      line.whiteScore > 25 ? 'score-pos' : line.whiteScore < -25 ? 'score-neg' : 'score-even'
    }`;
    score.textContent = line.scoreText;

    const first = document.createElement('span');
    first.className = 'pv-first';
    first.textContent = line.firstMoveSan;

    const pv = document.createElement('span');
    pv.className = 'pv-moves';
    pv.textContent = line.pvText;
    pv.title = line.pvText;

    row.append(rank, score, first, pv);
    el.pvList.appendChild(row);
  });
}

function updateSidebarButtonLabel() {
  el.btnToggleSidebar.textContent = settings.panelVisible === false ? 'Show Panel' : 'Hide Panel';
}

function updatePauseButtons() {
  const label = paused ? 'Resume All' : 'Pause All';
  el.btnToggleRun.textContent = label;
  el.btnEmptyPause.textContent = label;
  el.emptyPauseStatus.textContent = `global pause: ${String(paused)}`;
  el.globalPauseNote.textContent = paused ? 'global: paused' : 'global: active';
}

function updateOverrideResetButtons() {
  const hasOverrides = countOverrides() > 0;
  el.btnResetOverrides.classList.toggle('hidden', !hasOverrides);
  el.btnEmptyResetOverrides.classList.toggle('hidden', !hasOverrides);
}

function applyGameState(state) {
  currentState = state;
  updatePauseButtons();
  updateOverrideResetButtons();

  const gate = getCurrentGate(state);

  if (!supportedSite || !state || !state.boardDetected) {
    latestEvalSnapshot = null;
    el.noBoardView.classList.remove('hidden');
    el.analysisView.classList.add('hidden');
    el.emptyTitle.textContent = supportedSite
      ? 'No active chessboard detected'
      : 'Open lichess.org or chess.com';
    el.emptyDesc.textContent = supportedSite
      ? 'Navigate to a board view to inspect FEN, detected mode, and policy status.'
      : 'This extension supports lichess.org and chess.com. Live modes default to false in policy.js.';
    el.emptySiteMode.textContent = supportedSite
      ? `site: ${gate.siteLabel} · mode: ${gate.modeKey} · source: ${gate.policySource}`
      : 'site: unsupported · mode: unknown · source: locked';
    updateStatusLabel(gate);
    return;
  }

  el.noBoardView.classList.add('hidden');
  el.analysisView.classList.remove('hidden');

  el.siteLabel.textContent = gate.siteLabel;
  el.gameContext.textContent = gate.modeLabel;
  el.sideToMove.textContent = state.turn === 'b' ? 'Black' : 'White';
  el.gameStatus.textContent = state.gameStatus || 'Active';
  el.fenDisplay.textContent = state.fen || '--';
  el.policyNote.textContent = `${gate.flagPath} = ${String(gate.modeEnabled)}`;

  el.policyLockBadge.classList.remove('pill-override', 'pill-default', 'pill-locked', 'pill-enabled');
  if (gate.policySource === 'locked') {
    el.policyLockBadge.textContent = 'source: locked (policy.js)';
    el.policyLockBadge.classList.add('pill-locked');
  } else if (gate.policySource === 'override') {
    el.policyLockBadge.textContent = `source: override (${String(gate.modeEnabled)})`;
    el.policyLockBadge.classList.add(gate.modeEnabled ? 'pill-enabled' : 'pill-override');
  } else {
    el.policyLockBadge.textContent = `source: default (${String(gate.modeEnabled)})`;
    el.policyLockBadge.classList.add('pill-default');
  }

  if (gate.policyLocked) {
    el.btnToggleMode.textContent = 'Locked in policy.js';
    el.btnToggleMode.disabled = true;
    el.btnToggleMode.classList.remove('btn-enabled');
  } else if (gate.modeEnabled) {
    el.btnToggleMode.textContent = `Disable ${gate.flagPath}`;
    el.btnToggleMode.disabled = false;
    el.btnToggleMode.classList.add('btn-enabled');
  } else {
    el.btnToggleMode.textContent = `Enable ${gate.flagPath}`;
    el.btnToggleMode.disabled = false;
    el.btnToggleMode.classList.remove('btn-enabled');
  }

  if (gate.engineAllowed !== true) {
    latestEvalSnapshot = null;
    el.engineLockBanner.classList.remove('hidden');
    el.engineLockBanner.classList.toggle('engine-lock-muted', gate.modeEnabled);

    if (!gate.isValidBoard || gate.isTerminal) {
      el.engineLockTitle.textContent = state.invalidPosition
        ? 'Invalid Position'
        : `${state.gameStatus || 'Game Ended'} (Terminal)`;
      el.engineLockReason.textContent = gate.blockReason;
    } else if (!gate.modeEnabled) {
      const prefix = gate.policyLocked ? 'Locked' : 'Disabled';
      el.engineLockTitle.textContent = `${prefix} (${gate.siteLabel} · ${gate.modeLabel})`;
      el.engineLockReason.textContent = gate.blockReason;
    } else {
      el.engineLockTitle.textContent = 'Engine Globally Paused';
      el.engineLockReason.textContent = gate.blockReason;
    }

    // Clear all numeric evaluation and hide PV lines (zero stale engine output)
    el.evalMain.textContent = '--';
    el.evalBarScore.textContent = '--';
    el.evalBarWhite.style.height = '50%';
    el.searchDepth.textContent = '--';
    el.engineNps.textContent = '0 nps';
    el.pvSection.classList.add('hidden');
    renderMiniBoard(state.fen, null, state.lastMove || []);
    updateStatusLabel(gate);
    return;
  }

  el.engineLockBanner.classList.add('hidden');
  el.pvSection.classList.remove('hidden');
  updateStatusLabel(gate);
  renderEngineSnapshot(latestEvalSnapshot);
}

async function persistSettings(partial) {
  const res = await chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', settings: partial });
  if (res?.settings) {
    settings = {
      depth: res.settings.depth,
      multiPv: res.settings.multiPv,
      panelVisible: res.settings.panelVisible,
      enginePaused: Boolean(res.settings.enginePaused),
    };
    if (res.settings.policyOverrides) {
      policyOverrides = sanitizePolicyOverrides(res.settings.policyOverrides);
    }
    if (res.settings.policyConfig) {
      policyConfig = res.settings.policyConfig;
    }
    updateSidebarButtonLabel();
  }
}

async function toggleGlobalPause() {
  paused = !paused;
  if (paused) latestEvalSnapshot = null;
  await chrome.runtime.sendMessage({ type: 'ENGINE_SET_PAUSED', paused });
  applyGameState(currentState);
}

async function resetOverrides() {
  latestEvalSnapshot = null;
  const res = await chrome.runtime.sendMessage({ type: 'RESET_POLICY_OVERRIDES' });
  if (res?.policyOverrides) {
    policyOverrides = sanitizePolicyOverrides(res.policyOverrides);
  }
  if (res?.policyConfig) {
    policyConfig = res.policyConfig;
  }
  applyGameState(currentState);
}

el.btnToggleSidebar.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({
    type: 'TOGGLE_FLOATING_PANEL',
    visible: settings.panelVisible === false,
  });
  if (res?.settings) {
    settings = {
      depth: res.settings.depth,
      multiPv: res.settings.multiPv,
      panelVisible: res.settings.panelVisible,
      enginePaused: Boolean(res.settings.enginePaused),
    };
    updateSidebarButtonLabel();
  }
});

el.btnFlip.addEventListener('click', () => {
  const current = getEffectiveOrientation();
  flippedOverride = current === 'white' ? 'black' : 'white';
  if (currentState?.fen) {
    const gate = getCurrentGate();
    const bestUci =
      gate.engineAllowed && latestEvalSnapshot?.fen === currentState.fen
        ? latestEvalSnapshot.bestMove
        : null;
    renderMiniBoard(currentState.fen, bestUci, currentState.lastMove || []);
  }
});

el.btnToggleRun.addEventListener('click', toggleGlobalPause);
el.btnEmptyPause.addEventListener('click', toggleGlobalPause);
el.btnResetOverrides.addEventListener('click', resetOverrides);
el.btnEmptyResetOverrides.addEventListener('click', resetOverrides);

el.btnToggleMode.addEventListener('click', async () => {
  if (!currentState) return;
  const gate = getCurrentGate(currentState);
  if (gate.policyLocked || gate.site === 'unknown' || !gate.modeKnown) return;
  const patch = { [gate.site]: { [gate.modeKey]: !gate.modeEnabled } };
  if (gate.modeEnabled) {
    latestEvalSnapshot = null;
  }
  const res = await chrome.runtime.sendMessage({
    type: 'UPDATE_POLICY_OVERRIDES',
    overrides: patch,
  });
  if (res?.policyOverrides) {
    policyOverrides = sanitizePolicyOverrides(res.policyOverrides);
  }
  if (res?.policyConfig) {
    policyConfig = res.policyConfig;
  }
  applyGameState(currentState);
});

el.btnRestart.addEventListener('click', async () => {
  latestEvalSnapshot = null;
  const res = await chrome.runtime.sendMessage({ type: 'ENGINE_RESTART' });
  if (res?.blocked) {
    engineStatus = 'ready';
    applyGameState(currentState);
    return;
  }
  engineStatus = 'initializing';
  updateStatusLabel();
});

el.btnCopyFen.addEventListener('click', async () => {
  if (!currentState?.fen) return;
  try {
    await navigator.clipboard.writeText(currentState.fen);
    el.btnCopyFen.textContent = 'Copied';
    setTimeout(() => {
      el.btnCopyFen.textContent = 'Copy FEN';
    }, 1400);
  } catch {
    el.btnCopyFen.textContent = 'Copy Failed';
  }
});

el.selectDepth.addEventListener('change', async () => {
  const depth = parseInt(el.selectDepth.value, 10);
  await persistSettings({ depth });
});

el.selectMultiPv.addEventListener('change', async () => {
  const multiPv = parseInt(el.selectMultiPv.value, 10);
  await persistSettings({ multiPv });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'POPUP_STATE_SYNC' && message.payload) {
    supportedSite = message.payload.site === 'lichess' || message.payload.site === 'chesscom';
    applyGameState(message.payload);
  } else if (message?.type === 'POLICY_UPDATED') {
    if (message.policyOverrides) {
      policyOverrides = sanitizePolicyOverrides(message.policyOverrides);
    }
    if (message.policyConfig) {
      policyConfig = message.policyConfig;
    }
    latestEvalSnapshot = null;
    applyGameState(currentState);
  } else if (message?.type === 'ENGINE_STATE_SYNC') {
    if (typeof message.paused === 'boolean') paused = message.paused;
    if (message.status) engineStatus = message.status;
    latestEvalSnapshot = message.engineAllowed === false ? null : message.snapshot || null;
    applyGameState(currentState);
  } else if (message?.type === 'ENGINE_STATUS_SYNC') {
    if (message.status) engineStatus = message.status;
    if (typeof message.paused === 'boolean') paused = message.paused;
    if (message.engineAllowed === false) {
      latestEvalSnapshot = null;
    }
    applyGameState(currentState);
  }
});

async function bootstrap() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_TAB_STATE' });
  supportedSite = Boolean(res?.supportedSite);
  if (res?.settings) {
    settings = {
      depth: res.settings.depth ?? settings.depth,
      multiPv: res.settings.multiPv ?? settings.multiPv,
      panelVisible: res.settings.panelVisible ?? settings.panelVisible,
      enginePaused: Boolean(res.settings.enginePaused),
    };
    el.selectDepth.value = String(settings.depth);
    el.selectMultiPv.value = String(settings.multiPv);
    updateSidebarButtonLabel();
  }
  if (res?.policyOverrides || res?.settings?.policyOverrides) {
    policyOverrides = sanitizePolicyOverrides(res.policyOverrides || res.settings.policyOverrides);
  }
  if (res?.policyConfig || res?.settings?.policyConfig) {
    policyConfig = res.policyConfig || res.settings.policyConfig;
  }
  if (typeof res?.paused === 'boolean') paused = res.paused;
  if (res?.engineStatus) engineStatus = res.engineStatus;
  if (res?.engineSnapshot) latestEvalSnapshot = res.engineSnapshot;
  applyGameState(res?.state || null);
}

bootstrap();
