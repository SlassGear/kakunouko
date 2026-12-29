// Builds two real installers and lets the app update itself and go back. On Linux run it
// below xvfb-run. It installs into the current user's account on Windows, so it is for CI.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, createReadStream, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), electron = path.dirname(here), root = path.resolve(electron, '../..');
const windows = process.platform === 'win32', exe = windows ? '.exe' : '';
const target = windows ? 'windows-x64-nsis' : 'linux-x64-appimage';
const temp = mkdtempSync(path.join(process.env.TEST_TEMP ?? process.env.RUNNER_TEMP ?? os.tmpdir(), 'kakunouko-update-'));
const at = (...parts) => path.join(temp, ...parts);
const run = (file, args, options = {}) => execFileSync(file, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...options });

const requests = [];
const server = createServer((req, res) => {
  requests.push(`${req.method} ${req.url} ${req.headers.range ?? ''}`.trim());
  const file = at('site', path.basename(decodeURIComponent(req.url)));
  if (req.url.startsWith('/broken/') || !existsSync(file)) return res.writeHead(404).end();
  const size = statSync(file).size, range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : size - 1;
  res.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1, ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
  createReadStream(file, { start, end }).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const site = `http://127.0.0.1:${server.address().port}`;

mkdirSync(at('site'));
cpSync(path.join(here, 'app'), at('app'), { recursive: true });
cpSync(path.join(electron, 'index.cjs'), at('app/index.cjs'));
mkdirSync(at('resources'));
for (const [name, out] of [['kakunouko', at('resources', 'kakunouko' + exe)], ['kakunouko-release', at('release' + exe)]])
  run('go', ['build', '-trimpath', '-o', out, `./cmd/${name}`], { cwd: root, env: { ...process.env, CGO_ENABLED: '0' } });
const key = run(at('release' + exe), ['keygen', at('key')]).trim();
writeFileSync(at('resources/components.json'), JSON.stringify({ schema: 'slassgear.components', schema_version: 1, app: 'update-test',
  components: [{ id: 'none', version: '1', platform: 'any', kind: 'model', license: 'x', path: 'none.bin',
    files: [{ name: 'none.bin', size: 1, sha256: '0'.repeat(64) }], sources: [{ type: 'url', base: 'https://example.com/' }] }],
  features: [{ id: 'none', components: ['none'] }] }));
writeFileSync(at('resources/test.json'), JSON.stringify({ home: at('home'), log: at('log.txt'), keys: { main: key },
  releaseUrls: [`${site}/broken/latest.json`, `${site}/latest.json`], downloadBases: [`${site}/broken/`, `${site}/`] }));

const files = {}, builder = createRequire(import.meta.url).resolve('electron-builder/cli.js');
for (const version of ['1.0.0', '1.1.0']) {
  writeFileSync(at('app/package.json'), JSON.stringify({ name: 'kakunouko-update-test', version, main: 'main.cjs', author: 'SlassGear', description: 'test',
    build: { appId: 'io.github.slassgear.kakunouko-update-test', productName: 'Kakunouko Update Test', artifactName: 'Update-Test-${version}.${ext}',
      electronVersion: '45.5.0', compression: 'store', directories: { output: at('out', version) }, npmRebuild: false,
      files: ['*.cjs', 'package.json'], extraResources: [{ from: at('resources'), to: '.' }],
      win: { target: ['nsis'] }, nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
      linux: { target: ['AppImage'], category: 'Utility' } } }));
  run(process.execPath, [builder, '--publish', 'never', '--project', at('app'), '--x64'], { env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
  const name = readdirSync(at('out', version)).find(f => f.endsWith(windows ? '.exe' : '.AppImage'));
  cpSync(at('out', version, name), at('site', name));
  files[version] = JSON.parse(run(at('release' + exe), ['installers', `${target}=${at('site', name)}`]));
}
const text = { 'zh-CN': '测试', en: 'test' };
writeFileSync(at('payload.json'), JSON.stringify({ schema: 'slassgear.release', schema_version: 1, app: 'update-test', channel: 'site', sequence: 1,
  version: '1.1.0', published_at: '2026-01-01T00:00:00Z', notes: text, files: files['1.1.0'], notices: [], previous: { version: '1.0.0', files: files['1.0.0'] } }));
run(at('release' + exe), ['sign', at('payload.json'), at('site/latest.json'), `main=${at('key')}`]);

// A folder with a space that is not the default one: the update must stay in it.
const installed = at('My Tools'), first = files['1.0.0'][target].name;
mkdirSync(installed);
let program = path.join(installed, 'Tool.AppImage');
if (windows) {
  // NSIS takes the rest of the line after /D= as it is, without quotes.
  execFileSync(at('site', first), ['/S', `/D=${installed}`], { windowsVerbatimArguments: true });
  program = path.join(installed, 'Kakunouko Update Test.exe');
} else {
  cpSync(at('site', first), program);
  chmodSync(program, 0o755);
}
spawn(program, windows ? [] : ['--no-sandbox'], { detached: true, stdio: 'ignore', env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' } }).unref();

const log = () => (existsSync(at('log.txt')) ? readFileSync(at('log.txt'), 'utf8') : '');
const until = Date.now() + 240_000;
while (Date.now() < until && !/ (done|error|failed)/.test(log())) await new Promise(resolve => setTimeout(resolve, 500));
console.log(log(), '\n' + requests.join('\n'));
server.close();
const wanted = `1.0.0 started
1.0.0 checking
1.0.0 available
1.0.0 ready
1.0.0 waiting
1.0.0 installing
1.0.0 shutdown
1.1.0 started
1.1.0 checking
1.1.0 latest
1.1.0 previous 1.0.0
1.1.0 ready
1.1.0 waiting
1.1.0 installing
1.1.0 shutdown
1.0.0 started
1.0.0 done
`;
if (log() !== wanted) {
  console.error('The app did not take the expected steps');
  process.exit(1);
}
const now = windows ? readdirSync(installed) : readdirSync(installed).filter(f => f.endsWith('.AppImage'));
console.log('installed:', now.join(', '));
process.exit(0);
