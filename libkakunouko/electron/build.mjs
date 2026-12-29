// One file without dependencies: the tools leave node_modules out of their packages.
import { build } from 'esbuild';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const { metafile } = await build({
  entryPoints: ['src/index.cjs'], outfile: 'index.cjs', bundle: true, platform: 'node', target: 'node22',
  format: 'cjs', external: ['electron'], metafile: true, logLevel: 'warning',
});
const packages = new Set(Object.keys(metafile.inputs).map(file => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1]).filter(Boolean));
const texts = [...packages].sort().map(folder => {
  const { name, version, license } = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8'));
  const file = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'LICENCE'].map(f => path.join(folder, f)).find(existsSync);
  return `${name} ${version} (${license})\n\n${file ? readFileSync(file, 'utf8').trim() : ''}\n`;
});
writeFileSync('THIRD_PARTY.txt', `index.cjs contains these packages.\n\n${texts.join('\n----\n\n')}`);
