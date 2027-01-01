// Updates of the app itself. kakunouko decides from the release record what may be
// installed; electron-updater downloads that file, compares its SHA-512 and replaces
// the app. Nothing is downloaded or installed without a click of the user.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { app } = require('electron');
const { AppImageUpdater, NsisUpdater, Provider, CancellationToken } = require('electron-updater');
const { BaseUpdater } = require('electron-updater/out/BaseUpdater');
const { findFile, resolveFiles } = require('electron-updater/out/providers/Provider');

const { mustBeOwn } = require('./program-folder.cjs');

const KEPT = 'installers.json';

/** How this copy was installed: only these can replace themselves. */
function installTarget() {
  if (!app.isPackaged || process.arch !== 'x64') return '';
  if (process.platform === 'win32') return 'windows-x64-nsis';
  return process.platform === 'linux' && process.env.APPIMAGE ? 'linux-x64-appimage' : '';
}

/** Hands electron-updater the one file that the release record named, at one of its addresses. */
class Pinned extends Provider {
  constructor(options, updater, runtime) {
    super(runtime);
    this.options = options;
  }
  async getLatestVersion() {
    const { version, file } = this.options.offer;
    return { version, files: [{ url: file.name, size: file.size, sha512: file.sha512 }], path: file.name, sha512: file.sha512 };
  }
  resolveFiles(info) {
    return resolveFiles({ ...info, files: info.files.map(file => ({ ...file, url: this.options.address })) }, new URL(this.options.address));
  }
}

/** Only downloads and checks. The others would replace the app that runs, not another tool. */
class Fetcher extends BaseUpdater {
  isUpdaterActive() { return true; }
  doDownloadUpdate(options) {
    const { info, provider } = options.updateInfoAndProvider;
    const fileInfo = findFile(provider.resolveFiles(info), path.extname(info.path).slice(1));
    return this.executeDownload({ fileExtension: path.extname(info.path).slice(1), fileInfo, downloadUpdateOptions: options,
      task: (file, request) => this.httpExecutor.download(fileInfo.url, file, request) });
  }
}

/**
 * electron-updater forgets about a request on cancel but does not end it or close its file, and
 * says nothing of data without a Content-Length. `heard` runs for all that arrives; the answer ends both.
 */
function watchRequests(updater, size, heard, tooMuch) {
  const { httpExecutor } = updater, requests = [], outputs = [], create = httpExecutor.createRequest;
  httpExecutor.createRequest = (options, callback) => {
    let bytes = 0;
    const request = create.call(httpExecutor, options, response => {
      heard();
      const pipe = response.pipe;
      response.pipe = (to, ...rest) => { outputs.push([response, to]); return pipe.call(response, to, ...rest); };
      callback(response); // Connects the file first, so that it misses nothing.
      response.on('data', block => { heard(); if ((bytes += block.length) > size) tooMuch(); });
    });
    requests.push(request);
    return request;
  };
  return () => {
    for (const request of requests) request.abort();
    for (const [response, to] of outputs) { response.unpipe(to); to.end(); } // The hash is wrong then, which closes the file.
  };
}

async function sha512(file) {
  const hash = createHash('sha512');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('base64');
}

/**
 * See index.d.ts. `kit` is an open Kit; its `updates` folder, which the user can move,
 * holds the downloads and the installers kept for going back.
 */
function createUpdater({ kit, channel, releaseUrls, busy, shutdown, managed, stallSeconds = 60, target = managed ? managed.target : installTarget() }) {
  const current = () => (managed ? managed.version() : app.getVersion());
  if (channel === 'steam') target = '';
  /** Changes with the version, and with the file of another tool, which may not have run since. */
  const mark = async () => {
    const info = managed?.path && await fs.stat(managed.path()).catch(() => null);
    return [current(), info?.size, info?.mtimeMs].join(' ');
  };
  const listeners = new Set();
  let state = { state: 'idle' }, offer = null, previous = null, notices = [], ready = null, stop = null, running = null;

  const set = next => {
    state = next;
    for (const listener of listeners) listener(state);
    return state;
  };
  const fail = (error, check = false) => set({ state: 'failed', key: error.key ?? 'update.failed', detail: String(error.message ?? error), values: error.values, version: offer?.version, check });
  const visible = () => {
    if (!offer) return { state: 'latest' };
    return { state: 'available', version: offer.version, notes: offer.notes, size: offer.file?.size ?? 0, how: offer.file ? 'in-app' : 'download-page' };
  };

  async function folder() {
    const [place] = (await kit.call('locations.get')).updates;
    if (!place.connected) throw Object.assign(new Error(`${place.path} is not connected`), { key: 'location.offline' });
    const dir = path.join(place.path, kit.info.app);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  async function kept(dir) {
    try {
      const list = JSON.parse(await fs.readFile(path.join(dir, KEPT), 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch {
      return []; // Only a convenience: the release record can name the previous version too.
    }
  }

  /** Keeps the installers of the version that runs now and of the next one. */
  async function keep(dir, item, from) {
    const target = path.join(dir, item.file.name);
    if (from !== target) await fs.copyFile(from, target);
    const old = await kept(dir);
    const list = [item, ...old.filter(row => row.version !== item.version)];
    const stay = list.filter(row => row === item || row.version === current());
    for (const row of list) {
      if (!stay.includes(row) && row.file.name !== item.file.name) await fs.rm(path.join(dir, path.basename(row.file.name)), { force: true });
    }
    await fs.writeFile(path.join(dir, KEPT), JSON.stringify(stay, null, 2));
  }

  async function updaterFor(item, address, dir) {
    const config = path.join(dir, 'app-update.yml');
    // Without a publisher name, electron-updater relies on the SHA-512 alone: our
    // installers have no code signature, and the record that names the hash is ours.
    await fs.writeFile(config, 'updaterCacheDirName: cache\n');
    const Updater = managed ? Fetcher : process.platform === 'win32' ? NsisUpdater : AppImageUpdater;
    const updater = new Updater();
    if (managed) updater.currentVersion = new updater.currentVersion.constructor(current()); // Not that of the running app.
    updater.app = Object.create(updater.app, { baseCachePath: { value: dir } });
    updater.updateConfigPath = config; // Before the feed, which it would reset.
    updater.setFeedURL({ provider: 'custom', updateProvider: Pinned, offer: item, address });
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowDowngrade = true; // Going back.
    updater.disableWebInstaller = true;
    updater.logger = null;
    updater.on('error', () => {}); // The same error rejects the call.
    return updater;
  }

  async function fetch(item) {
    const from = await mark();
    const dir = await folder();
    stop = new CancellationToken();
    const token = stop;
    const local = (await kept(dir)).find(row => row.version === item.version && row.file.sha512 === item.file.sha512);
    const file = path.join(dir, path.basename(item.file.name));
    if (local && await sha512(file).catch(() => '') === item.file.sha512) {
      // electron-updater takes a file from here when its hash is right.
      const pending = path.join(dir, 'cache', 'pending');
      await fs.rm(pending, { recursive: true, force: true });
      await fs.mkdir(pending, { recursive: true });
      await fs.copyFile(file, path.join(pending, item.file.name));
      await fs.writeFile(path.join(pending, 'update-info.json'),
        JSON.stringify({ fileName: item.file.name, sha512: item.file.sha512, isAdminRightsRequired: false }));
    }
    let last;
    // A kept installer needs no address, but electron-updater wants one.
    for (const address of item.file.urls ?? [`https://kept.invalid/${encodeURIComponent(item.file.name)}`]) {
      if (token.cancelled) break;
      // An address that has gone silent must not keep the next one from its turn.
      const attempt = new CancellationToken(token);
      const giveUp = why => { if (attempt.cancelled) return; last = new Error(`${new URL(address).host} ${why}`); attempt.cancel(); };
      let timer;
      const wait = () => { clearTimeout(timer); if (!attempt.cancelled) timer = setTimeout(giveUp, stallSeconds * 1000, 'sends nothing'); };
      const updater = await updaterFor(item, address, dir);
      attempt.onCancel(watchRequests(updater, item.file.size, wait, () => giveUp('sends more than the file')));
      wait();
      updater.on('download-progress', p => {
        if (!attempt.cancelled) set({ state: 'downloading', version: item.version, percent: Math.floor(p.percent), rate: Math.round(p.bytesPerSecond) });
      });
      try {
        await updater.checkForUpdates();
        const [downloaded] = await updater.downloadUpdate(attempt);
        // The hash was taken from what arrived. This is what was written.
        if (await sha512(downloaded) !== item.file.sha512) throw new Error(`${downloaded} was not written correctly`);
        await keep(dir, { version: item.version, file: item.file }, downloaded);
        ready = { updater, version: item.version, from, sha512: item.file.sha512, file: managed ? file : downloaded };
        return set({ state: 'ready', version: item.version });
      } catch (error) {
        if (!attempt.cancelled) last = error;
      } finally {
        attempt.cancel(); // An address that failed may still be sending.
        clearTimeout(timer);
        attempt.dispose();
      }
    }
    if (token.cancelled) return set(visible());
    throw last ?? new Error('No download address');
  }

  /** One download at a time; a second click joins the first. */
  function start(item) {
    running ??= (async () => {
      try {
        if (!managed && app.isPackaged) mustBeOwn(app.getPath('exe'), { version: item.version }); // Before a long download, and again before it is installed.
        set({ state: 'downloading', version: item.version, percent: 0, rate: 0 });
        return await fetch(item);
      } catch (error) {
        return fail(error);
      } finally {
        running = stop = null;
      }
    })();
    return running;
  }

  return {
    get state() { return state; },
    get notices() { return notices; },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async check({ maxAgeSeconds = 0 } = {}) {
      if (running || ready) return state;
      set({ state: 'checking' });
      try {
        const info = await kit.call('release.check', { urls: releaseUrls, channel, target, current: current(), max_age_seconds: maxAgeSeconds });
        notices = info.notices;
        offer = channel === 'steam' ? null : info.update;
        previous = info.previous;
        return set(visible());
      } catch (error) {
        return fail(error, true);
      }
    },
    async download() {
      if (ready) return state;
      if (!offer?.file) throw new Error('There is no update to download');
      return start(offer);
    },
    cancel() {
      stop?.cancel();
      if (state.state === 'waiting') ready && set({ state: 'ready', version: ready.version });
    },
    async installAndRestart() {
      if (!ready) throw new Error('No update is ready');
      const { from, file, sha512: wanted } = ready;
      const same = async () => await mark() === from, intact = async () => await sha512(file).catch(() => '') === wanted;
      try {
        for (let done = false; !done;) {
          for (let reason; (reason = await busy()) !== null;) {
            set({ state: 'waiting', version: ready.version, reason });
            await new Promise(resolve => setTimeout(resolve, 1000));
            if (state.state !== 'waiting') return; // cancelled
          }
          if (!await same()) { // The tool was updated in another way meanwhile.
            ready = null;
            await this.check();
            return;
          }
          set({ state: 'installing', version: ready.version });
          // The folder is shared and time has passed.
          if (!await intact()) throw Object.assign(new Error(`${file} was changed after it was checked`), { key: 'update.damaged' });
          if (!managed && app.isPackaged) mustBeOwn(app.getPath('exe'), { version: ready.version });
          await shutdown();
          if (!managed) break;
          // This app goes on. A tool that was opened just now is waited for again.
          done = await managed.install(file, wanted, async () => await busy() === null && await same() && await intact()) !== false;
        }
      } catch (error) { // Trying again starts with a check.
        ready = null;
        fail(error);
        return;
      }
      if (managed) {
        ready = offer = null;
        set({ state: 'idle' });
        return;
      }
      await kit.close(); // The installer replaces its program too.
      ready.updater.quitAndInstall(true, true);
    },
    async previous() {
      if (!target) return null;
      const older = (await kept(await folder())).find(row => row.version !== current() && row.version !== offer?.version);
      const item = older ?? previous;
      return item ? { version: item.version } : null;
    },
    /** Downloads or finds the previous version; installAndRestart() then goes back to it. */
    async prepareGoBack() {
      if (running) await running;
      const wanted = await this.previous();
      if (!wanted) throw new Error('There is no version to go back to');
      ready = null;
      const older = (await kept(await folder())).find(row => row.version === wanted.version);
      // The release record says what the file must be; our own list only where the record is silent.
      return start(previous?.version === wanted.version ? previous : older);
    },
  };
}

module.exports = { createUpdater, installTarget };
