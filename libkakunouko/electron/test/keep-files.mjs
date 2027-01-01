// Real installers of a tiny program: whatever the user keeps in its folder survives updates and uninstalling, also when the
// installed version would delete it. Installs into the current user's account on Windows, so it is for CI.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url), electron = path.dirname(import.meta.dirname);
const temp = mkdtempSync(path.join(process.env.TEST_TEMP ?? process.env.RUNNER_TEMP ?? os.tmpdir(), 'keep-')), at = (...parts) => path.join(temp, ...parts);
const NAME = 'Keep Test', EXE = `${NAME}.exe`, UNINSTALL = `Uninstall ${EXE}`;
if (process.platform !== 'win32' && !process.env.COMPILE_ONLY) throw new Error('This test needs Windows');
/** NSIS takes the rest of the line after /D= as it is. Returns the exit code. */
function run(file, args) {
  const answer = spawnSync(file, args, { windowsVerbatimArguments: true, stdio: 'inherit', timeout: 120_000 });
  if (answer.error) throw answer.error;
  return answer.status;
}
const write = (file, text = path.basename(file)) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const until = async (what, ready) => { for (const end = Date.now() + 60_000; !await ready();) { if (Date.now() > end) throw new Error(`Not in time: ${what}`); await new Promise(resolve => setTimeout(resolve, 200)); } };

write(at('app/go.mod'), 'module keep\n');
write(at('app/main.go'), 'package main\n\nimport "time"\n\nfunc main() { time.Sleep(time.Hour) }\n');
execFileSync('go', ['build', '-ldflags', '-s -w', '-o', at('app.exe'), '.'], { cwd: at('app'), stdio: 'inherit', env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' } });
const PACKED = version => ['ffmpeg.dll', 'locales/en.pak', 'resources/app.asar', 'resources/studio/a.txt', 'resources/studio/sub/部件 b.txt', `resources/studio/only-${version}.txt`];

write(at('project/installer/earlier-files.txt'), ['# from 1.0.0 until 1.0.0', ...PACKED('1.0.0'), EXE, ''].join('\n'));
write(at('fails/main.go'), 'package main\n\nimport "os"\n\nfunc main() { os.Exit(3) }\n');
write(at('fails/go.mod'), 'module fails\n');
execFileSync('go', ['build', '-o', at('fails.exe'), '.'], { cwd: at('fails'), stdio: 'inherit', env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' } });

/** Version 1.0.0 is made like those from before: its uninstaller empties the folder. */
async function build(version) {
  const folder = at('unpacked', version), old = version === '1.0.0';
  for (const file of PACKED(version)) write(path.join(folder, file), `${version} ${file}`);
  write(path.join(folder, EXE), readFileSync(at('app.exe')));
  if (!old) await require('../nsis/installed-files.cjs')({ appOutDir: folder, electronPlatformName: 'win32', packager: { projectDir: at('project') } });
  write(at('project/package.json'), JSON.stringify({ name: 'kakunouko-keep-test', version, main: 'main.cjs', author: 'SlassGear', description: 'test', build: {
    appId: 'io.github.slassgear.kakunouko-keep-test', productName: NAME, artifactName: 'Keep-${version}.${ext}', electronVersion: '45.5.0', npmRebuild: false,
    directories: { output: at('out') }, win: { target: ['nsis'], signAndEditExecutable: false },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, differentialPackage: false, ...(old ? {} : { include: path.join(electron, 'nsis/keep-files.nsh') }) } } }));
  execFileSync(process.execPath, [require.resolve('electron-builder/cli.js'), '--win', '--x64', '--publish', 'never', '--project', at('project'), '--prepackaged', folder],
    { stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
}
for (const version of ['1.0.0', '2.0.0', '3.0.0']) await build(version);

const setup = (version, ...args) => run(at('out', `Keep-${version}.exe`), ['/S', ...args]);
const MINE = ['songs/我的 歌.mp3', 'songs/deep/er/b.mp3', 'notes.txt', 'Models/model.safetensors', 'resources/mine.bin', 'resources/studio/sub/mine.txt', 'resources/models/m.bin', 'locales/mine.pak'];
const addMine = (folder, more = []) => { for (const file of [...MINE, ...more]) write(path.join(folder, file), `mine ${file}`); mkdirSync(path.join(folder, 'empty'), { recursive: true }); chmodSync(path.join(folder, 'notes.txt'), 0o444); };
const all = folder => (existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter(row => !row.isDirectory()).map(row => path.relative(folder, path.join(row.parentPath, row.name)).replaceAll('\\', '/')).sort() : []);
const kept = (folder, files = MINE) => { for (const file of files) assert.equal(readFileSync(path.join(folder, file), 'utf8'), `mine ${file}`); assert.ok(existsSync(path.join(folder, 'empty')), 'an empty folder of the user'); };
/** Exactly this version and what is the user's are there, and nothing is left next to the folder. */
function holds(folder, version, mine = MINE) {
  const own = [...PACKED(version), EXE, UNINSTALL, ...(version === '1.0.0' ? [] : ['resources/installed-files.txt', 'resources/earlier-files.txt'])];
  assert.deepEqual(all(folder).filter(file => !['resources/elevate.exe', 'uninstallerIcon.ico'].includes(file)), [...own, ...mine].sort());
  for (const file of PACKED(version)) assert.equal(readFileSync(path.join(folder, file), 'utf8'), `${version} ${file}`);
  if (mine.length) kept(folder, mine);
  assert.deepEqual(readdirSync(path.dirname(folder)).filter(name => name.includes('(kept files)')), []);
}
const entries = () => ['HKCU', 'HKLM'].filter(root => spawnSync('reg', ['query', `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, '/s', '/f', NAME, '/d', '/reg:64'], { encoding: 'utf8' }).stdout.includes(UNINSTALL));
/** Like Windows does it. The uninstaller goes on in a copy of itself. */
async function uninstall(folder, ...args) {
  run(path.join(folder, UNINSTALL), [...args, '/S']);
  await until('uninstalled', () => !existsSync(path.join(folder, UNINSTALL)) && entries().length === 0);
}
const beside = (folder, number = 1) => `${folder} (kept files) ${number}`;
const say = text => console.log(`ok  ${text}`);
const only = process.argv.slice(2);
async function scenario(name, act) {
  if (process.env.COMPILE_ONLY || only.length && !only.some(part => name.includes(part))) return;
  const folder = at(name.replaceAll(/\W+/g, '-'), '我的 Keep Test');
  mkdirSync(path.dirname(folder), { recursive: true });
  await act(folder, `/D=${folder}`);
  say(name);
}

await scenario('an empty folder is gone in the end', async (folder, into) => {
  assert.equal(setup('2.0.0', into), 0);
  holds(folder, '2.0.0', []);
  write(path.join(folder, 'resources/studio/sub/__pycache__/x.pyc'));
  await uninstall(folder, '/currentuser');
  await until('the folder is gone', () => !existsSync(folder));
});

await scenario('from the old uninstaller to the new one, back and out', async (folder, into) => {
  assert.equal(setup('1.0.0', into), 0);
  addMine(folder);
  assert.equal(setup('2.0.0', '--updated'), 0);
  holds(folder, '2.0.0');
  assert.equal(setup('3.0.0', '--updated'), 0);
  holds(folder, '3.0.0');
  assert.equal(setup('1.0.0', '--updated'), 0); // Going back. Only the old uninstaller is a danger, not the old installer.
  holds(folder, '1.0.0');
  assert.equal(setup('3.0.0'), 0);
  holds(folder, '3.0.0');
  assert.notEqual(run(path.join(folder, UNINSTALL), ['/currentuser', '/S', '--delete-app-data', `_?=${folder}`]), 0);
  holds(folder, '3.0.0');
  await uninstall(folder, '/currentuser');
  kept(folder);
  assert.deepEqual(all(folder), [...MINE].sort());
});

for (const version of ['1.0.0', '2.0.0']) await scenario(`a program or file in use stops ${version} from being replaced`, async (folder, into) => {
  assert.equal(setup(version, into), 0);
  addMine(folder);
  const program = spawn(path.join(folder, EXE), [], { stdio: 'ignore' });
  await new Promise(resolve => program.once('spawn', resolve));
  assert.notEqual(setup('3.0.0'), 0);
  assert.equal(program.exitCode ?? program.signalCode, null, 'nobody ends it');
  program.kill();
  await new Promise(resolve => program.once('close', resolve));
  holds(folder, version);
  const holder = spawn('powershell', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'None'); Write-Output held; Start-Sleep 600"],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, HELD: path.join(folder, 'resources/app.asar') } });
  await new Promise(resolve => holder.stdout.once('data', resolve));
  assert.notEqual(setup('3.0.0', '--updated'), 0);
  if (version !== '1.0.0') assert.notEqual(run(path.join(folder, UNINSTALL), ['/currentuser', '/S', `_?=${folder}`]), 0);
  holder.kill();
  await new Promise(resolve => holder.once('close', resolve));
  holds(folder, version);
  assert.equal(setup('3.0.0'), 0);
  holds(folder, '3.0.0');
  await uninstall(folder, '/currentuser');
  kept(folder);
});

await scenario('what an update left running is ended', async (folder, into) => {
  assert.equal(setup('1.0.0', into), 0);
  addMine(folder);
  const program = spawn(path.join(folder, EXE), [], { stdio: 'ignore' });
  await new Promise(resolve => program.once('spawn', resolve));
  assert.equal(setup('3.0.0', '--updated'), 0);
  holds(folder, '3.0.0');
  await uninstall(folder, '/currentuser');
});

await scenario('where it goes by itself', async () => {
  const folder = path.join(process.env.LOCALAPPDATA, 'Programs', NAME);
  assert.equal(setup('1.0.0'), 0);
  addMine(folder);
  for (const args of [[], [`/D=${folder}`]]) {
    assert.equal(setup('3.0.0', ...args), 0);
    holds(folder, '3.0.0');
    assert.equal(setup('1.0.0', ...args), 0);
    holds(folder, '1.0.0');
  }
  assert.equal(setup('3.0.0'), 0);
  await uninstall(folder, '/currentuser');
  kept(folder);
});

await scenario('another folder for the new version', async (folder, into) => {
  assert.equal(setup('1.0.0', into), 0);
  addMine(folder);
  const other = `${folder} 2`;
  write(path.join(other, 'songs/我的 歌.mp3'), 'another song');
  assert.equal(setup('3.0.0', `/D=${other}`), 0);
  assert.deepEqual(all(folder), [...MINE].sort());
  kept(folder);
  assert.equal(readFileSync(path.join(other, 'songs/我的 歌.mp3'), 'utf8'), 'another song');
  await uninstall(other, '/currentuser');
  assert.deepEqual(all(other), ['songs/我的 歌.mp3']);
});

await scenario('something in the way after the older version was moved', async (folder, into) => {
  const other = `${folder} 2`, song = path.join(other, 'song.mp3');
  for (const version of ['1.0.0', '2.0.0']) {
    assert.equal(setup(version, into), 0);
    if (version === '1.0.0') addMine(folder);
    write(path.join(other, EXE), readFileSync(at('app.exe')));
    write(song, 'mine');
    const program = spawn(path.join(other, EXE), [], { stdio: 'ignore' });
    await new Promise(resolve => program.once('spawn', resolve));
    assert.notEqual(setup('3.0.0', `/D=${other}`), 0);
    holds(folder, version);
    program.kill();
    await new Promise(resolve => program.once('close', resolve));
    assert.deepEqual(all(other), [EXE, 'song.mp3']);
  }
  await uninstall(folder, '/currentuser');
  kept(folder);
});

await scenario('an update from within the tool says what is in the way', async (folder, into) => {
  const powershell = (text, env) => execFileSync('powershell', ['-NoProfile', '-Command', text], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
  assert.equal(setup('1.0.0', into), 0);
  addMine(folder);
  const holder = spawn('powershell', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Read'); Write-Output held; Start-Sleep 600"],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, HELD: path.join(folder, 'songs/我的 歌.mp3') } }); // As a player does.
  await new Promise(resolve => holder.stdout.once('data', resolve));
  const installer = spawn(at('out/Keep-3.0.0.exe'), ['/S', '--updated', '--force-run'], { stdio: 'ignore' }), code = new Promise(resolve => installer.once('close', resolve));
  await until('there is a window', () => powershell(`(Get-Process -Id ${installer.pid}).MainWindowHandle -ne 0`) === 'True');
  powershell(`(Get-Process -Id ${installer.pid}).CloseMainWindow()`); // Like Cancel.
  assert.notEqual(await code, 0);
  const running = () => powershell('@(Get-Process | ? { $_.Path -eq $env:PROGRAM }).Count', { PROGRAM: realpathSync.native(path.join(folder, EXE)) }) === '1';
  await until('the older version runs again', running);
  execFileSync('taskkill', ['/F', '/IM', EXE], { stdio: 'ignore' });
  holder.kill();
  await new Promise(resolve => holder.once('close', resolve));
  holds(folder, '1.0.0');
  assert.equal(setup('3.0.0'), 0);
  holds(folder, '3.0.0');
  await uninstall(folder, '/currentuser');
});

await scenario('an installer that was interrupted before it wrote the uninstaller', async (folder, into) => {
  assert.equal(setup('2.0.0', into), 0);
  addMine(folder);
  unlinkSync(path.join(folder, UNINSTALL));
  assert.equal(setup('3.0.0', into), 0);
  holds(folder, '3.0.0');
  await uninstall(folder, '/currentuser');
  kept(folder);
});

await scenario('another tool in the chosen folder', async (folder, into) => {
  write(path.join(folder, 'Other.exe'), 'other');
  write(path.join(folder, 'resources/installed-files.txt'), Buffer.from('Other.exe\n', 'utf16le'));
  assert.equal(setup('3.0.0', into), 0);
  assert.equal(readFileSync(path.join(folder, 'Other.exe'), 'utf8'), 'other');
  await uninstall(folder, '/currentuser');
});

await scenario('an installer that was interrupted', async (folder, into) => {
  assert.equal(setup('1.0.0', into), 0);
  addMine(folder);
  renameSync(folder, beside(folder)); // Ended after the first step.
  write(path.join(beside(folder), 'earlier-version.tmp'), '');
  write(path.join(folder, 'songs/我的 歌.mp3'), 'the same name'); // Nothing is replaced by anything.
  assert.equal(setup('3.0.0', into), 0);
  const rest = MINE.filter(file => file !== 'songs/我的 歌.mp3');
  kept(folder, rest);
  assert.equal(readFileSync(path.join(folder, 'songs/我的 歌.mp3'), 'utf8'), 'the same name');
  assert.deepEqual(all(beside(folder)), ['songs/我的 歌.mp3']);
  await uninstall(folder, '/currentuser');
  kept(folder, rest);
});

for (const version of ['1.0.0', '2.0.0']) await scenario(`a file of the user with a name that only the version after ${version} has`, async (folder, into) => {
  const theirs = 'resources/studio/only-3.0.0.txt', list = 'resources/studio/only-1.0.0.txt';
  assert.equal(setup(version, into), 0);
  addMine(folder, version === '1.0.0' ? [theirs] : [theirs, list]);
  for (let turn = 0; turn < 2; turn++) { // Also when the next installer finds what the first had to leave.
    assert.equal(setup('3.0.0'), 0);
    kept(folder);
    assert.equal(readFileSync(path.join(folder, theirs), 'utf8'), `3.0.0 ${theirs}`);
    assert.deepEqual(all(beside(folder)), [theirs]);
    assert.equal(readFileSync(path.join(beside(folder), theirs), 'utf8'), `mine ${theirs}`);
    if (version !== '1.0.0') assert.equal(readFileSync(path.join(folder, list), 'utf8'), `mine ${list}`);
  }
  await uninstall(folder, '/currentuser');
  kept(folder);
});

await scenario('into a folder with content, and again after uninstalling', async (folder, into) => {
  const theirs = 'resources/studio/a.txt';
  addMine(folder, [theirs]);
  for (let turn = 0; turn < 2; turn++) {
    assert.equal(setup('3.0.0', into), 0);
    kept(folder);
    assert.equal(readFileSync(path.join(folder, theirs), 'utf8'), `3.0.0 ${theirs}`);
    assert.equal(readFileSync(path.join(turn ? folder : beside(folder), turn ? 'notes.txt' : theirs), 'utf8'), `mine ${turn ? 'notes.txt' : theirs}`);
    await uninstall(folder, '/currentuser');
    kept(folder);
  }
});

await scenario('an installer that was interrupted after the older version was uninstalled', async (folder, into) => {
  assert.equal(setup('1.0.0', into), 0);
  addMine(folder);
  const [, id] = /Uninstall\\([^\\\r\n]+)\r?\n/.exec(spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', UNINSTALL, '/d'], { encoding: 'utf8' }).stdout);
  renameSync(folder, beside(folder));
  write(path.join(beside(folder), 'earlier-version.tmp'), '');
  execFileSync('reg', ['add', `HKCU\\Software\\${id} kept files`, '/v', realpathSync.native(path.dirname(folder)) + path.sep + path.basename(folder), '/d', '1', '/f']);
  const away = 'Q:\\away\\Deck';
  execFileSync('reg', ['add', `HKCU\\Software\\${id} kept files`, '/v', away, '/d', '1', '/f']);
  for (const key of [`HKCU\\Software\\${id}`, `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${id}`]) execFileSync('reg', ['delete', key, '/f']);
  const usual = path.join(process.env.LOCALAPPDATA, 'Programs', NAME);
  assert.equal(setup('3.0.0'), 0); // Nobody tells it where the older one was.
  assert.ok(existsSync(path.join(usual, EXE)));
  kept(folder);
  assert.deepEqual(all(folder), [...MINE].sort());
  assert.ok(!existsSync(beside(folder)));
  const noted = spawnSync('reg', ['query', `HKCU\\Software\\${id} kept files`], { encoding: 'utf8' }).stdout;
  assert.ok(noted.includes(away) && !noted.includes(path.basename(path.dirname(folder))), noted); // That disk may come back.
  execFileSync('reg', ['delete', `HKCU\\Software\\${id} kept files`, '/f']);
  await uninstall(usual, '/currentuser');
});

for (const version of ['1.0.0', '2.0.0']) await scenario(`the uninstaller of ${version} fails`, async (folder, into) => {
  assert.equal(setup(version, into), 0);
  addMine(folder);
  const real = readFileSync(path.join(folder, UNINSTALL));
  writeFileSync(path.join(folder, UNINSTALL), readFileSync(at('fails.exe')));
  assert.notEqual(setup('3.0.0'), 0);
  holds(folder, version);
  writeFileSync(path.join(folder, UNINSTALL), real);
  assert.equal(setup('3.0.0'), 0);
  holds(folder, '3.0.0');
  const list = path.join(folder, 'resources/installed-files.txt');
  renameSync(list, at('list')); // Without it nothing is deleted, and it stays in the list of Windows.
  assert.notEqual(run(path.join(folder, UNINSTALL), ['/currentuser', '/S', `_?=${folder}`]), 0);
  assert.deepEqual(entries(), ['HKCU']);
  renameSync(at('list'), list);
  holds(folder, '3.0.0');
  await uninstall(folder, '/currentuser');
  kept(folder);
});

await scenario('a link in the place of the folder, and one in it', async (folder, into) => {
  const place = at('disk', NAME), library = at('library');
  write(path.join(library, 'c.mp3'), 'mine');
  mkdirSync(place, { recursive: true });
  symlinkSync(place, folder, 'junction');
  assert.equal(setup('1.0.0', into), 0);
  addMine(place);
  symlinkSync(library, path.join(place, 'library'), 'junction');
  // One in the place of a folder that the package has too, with files of the same names.
  for (const file of ['a.mp3', '部件 b.txt']) write(at('parts', file), 'mine');
  renameSync(path.join(place, 'resources/studio/sub'), at('sub'));
  symlinkSync(at('parts'), path.join(place, 'resources/studio/sub'), 'junction');
  const rest = MINE.filter(file => !file.includes('/sub/'));
  for (const version of ['2.0.0', '3.0.0']) {
    assert.equal(setup(version), 0);
    kept(place, rest);
    assert.ok(existsSync(path.join(place, EXE)));
    for (const file of ['a.mp3', '部件 b.txt']) assert.equal(readFileSync(at('parts', file), 'utf8'), 'mine');
    assert.ok(lstatSync(path.join(beside(place), 'resources/studio/sub')).isSymbolicLink());
    assert.ok(lstatSync(folder).isSymbolicLink());
    assert.equal(readFileSync(path.join(folder, 'library/c.mp3'), 'utf8'), 'mine');
  }
  await uninstall(folder, '/currentuser');
  kept(place, rest);
  assert.equal(readFileSync(path.join(library, 'c.mp3'), 'utf8'), 'mine');
});

await scenario('for all users', async (folder, into) => {
  assert.equal(setup('1.0.0', '/allusers', into), 0);
  assert.deepEqual(entries(), ['HKLM']);
  addMine(folder);
  assert.equal(setup('2.0.0', '--updated'), 0);
  assert.deepEqual(entries(), ['HKLM']);
  holds(folder, '2.0.0');
  assert.equal(setup('3.0.0', '/allusers'), 0);
  holds(folder, '3.0.0');
  await uninstall(folder, '/allusers');
  kept(folder);
  assert.deepEqual(all(folder), [...MINE].sort());
});

// What the tools run on their own installers.
if (!process.env.COMPILE_ONLY && !only.length) execFileSync(process.execPath, [path.join(electron, 'nsis/check-installer.mjs'), at('out/Keep-3.0.0.exe'), at('out/Keep-1.0.0.exe'), at('out/Keep-2.0.0.exe')], { stdio: 'inherit' });

rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
