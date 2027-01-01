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

/** Whether the uninstaller of this version was built with nsis/keep-files.nsh: it deletes only what its list names. */
const keepsFiles = program => fs.existsSync(path.join(path.dirname(program), 'resources/installed-files.txt'));

/**
 * What the installer or uninstaller of this version would delete although somebody else put it there, as songs or models.
 * Versions without that list empty the folder. What is deeper in the folders of their packages is not seen.
 */
function foreignIn(program) {
  const folder = path.dirname(program);
  if (keepsFiles(program)) return [];
  return Object.entries(KNOWN).flatMap(([part, known]) => (fs.existsSync(path.join(folder, part)) ? fs.readdirSync(path.join(folder, part), { withFileTypes: true }) : []).filter(row => {
    const name = row.name.toLowerCase();
    return !known(name, row) && !(!part && row.isFile() && name === path.basename(program).toLowerCase());
  }).map(row => path.join(folder, part, row.name)));
}

/** An update must not begin then. The installer of the new version may not protect them yet. */
function mustBeOwn(program) {
  const files = process.platform === 'win32' ? foreignIn(program) : [];
  if (files.length) throw Object.assign(new Error(files.join('\n')), { key: 'update.inside', values: { path: path.dirname(program), names: files.map(file => path.basename(file)).join(', ') } });
}

module.exports = { keepsFiles, foreignIn, mustBeOwn };
