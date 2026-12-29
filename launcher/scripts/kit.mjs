// Builds the kakunouko program and the Electron client of this repository into kit/.
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(import.meta.dirname), root = path.dirname(here), client = path.join(root, 'libkakunouko/electron');
const windows = process.platform === 'win32';
const run = (file, args, cwd, env = {}) => execFileSync(file, args, { cwd, stdio: 'inherit', shell: windows, env: { ...process.env, ...env } });

rmSync(path.join(here, 'kit'), { recursive: true, force: true });
mkdirSync(path.join(here, 'kit/bin'), { recursive: true });
run('go', ['build', '-trimpath', '-ldflags=-s', '-o', `launcher/kit/bin/kakunouko${windows ? '.exe' : ''}`, './cmd/kakunouko'], root, { CGO_ENABLED: '0' });
if (!existsSync(path.join(client, 'node_modules'))) run('npm', ['ci', '--no-audit', '--no-fund'], client);
run('npm', ['run', 'build'], client);
for (const name of ['index.cjs', 'THIRD_PARTY.txt']) cpSync(path.join(client, name), path.join(here, 'kit', name));

// What the page and the Go program contain. Each package has its licence in its folder.
const add = (name, version, folder) => appendFileSync(path.join(here, 'kit/THIRD_PARTY.txt'), `\n----\n\n${name} ${version}\n\n${readFileSync(path.join(folder, 'LICENSE'), 'utf8')}`);
for (const name of ['react', 'react-dom', 'scheduler', 'lucide-react']) {
  const folder = path.join(here, 'node_modules', name);
  add(name, JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')).version, folder);
}
const go = (...args) => execFileSync('go', args, { cwd: root, encoding: 'utf8' }).trim();
add('Go', go('env', 'GOVERSION'), go('env', 'GOROOT'));
for (const line of go('list', '-m', '-json=Path,Version,Dir,Main', 'all').split(/\n(?=\{)/)) {
  const { Path, Version, Dir, Main } = JSON.parse(line);
  if (!Main && Dir) add(Path, Version, Dir);
}
