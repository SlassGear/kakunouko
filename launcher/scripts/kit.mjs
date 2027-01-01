// Builds the kakunouko program and the Electron client of this repository into kit/.
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const here = path.dirname(import.meta.dirname), root = path.dirname(here), client = path.join(root, 'libkakunouko/electron');
const windows = process.platform === 'win32';
const run = (file, args, cwd, env = {}) => execFileSync(file, args, { cwd, stdio: 'inherit', shell: windows, env: { ...process.env, ...env } });

rmSync(path.join(here, 'kit'), { recursive: true, force: true });
mkdirSync(path.join(here, 'kit/bin'), { recursive: true });
run('go', ['build', '-trimpath', '-ldflags=-s', '-o', `launcher/kit/bin/kakunouko${windows ? '.exe' : ''}`, './cmd/kakunouko'], root, { CGO_ENABLED: '0' });
if (!existsSync(path.join(client, 'node_modules'))) run('npm', ['ci', '--no-audit', '--no-fund'], client);
run('npm', ['run', 'build'], client);
for (const name of ['index.cjs', 'THIRD_PARTY.txt', 'src/program-folder.cjs']) cpSync(path.join(client, name), path.join(here, 'kit', path.basename(name)));
cpSync(path.join(client, 'nsis'), path.join(here, 'kit/nsis'), { recursive: true });

// What the page and the Go program contain. Each package has its licence in its folder.
const add = (name, version, folder) => {
  const file = readdirSync(folder).find(entry => /^licen[cs]e/i.test(entry));
  if (!file) throw new Error(`${name} has no licence file`);
  appendFileSync(path.join(here, 'kit/THIRD_PARTY.txt'), `\n----\n\n${name} ${version}\n\n${readFileSync(path.join(folder, file), 'utf8')}`);
};
const added = new Set();
function addPackage(name, from) {
  const folder = createRequire(path.join(from, 'x.js')).resolve.paths(name).map(place => path.join(place, name)).find(place => existsSync(path.join(place, 'package.json')));
  if (!folder) throw new Error(`${name} is not installed`);
  const { version, dependencies = {} } = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8'));
  if (added.has(`${name} ${version}`)) return;
  added.add(`${name} ${version}`);
  add(name, version, folder);
  for (const next of Object.keys(dependencies)) addPackage(next, folder);
}
for (const name of Object.keys(JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8')).dependencies)) addPackage(name, here);
for (const name of ['tailwindcss', 'tw-animate-css']) addPackage(name, here); // Their styles are in the page.
add('shadcn/ui', 'components', path.join(here, 'ui/components'));
add('Geist and Geist Mono', 'fonts', path.join(here, 'ui/fonts'));
const go = (...args) => execFileSync('go', args, { cwd: root, encoding: 'utf8' }).trim();
add('Go', go('env', 'GOVERSION'), go('env', 'GOROOT'));
for (const line of go('list', '-m', '-json=Path,Version,Dir,Main', 'all').split(/\n(?=\{)/)) {
  const { Path, Version, Dir, Main } = JSON.parse(line);
  if (!Main && Dir) add(Path, Version, Dir);
}
