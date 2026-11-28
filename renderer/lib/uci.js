// UCI engine client. It runs one search at a time: asking for a new search stops the
// current one and starts the new one only after the engine has answered with 'bestmove',
// so output from an old search can never be mixed into a new one.

/** Parses an 'info ...' line into an object, or returns null for other lines. */
export function parseInfo(line) {
  if (!line.startsWith('info')) return null;
  const t = line.trim().split(/\s+/);
  const out = {};
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': out.depth = Number(t[++i]); break;
      case 'seldepth': out.seldepth = Number(t[++i]); break;
      case 'multipv': out.multipv = Number(t[++i]); break;
      case 'nodes': out.nodes = Number(t[++i]); break;
      case 'nps': out.nps = Number(t[++i]); break;
      case 'time': out.time = Number(t[++i]); break;
      case 'tbhits': out.tbhits = Number(t[++i]); break;
      case 'hashfull': out.hashfull = Number(t[++i]); break;
      case 'score': {
        const kind = t[++i];
        const value = Number(t[++i]);
        out.score = kind === 'mate' ? { mate: value } : { cp: value };
        break;
      }
      case 'lowerbound': out.bound = 'lower'; break;
      case 'upperbound': out.bound = 'upper'; break;
      case 'wdl': out.wdl = [Number(t[++i]), Number(t[++i]), Number(t[++i])]; break;
      case 'pv': out.pv = t.slice(i + 1); i = t.length; break;
      case 'string': out.string = t.slice(i + 1).join(' '); i = t.length; break;
      default: break;
    }
  }
  return out;
}

/** Converts a side-to-move score/WDL into White's point of view. */
export function toWhitePov(fen, score, wdl) {
  const white = fen.split(' ')[1] !== 'b';
  const s = score.mate != null ? { mate: white ? score.mate : -score.mate } : { cp: white ? score.cp : -score.cp };
  const w = wdl ? (white ? wdl.slice() : wdl.slice().reverse()) : null;
  return { score: s, wdl: w };
}

export class UciEngine {
  /** @param {{ send(cmd: string): void, onLine(cb): void, onExit(cb): void }} transport */
  constructor(transport) {
    this.transport = transport;
    this.name = 'Stockfish';
    this.state = 'starting';       // starting | ready | dead
    this.error = null;
    this.options = new Map();      // option name -> value the engine should have
    this.dirty = new Set();        // options not sent to the engine yet
    this.running = 0;              // 'go' commands still waiting for 'bestmove' (0 or 1)
    this.active = null;            // the search receiving engine output
    this.queued = null;            // the next search, waiting for the engine to be idle
    this.listeners = new Set();
    transport.onLine(line => this.#onLine(String(line)));
    transport.onExit((code, message) => this.#onExit(code, message));
  }

  /** Subscribe to { type: 'state' } events. Returns an unsubscribe function. */
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  #emit(event) { for (const fn of this.listeners) fn(event); }

  start() {
    this.#setState('starting');
    this.transport.send('uci');
  }

  setOption(name, value) {
    const v = String(value);
    if (this.options.get(name) === v) return;
    this.options.set(name, v);
    this.dirty.add(name);
    if (this.state === 'ready' && this.running === 0) this.#flushOptions();
  }

  get busy() { return this.running > 0 || this.queued != null; }

  /**
   * Starts a search. req: { fen, multipv, movetime | depth | infinite, onUpdate(job) }.
   * Returns the job; job.promise resolves with the finished job, or null when the search
   * was replaced by a newer one or lost because the engine restarted.
   */
  search(req) {
    const job = {
      fen: req.fen, multipv: req.multipv || 1, movetime: req.movetime, depth: req.depth, infinite: !!req.infinite,
      onUpdate: req.onUpdate, lines: [], maxDepth: 0, nodes: 0, nps: 0, tbhits: 0, bestmove: null,
      error: null, done: false, replaced: false, startedAt: 0, elapsed: 0,
    };
    job.promise = new Promise(resolve => { job.resolve = resolve; });
    if (this.queued) this.queued.resolve(null);
    this.queued = job;
    this.#pump();
    return job;
  }

  /** Stops the running search (it resolves with what it found) and drops a queued one. */
  stop() {
    if (this.queued) { this.queued.resolve(null); this.queued = null; }
    if (this.running > 0 && this.active && !this.active.stopSent) {
      this.active.stopSent = true;
      this.transport.send('stop');
    }
  }

  #setState(state) {
    this.state = state;
    this.#emit({ type: 'state', state, error: this.error });
  }

  #flushOptions(all = false) {
    const names = all ? [...this.options.keys()] : [...this.dirty];
    for (const name of names) this.transport.send(`setoption name ${name} value ${this.options.get(name)}`);
    this.dirty.clear();
  }

  #pump() {
    if (this.state !== 'ready' || !this.queued) return;
    if (this.running > 0) {
      // Replace the running search: ask it to stop and wait for its 'bestmove'.
      if (this.active && !this.active.replaced) {
        this.active.replaced = true;
        if (!this.active.stopSent) { this.active.stopSent = true; this.transport.send('stop'); }
      }
      return;
    }
    const job = this.queued;
    this.queued = null;
    this.setOption('MultiPV', job.multipv);
    this.#flushOptions();
    this.active = job;
    this.running = 1;
    job.startedAt = Date.now();
    this.transport.send(`position fen ${job.fen}`);
    if (job.infinite) this.transport.send('go infinite');
    else if (job.depth) this.transport.send(`go depth ${job.depth}`);
    else this.transport.send(`go movetime ${Math.max(1, job.movetime || 1000)}`);
  }

  #onLine(line) {
    if (line === 'uciok') { this.#flushOptions(true); this.transport.send('isready'); return; }
    if (line === 'readyok') {
      if (this.state !== 'ready') this.#setState('ready');
      this.#pump();
      return;
    }
    if (line.startsWith('id name ')) { this.name = line.slice(8).trim(); return; }
    if (line.startsWith('bestmove')) { this.#onBestmove(line); return; }
    if (line.startsWith('info')) this.#onInfo(line);
  }

  #onInfo(line) {
    const job = this.active;
    if (!job || job.replaced) return;
    const info = parseInfo(line);
    if (info.string) {
      if (info.string.startsWith('CRITICAL ERROR')) job.error = info.string.replace(/^.*Reason:\s*/, '');
      return;
    }
    if (info.nodes != null) job.nodes = info.nodes;
    if (info.nps != null) job.nps = info.nps;
    if (info.tbhits != null) job.tbhits = info.tbhits;
    if (!info.pv || !info.pv.length || !info.score || info.depth == null) return;
    const idx = (info.multipv || 1) - 1;
    // A bound score comes from an unfinished search window. The main line waits for an exact score;
    // an alternative uses one only to fill an empty slot, so a requested line never drops out of view.
    if (info.bound && (idx === 0 || job.lines[idx])) return;
    const { score, wdl } = toWhitePov(job.fen, info.score, info.wdl);
    // When the main line reaches a new depth, forget alternatives that are two iterations old.
    if (idx === 0 && job.lines[0] && info.depth > job.lines[0].depth) {
      job.lines = job.lines.map((l, i) => (i === 0 || (l && l.depth >= info.depth - 1) ? l : undefined));
    }
    job.lines[idx] = { depth: info.depth, seldepth: info.seldepth, score, wdl, pv: info.pv };
    job.maxDepth = Math.max(job.maxDepth, info.depth);
    job.elapsed = Date.now() - job.startedAt;
    job.onUpdate?.(job);
  }

  #onBestmove(line) {
    this.running = 0;
    const job = this.active;
    this.active = null;
    if (job) {
      const move = line.split(/\s+/)[1];
      job.bestmove = move && move !== '(none)' ? move : null;
      job.done = true;
      job.elapsed = Date.now() - job.startedAt;
      job.resolve(job.replaced ? null : job);
    }
    if (this.dirty.size) this.#flushOptions();
    this.#pump();
  }

  #onExit(code, message) {
    const job = this.active;
    this.active = null;
    this.running = 0;
    if (job) job.resolve(job.error ? Object.assign(job, { done: true }) : null);
    if (code === 0) {
      // The host restarted the engine: initialise it again; a queued search runs once ready.
      this.error = null;
      this.start();
    } else {
      this.error = message || `engine stopped (code ${code})`;
      if (this.queued) { this.queued.resolve(null); this.queued = null; }
      this.#setState('dead');
    }
  }
}
