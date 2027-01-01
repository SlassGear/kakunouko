// electron-builder's afterPack: writes down what the Windows package puts into the program folder.
// keep-files.nsh deletes by this list, so whatever else is there stays.
const fs = require('node:fs');
const path = require('node:path');

const LIST = 'resources\\installed-files.txt';
/** Written after this ran. */
const LATER = [LIST, 'resources\\app-update.yml', 'resources\\elevate.exe'];

/** All below `folder`, with backslashes. */
const filesIn = (folder, before = '') => fs.readdirSync(folder, { withFileTypes: true }).flatMap(row =>
  (row.isDirectory() ? filesIn(path.join(folder, row.name), `${before}${row.name}\\`) : [before + row.name]));

/** Files first, then the folders from the inside out, which end with a backslash. */
function listOf(files) {
  const folders = new Set();
  for (const file of files) for (let at = file.lastIndexOf('\\'); at > 0; at = file.lastIndexOf('\\', at - 1)) folders.add(file.slice(0, at + 1));
  const depth = name => name.split('\\').length;
  return [...new Set(files), ...[...folders].sort((a, b) => depth(b) - depth(a))];
}

/**
 * `installer/earlier-files.txt` of the project, with one path in a line, names what only older versions had.
 * Without it, files of a version that had no list yet cannot be told from those of the user, and stay.
 */
module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  if (electronPlatformName !== 'win32') return;
  const earlier = path.join(packager.projectDir, 'installer/earlier-files.txt');
  const old = fs.existsSync(earlier) ? fs.readFileSync(earlier, 'utf8').split(/\r?\n/).filter(Boolean).map(line => line.replaceAll('/', '\\')) : [];
  const files = [...filesIn(appOutDir), ...LATER, ...old];
  const wrong = files.find(file => /^[\\.]|[:*?"<>|\r\n]|\\\.{0,2}(\\|$)/.test(file) || file.length > 240);
  if (wrong !== undefined) throw new Error(`The installer cannot handle this name: ${wrong}`);
  fs.writeFileSync(path.join(appOutDir, ...LIST.split('\\')), `${listOf(files).join('\n')}\n`, 'utf16le');
};
