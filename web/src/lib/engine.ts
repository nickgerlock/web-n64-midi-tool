// The page's side of the converter worker: sends commands, matches replies to
// them, and replaces the worker when the WebAssembly module traps.

import type { Command, Commands, Reply, Request } from './protocol.ts';

export class EngineError extends Error {
  /** The module trapped; restart() the engine before using it again. */
  fatal: boolean;
  /** The worker was restarted while this command was running. */
  restarted: boolean;

  constructor(message: string, { fatal = false, restarted = false } = {}) {
    super(message);
    this.fatal = fatal;
    this.restarted = restarted;
  }
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (err: EngineError) => void;
}

export class Engine {
  /** Resolves to the game list once the worker has started. */
  ready: Promise<Commands['init']['result']>;

  #worker!: Worker;
  #nextId = 1;
  #pending = new Map<number, Pending>();

  constructor() {
    this.ready = this.#start();
  }

  #start() {
    this.#worker = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
    this.#worker.onmessage = (e: MessageEvent<Reply>) => {
      const reply = e.data;
      const p = this.#pending.get(reply.id);
      if (!p) return;
      this.#pending.delete(reply.id);
      if (reply.ok) p.resolve(reply.result);
      else p.reject(new EngineError(reply.error, { fatal: reply.fatal }));
    };
    this.#worker.onerror = (e) => this.#rejectAll(new EngineError(e.message || 'Worker failed', { fatal: true }));
    return this.call('init', {});
  }

  call<K extends Command>(cmd: K, args: Commands[K]['args']): Promise<Commands[K]['result']> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.#worker.postMessage({ id, cmd, args } as Request);
    });
  }

  /** Replaces the worker; commands still running are rejected with `restarted`. */
  restart() {
    this.#worker.terminate();
    this.#rejectAll(new EngineError('restarted', { restarted: true }));
    this.ready = this.#start();
    return this.ready;
  }

  #rejectAll(err: EngineError) {
    for (const p of this.#pending.values()) p.reject(err);
    this.#pending.clear();
  }
}
