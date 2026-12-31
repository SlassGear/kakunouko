// Uninstalling a tool. The uninstaller of a tool deletes its whole folder and ends the tool if it runs,
// so everything that could be lost is looked at right before.
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { problem, targetOf, cleanEnvironment } = require('./tools.cjs');

const windows = process.platform === 'win32';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const same = (a, b) => path.relative(a, b) === '';
const uninstallerOf = program => path.join(path.dirname(program), `Uninstall ${path.basename(program)}`);

/**
 * How `program` can be uninstalled: `quiet` and `wizard` run its own uninstaller, `trash` moves the one file,
 * and `manual` is up to the user. `entries` is what Windows was told; the uninstaller deletes the folder named there.
 */
function wayOf(program, entries = []) {
  if (!targetOf(program)) return 'manual';
  if (!windows) return fs.lstatSync(program, { throwIfNoEntry: false })?.isFile() ? 'trash' : 'manual';
  const known = entries.filter(entry => same(entry.path, program));
  if (known.length !== 1 || !known[0].folder || !same(known[0].folder, path.dirname(program))) return 'manual';
  return known[0].all ? 'wizard' : 'quiet';
}

/** What belongs to the program: its folder, or only the file where nothing says that the folder is its own. */
function ownPart(program) {
  const folder = path.dirname(program);
  return targetOf(program) !== 'linux-x64-appimage' && (windows && targetOf(program) || fs.existsSync(path.join(folder, 'resources'))) ? folder : program;
}

/** The real place, also of something that does not exist yet. */
function realOf(place) {
  const rest = [];
  for (let at = path.resolve(place); ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest);
    } catch (error) {
      if (path.dirname(at) === at) return path.resolve(place);
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; // Nobody knows where it leads.
      rest.unshift(path.basename(at));
    }
  }
}

/** Those of `places` that would be deleted with `folder`, by their name or by where they really are. */
function insideOf(folder, places) {
  const within = (base, place) => { const way = path.relative(base, place); return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way); };
  const real = realOf(folder);
  return [...new Set(places)].filter(place => within(path.resolve(folder), path.resolve(place)) || within(real, realOf(place)));
}

/** A folder stands for all in it, by the names alone. */
const outermost = places => places.filter((place, i) => !places.some((other, j) => { const way = path.relative(other, place); return way === '' ? j < i : way.split(path.sep)[0] !== '..' && !path.isAbsolute(way); }));

/** Links in the folder lead to things that are not the tool's. Nobody should find out what the uninstaller does with them. */
function linksIn(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(row => {
    const file = path.join(folder, row.name);
    return row.isSymbolicLink() ? [file] : row.isDirectory() ? linksIn(file) : [];
  });
}

/** What Electron's package and its installer put next to a program on Windows, and what Windows itself adds. */
const FOLDERS = ['resources', 'locales'], FILES = [/^uninstall .+\.exe$/, /\.(dll|pak)$/, /^(icudtl\.dat|(v8_context_)?snapshot(_blob)?\.bin|v8_context_snapshot\.bin|snapshot_blob\.bin|vk_swiftshader_icd\.json|chrome_crashpad_handler\.exe|version|license(\.electron)?\.txt|licenses\.chromium\.html|uninstallericon\.ico|desktop\.ini|thumbs\.db)$/];
/** What somebody else put into the folder of a program, as songs, models or another tool. */
function foreignIn(program) {
  const own = [path.basename(program), path.basename(uninstallerOf(program))].map(name => name.toLowerCase());
  const known = row => { const name = row.name.toLowerCase(); return row.isDirectory() ? FOLDERS.includes(name) : row.isFile() && (own.includes(name) || FILES.some(one => one.test(name))); };
  return fs.readdirSync(path.dirname(program), { withFileTypes: true }).filter(row => !known(row)).map(row => path.join(path.dirname(program), row.name));
}

/** What the uninstaller could not delete, as files that something else has open: the folder, or '' without any. */
function leftOf(folder) {
  try {
    fs.rmdirSync(folder); // Only if it is empty.
    return '';
  } catch (error) {
    return error.code === 'ENOENT' ? '' : folder;
  }
}

/** The first process copies itself, starts the copy and ends. The copies are named like this. */
async function uninstalling(program) {
  const lists = await Promise.all([path.basename(uninstallerOf(program)), 'Un_*', 'Au_*'].map(name => new Promise((resolve, reject) =>
    execFile('tasklist', ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${name}`], { windowsHide: true, timeout: 20_000 }, (error, out) => (error ? reject(error) : resolve(out))))));
  return lists.some(out => out.trimStart().startsWith('"'));
}

/**
 * Uninstalls `program` in the way that wayOf() said. `trash(file)` never deletes for good, and `entries()` reads
 * what Windows knows now. Resolves to false when the user closed the uninstaller without going through with it.
 */
async function remove(program, way, { trash, entries, run = spawn, working = uninstalling, limit = way === 'wizard' ? Infinity : 1_800_000, every = 1000 }) {
  const failed = detail => problem('remove.failed', detail, { path: program });
  if (way === 'trash') {
    await trash(program).catch(error => { throw failed(String(error)); });
    if (fs.existsSync(program)) throw failed('It is still there');
    return true;
  }
  if (way !== 'quiet' && way !== 'wizard') throw problem('request.unknown', way);
  const child = run(uninstallerOf(program), way === 'quiet' ? ['/currentuser', '/S'] : ['/allusers'],
    { cwd: os.tmpdir(), detached: true, stdio: 'ignore', env: cleanEnvironment() }); // Not from its own folder, which could not be deleted then.
  await new Promise((resolve, reject) => { child.once('error', error => reject(failed(String(error)))); child.once('spawn', resolve); });
  child.unref();
  const gone = async () => !fs.existsSync(program) && !(await entries()).some(entry => same(entry.path, program));
  // Slow is no failure: while the uninstaller works, nothing else may touch the tool.
  let blind = 0, quiet = 0; // Between one process and the next there may be none for a moment.
  for (const end = Date.now() + limit; Date.now() < end;) {
    await pause(every);
    if (await gone()) return true;
    quiet = await working(program).then(on => { blind = 0; return on; }, () => { blind++; return true; }) ? 0 : quiet + 1;
    if (blind > 60) break; // Nobody can tell when it ends.
    if (quiet < 5) continue;
    if (await gone() || !fs.existsSync(program)) return true;
    if (way === 'wizard') return false;
    throw failed('The uninstaller ended and the program is still there');
  }
  throw problem('remove.unfinished', 'The uninstaller did not finish in time', { path: program });
}

module.exports = { wayOf, ownPart, insideOf, linksIn, foreignIn, outermost, leftOf, remove };
