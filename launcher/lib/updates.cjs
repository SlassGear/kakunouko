// Installing tools, and updates of them and of the launcher itself, all through the kit's updater.
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ALONE } = require('./sessions.cjs');
const { problem, freshOf, isRunning, targetOf } = require('./tools.cjs');
const { mustBeOwn } = require('../kit/program-folder.cjs');
const { keepsFrom, shippedOf } = require('./removal.cjs');

const NOTHING = '0.0.0'; // Older than every release.
const TARGET = process.arch !== 'x64' ? '' : { win32: 'windows-x64-nsis', linux: 'linux-x64-appimage' }[process.platform] ?? '';

async function sha512Of(file) {
  const hash = createHash('sha512');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('base64');
}

/** Puts the checked installer in the place of the tool. On Windows it also starts the tool. */
async function install(tool, file, sha512) {
  if (process.platform === 'win32') {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(file, ['--updated', '/S', '--force-run'], { stdio: 'ignore' }); // Not windowsHide: it says what is in the way.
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
 * keeps that open meanwhile, `releases` has the addresses of release records by app, `setUp(app, program, file, sha512)`
 * installs a tool that is not there yet as `program`, `installed(app, {path, version})` keeps what was
 * installed until the tool says so itself, `after(app)` runs once a tool was replaced.
 */
class Updates {
  constructor({ createUpdater, tasks, call, hold, find, releases, changed, setUp, installed, after, own, mustBeOwn: check = mustBeOwn }) {
    Object.assign(this, { createUpdater, tasks, call, hold, find, releases, changed, setUp, installed, after, own, mustBeOwn: check });
    tasks.on('cancel', task => this.changed(task.app)); // One that waits is not in the list of its tool any more.
    this.all = new Map();
    this.places = new Map(); // Where a new tool goes, as it was when the user started it.
    this.queued = new Map(); // The version that waits for its turn in the list of tasks.
  }

  /** The addresses are built in. Without one there is nothing to ask. */
  active(app) { return this.releases[app]?.length > 0; }

  /** Throws when `version` in the place of this tool could cost the user what is in its folder. */
  #lookInto(app, { path: program, version: now }, version) { if (!keepsFrom(app, version)) this.mustBeOwn(program, { version, shipped: shippedOf(app, now) }); }

  #get(app) {
    const fresh = app !== this.own.app && !this.find(app);
    let updater = this.all.get(app);
    // A tool that came or went is asked about anew, but not while something is done with it.
    if (updater && (updater.fresh === fresh || this.tasks.active(app).length)) return updater;
    const kit = { info: { app }, call: (method, params) => this.call(app, method, params), close: async () => {} };
    const self = app === this.own.app;
    updater = this.createUpdater({
      kit, channel: 'site', releaseUrls: this.releases[app] ?? [],
      busy: async () => {
        if (fresh) return null; // Nobody can use it yet.
        if (self) return this.tasks.active().some(t => t.app !== app || t.name !== 'install-update') ? 'task' : null;
        const tool = this.find(app);
        if (!tool) throw problem('tool.unknown', `${app} is not installed any more`);
        if (this.tasks.active().some(t => (t.app === app ? t.name !== 'install-update' : t.state === 'running' && ALONE.includes(t.name)))) return 'task';
        return await isRunning(tool.path) ? 'tool-open' : null;
      },
      shutdown: self ? async () => { if (this.own.path) this.#lookInto(app, this.own, updater.state.version); await this.own.shutdown(); } : async () => {},
      managed: self ? undefined : fresh ? {
        version: () => NOTHING,
        target: TARGET,
        path: () => '',
        install: async (file, sha512) => {
          const { version } = updater.state;
          const program = this.places.get(app);
          await this.setUp(app, program, file, sha512);
          try {
            await this.installed(app, { path: program, version });
          } catch (error) { // Nobody would know of it, and it would be in the way of the next try. Windows knows by itself.
            if (process.platform !== 'win32') await fs.rm(program, { force: true });
            throw error;
          }
        },
      } : {
        version: () => this.find(app)?.version ?? '',
        target: targetOf(this.find(app).path),
        path: () => this.find(app)?.path ?? '',
        install: async (file, sha512, still) => {
          const tool = this.find(app), { version } = updater.state;
          // Holding may have waited for a whole move.
          if (await this.hold(app, async () => await still() && (this.#lookInto(app, tool, version), await install(tool, file, sha512), true)) === false) return false;
          await this.installed(app, { path: tool.path, version });
          await this.after(app);
          return undefined;
        },
      },
    });
    updater.fresh = fresh;
    updater.onChange(() => this.changed(app));
    this.all.set(app, updater);
    return updater;
  }

  async get(app) {
    const updater = this.#get(app);
    const previous = updater.fresh ? null : await updater.previous().catch(() => null), version = this.queued.get(app);
    return { active: this.active(app), state: version !== undefined && this.#fetching(app)?.state === 'queued' ? { state: 'queued', version } : updater.state, notices: updater.notices, previous };
  }

  /** Quiet: a failed check is only shown on the page of the tool. */
  check(app, maxAgeSeconds = 0) {
    return this.active(app) ? this.#get(app).check({ maxAgeSeconds }) : undefined;
  }

  #fetching(app) { return this.tasks.active(app).find(t => ['update', 'setup'].includes(t.name) && !t.stopping); }

  async #fetch(app, name, version, start) {
    const updater = this.#get(app);
    if (this.#fetching(app)) return undefined; // A second click.
    this.queued.set(app, version);
    const done = this.tasks.run({ app, name }, async (signal, progress) => {
      this.changed(app);
      signal.addEventListener('abort', () => updater.cancel(), { once: true });
      const stop = updater.onChange(s => {
        if (s.state === 'downloading') progress({ stage: 'download', bytes_done: s.percent, bytes_total: 100, rate: s.rate, percent: s.percent });
        if (s.state === 'installing') progress({ stage: 'setup', bytes_done: 0, bytes_total: 0, rate: 0 });
      });
      try {
        // Nobody may move the folder that the installer goes to.
        const state = await this.hold(app, () => start(updater, signal));
        if (state.state === 'failed') throw problem(name === 'setup' && state.key === 'update.failed' ? 'install.incomplete' : state.key, state.detail, state.values);
        if (state.state !== 'ready' || (signal.aborted && name === 'setup' && !this.find(app))) throw problem('cancelled', 'cancelled');
      } finally {
        stop();
      }
    });
    this.changed(app);
    return done.finally(() => this.changed(app));
  }

  download(app) {
    const now = app === this.own.app ? this.own : this.find(app);
    if (now?.path) this.#lookInto(app, now, this.#get(app).state.version); // Before a long download.
    return this.#fetch(app, 'update', this.#get(app).state.version ?? '', updater => updater.download());
  }
  async prepareGoBack(app) {
    const wanted = await this.#get(app).previous(), now = app === this.own.app ? this.own : this.find(app);
    if (now?.path) this.#lookInto(app, now, wanted?.version);
    return this.#fetch(app, 'update', wanted?.version ?? '', updater => updater.prepareGoBack());
  }

  /** Where the tool goes that is being installed, if it is. */
  placeOf(app) { return this.#fetching(app)?.name === 'setup' ? this.places.get(app) : undefined; }

  /** Downloads, checks and installs a tool that is not there yet as `program`, in one go. */
  async install(app, program) {
    if (!this.#get(app).fresh || this.#fetching(app)) return;
    this.places.set(app, program);
    await this.#fetch(app, 'setup', this.#get(app).state.version ?? '', async (updater, signal) => {
      if (this.find(app)) throw problem('cancelled', 'cancelled'); // It came in another way meanwhile.
      const state = await updater.download();
      if (state.state !== 'ready' || signal.aborted) return state;
      await updater.installAndRestart();
      return updater.state.state === 'idle' ? { state: 'ready' } : updater.state;
    });
    this.check(app)?.catch(() => {}); // Now as an installed tool.
  }

  cancel(app) {
    const mine = this.tasks.active(app).filter(t => ['update', 'setup', 'install-update'].includes(t.name));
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

module.exports = { Updates, install, TARGET };
