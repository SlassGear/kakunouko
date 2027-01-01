// For the CI of a tool: what the user keeps in the program folder survives the update from a published version and
// uninstalling. Installs into the current user's account on Windows.
//   node check-installer.mjs <new setup.exe> [<older setup.exe>…]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MINE = ['songs/我的 歌.mp3', 'Models/model.safetensors', 'notes.txt', 'resources/mine.bin', 'resources/models/m.gguf', 'resources/studio/models/deep/x.safetensors', 'locales/mine.txt'].map(file => path.normalize(file));
const all = folder => (existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter(row => !row.isDirectory()).map(row => path.relative(folder, path.join(row.parentPath, row.name))).sort() : []);
const same = (folder, when) => { for (const file of MINE) assert.equal(readFileSync(path.join(folder, file), 'utf8'), `mine ${file}`, `${file} ${when}`); };
/** NSIS takes the rest of the line after /D= as it is. */
function run(file, args) {
  const answer = spawnSync(file, args, { windowsVerbatimArguments: true, stdio: 'inherit', timeout: 300_000 });
  if (answer.error) throw answer.error;
  assert.equal(answer.status, 0, `${path.basename(file)} ended with ${answer.status}`);
}

if (process.platform !== 'win32') throw new Error('This check needs Windows');
const [latest, ...older] = process.argv.slice(2).map(file => path.resolve(file));
if (!latest) throw new Error('Usage: check-installer.mjs <new setup.exe> [<older setup.exe>…]');
const temp = mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'installer-'));
for (const [i, first] of [...older, latest].entries()) {
  const folder = path.join(temp, String(i), '我的 Tool');
  run(first, ['/S', `/D=${folder}`]);
  for (const file of MINE) { mkdirSync(path.dirname(path.join(folder, file)), { recursive: true }); writeFileSync(path.join(folder, file), `mine ${file}`); }
  run(latest, ['/S', '--updated']);
  same(folder, 'after the update');
  // Anything here came with the older version, but installer/earlier-files.txt does not name it.
  assert.deepEqual(all(path.dirname(folder)).filter(file => file.includes('(kept files)')), []);
  const uninstaller = readdirSync(folder).find(name => /^Uninstall .+\.exe$/.test(name));
  run(path.join(folder, uninstaller), ['/currentuser', '/S']);
  for (const end = Date.now() + 120_000; existsSync(path.join(folder, uninstaller));) { // It goes on in a copy of itself.
    if (Date.now() > end) throw new Error('It was not uninstalled in time');
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await new Promise(resolve => setTimeout(resolve, 3000));
  same(folder, 'after uninstalling');
  assert.deepEqual(all(folder), [...MINE].sort());
  console.log(`ok  from ${path.basename(first)} to ${path.basename(latest)} and out`);
}
rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
