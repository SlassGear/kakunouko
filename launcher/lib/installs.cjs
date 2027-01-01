// Installing a tool that is not on this computer yet, and knowing where it is before it names itself.
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { problem, awayDisk, versionIn } = require('./tools.cjs');

const windows = process.platform === 'win32';
let looks = 0;

/** Where programs of one user go when nobody chose another folder. */
function defaultFolder(env = process.env) {
  if (!windows) return path.join(os.homedir(), 'Applications');
  return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Programs');
}

/** Whether `version` is at least `since`. A preview counts as the version that it leads to. */
function reaches(version, since) {
  const [a, b] = [version, since].map(text => text.split('-')[0].split('.').map(Number));
  const at = a.findIndex((n, i) => n !== b[i]);
  return at < 0 || a[at] > b[at];
}

/** The program that installing `name` in `folder` makes. On Windows each tool has a folder of its own, which its uninstaller deletes. */
const programIn = (folder, name) => (windows ? path.join(folder, name, `${name}.exe`) : path.join(folder, `${name.replaceAll(' ', '-')}.AppImage`));

/**
 * What is there is not from here, or it would be in the list. The uninstaller might delete it with the tool.
 * `left` is a folder where the uninstaller of this tool left what is the user's. Versions since then leave it too.
 */
function mustBeFree(program, left = '') {
  const folder = path.dirname(program);
  if (windows && left && path.relative(left, folder) === '' && !fs.existsSync(program)) return;
  if (windows ? fs.existsSync(folder) && fs.readdirSync(folder).length > 0 : fs.existsSync(program)) {
    throw problem('install.taken', `${program} is taken`, { path: windows ? folder : program });
  }
}

/** Runs the checked installer, which does not start the tool, or puts the AppImage in its place with `put`. */
async function setUp(program, file, sha512, put, left) {
  const folder = path.dirname(program);
  mustBeFree(program, left);
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.accessSync(folder, fs.constants.W_OK);
  } catch (error) {
    throw problem('install.denied', String(error), { path: folder });
  }
  if (!windows) return put({ path: program }, file, sha512);
  const code = await new Promise((resolve, reject) => {
    // NSIS takes the rest of the line after /D= as it is, without quotes.
    const child = spawn(file, ['/S', `/D=${folder}`], { argv0: `"${file}"`, windowsVerbatimArguments: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (code !== 0 || !fs.existsSync(program)) throw problem('install.failed', `The installer ended with ${code}`, { path: folder });
}

/** The name under which electron-builder's installer enters a program in the registry: a UUID of its id. */
function registryKey(app) {
  const hash = createHash('sha1').update(Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex')).update(`io.github.slassgear.${app}`).digest();
  hash[6] = hash[6] & 0x0f | 0x50;
  hash[8] = hash[8] & 0x3f | 0x80;
  return hash.toString('hex', 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const valueIn = (text, name) => new RegExp(`^"${name}"="(.*)"\\r?$`, 'm').exec(text)?.[1].replace(/\\(.)/g, '$1') ?? '';

/** What an exported key says: {path, version}, or null. */
function readEntry(text) {
  const program = /^"(.+)\\Uninstall ([^\\"]+\.exe)"/.exec(valueIn(text, 'UninstallString'));
  return program && { path: `${program[1]}\\${program[2]}`, version: valueIn(text, 'DisplayVersion') };
}

/** An exported key, or '' without it. `reg query` would garble names in other scripts, so it writes a file. */
async function exported(key, app, temp) {
  const file = path.join(temp, `.registry-${app}-${++looks}.reg`);
  try {
    await new Promise((resolve, reject) => execFile('reg', ['export', key, file, '/y'], { windowsHide: true, timeout: 10_000 }, error => (error ? reject(error) : resolve())));
    return fs.readFileSync(file, 'utf16le');
  } catch {
    return '';
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/**
 * What Windows was told of the installations of `app`: {path, version, all, folder}. `all`: for all users of the computer.
 * `folder` is the one that the uninstaller deletes. The program may be gone.
 */
async function entriesOf(app, temp) {
  if (!windows) return [];
  const rows = await Promise.all(['HKCU', 'HKLM'].map(async root => {
    const entry = readEntry(await exported(`${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${registryKey(app)}`, app, temp));
    return entry && { ...entry, all: root === 'HKLM', folder: valueIn(await exported(`${root}\\Software\\${registryKey(app)}`, app, temp), 'InstallLocation') };
  }));
  return rows.filter(Boolean);
}

/** Tells whether a program was replaced. */
const markOf = program => { const info = fs.statSync(program, { throwIfNoEntry: false }); return info ? `${info.size} ${Math.round(info.mtimeMs)}` : ''; };

/** A disk that is away keeps its tools in the list. A folder that was deleted with them does not. */
const isLost = (program, away) => (windows ? fs.existsSync(path.parse(program).root) : !away(program));

/**
 * What the launcher put on this computer: {path, version, before, mark}. A tool that has not run since still
 * says `before`, or nothing; as soon as it says something else or its file is another one, what it says counts.
 */
class Installs {
  constructor(file, shared) {
    Object.assign(this, { file, shared });
    this.registry = {}; // By app, on Windows. That is always up to date.
  }

  read() {
    try {
      const all = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Object.fromEntries(Object.entries(all).filter(([, row]) => typeof row?.path === 'string' && path.isAbsolute(row.path) && typeof row.version === 'string'));
    } catch {
      return {}; // None yet, or a damaged file: the tools name themselves when they run.
    }
  }

  #write(change) {
    const next = `${this.file}.new`;
    fs.writeFileSync(next, JSON.stringify(change(this.read())));
    fs.renameSync(next, this.file);
  }

  add(app, { path: program, version }) {
    this.#write(all => ({ ...all, [app]: { path: program, version, before: versionIn(this.shared, app), mark: markOf(program) } }));
  }

  /** The folder in which uninstalling `app` left things of the user, or ''. */
  leftBy(app) {
    try {
      return JSON.parse(fs.readFileSync(path.join(path.dirname(this.file), 'left.json'), 'utf8'))[app] ?? '';
    } catch {
      return '';
    }
  }

  /** It was uninstalled. `left`: the folder that its uninstaller kept for the user. */
  forget(app, left = '') {
    const file = path.join(path.dirname(this.file), 'left.json');
    let all = {};
    try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* None yet. */ }
    if (left || all[app]) fs.writeFileSync(file, JSON.stringify({ ...all, [app]: left || undefined }));
    delete this.registry[app];
    if (this.read()[app]) this.#write(({ [app]: _, ...rest }) => rest);
  }

  async lookUp(apps, temp) {
    const turn = this.turn = (this.turn ?? 0) + 1;
    const rows = await Promise.all(apps.map(async app => [app, (await entriesOf(app, temp)).find(entry => fs.existsSync(entry.path))]));
    if (turn === this.turn) this.registry = Object.fromEntries(rows.filter(([, row]) => row));
  }

  /** `tools` as they named themselves, with what is known here. `lockIn(app, version)` is where a package has its list, if it has one. */
  merge(tools, lockIn, away = awayDisk) {
    const all = new Map(tools.map(tool => [tool.app, tool])), ours = this.read();
    for (const app of new Set([...Object.keys(ours), ...Object.keys(this.registry)])) {
      const named = all.get(app), known = this.registry[app], mine = ours[app];
      if (known && named?.connected && path.relative(known.path, named.path) !== '') continue; // Another copy, which ran last.
      if (!known && named && (mine.before !== versionIn(this.shared, app) || (named.path === mine.path && named.connected && mine.mark !== markOf(mine.path)))) {
        this.#write(({ [app]: _, ...rest }) => rest); // It speaks for itself from now on.
        continue;
      }
      const { path: program, version } = known ?? mine, connected = fs.existsSync(program), inside = lockIn(app, version);
      if (!connected && isLost(program, away)) continue;
      all.set(app, { app, version, path: program, connected, lock: named?.path === program ? named.lock : inside ? path.join(path.dirname(program), inside) : '' });
    }
    return [...all.values()].sort((a, b) => a.app.localeCompare(b.app));
  }
}

module.exports = { reaches, Installs, defaultFolder, programIn, mustBeFree, setUp, registryKey, readEntry, valueIn, entriesOf };
