// A computer of its own for each test: a home, a download server, and SG tools that were opened once.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const here = path.dirname(import.meta.dirname), root = path.dirname(here);
const windows = process.platform === 'win32', exe = windows ? '.exe' : '';
export const packaged = process.env.KAKUNOUKO_LAUNCHER_TEST_EXECUTABLE || '';
export const shots = process.env.SHOTS || path.join(here, 'test-screenshots');
mkdirSync(shots, { recursive: true });

/** Programs for all tests of a run; headless.mjs says where. */
export const bin = name => path.join(process.env.KAKUNOUKO_LAUNCHER_TEST_BIN, name + exe);
export function build(folder) {
  const go = (out, from, flags = []) => execFileSync('go', ['build', '-trimpath', ...flags, '-o', path.join(folder, out + exe), from], { cwd: root, stdio: 'inherit' });
  go('kakunouko', './cmd/kakunouko');
  go('kakunouko-release', './cmd/kakunouko-release');
  for (const version of ['0.13.0', '0.15.0', '1.0.0', '1.1.0']) go(`tool-${version}`, './launcher/tests/faketool', ['-ldflags', `-X main.version=${version}`]);
}

export async function world() {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'hangar-'));
  const at = (...parts) => path.join(temp, ...parts);
  mkdirSync(at('home'));
  mkdirSync(at('site'));
  const env = { ...process.env, HOME: at('home'), USERPROFILE: at('home'), SLASSGEAR_HOME: at('shared'), XDG_CONFIG_HOME: at('home/config') };
  for (const name of ['XDG_DATA_HOME', 'APPIMAGE', 'APPDIR', 'WAYLAND_DISPLAY']) delete env[name];

  const it = { at, env, slow: false, requests: [] };
  const server = createServer(async (request, response) => {
    const name = path.basename(decodeURIComponent(request.url)), file = at('site', name);
    it.requests.push(name);
    if (!existsSync(file)) return response.writeHead(404).end();
    const data = readFileSync(file);
    if (request.url.startsWith('/changed/')) data[0] ^= 1;
    const start = Number(/bytes=(\d+)/.exec(request.headers.range ?? '')?.[1] ?? 0);
    response.writeHead(start ? 206 : 200, { 'Content-Length': data.length - start, ...start && { 'Content-Range': `bytes ${start}-${data.length - 1}/${data.length}` } });
    for (let i = start; i < data.length && !response.destroyed; i += 65536) {
      response.write(data.subarray(i, i + 65536));
      if (it.slow) await new Promise(resolve => setTimeout(resolve, it.slow === true ? 60 : it.slow));
    }
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  it.site = `http://127.0.0.1:${server.address().port}/`;

  const pin = name => { const data = readFileSync(at('site', name)); return { name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }; };
  mkdirSync(at('pack/bin'), { recursive: true });
  writeFileSync(at('pack/bin/tool'), randomBytes(200_000));
  execFileSync('tar', ['-czf', path.join('site', 'runtime.tar.gz'), '-C', 'pack', 'bin'], { cwd: temp });
  for (const name of ['main.safetensors', 'extra.safetensors']) writeFileSync(at('site', name), randomBytes(name[0] === 'm' ? 2 << 20 : 300_000));
  const common = { version: '1', platform: 'any', license: 'MIT', sources: [{ type: 'url', base: 'https://example.invalid/' }] };
  const model = name => ({ ...common, id: name.split('.')[0], kind: 'model', path: `test/${name}`, files: [pin(name)],
    sources: [{ type: 'huggingface', repo: 'test/test', revision: 'a'.repeat(40), file: name }] });

  /** Writes a lock with these features, all from the same two models and one runtime. */
  function lock(app, features, titles) {
    const file = at(`${app}.components.json`);
    writeFileSync(file, JSON.stringify({ schema: 'slassgear.components', schema_version: 1, app,
      components: [{ ...common, id: 'runtime-pack', kind: 'pack', format: 'tar.gz', checks: ['bin/tool'], files: [pin('runtime.tar.gz')] }, model('main.safetensors'), model('extra.safetensors')],
      features: Object.entries(features).map(([id, components]) => ({ id, components, title: titles[id] })) }));
    return file;
  }

  /** In `resources`, as the folder itself holds only what a package does. */
  const beside = (program, end) => { const folder = path.join(path.dirname(program), 'resources'); mkdirSync(folder, { recursive: true }); return path.join(folder, end === 'log.txt' ? end : path.basename(program) + end); };

  /** What a tool finds next to it when it is opened. Its log is there too. */
  it.prepare = (program, app, features) => {
    const log = beside(program, 'log.txt');
    writeFileSync(log, '');
    writeFileSync(beside(program, '.json'), JSON.stringify({ kit: bin('kakunouko'), lock: lock(app, features, {}), log }));
    return () => readFileSync(log, 'utf8');
  };

  /** Puts a tool on the computer and opens it once. */
  it.addTool = (app, features, { stay = false, version = '1.0.0', titles = {} } = {}) => {
    const folder = at('tools', app), program = path.join(folder, windows ? 'Tool.exe' : 'Tool.AppImage'), log = beside(program, 'log.txt');
    mkdirSync(folder, { recursive: true });
    cpSync(bin(`tool-${version}`), program);
    chmodSync(program, 0o755);
    if (windows) writeFileSync(path.join(folder, 'Uninstall Tool.exe'), '');
    const config = more => writeFileSync(beside(program, '.json'), JSON.stringify({ kit: bin('kakunouko'), lock: lock(app, features, titles), log, ...more }));
    config({});
    execFileSync(program, { env });
    writeFileSync(log, '');
    config({ stay });
    return { program, folder, lock: at(`${app}.components.json`), log: () => readFileSync(log, 'utf8'), quit: () => writeFileSync(beside(program, '.quit'), '') };
  };

  /** The kakunouko of a tool, apart from the launcher. */
  it.kakunouko = (lockFile, ...args) => new Promise(resolve => {
    const child = spawn(bin('kakunouko'), ['--lock', lockFile, '--json', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', data => { out += data; });
    child.stderr.on('data', data => { err += data; });
    child.on('close', code => resolve({ code, out, err }));
  });
  it.useSite = async lockFile => { const { code, err } = await it.kakunouko(lockFile, 'mirrors', '--models', it.site, '--packs', it.site); expect(code, err).toBe(0); };

  const resources = packaged && path.join(path.dirname(packaged), 'resources');
  const releases = packaged ? path.join(resources, 'releases.json') : at('releases.json');
  const shipped = packaged && readFileSync(releases);
  it.setReleases = value => writeFileSync(releases, JSON.stringify(value));
  it.setReleases({}); // A test never asks the real site.

  it.start = async ({ theme = 'light', locale = 'zh-CN', size } = {}) => {
    const profile = at('profile');
    mkdirSync(profile, { recursive: true });
    if (!existsSync(path.join(profile, 'launcher.json'))) writeFileSync(path.join(profile, 'launcher.json'), JSON.stringify({ theme, locale }));
    const args = [`--user-data-dir=${profile}`, ...(windows ? [] : ['--no-sandbox', '--ozone-platform=x11'])];
    const app = await electron.launch({ ...(packaged ? { executablePath: packaged, args } : { args: [here, ...args] }), cwd: here, timeout: 45_000, colorScheme: null,
      env: { ...env, FAKE_INSTALL_TO: at('tools/rift-frame/Tool.exe'), KAKUNOUKO_LAUNCHER_RELEASES: at('releases.json') } });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    if (size) await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), size);
    await page.getByRole('navigation').waitFor();
    // Dialogs of the system and pages outside answer from here.
    const answer = (...answers) => app.evaluate(({ dialog, shell }, list) => {
      globalThis.asked = [];
      dialog.showOpenDialog = async () => ({ filePaths: [list.shift()].filter(Boolean) });
      dialog.showSaveDialog = async () => ({ filePath: list.shift() ?? '' });
      dialog.showMessageBox = async () => ({ response: list.shift() ?? 1 });
      shell.openExternal = async url => { globalThis.asked.push(url); };
    }, answers);
    await answer();
    return { app, page, errors, answer, asked: () => app.evaluate(() => globalThis.asked),
      shot: name => { // On a busy computer the first try may fail.
        const take = () => page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' });
        return take().catch(take);
      } };
  };

  it.end = async () => {
    server.close();
    if (packaged) writeFileSync(releases, shipped);
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  return it;
}
