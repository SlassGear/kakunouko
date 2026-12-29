// The SG tools of this computer. Each tool names itself in the shared folder when it starts.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const problem = (key, detail, values = {}) => Object.assign(new Error(detail), { key, values });

/** The same place that kakunouko uses. */
function sharedRoot(env = process.env) {
  if (env.SLASSGEAR_HOME) return path.resolve(env.SLASSGEAR_HOME);
  if (process.platform === 'win32') return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'SlassGear');
  if (env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)) return path.join(env.XDG_DATA_HOME, 'slassgear');
  return path.join(os.homedir(), '.local', 'share', 'slassgear');
}

/** An uninstalled tool is left out; one on a disk that is not connected is not. */
function listTools(root) {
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
    if (!connected && fs.existsSync(path.dirname(path.dirname(row.path)))) continue;
    tools.push({ app: row.app, version: String(row.versions?.[0]?.version ?? ''), path: row.path, lock: row.lock, connected });
  }
  return tools.sort((a, b) => a.app.localeCompare(b.app));
}

function isAppImage(file) {
  if (!file.endsWith('.AppImage')) return false;
  const head = Buffer.alloc(11), handle = fs.openSync(file, 'r');
  try {
    fs.readSync(handle, head, 0, 11, 0);
  } finally {
    fs.closeSync(handle);
  }
  return head.subarray(8, 10).toString('latin1') === 'AI';
}

/**
 * The tool's component lock. That of an AppImage is only in reach while the tool runs,
 * so it is taken out of the file once per version and kept in `cache`.
 */
async function lockOf(tool, cache) {
  if (fs.existsSync(tool.lock)) return tool.lock;
  const inside = /[\\/](resources[\\/].+)$/.exec(tool.lock)?.[1];
  if (!tool.connected || !inside || !isAppImage(tool.path)) throw problem('tool.lockMissing', `${tool.lock} is missing`);
  const { size, mtimeMs } = fs.statSync(tool.path);
  const kept = path.join(cache, `${tool.app}-${size}-${Math.round(mtimeMs)}.json`);
  if (fs.existsSync(kept)) return kept;
  fs.mkdirSync(cache, { recursive: true });
  const temp = fs.mkdtempSync(path.join(cache, '.unpack-'));
  try {
    // The runtime at the front of the file does this. The tool itself is not started.
    await new Promise((resolve, reject) => execFile(tool.path, ['--appimage-extract', inside], { cwd: temp, timeout: 60_000 },
      error => (error ? reject(problem('tool.lockMissing', String(error))) : resolve())));
    const file = path.join(temp, 'squashfs-root', inside);
    if (!fs.existsSync(file)) throw problem('tool.lockMissing', `${inside} is not in ${tool.path}`);
    for (const old of fs.readdirSync(cache)) if (old.startsWith(`${tool.app}-`) && old.endsWith('.json')) fs.rmSync(path.join(cache, old));
    fs.renameSync(file, kept);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return kept;
}

/** The features that this platform has. kakunouko itself checks the file strictly. */
function featuresOf(lockFile, platform = process.platform === 'win32' ? 'windows-x64' : 'linux-x64') {
  const { components = [], features = [] } = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const here = new Set(components.filter(c => c.platform === platform || c.platform === 'any').map(c => c.id));
  return features.filter(f => f.components.every(id => here.has(id))).map(f => f.id);
}

/** A program that runs cannot be opened for writing. Nothing is written. */
function isRunning(program) {
  try {
    fs.closeSync(fs.openSync(program, 'r+'));
  } catch (error) {
    return error.code === 'EBUSY' || error.code === 'ETXTBSY';
  }
  return false;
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

module.exports = { problem, sharedRoot, listTools, lockOf, featuresOf, isRunning, targetOf, cleanEnvironment };
