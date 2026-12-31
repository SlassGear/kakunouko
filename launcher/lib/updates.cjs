// Updates of the tools and of the launcher itself, all through the kit's updater.
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const { ALONE } = require('./sessions.cjs');
const { problem, freshOf, isRunning, targetOf } = require('./tools.cjs');

async function sha512Of(file) {
  const hash = createHash('sha512');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('base64');
}

/** Puts the checked installer in the place of the tool. On Windows it also starts the tool. */
async function install(tool, file, sha512) {
  if (process.platform === 'win32') {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(file, ['--updated', '/S', '--force-run'], { stdio: 'ignore', windowsHide: true });
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (code !== 0) throw problem('update.failed', `The installer ended with ${code}`);
    return;
  }
  // The name stays, so shortcuts go on working. The old file is replaced in one step.
  const fresh = freshOf(tool.path);
  try {
    await fs.copyFile(file, fresh);
    // The copy is what will run; the original is in a folder that other programs write to.
    if (await sha512Of(fresh) !== sha512) throw problem('update.damaged', `${file} was changed after it was checked`);
    await fs.chmod(fresh, 0o755);
    await fs.rename(fresh, tool.path);
  } catch (error) {
    await fs.rm(fresh, { force: true });
    if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw problem('file.denied', String(error), { file: tool.path });
    throw error;
  }
}

/**
 * `find(app)` is the tool as registered now, `call` a call to its kakunouko, `hold(app, action)`
 * keeps that open meanwhile, `releases` has the addresses of release records by app, `after(app)` runs once a
 * tool was replaced.
 */
class Updates {
  constructor({ createUpdater, tasks, call, hold, find, releases, changed, after, own }) {
    Object.assign(this, { createUpdater, tasks, call, hold, find, releases, changed, after, own });
    tasks.on('cancel', task => this.changed(task.app)); // One that waits is not in the list of its tool any more.
    this.all = new Map();
    this.queued = new Map(); // The version that waits for its turn in the list of tasks.
    this.versions = new Map(); // What was installed here, until the tool says so itself.
  }

  /** The addresses are built in. Without one there is nothing to ask. */
  active(app) { return this.releases[app]?.length > 0; }

  version(app) {
    const registered = this.find(app)?.version ?? '';
    const here = this.versions.get(app);
    if (here && here.before !== registered) this.versions.delete(app);
    return this.versions.get(app)?.version ?? registered;
  }

  #get(app) {
    let updater = this.all.get(app);
    if (updater) return updater;
    const kit = { info: { app }, call: (method, params) => this.call(app, method, params), close: async () => {} };
    const self = app === this.own.app;
    updater = this.createUpdater({
      kit, channel: 'site', releaseUrls: this.releases[app] ?? [],
      busy: async () => {
        if (self) return this.tasks.active().some(t => t.app !== app || t.name !== 'install-update') ? 'task' : null;
        const tool = this.find(app);
        if (!tool) throw problem('tool.unknown', `${app} is not installed any more`);
        if (this.tasks.active().some(t => (t.app === app ? t.name !== 'install-update' : t.state === 'running' && ALONE.includes(t.name)))) return 'task';
        return await isRunning(tool.path) ? 'tool-open' : null;
      },
      shutdown: self ? this.own.shutdown : async () => {},
      managed: self ? undefined : {
        version: () => this.version(app),
        target: targetOf(this.find(app).path),
        path: () => this.find(app)?.path ?? '',
        install: async (file, sha512, still) => {
          const tool = this.find(app), { version } = updater.state;
          // Holding may have waited for a whole move.
          if (await this.hold(app, async () => await still() && (await install(tool, file, sha512), true)) === false) return false;
          this.versions.set(app, { version, before: tool.version });
          await this.after(app);
          return undefined;
        },
      },
    });
    updater.onChange(() => this.changed(app));
    this.all.set(app, updater);
    return updater;
  }

  async get(app) {
    const updater = this.#get(app);
    const previous = await updater.previous().catch(() => null), version = this.queued.get(app);
    return { active: this.active(app), state: version !== undefined && this.#fetching(app)?.state === 'queued' ? { state: 'queued', version } : updater.state, notices: updater.notices, previous };
  }

  /** Quiet: a failed check is only shown on the page of the tool. */
  check(app, maxAgeSeconds = 0) {
    return this.active(app) ? this.#get(app).check({ maxAgeSeconds }) : undefined;
  }

  #fetching(app) { return this.tasks.active(app).find(t => t.name === 'update' && !t.stopping); }

  async #fetch(app, version, start) {
    const updater = this.#get(app);
    if (this.#fetching(app)) return undefined; // A second click.
    this.queued.set(app, version);
    const done = this.tasks.run({ app, name: 'update' }, async (signal, progress) => {
      this.changed(app);
      signal.addEventListener('abort', () => updater.cancel(), { once: true });
      const stop = updater.onChange(s => s.state === 'downloading' &&
        progress({ stage: 'download', bytes_done: s.percent, bytes_total: 100, rate: s.rate, percent: s.percent }));
      try {
        // Nobody may move the folder that the installer goes to.
        const state = await this.hold(app, () => start(updater));
        if (state.state === 'failed') throw problem(state.key, state.detail, state.values);
        if (state.state !== 'ready') throw problem('cancelled', 'cancelled');
      } finally {
        stop();
      }
    });
    this.changed(app);
    return done.finally(() => this.changed(app));
  }

  download(app) { return this.#fetch(app, this.#get(app).state.version ?? '', updater => updater.download()); }
  async prepareGoBack(app) {
    const wanted = await this.#get(app).previous();
    return this.#fetch(app, wanted?.version ?? '', updater => updater.prepareGoBack());
  }

  cancel(app) {
    const mine = this.tasks.active(app).filter(t => ['update', 'install-update'].includes(t.name));
    for (const task of mine) this.tasks.cancel(task.id);
  }

  /** Waits until the tool is closed; that must not hold up the queue. */
  installAndRestart(app) {
    const updater = this.#get(app);
    if (this.tasks.active(app).some(t => t.name === 'install-update')) return undefined;
    return this.tasks.run({ app, name: 'install-update', queued: false }, async (signal, progress) => {
      signal.addEventListener('abort', () => updater.cancel(), { once: true });
      const stop = updater.onChange(s => {
        // Nothing stops an installation, but it may have to wait again.
        if (s.state === 'waiting' && signal.aborted) updater.cancel();
        else progress(s.state === 'waiting' ? { stage: 'closing', reason: s.reason, bytes_done: 0, bytes_total: 0, rate: 0 } : null);
      });
      try {
        await updater.installAndRestart();
        const { state, key, detail, values } = updater.state;
        if (state === 'failed') throw problem(key, detail, values);
        if (state !== 'idle') throw problem('cancelled', 'cancelled'); // Also when the tool was updated in another way.
        this.check(app)?.catch(() => {}); // Says what one can go back to now.
      } finally {
        stop();
      }
    });
  }
}

module.exports = { Updates, install };
