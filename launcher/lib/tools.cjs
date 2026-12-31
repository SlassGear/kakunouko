// The SG tools of this computer. Each tool names itself in the shared folder when it starts.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const problem = (key, detail, values = {}) => Object.assign(new Error(detail), { key, values });

/** The same place that kakunouko uses. */
function sharedRoot(env = process.env) {
  if (env.SLASSGEAR_HOME) return path.resolve(env.SLASSGEAR_HOME);
  if (process.platform === 'win32') return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'SlassGear');
  if (env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)) return path.join(env.XDG_DATA_HOME, 'slassgear');
  return path.join(os.homedir(), '.local', 'share', 'slassgear');
}

/** Whether the program is on a disk that is not mounted now: its mount point is missing or empty. */
function awayDisk(program, bases = ['/mnt', '/media', '/run/media'], user = os.userInfo().username) {
  if (process.platform === 'win32') return false; // The drive itself is missing there.
  const base = bases.find(folder => program.startsWith(folder + path.sep));
  if (!base) return false;
  const parts = program.slice(base.length + 1).split(path.sep);
  try {
    return fs.readdirSync(path.join(base, ...parts.slice(0, parts[0] === user && parts.length > 2 ? 2 : 1))).length === 0;
  } catch (error) {
    return error.code === 'ENOENT';
  }
}

/** Whether a missing program was uninstalled, and is not on a disk that is away. */
const isGone = (program, away) => fs.existsSync(path.dirname(path.dirname(program))) && !away(program);

/** The version that a tool named last, also when it is not there any more. */
function versionIn(root, app) {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(root, 'apps', `${app}.json`), 'utf8')).versions?.[0]?.version ?? '');
  } catch {
    return '';
  }
}

/** An uninstalled tool is left out; one on a disk that is not connected is not. */
function listTools(root, away = awayDisk) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(root, 'apps')).filter(name => name.endsWith('.json'));
  } catch {
    return []; // No tool has run yet.
  }
  const tools = [];
  for (const name of names) {
    let row;
    try {
      row = JSON.parse(fs.readFileSync(path.join(root, 'apps', name), 'utf8'));
    } catch {
      continue;
    }
    if (row?.app !== name.slice(0, -5) || typeof row.path !== 'string' || !path.isAbsolute(row.path) || typeof row.lock !== 'string') continue;
    const connected = fs.existsSync(row.path);
    if (!connected && isGone(row.path, away)) continue;
    tools.push({ app: row.app, version: String(row.versions?.[0]?.version ?? ''), path: row.path, lock: row.lock, connected });
  }
  return tools.sort((a, b) => a.app.localeCompare(b.app));
}

/** Only type 2 takes a part out when asked to. Type 1 would start the tool. */
function isAppImage(file) {
  if (!file.endsWith('.AppImage')) return false;
  const head = Buffer.alloc(11), handle = fs.openSync(file, 'r');
  try {
    fs.readSync(handle, head, 0, 11, 0);
  } finally {
    fs.closeSync(handle);
  }
  return head.subarray(8, 11).toString('latin1') === 'AI\x02';
}

/** The lists taken out for `app`, newest first. `shot` must not get those of `shot-rail`. */
function listsOf(app, cache) {
  if (!fs.existsSync(cache)) return [];
  return fs.readdirSync(cache).filter(name => name.startsWith(`${app}-`) && /^\d+-\d+\.json$/.test(name.slice(app.length + 1)))
    .map(name => path.join(cache, name)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}
const forgetLists = (app, cache) => listsOf(app, cache).forEach(file => fs.rmSync(file));

/**
 * The lists that say what must not be cleaned. A tool that was updated may not have run yet.
 * What was never taken out had nothing installed from here.
 */
async function listsInReach(tools, cache) {
  const all = await Promise.all(tools.map(tool => lockOf(tool, cache, { extract: false }).catch(() => (tool.connected ? null : listsOf(tool.app, cache)[0]))));
  return all.filter(Boolean);
}

/** Removes what a killed launcher left behind. */
function tidy(tools, cache) {
  const names = fs.existsSync(cache) ? fs.readdirSync(cache).filter(name => name.startsWith('.unpack-')) : [];
  for (const file of [...names.map(name => path.join(cache, name)), ...tools.map(tool => freshOf(tool.path))]) {
    try {
      fs.rmSync(file, { recursive: true, force: true });
    } catch { /* The next start tries again. */ }
  }
}

/** Where the next version of a program is put before it takes its place. */
const freshOf = program => path.join(path.dirname(program), `.${path.basename(program)}.new`);

/**
 * The tool's component lock. That of an AppImage is only in reach while the tool runs,
 * so it is taken out of the file once per version and kept in `cache`. That runs a part of
 * the file: only with `extract`, when the user turned to this tool.
 */
async function lockOf(tool, cache, { extract = true } = {}) {
  // Another program wrote this path, and a part of it names a file to take out.
  if (tool.lock.split(/[\\/]/).includes('..')) throw problem('tool.lockMissing', `${tool.lock} is not a plain path`);
  if (fs.existsSync(tool.lock)) return tool.lock;
  const inside = /[\\/](resources[\\/].+)$/.exec(tool.lock)?.[1];
  if (!tool.connected || !inside || !isAppImage(tool.path)) throw problem('tool.lockMissing', `${tool.lock} is missing`);
  const { size, mtimeMs } = fs.statSync(tool.path);
  const kept = path.join(cache, `${tool.app}-${size}-${Math.round(mtimeMs)}.json`);
  if (fs.existsSync(kept)) return kept;
  if (!extract) throw problem('tool.lockMissing', `${tool.lock} is inside ${tool.path}`);
  fs.mkdirSync(cache, { recursive: true });
  const temp = fs.mkdtempSync(path.join(cache, '.unpack-'));
  try {
    // The runtime at the front of the file does this. The tool itself is not started.
    await new Promise((resolve, reject) => execFile(tool.path, ['--appimage-extract', inside], { cwd: temp, timeout: 60_000 },
      error => (error ? reject(problem('tool.lockMissing', String(error))) : resolve())));
    const file = path.join(temp, 'squashfs-root', inside);
    if (!fs.existsSync(file)) throw problem('tool.lockMissing', `${inside} is not in ${tool.path}`);
    forgetLists(tool.app, cache);
    fs.renameSync(file, kept);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return kept;
}

/**
 * The features that this platform has. kakunouko itself checks the file strictly.
 * Tape Deck also has one feature per file, named `…-only`, for its own page. Here they would only repeat others.
 */
function featuresOf(lockFile, platform = process.platform === 'win32' ? 'windows-x64' : 'linux-x64') {
  const { components = [], features = [] } = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const here = new Set(components.filter(c => c.platform === platform || c.platform === 'any').map(c => c.id));
  const usable = features.filter(f => f.components.every(id => here.has(id)));
  const whole = usable.filter(f => !f.id.endsWith('-only'));
  const repeated = f => f.id.endsWith('-only') && f.components.every(id => whole.some(other => other.components.includes(id)));
  return usable.filter(f => !repeated(f)).map(({ id, title }) => ({ id, title }));
}

/** Rows are quoted. Without one there is a sentence in the system's language; names may be garbled. */
const listsAProgram = output => output.trimStart().startsWith('"');

/** Looks for `program` among the processes of this user. Throws when there is no list. */
async function inProcessList(program) {
  if (process.platform === 'win32') {
    const name = path.basename(program); // The path is not in this list; another program of that name counts too.
    const { stdout } = await promisify(execFile)('tasklist', ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${name}`], { windowsHide: true, timeout: 20_000 });
    return listsAProgram(stdout);
  }
  const real = fs.realpathSync(program);
  return fs.readdirSync('/proc').some(pid => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '') === real;
    } catch {
      return false; // It ended, or it belongs to somebody else, who has other shared folders.
    }
  });
}

/** A program that runs cannot be opened for writing. Nothing is written. In doubt it runs. */
async function isRunning(program, listed = inProcessList) {
  try {
    fs.closeSync(fs.openSync(program, 'r+'));
    if (process.platform === 'win32') return false;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    if (error.code === 'EBUSY' || error.code === 'ETXTBSY') return true;
  }
  // Not ours to write, which says nothing; or replaced while the old one goes on.
  return listed(program).catch(() => true);
}

/**
 * Repairs only while the tool is closed: `run(signal, report)` is stopped when it is opened
 * before the last step. It may use its runtime without an open kakunouko, which is all that
 * the store can see.
 */
async function repairClosed(isOpen, run, signal, report) {
  const inUse = () => problem('store.inUse', 'the tool is open');
  if (await isOpen()) throw inUse();
  const stop = new AbortController(), abort = () => stop.abort();
  let opened = false, stage = '', looked = 0;
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await run(stop.signal, progress => {
      report(progress);
      if (!['verify', 'download', 'unpack'].includes(progress.stage) || progress.stage === stage && Date.now() - looked < 1000) return;
      stage = progress.stage;
      looked = Date.now();
      isOpen().then(open => { if (open) { opened = true; abort(); } }, () => {});
    });
  } catch (error) {
    throw opened ? inUse() : error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** How the tool was installed, for updates: '' when it cannot be replaced. */
function targetOf(program) {
  if (process.platform === 'win32') {
    const folder = path.dirname(program);
    return fs.existsSync(path.join(folder, `Uninstall ${path.basename(program)}`)) ? 'windows-x64-nsis' : '';
  }
  return program.endsWith('.AppImage') ? 'linux-x64-appimage' : '';
}

/** Our own AppImage leaves traces in the environment that another tool would take for its own. */
function cleanEnvironment(env = process.env) {
  const own = env.APPDIR, out = { ...env };
  for (const name of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD', 'CHROME_DESKTOP', 'ELECTRON_RUN_AS_NODE']) delete out[name];
  if (own) {
    for (const [name, value] of Object.entries(out)) {
      const parts = value.split(':'), rest = parts.filter(part => !part.startsWith(own));
      if (rest.length === parts.length) continue;
      if (rest.some(Boolean)) out[name] = rest.join(':');
      else delete out[name];
    }
  }
  return out;
}

module.exports = { problem, sharedRoot, awayDisk, isGone, versionIn, listTools, lockOf, listsInReach, forgetLists, tidy, freshOf, featuresOf, listsAProgram, isRunning, repairClosed, targetOf, cleanEnvironment };
