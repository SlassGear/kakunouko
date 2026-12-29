// Client for `kakunouko serve`. The README describes the methods; this only carries them.
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const PROTOCOL = 1;

class KitError extends Error {
  /** `key` is stable, e.g. disk.full. Apps translate it and fill in `values`. */
  constructor({ key, detail, values }) {
    super(detail || key);
    this.name = 'KitError';
    this.key = key;
    this.values = values ?? {};
  }
}

const gone = () => new KitError({ key: 'kit.gone', detail: 'kakunouko has ended' });

class Kit {
  /** Resolves once the program knows the app. It ends with this process. */
  static async open({ program, lock, version, appPath = '' }) {
    const kit = new Kit(program);
    try {
      kit.info = await kit.call('hello', { protocol: PROTOCOL, lock, version, path: appPath });
      return kit;
    } catch (error) {
      await kit.close();
      throw error;
    }
  }

  constructor(program) {
    this.next = 1;
    this.waiting = new Map();
    this.child = spawn(program, ['serve'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    this.ended = new Promise(resolve => {
      const end = () => {
        for (const { reject } of this.waiting.values()) reject(gone());
        this.waiting.clear();
        this.child = null;
        resolve();
      };
      this.child.once('error', end);
      this.child.once('close', end);
    });
    this.child.stdin.on('error', () => {}); // `close` follows and says it better.
    readline.createInterface({ input: this.child.stdout }).on('line', line => {
      const message = JSON.parse(line);
      const job = this.waiting.get(message.id);
      if (!job) return;
      if (message.progress) return job.progress?.(message.progress);
      this.waiting.delete(message.id);
      if (message.error) job.reject(new KitError(message.error));
      else job.resolve(message.result);
    });
  }

  /** `signal` cancels: the promise then rejects with the key `cancelled`. */
  call(method, params = {}, { progress, signal } = {}) {
    if (!this.child || this.child.stdin.writableEnded) return Promise.reject(gone());
    const id = this.next++;
    const send = message => this.child?.stdin.write(JSON.stringify(message) + '\n');
    const cancel = () => send({ id: 0, method: 'cancel', params: { id } });
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, progress });
      send({ id, method, params });
      if (signal?.aborted) cancel();
      signal?.addEventListener('abort', cancel, { once: true });
    }).finally(() => signal?.removeEventListener('abort', cancel));
  }

  /** Unfinished downloads continue next time. */
  async close() {
    if (!this.child) return this.ended;
    this.child.stdin.end();
    const timer = setTimeout(() => this.child?.kill(), 30_000);
    await this.ended;
    clearTimeout(timer);
  }
}

module.exports = { Kit, KitError };
