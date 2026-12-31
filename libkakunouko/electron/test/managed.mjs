// Another tool's update, downloaded and checked by an app that goes on running. On Linux run it below xvfb-run.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const here = import.meta.dirname, root = path.resolve(here, '../../..');
const exe = process.platform === 'win32' ? '.exe' : '';
const temp = mkdtempSync(path.join(process.env.TEST_TEMP ?? process.env.RUNNER_TEMP ?? os.tmpdir(), 'kakunouko-managed-'));
const at = (...parts) => path.join(temp, ...parts);
const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

for (const name of ['kakunouko', 'kakunouko-release']) run('go', ['build', '-o', at(name + exe), `./cmd/${name}`]);
mkdirSync(at('site'));
const target = 'linux-x64-appimage', files = {};
for (const version of ['1.0.0', '1.1.0']) {
  const name = `Tool-${version}.AppImage`;
  writeFileSync(at('site', name), `tool ${version}`);
  files[version] = JSON.parse(run(at('kakunouko-release' + exe), ['installers', `${target}=${at('site', name)}`]))[target];
}
const text = { 'zh-CN': '测试', en: 'test' };

const requests = [], sending = new Set();
let left;
const server = createServer((request, response) => {
  const file = at('site', path.basename(request.url));
  if (request.url.startsWith('/silent/')) return;
  if (request.url.startsWith('/late/')) { // Answers when the next address has its turn already.
    setTimeout(() => response.end(Buffer.alloc(statSync(file).size)), 1500);
    return;
  }
  if (/^\/(endless|error)\//.test(request.url)) {
    sending.add(request.url);
    if (request.url.startsWith('/error/')) response.writeHead(500);
    const more = setInterval(() => response.write(Buffer.alloc(1000)), 20);
    request.socket.once('close', () => { clearInterval(more); sending.delete(request.url); });
    return;
  }
  if (request.url.startsWith('/slow/')) { // Longer than the wait for silence, and without a length.
    const data = readFileSync(file), size = Math.ceil(data.length / 5);
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' }); // Or Chromium waits for 1 KB to guess the type.
    let i = 0;
    const next = setInterval(() => (i < 5 ? response.write(data.subarray(i * size, ++i * size)) : (clearInterval(next), left = [...sending], response.end())), 300);
    return;
  }
  if (request.url.startsWith('/changed/')) return response.end(readFileSync(file).reverse()); // The size is right.
  requests.push(path.basename(request.url));
  if (!existsSync(file)) return response.writeHead(404).end();
  response.end(readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const site = `http://127.0.0.1:${server.address().port}/`;
const record = (name, folders) => {
  const at1 = version => ({ [target]: { ...files[version], urls: folders.map(folder => site + folder + files[version].name) } });
  writeFileSync(at('site', name), JSON.stringify({ schema: 'slassgear.release', schema_version: 1, app: 'rift-frame', channel: 'site', version: '1.1.0',
    published_at: '2026-01-01T00:00:00Z', notes: text, files: at1('1.1.0'), notices: [], previous: { version: '1.0.0', files: at1('1.0.0') } }));
};
record('changed.json', ['changed/']);
record('slow.json', ['late/', 'endless/', 'error/', 'slow/']);
record('latest.json', ['silent/', 'changed/', '']); // Only the last one sends what the record says.
writeFileSync(at('test.json'), JSON.stringify({ log: at('log.txt'), program: at('kakunouko' + exe), lock: path.join(root, 'examples/rift-frame.components.json'),
  site, installed: at('Tool.AppImage'), kept: at('home/updates/rift-frame') }));

const electron = createRequire(import.meta.url)('electron');
const child = spawn(electron, [path.join(here, 'managed/main.cjs'), ...(process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=x11'] : [])],
  { stdio: 'inherit', env: { ...process.env, SLASSGEAR_HOME: at('home'), HOME: temp, MANAGED_TEST: at('test.json') } });
const timer = setTimeout(() => child.kill(), 60_000);
const code = await new Promise(resolve => child.once('close', resolve));
clearTimeout(timer);
server.close();
const log = readFileSync(at('log.txt'), 'utf8');
console.log(log);
assert.equal(code, 0);
assert.equal(log, `-- a server that sends something else
checking
available
failed update.failed
No update is ready
-- one answers too late, one does not stop, one fails and goes on, the last one is slow
checking
available
ready
kept tool 1.1.0, 0 files left open
-- update and go back
checking
available
ready
installing
failed file.denied
checking
available
ready
installing
idle
now 1.1.0 tool 1.1.0
checking
latest
previous 1.0.0
ready
installing
idle
now 1.0.0 tool 1.0.0
-- the kept installer is changed after it was checked
checking
available
ready
installing
failed update.damaged
now 1.0.0 tool 1.0.0
checking
available
ready
installing
idle
now 1.1.0 tool 1.1.0
-- the list of kept installers is changed too
checking
latest
ready
installing
idle
now 1.0.0 tool 1.0.0
-- the tool updates itself while it is waited for
checking
available
ready
waiting
checking
latest
now 1.2.0 tool 1.2.0
-- the tool is opened after the last look, then closed
checking
available
ready
installing
waiting
installing
idle
now 1.1.0 tool 1.1.0
-- the file of the tool is replaced, but it has not run yet
checking
available
ready
checking
available
now by hand
-- the tool is gone while it is waited for
ready
waiting
failed tool.unknown
checking
available
`);
assert.equal(requests.filter(name => name === 'Tool-1.1.0.AppImage').length, 1, 'the kept installer is used again, and after a change the copy that was checked');
assert.ok(!existsSync(at('home/apps')) || readdirSync(at('home/apps')).length === 0, 'a visitor does not register');
assert.deepEqual(left, [], 'a download that is given up ends before the next one does');
rmSync(temp, { recursive: true, force: true });
