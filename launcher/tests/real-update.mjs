// Real installers, unlike the end-to-end tests: an older launcher, installed as a user does it, installs a tool
// and updates itself to the one in release/. With --live it is the last released launcher that takes what the website offers, and then updates an older
// Tape Deck, and installs and uninstalls Rift Frame. On Windows this installs into the current user's account, so it is for CI.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { _electron as electron, expect } from '@playwright/test';

const OWN = 'kakunouko-launcher', OLD = '0.0.1';
const TAPE_DECK = ['v0.4.0-preview.1', 'Tape-Deck-0.4.0-preview.1-']; // The first one that a launcher can manage.
const PREVIOUS = ['launcher-v0.1.2', 'Kakunouko-Launcher-0.1.2-']; // What users have when the next one goes online.
/** Built like the versions from before keep-files.nsh: an update or uninstalling empties the whole folder. */
const EMPTIES = { afterPack: null, nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true } };
const live = process.argv.includes('--live'), windows = process.platform === 'win32';
const here = path.dirname(import.meta.dirname), target = windows ? 'windows-x64-nsis' : 'linux-x64-appimage';
const suffix = windows ? '.exe' : '.AppImage', shots = path.join(here, 'test-screenshots');
const temp = mkdtempSync(path.join(process.env.TEST_TEMP ?? process.env.RUNNER_TEMP ?? os.tmpdir(), 'hu-'));
const at = (...parts) => path.join(temp, ...parts);
for (const name of ['home', 'site', 'apps', 't']) mkdirSync(at(name), { mode: 0o700 });
mkdirSync(shots, { recursive: true });
const env = { ...process.env, HOME: at('home'), SLASSGEAR_HOME: at('shared'), XDG_CONFIG_HOME: at('home/config'), XDG_CACHE_HOME: at('home/cache'),
  // What an update starts must not find the real screen either. An AppImage unpacks itself below TMPDIR,
  // which shows whose process it is; a short name, for sockets in there.
  XDG_RUNTIME_DIR: at('t'), XDG_SESSION_TYPE: 'x11', ...(!windows && { TMPDIR: at('t') }) };
for (const name of ['XDG_DATA_HOME', 'APPIMAGE', 'APPDIR', 'WAYLAND_DISPLAY']) delete env[name];
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const started = Date.now(), say = text => console.log(`${Math.round((Date.now() - started) / 1000)} s  ${text}`);
async function until(what, ready, seconds = 120) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 500))) if (await ready()) return say(what);
  throw new Error(`Not in time: ${what}`);
}

const pack = json(path.join(here, 'package.json')), requests = [];
const server = createServer((request, response) => {
  const file = at('site', path.basename(request.url));
  requests.push(path.basename(request.url));
  if (!existsSync(file)) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Length': statSync(file).size });
  createReadStream(file).pipe(response);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const site = `http://127.0.0.1:${server.address().port}/`;

/** What the launcher will find: the new version here, or whatever the website has. */
async function offer() {
  if (live) return (await (await fetch(json(path.join(here, 'releases.json'))[OWN][0])).json()).version;
  const name = readdirSync(path.join(here, 'release')).find(file => file.startsWith('Kakunouko-Launcher-') && file.endsWith(suffix) && file.includes(pack.version));
  cpSync(path.join(here, 'release', name), at('site', name));
  record('release.json', OWN, name, pack.version);
  return pack.version;
}

function record(to, app, name, version) {
  const files = JSON.parse(execFileSync('go', ['run', './cmd/kakunouko-release', 'installers', `${target}=${at('site', name)}`], { cwd: path.dirname(here), encoding: 'utf8' }));
  files[target].urls = [site + name];
  writeFileSync(at('site', to), JSON.stringify({ schema: 'slassgear.release', schema_version: 1, app, channel: 'site', version,
    published_at: '2026-01-01T00:00:00Z', notes: { 'zh-CN': '测试', en: 'Test' }, files, notices: [] }));
}

/** The same code with an older number, or in the clothes of a tool. Its addresses are inside the package. */
function build(folder, version, more = {}, resources = []) {
  writeFileSync(at('releases.json'), live ? readFileSync(path.join(here, 'releases.json')) : JSON.stringify({ [OWN]: [site + 'release.json'], 'tape-deck': [site + 'tool.json'] }));
  const extraResources = [...pack.build.extraResources.map(row => (row.to === 'releases.json' ? { ...row, from: at('releases.json') } : row)), ...resources];
  writeFileSync(at('build.json'), JSON.stringify({ ...pack.build, ...more, extraResources, compression: 'store', directories: { output: at(folder) }, extraMetadata: { version },
    linux: { ...pack.build.linux, target: [{ target: 'AppImage', arch: ['x64'] }] } }));
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve('electron-builder/cli.js'), '--publish', 'never', '--project', here, '--config', at('build.json')], { stdio: 'inherit' });
  return at(folder, readdirSync(at(folder)).find(file => file.endsWith(suffix)));
}

/** Installs like a user does, in a folder with a space. Returns the program. */
function install(installer, name, program) {
  const folder = at('apps', name);
  if (windows) {
    execFileSync(installer, ['/S', `/D=${folder}`], { windowsVerbatimArguments: true }); // NSIS takes the rest of the line as it is.
    return path.join(folder, program);
  }
  mkdirSync(folder);
  const file = path.join(folder, name.replaceAll(' ', '-') + suffix);
  cpSync(installer, file);
  chmodSync(file, 0o755);
  return file;
}

/** An installer that was released: `[tag, start of its name]`. */
async function released(repo, [tag, start]) {
  const name = start + (windows ? 'win-x64.exe' : 'linux-x86_64.AppImage'), answer = await fetch(`https://github.com/SlassGear/${repo}/releases/download/${tag}/${name}`);
  expect(answer.ok).toBe(true);
  await pipeline(Readable.fromWeb(answer.body), createWriteStream(at(name)));
  return at(name);
}

/** The processes that this test started, also those that an update started, by their program. */
const ours = () => readdirSync('/proc').filter(name => /^\d+$/.test(name)).map(Number)
  .filter(pid => { try { return readlinkSync(`/proc/${pid}/exe`).startsWith(temp + path.sep); } catch { return false; } });
/** One process or more for each launcher with a window. */
function running() {
  if (windows) return [...execFileSync('tasklist', ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${OWN}.exe`], { encoding: 'utf8' }).matchAll(/^"[^"]+","(\d+)"/gm)].map(match => Number(match[1]));
  return ours().filter(pid => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--type=renderer'); } catch { return false; } });
}

/** Stops what the test started, also what an update started again. */
function stopAll() {
  if (windows) {
    for (const name of [`${OWN}.exe`, 'Tape Deck.exe', 'Rift Frame.exe', 'kakunouko.exe']) try { execFileSync('taskkill', ['/F', '/T', '/IM', name], { stdio: 'ignore' }); } catch { /* It does not run. */ }
    return;
  }
  for (const pid of ours()) try { process.kill(pid, 'SIGKILL'); } catch { /* Gone. */ }
  for (const name of readdirSync(at('t')).filter(name => name.startsWith('.mount_'))) try { execFileSync('fusermount', ['-u', '-z', at('t', name)], { stdio: 'ignore' }); } catch { /* It ended itself. */ }
}

async function launch(program) {
  const app = await electron.launch({ executablePath: program, args: windows ? [] : ['--no-sandbox', '--ozone-platform=x11'], env, timeout: 60_000 });
  return { app, page: await app.firstWindow() };
}
async function open(program) {
  const launcher = await launch(program);
  await launcher.page.getByRole('navigation').waitFor();
  return launcher;
}

const INSTALLED = /^(打开|Open)$/;
/** Installs a tool with the launcher, in `folder` or where it goes by itself. Returns the program. */
async function installFrom({ app, page }, name, folder) {
  const list = page.getByRole('listitem', { name });
  await list.getByRole('button', { name: /^(安装|Install)$/ }).click({ timeout: 60_000 });
  const start = page.getByRole('button', { name: /^(安装|Install) \(/ });
  await start.waitFor({ timeout: 60_000 });
  if (folder) {
    await app.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = async () => ({ filePaths: [chosen] }); }, folder);
    await page.getByRole('button', { name: /^(更改|Change)$/ }).click();
    await expect(page.getByRole('main')).toContainText(folder);
  }
  await start.click();
  await page.getByRole('button', { name: INSTALLED }).waitFor({ timeout: 600_000 });
  const base = folder ?? (windows ? path.join(process.env.LOCALAPPDATA, 'Programs') : at('home/Applications'));
  const program = windows ? path.join(base, name, `${name}.exe`) : path.join(base, name.replaceAll(' ', '-') + suffix);
  expect(existsSync(program)).toBe(true);
  await page.screenshot({ path: path.join(shots, `real-install-${name.toLowerCase().replaceAll(' ', '-')}-${process.platform}.png`) });
  say(`${name} was installed`);
  return program;
}

const { entriesOf, registryKey } = createRequire(import.meta.url)('../lib/installs.cjs');
const entries = app => entriesOf(app, temp);
/** The shortcuts that name a tool, on the desktop and in the start menu. */
const shortcuts = name => [path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs'), path.join(process.env.USERPROFILE, 'Desktop')]
  .flatMap(folder => (existsSync(folder) ? readdirSync(folder, { recursive: true }) : [])).filter(file => path.basename(file) === `${name}.lnk`);

async function askToUninstall(page, name) {
  if (await page.getByRole('button', { name: /^(返回|Back)$/ }).count() === 0) await page.getByRole('listitem', { name }).getByRole('button', { name: /^(管理|Manage)$/ }).click({ timeout: 60_000 });
  await page.getByRole('button', { name: /^(卸载…|Uninstall…)$/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(/会保留|Kept|不属于程序|not part of the program/, { timeout: 30_000 });
  return dialog;
}
const UNINSTALL = /^(卸载|Uninstall)$/;
/** Uninstalls a closed tool, and looks whether everything is gone but what tools share, and `mine`, what the user put into its folder. */
async function uninstallFrom(page, name, app, program, mine) {
  if (windows) { expect((await entries(app)).map(entry => [entry.path, entry.all])).toEqual([[program, false]]); expect(shortcuts(name).length).toBeGreaterThan(0); }
  const dialog = await askToUninstall(page, name);
  await expect(dialog).toContainText(windows ? path.dirname(program) : program);
  await page.screenshot({ path: path.join(shots, `real-uninstall-${app}-${process.platform}.png`) });
  await dialog.getByRole('button', { name: UNINSTALL }).click({ timeout: 60_000 });
  await expect(page.getByRole('status').filter({ hasText: /已卸载|was uninstalled/ })).toBeVisible({ timeout: 150_000 });
  expect(windows ? existsSync(path.dirname(program)) && readdirSync(path.dirname(program), { recursive: true }).sort() : existsSync(program)).toEqual(mine ?? false);
  if (windows) { expect(await entries(app)).toEqual([]); expect(shortcuts(name)).toEqual([]); }
  await expect(page.getByRole('listitem', { name }).getByRole('button', { name: /^(安装|Install)$/ })).toBeVisible({ timeout: 60_000 });
  say(`${name} was uninstalled`);
}

let calls = 90_000; // Apart from the numbers of the page.
/** Windows: with models in its folder a tool is not uninstalled. */
async function keepsModels(page, name, program) {
  const inside = path.join(path.dirname(program), 'Models');
  const call = (method, params) => page.evaluate(([own, id, ...rest]) => window.launcher.call(id, own, ...rest), [OWN, ++calls, method, params])
    .then(({ result, problem }) => { expect(problem).toBeUndefined(); return result; });
  const [{ path: before }] = (await call('locations.get', {})).models;
  await call('locations.set', { kind: 'models', path: inside, keep: true });
  const dialog = await askToUninstall(page, name);
  await expect(dialog.getByRole('alert')).toContainText(inside);
  await expect(dialog.getByRole('button', { name: UNINSTALL })).toBeDisabled();
  // Nor does the main process do it when the page asks.
  const refused = () => page.evaluate(path => window.launcher.uninstall('tape-deck', { way: 'quiet', path }).then(answer => answer.problem?.key), program);
  expect(await refused()).toBe('remove.inside');
  await dialog.getByRole('button', { name: /^(取消|Cancel)$/ }).click();
  await call('locations.set', { kind: 'models', path: before, keep: false });
  rmSync(inside, { recursive: true, force: true, maxRetries: 40, retryDelay: 500 }); // Until kakunouko lets go of it.
  const songs = path.join(path.dirname(program), '我的 songs');
  mkdirSync(songs);
  await expect((await askToUninstall(page, name)).getByRole('alert')).toContainText(songs);
  expect(await refused()).toBe('remove.inside');
  await page.keyboard.press('Escape');
  rmSync(songs, { recursive: true });
  say('models and songs in its folder are in the way');
}

/** Windows, with a tool that was installed for all users: its own uninstaller opens, and closing it changes nothing. */
async function wizard(installer, launcher) {
  const folder = at('for all'), program = path.join(folder, 'Tape Deck.exe'), uninstaller = path.join(folder, 'Uninstall Tape Deck.exe');
  const opened = () => [...execFileSync('tasklist', ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq Un_*'], { encoding: 'utf8' }).matchAll(/^"[^"]+","(\d+)"/gm)].map(match => match[1]);
  execFileSync(installer, ['/S', '/allusers', `/D=${folder}`], { windowsVerbatimArguments: true });
  try {
    expect((await entries('tape-deck')).map(entry => [entry.path, entry.all])).toEqual([[program, true]]);
    const { page } = await open(launcher), dialog = await askToUninstall(page, 'Tape Deck');
    await expect(dialog).toContainText(/为所有用户安装|installed for all users/);
    await dialog.getByRole('button', { name: /^(打开卸载程序|Open the uninstaller)$/ }).click();
    await until('its own uninstaller is open', () => opened().length > 0, 30);
    await new Promise(resolve => setTimeout(resolve, 8000)); // Longer than what counts as closed.
    await expect(dialog).toContainText(/正在卸载|Uninstalling/);
    for (const pid of opened()) execFileSync('taskkill', ['/F', '/PID', pid], { stdio: 'ignore' });
    await expect(dialog).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByRole('main')).toContainText(program);
    expect(existsSync(program)).toBe(true);
    say('closing it changed nothing');
  } finally {
    stopAll();
    execFileSync(uninstaller, ['/allusers', '/S']);
    await until('the one for all users is gone', async () => !(await entries('tape-deck')).length && !existsSync(program), 60);
  }
}

let next; // An installer of the tool that keeps what the user put into its folder.
const DOWNLOAD = /^(下载更新|Download)/, INSTALL = /^(重启并安装|Restart and install)$/;
try {
  const version = await offer();
  say(`offered: ${version}`);
  if (!live) { // Before the other build, which may reuse nothing of this one.
    const tool = (folder, version, more) => build(folder, version, { appId: 'io.github.slassgear.tape-deck', productName: 'Tape Deck', artifactName: 'Tool-${version}.${ext}', win: { ...pack.build.win, executableName: 'Tape Deck' }, ...more },
      [{ from: 'components.json', to: json(path.join(here, 'catalog.json')).tools.find(row => row.app === 'tape-deck').lock.replace('resources/', '') }]);
    const first = tool('tool', '9.0.0', EMPTIES);
    cpSync(first, at('site', path.basename(first)));
    record('tool.json', 'tape-deck', path.basename(first), '9.0.0');
    if (windows) next = tool('next', '9.1.0');
  }
  const launcher = install(live ? await released('kakunouko', PREVIOUS) : build('old', OLD, EMPTIES), 'My Launcher', `${OWN}.exe`);
  say(`installed ${live ? PREVIOUS[0] : OLD}`);
  if (!live) {
    const first = await open(launcher), userData = await first.app.evaluate(({ app }) => app.getPath('userData'));
    const program = await installFrom(first, 'Tape Deck', at('我的 tools'));
    if (!windows) expect(readFileSync(program).equals(readFileSync(at('site/Tool-9.0.0.AppImage')))).toBe(true);
    // Its list was taken out at once, or cleaning would not know what it needs.
    if (!windows) await until('its list is there', () => existsSync(path.join(userData, 'locks')) && readdirSync(path.join(userData, 'locks')).some(name => /^tape-deck-\d+-\d+\.json$/.test(name)), 20);
    stopAll();
    await new Promise(resolve => setTimeout(resolve, 1000));
    if (windows) rmSync(path.join(userData, 'installed.json')); // Windows itself knows of it.
    const again = await open(launcher);
    await again.page.getByRole('listitem', { name: 'Tape Deck' }).getByRole('button', { name: /^(管理|Manage)$/ }).click({ timeout: 60_000 });
    await expect(again.page.getByRole('main')).toContainText('9.0.0');
    await expect(again.page.getByRole('main')).toContainText(program);
    say('it is still known');
    if (windows) {
      await keepsModels(again.page, 'Tape Deck', program);
      const mine = ['resources\\models', 'resources\\models\\m.bin', '我的 songs', '我的 songs\\a.mp3'];
      for (const file of [mine[1], mine[3]]) { mkdirSync(path.dirname(path.join(path.dirname(program), file)), { recursive: true }); writeFileSync(path.join(path.dirname(program), file), file); }
      // By hand, and with the old uninstaller, which empties the folder.
      execFileSync(next, ['/S']);
      for (const file of [mine[1], mine[3]]) expect(readFileSync(path.join(path.dirname(program), file), 'utf8')).toBe(file);
      // The old one was made up here, so no list names the one file that the launcher does not have. It is not deleted either.
      const rest = `${path.dirname(program)} (kept files) 1`, lock = json(path.join(here, 'catalog.json')).tools.find(row => row.app === 'tape-deck').lock;
      expect(readdirSync(rest, { recursive: true, withFileTypes: true }).filter(row => row.isFile()).map(row => path.relative(rest, path.join(row.parentPath, row.name)))).toEqual([path.normalize(lock)]);
      expect(readdirSync(path.dirname(path.dirname(program))).length).toBe(2);
      rmSync(rest, { recursive: true });
      say('an update keeps songs and models in its folder');
      await uninstallFrom(again.page, 'Tape Deck', 'tape-deck', program, ['resources', ...mine]);
      for (const file of [mine[1], mine[3]]) expect(readFileSync(path.join(path.dirname(program), file), 'utf8')).toBe(file);
      say('so does uninstalling');
    } else await uninstallFrom(again.page, 'Tape Deck', 'tape-deck', program);
    stopAll();
    if (windows) await wizard(at('site', readdirSync(at('site')).find(name => name.startsWith('Tool-'))), launcher);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const { page } = await open(launcher);
  const before = statSync(launcher).mtimeMs;
  await page.getByRole('button', { name: DOWNLOAD }).click({ timeout: 60_000 });
  await page.getByRole('button', { name: INSTALL }).waitFor({ timeout: 300_000 });
  say('downloaded and checked');
  await page.screenshot({ path: path.join(shots, `real-update-${process.platform}.png`) });
  const old = running();
  expect(old.length).toBeGreaterThan(0);
  await page.getByRole('button', { name: INSTALL }).click().catch(() => {}); // The page may be gone before the click has an answer.
  await until('the launcher was replaced', () => existsSync(launcher) && statSync(launcher).mtimeMs !== before);
  await until('the new version runs', () => { const now = running(); return now.length > 0 && !now.some(pid => old.includes(pid)); });
  // The number is in the package as text.
  const inside = windows ? path.join(path.dirname(launcher), 'resources/app.asar') : null;
  if (inside) expect(readFileSync(inside).includes(`"version": "${version}"`)).toBe(true);
  else if (!live) expect(readFileSync(launcher).equals(readFileSync(at('site', readdirSync(at('site')).find(file => file.endsWith(suffix)))))).toBe(true);
  stopAll();
  await new Promise(resolve => setTimeout(resolve, 1000));

  if (live) {
    const program = install(await released('tape-deck', TAPE_DECK), 'My Tape Deck', 'Tape Deck.exe'), entry = at('shared/apps/tape-deck.json');
    const first = await launch(program);
    // It names itself when somebody turns to its models, as the environment page does.
    await until('Tape Deck answers', () => first.page.evaluate(() => window.aceStudio.kit(1, 'status', {}).then(() => true, () => false)));
    await until('Tape Deck named itself', () => existsSync(entry));
    const had = json(entry).versions[0].version, { version: wanted, files } = await (await fetch(json(path.join(here, 'releases.json'))['tape-deck'][0])).json();
    expect(TAPE_DECK[0]).toBe(`v${had}`);
    await new Promise(resolve => setTimeout(resolve, 5000));
    stopAll();
    const song = path.join(path.dirname(program), '我的 songs/a.mp3'), model = path.join(path.dirname(program), 'resources/studio/models/m.safetensors');
    if (windows) for (const file of [song, model]) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, path.basename(file)); }
    const again = await open(launcher), row = again.page.getByRole('listitem', { name: 'Tape Deck' });
    await expect(row).toContainText(wanted, { timeout: 60_000 });
    await row.getByRole('button', { name: /^(管理|Manage)$/ }).click();
    await again.page.getByRole('button', { name: DOWNLOAD }).click();
    await again.page.getByRole('button', { name: INSTALL }).click({ timeout: 600_000 });
    await expect(again.page.getByRole('main')).toContainText(new RegExp(`(当前版本|Version) ${RegExp.escape(wanted)}`), { timeout: 120_000 });
    if (!windows) expect(createHash('sha512').update(readFileSync(program)).digest('base64')).toBe(files[target].sha512);
    if (windows) for (const file of [song, model]) expect(readFileSync(file, 'utf8')).toBe(path.basename(file));
    say(`Tape Deck went from ${had} to ${wanted}`);
    await again.page.screenshot({ path: path.join(shots, `real-update-tape-deck-${process.platform}.png`) });
    await again.page.getByRole('button', { name: /^(返回|Back)$/ }).click();
    const rift = await installFrom(again, 'Rift Frame');
    await expect(again.page.getByRole('main')).toContainText(/H3 模型权重|H3 model weights/, { timeout: 60_000 }); // From the package, as it has not run yet.
    if (windows) { // An AppImage would need another setting to run in a container.
      await again.page.getByRole('button', { name: INSTALLED }).click();
      await until('Rift Frame runs', () => execFileSync('tasklist', ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq Rift Frame.exe'], { encoding: 'utf8' }).includes('Rift Frame.exe'));
      const dialog = await askToUninstall(again.page, 'Rift Frame');
      await expect(dialog).toContainText(/正在运行|is running/);
      await dialog.getByRole('button', { name: /^(取消|Cancel)$/ }).click();
      await new Promise(resolve => setTimeout(resolve, 5000));
      execFileSync('taskkill', ['/F', '/T', '/IM', 'Rift Frame.exe'], { stdio: 'ignore' });
    }
    const mine = ['resources\\studio\\models', 'resources\\studio\\models\\m.safetensors', 'songs', 'songs\\a.mp3'];
    if (windows) for (const file of [mine[1], mine[3]]) { mkdirSync(path.dirname(path.join(path.dirname(rift), file)), { recursive: true }); writeFileSync(path.join(path.dirname(rift), file), file); }
    await uninstallFrom(again.page, 'Rift Frame', 'rift-frame', rift, windows ? ['resources', 'resources\\studio', ...mine] : undefined);
    if (windows) for (const file of [mine[1], mine[3]]) expect(readFileSync(path.join(path.dirname(rift), file), 'utf8')).toBe(file);
  }
  say('done');
} finally {
  stopAll();
  server.close();
  await new Promise(resolve => setTimeout(resolve, 1000));
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit(0);
