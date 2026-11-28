// Connects the UI to a chess engine.
// Inside the desktop app this is the native Stockfish run by the Rust backend; in a plain
// browser (used for development) it falls back to Stockfish compiled to WebAssembly.

/**
 * @returns {Promise<{ kind: 'native'|'web', cpus: number, syzygy: string|null, syzygyFiles: number,
 *   send(cmd: string): void, onLine(cb): void, onExit(cb): void }>}
 */
export async function connectEngine() {
  if (window.__TAURI__) return connectNative();
  return connectWeb();
}

async function connectNative() {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  let lineCb = () => {};
  let exitCb = () => {};
  await listen('uci:line', e => lineCb(e.payload));
  await listen('uci:exit', e => exitCb(e.payload));
  const info = await invoke('engine_info');
  let queue = Promise.resolve();
  let failed = false;
  return {
    kind: 'native',
    cpus: info.cpus,
    syzygy: info.syzygy,
    syzygyFiles: info.syzygy_files,
    // Commands are chained so the engine always receives them in order.
    send(cmd) {
      queue = queue.then(() => invoke('uci_send', { cmd })).catch(err => {
        if (!failed) { failed = true; exitCb(-1, String(err)); }
      });
    },
    onLine(cb) { lineCb = cb; },
    onExit(cb) { exitCb = cb; },
  };
}

function connectWeb() {
  const base = 'https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single';
  const script = `importScripts(${JSON.stringify(base + '.js')});`;
  const url = URL.createObjectURL(new Blob([script], { type: 'application/javascript' }));
  const worker = new Worker(`${url}#${encodeURIComponent(base + '.wasm')},worker`);
  let lineCb = () => {};
  let exitCb = () => {};
  worker.onmessage = e => lineCb(String(e.data));
  worker.onerror = () => exitCb(-1, 'the web engine failed to load');
  return {
    kind: 'web',
    cpus: 1,
    syzygy: null,
    syzygyFiles: 0,
    send: cmd => worker.postMessage(cmd),
    onLine(cb) { lineCb = cb; },
    onExit(cb) { exitCb = cb; },
  };
}

/** Switches the window in and out of full screen. */
export function toggleFullscreen() {
  if (window.__TAURI__) return window.__TAURI__.core.invoke('toggle_fullscreen').catch(() => {});
  if (document.fullscreenElement) return document.exitFullscreen();
  return document.documentElement.requestFullscreen?.();
}
