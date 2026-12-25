/**
 * Stockfish WASM Web Worker Controller (UCI Protocol)
 * Runs completely locally inside a dedicated Web Worker.
 * Works in both Chrome Extension (MV3) and standard browser environments.
 */

export class StockfishEngine {
  /**
   * @param {object} options
   * @param {string} options.workerUrl - URL to stockfish-19-lite-single.js
   * @param {typeof import('chess.js').Chess} options.ChessClass - Chess constructor for move validation and UCI->SAN formatting
   * @param {(snapshot: object) => void} [options.onUpdate] - Callback invoked when engine telemetry or PV updates
   * @param {(status: string, detail?: string) => void} [options.onStatus] - Callback invoked on lifecycle transitions
   */
  constructor({ workerUrl, ChessClass, onUpdate, onStatus }) {
    this.workerUrl = workerUrl;
    this.ChessClass = ChessClass;
    this.onUpdate = onUpdate || (() => {});
    this.onStatus = onStatus || (() => {});

    this.worker = null;
    this.status = 'idle'; // 'idle' | 'initializing' | 'ready' | 'analyzing' | 'stopping' | 'terminated' | 'error'
    this.analysisId = 0;
    this.generation = 0;
    this.activeJob = null;
    this.pendingJob = null;
    this.stopTimer = null;
    this.readyPromise = null;
    this.resolveReady = null;
    this.uciOkReceived = false;

    this.currentMultiPv = 3;
    this.lines = new Map();
    this.bestMove = null;
    this.currentDepth = 0;
    this.currentNodes = 0;
    this.currentNps = 0;
  }

  setStatus(nextStatus, detail = '') {
    this.status = nextStatus;
    this.onStatus(nextStatus, detail);
  }

  async init() {
    if (this.worker && (this.status === 'ready' || this.status === 'analyzing')) {
      return;
    }
    if (this.readyPromise && this.status === 'initializing') {
      return this.readyPromise;
    }

    this.cleanupWorker();
    this.uciOkReceived = false;
    this.setStatus('initializing', 'Starting Stockfish WASM Web Worker');

    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      try {
        this.worker = new Worker(this.workerUrl);
      } catch (err) {
        this.setStatus('error', err?.message || 'Failed to spawn Stockfish worker');
        reject(err);
        return;
      }

      this.worker.onmessage = (event) => {
        const raw = typeof event.data === 'string' ? event.data : String(event.data || '');
        const lines = raw.split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed) {
            this.handleUciMessage(trimmed);
          }
        }
      };

      this.worker.onerror = (err) => {
        this.setStatus('error', err?.message || 'Stockfish worker error');
        reject(err);
      };

      this.send('uci');
    });

    return this.readyPromise;
  }

  send(command) {
    if (!this.worker) return;
    this.worker.postMessage(command);
  }

  handleUciMessage(line) {
    if (line === 'uciok') {
      this.uciOkReceived = true;
      this.send(`setoption name MultiPV value ${this.currentMultiPv}`);
      this.send('setoption name Hash value 32');
      this.send('isready');
      return;
    }

    if (line === 'readyok') {
      if (this.status === 'initializing') {
        this.setStatus('ready', 'Stockfish WASM ready');
        if (this.resolveReady) {
          this.resolveReady();
          this.resolveReady = null;
        }
      }
      if (this.pendingJob) {
        const next = this.pendingJob;
        this.pendingJob = null;
        this.dispatchJob(next);
      }
      return;
    }

    if (line.startsWith('info ')) {
      if (
        this.status !== 'analyzing' ||
        !this.activeJob ||
        this.activeJob.generation !== this.generation
      ) {
        return; // Discard stale info lines while stopping, stopped, or idle
      }
      this.parseInfoLine(line);
      return;
    }

    if (line.startsWith('bestmove ')) {
      if (this.stopTimer) {
        clearTimeout(this.stopTimer);
        this.stopTimer = null;
      }

      const parts = line.split(/\s+/);
      const bestMoveUci = parts[1] && parts[1] !== '(none)' ? parts[1] : null;

      if (this.status === 'stopping') {
        this.activeJob = null;
        this.setStatus('ready', 'Ready');
        if (this.pendingJob && this.pendingJob.generation === this.generation) {
          const next = this.pendingJob;
          this.pendingJob = null;
          this.dispatchJob(next);
        } else {
          this.pendingJob = null;
        }
        return;
      }

      if (this.status === 'analyzing' && this.activeJob) {
        if (this.activeJob.generation !== this.generation) {
          this.activeJob = null;
          this.setStatus('ready', 'Ready');
          return;
        }
        this.bestMove = bestMoveUci;
        const completedJob = this.activeJob;
        this.activeJob = null;
        this.setStatus('ready', `Depth ${this.currentDepth} complete`);
        this.emitSnapshot(completedJob, true);

        if (this.pendingJob && this.pendingJob.generation === this.generation) {
          const next = this.pendingJob;
          this.pendingJob = null;
          this.dispatchJob(next);
        } else {
          this.pendingJob = null;
        }
      }
    }
  }

  /**
   * Starts or queues analysis for a FEN position.
   * Rapid consecutive calls automatically supersede older pending/running searches
   * so stale engine results are never surfaced.
   */
  async analyze(fen, { depth = 16, multiPv = 3 } = {}) {
    if (!this.isValidFen(fen)) {
      throw new Error(`Invalid FEN supplied to engine: ${fen}`);
    }

    const clampedDepth = Math.max(1, Math.min(26, Number(depth) || 16));
    const clampedMultiPv = Math.max(1, Math.min(5, Number(multiPv) || 3));

    this.analysisId += 1;
    const job = {
      id: this.analysisId,
      generation: this.generation,
      fen,
      depth: clampedDepth,
      multiPv: clampedMultiPv,
    };

    if (this.status === 'terminated' || this.status === 'idle' || this.status === 'error') {
      await this.init();
    }

    if (this.status === 'initializing') {
      this.pendingJob = job;
      await this.readyPromise;
      return job.id;
    }

    if (this.status === 'analyzing' || this.status === 'stopping') {
      this.pendingJob = job;
      if (this.status === 'analyzing') {
        this.setStatus('stopping', 'Switching position');
        this.send('stop');
        if (this.stopTimer) clearTimeout(this.stopTimer);
        this.stopTimer = setTimeout(() => {
          // Safety fallback if worker stalls on stop during rapid spam
          if (this.status === 'stopping' && this.pendingJob) {
            const recoveryJob = this.pendingJob;
            this.pendingJob = null;
            this.restart().then(() => {
              this.dispatchJob(recoveryJob);
            });
          }
        }, 500);
      }
      return job.id;
    }

    this.dispatchJob(job);
    return job.id;
  }

  dispatchJob(job) {
    if (!this.worker) return;

    this.activeJob = job;
    this.lines = new Map();
    this.bestMove = null;
    this.currentDepth = 0;
    this.currentNodes = 0;
    this.currentNps = 0;

    if (job.multiPv !== this.currentMultiPv) {
      this.currentMultiPv = job.multiPv;
      this.send(`setoption name MultiPV value ${this.currentMultiPv}`);
    }

    this.setStatus('analyzing', `Analyzing depth ${job.depth}`);
    this.emitSnapshot(job, false);
    this.send(`position fen ${job.fen}`);
    this.send(`go depth ${job.depth}`);
  }

  parseInfoLine(line) {
    // Ignore upperbound / lowerbound aspiration search noise if exact score exists,
    // or still capture depth/nodes while preferring non-bound lines
    const tokens = line.split(/\s+/);
    let depth = null;
    let seldepth = null;
    let multipv = 1;
    let scoreType = null;
    let scoreValue = null;
    let isBound = false;
    let nodes = null;
    let nps = null;
    let time = null;
    let pvIndex = -1;

    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok === 'depth' && tokens[i + 1]) {
        depth = parseInt(tokens[i + 1], 10);
        i += 1;
      } else if (tok === 'seldepth' && tokens[i + 1]) {
        seldepth = parseInt(tokens[i + 1], 10);
        i += 1;
      } else if (tok === 'multipv' && tokens[i + 1]) {
        multipv = parseInt(tokens[i + 1], 10);
        i += 1;
      } else if (tok === 'score' && tokens[i + 1] && tokens[i + 2]) {
        scoreType = tokens[i + 1]; // 'cp' | 'mate'
        scoreValue = parseInt(tokens[i + 2], 10);
        i += 2;
        if (tokens[i + 1] === 'upperbound' || tokens[i + 1] === 'lowerbound') {
          isBound = true;
          i += 1;
        }
      } else if (tok === 'nodes' && tokens[i + 1]) {
        nodes = parseInt(tokens[i + 1], 10);
        i += 1;
      } else if (tok === 'nps' && tokens[i + 1]) {
        nps = parseInt(tokens[i + 1], 10);
        i += 1;
      } else if (tok === 'time' && tokens[i + 1]) {
        time = parseInt(tokens[i + 1], 10);
        i += 1;
      } else if (tok === 'pv') {
        pvIndex = i + 1;
        break;
      }
    }

    if (depth !== null && depth > this.currentDepth) {
      this.currentDepth = depth;
    }
    if (nodes !== null) this.currentNodes = nodes;
    if (nps !== null) this.currentNps = nps;

    if (pvIndex === -1 || scoreType === null || scoreValue === null) {
      return;
    }

    const uciMoves = tokens.slice(pvIndex);
    if (uciMoves.length === 0) return;

    const existing = this.lines.get(multipv);
    if (isBound && existing && existing.depth >= (depth || 0) && !existing.isBound) {
      return;
    }

    const job = this.activeJob;
    if (!job) return;

    const turn = job.fen.split(' ')[1] || 'w';
    const whiteScore = turn === 'b' ? -scoreValue : scoreValue;
    const formatted = this.formatPvAndScore(job.fen, uciMoves, scoreType, whiteScore);

    this.lines.set(multipv, {
      multipv,
      depth: depth || this.currentDepth,
      seldepth: seldepth || depth || this.currentDepth,
      scoreType,
      rawScore: scoreValue,
      whiteScore,
      scoreText: formatted.scoreText,
      isBound,
      uciMoves,
      firstMoveUci: uciMoves[0],
      firstMoveSan: formatted.firstMoveSan,
      pvSan: formatted.pvSan,
      pvText: formatted.pvText,
      nodes: nodes ?? this.currentNodes,
      nps: nps ?? this.currentNps,
      time: time ?? 0,
    });

    this.emitSnapshot(job, false);
  }

  formatPvAndScore(fen, uciMoves, scoreType, whiteScore) {
    let scoreText = '0.00';
    if (scoreType === 'mate') {
      if (whiteScore > 0) scoreText = `+M${whiteScore}`;
      else if (whiteScore < 0) scoreText = `-M${Math.abs(whiteScore)}`;
      else scoreText = 'M0';
    } else {
      const pawns = (whiteScore / 100).toFixed(2);
      scoreText = whiteScore > 0 ? `+${pawns}` : `${pawns}`;
    }

    const pvSan = [];
    const formattedParts = [];
    try {
      const chess = new this.ChessClass(fen);
      for (const uci of uciMoves.slice(0, 12)) {
        const from = uci.slice(0, 2);
        const to = uci.slice(2, 4);
        const promotion = uci.length > 4 ? uci[4] : undefined;
        const turnBefore = chess.turn();
        const moveNumber = chess.moveNumber();
        const moveObj = chess.move({ from, to, promotion });
        if (!moveObj) break;
        pvSan.push(moveObj.san);
        if (turnBefore === 'w') {
          formattedParts.push(`${moveNumber}. ${moveObj.san}`);
        } else if (formattedParts.length === 0) {
          formattedParts.push(`${moveNumber}... ${moveObj.san}`);
        } else {
          formattedParts.push(moveObj.san);
        }
      }
    } catch {
      return {
        scoreText,
        firstMoveSan: uciMoves[0] || '',
        pvSan: uciMoves.slice(0, 10),
        pvText: uciMoves.slice(0, 10).join(' '),
      };
    }

    return {
      scoreText,
      firstMoveSan: pvSan[0] || uciMoves[0] || '',
      pvSan,
      pvText: formattedParts.join(' '),
    };
  }

  emitSnapshot(job, complete) {
    const sortedLines = Array.from(this.lines.values())
      .sort((a, b) => a.multipv - b.multipv)
      .slice(0, job.multiPv);

    const topLine = sortedLines[0] || null;
    this.onUpdate({
      analysisId: job.id,
      fen: job.fen,
      targetDepth: job.depth,
      depth: this.currentDepth,
      nodes: this.currentNodes,
      nps: this.currentNps,
      complete,
      status: this.status,
      bestMove: this.bestMove || topLine?.firstMoveUci || null,
      evaluation: topLine
        ? {
            scoreType: topLine.scoreType,
            whiteScore: topLine.whiteScore,
            scoreText: topLine.scoreText,
          }
        : null,
      lines: sortedLines,
    });
  }

  stop() {
    this.generation += 1;
    this.pendingJob = null;
    this.activeJob = null;
    this.lines = new Map();
    this.bestMove = null;
    this.currentDepth = 0;
    this.currentNodes = 0;
    this.currentNps = 0;
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.status === 'analyzing' || this.status === 'stopping') {
      this.setStatus('stopping', 'Stopping analysis');
      this.send('stop');
    }
  }

  cleanupWorker() {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
  }

  terminate() {
    this.generation += 1;
    this.pendingJob = null;
    this.activeJob = null;
    this.lines = new Map();
    this.bestMove = null;
    this.currentDepth = 0;
    this.currentNodes = 0;
    this.currentNps = 0;
    this.cleanupWorker();
    this.setStatus('terminated', 'Engine terminated');
  }

  async restart() {
    this.terminate();
    await this.init();
  }

  isValidFen(fen) {
    if (!fen || typeof fen !== 'string') return false;
    try {
      new this.ChessClass(fen);
      return true;
    } catch {
      return false;
    }
  }
}
