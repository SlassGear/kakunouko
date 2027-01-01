// What is in the folder of an installed program on Windows that did not come with it.
const fs = require('node:fs');
const path = require('node:path');

/** What Electron's package and the installer put next to a program, and what Windows itself adds. */
const FILES = /^(uninstall .+\.exe|.+\.(dll|pak)|icudtl\.dat|(v8_context_)?snapshot(_blob)?\.bin|vk_swiftshader_icd\.json|chrome_crashpad_handler\.exe|version|license(\.electron)?\.txt|licenses\.chromium\.html|uninstallericon\.ico|desktop\.ini|thumbs\.db)$/;
/** By folder: whether an entry came with the program. A tool may bring any file in `resources`, but only these folders. */
const KNOWN = {
  '': (name, row) => (row.isDirectory() ? ['resources', 'locales'].includes(name) : row.isFile() && FILES.test(name)),
  locales: (name, row) => row.isFile() && name.endsWith('.pak'),
  resources: (name, row) => (row.isDirectory() ? ['studio', 'bin', 'app.asar.unpacked', 'app'].includes(name) : row.isFile()),
};
/** Written by the installer, Windows or Python, so no list has them. */
const LATER = /^(uninstall [^\\]+\.exe|uninstallericon\.ico|resources\\(app-update\.yml|elevate\.exe)|(.+\\)?(desktop\.ini|thumbs\.db))$/;

const listIn = (folder, name) => { try { return fs.readFileSync(path.join(folder, 'resources', name), 'utf16le').split('\n').filter(Boolean); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };

/** Whether the uninstaller of this version was built with nsis/keep-files.nsh: it deletes only what its list names. */
const keepsFiles = program => fs.existsSync(path.join(path.dirname(program), 'resources/installed-files.txt'));

/** Whether `version`, in the place of this one, would bring an uninstaller that empties the folder. */
function empties(program, version) {
  const until = /^# from \S+ until (\d+)\.(\d+)\.(\d+)$/.exec(listIn(path.dirname(program), 'earlier-files.txt')[0] ?? '')?.slice(1);
  const wanted = until && /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')?.slice(1);
  if (!wanted) return false;
  const at = wanted.findIndex((part, i) => part !== until[i]);
  return at < 0 || Number(wanted[at]) < Number(until[at]);
}

/** All below `folder` that `names` does not have, in lower case and with backslashes. A folder without any of ours stands for itself. */
function besides(folder, names) {
  const folders = new Set([...names].flatMap(name => { const parts = name.split('\\'); return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('\\')); }));
  const look = (at, before) => fs.readdirSync(at, { withFileTypes: true }).flatMap(row => {
    const file = path.join(at, row.name), name = before + row.name.toLowerCase();
    if (!row.isDirectory()) return names.has(name) || LATER.test(name) || /(^|\\)__pycache__\\[^\\]+\.pyc$/.test(name) ? [] : [file];
    return folders.has(name) || row.name === '__pycache__' ? look(file, `${name}\\`) : [file];
  });
  return look(folder, '');
}

/**
 * What the uninstaller of this version would delete although somebody else put it there, as songs or models.
 * Versions without a list of their own empty the folder. `shipped` has the paths of what those versions brought;
 * without it, what is deeper in the folders of their packages is not seen. With `version`, as if that one were installed.
 */
function foreignIn(program, { shipped, version } = {}) {
  const folder = path.dirname(program);
  if (keepsFiles(program)) {
    return empties(program, version) ? besides(folder, new Set(listIn(folder, 'installed-files.txt').map(name => name.toLowerCase()))) : [];
  }
  if (shipped) return besides(folder, new Set(shipped.map(name => name.replaceAll('/', '\\').toLowerCase())));
  return Object.entries(KNOWN).flatMap(([part, known]) => (fs.existsSync(path.join(folder, part)) ? fs.readdirSync(path.join(folder, part), { withFileTypes: true }) : []).filter(row => {
    const name = row.name.toLowerCase();
    return !known(name, row) && !(!part && row.isFile() && name === path.basename(program).toLowerCase());
  }).map(row => path.join(folder, part, row.name)));
}

/** Another version must not take its place then. It may not protect them, now or when it is uninstalled. */
function mustBeOwn(program, options) {
  const files = process.platform === 'win32' ? foreignIn(program, options) : [];
  if (files.length) throw Object.assign(new Error(files.join('\n')), { key: 'update.inside', values: { path: path.dirname(program), names: files.slice(0, 10).map(file => path.relative(path.dirname(program), file)).join(', ') } });
}

module.exports = { keepsFiles, foreignIn, mustBeOwn };
