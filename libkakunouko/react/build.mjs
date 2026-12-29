import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'], outfile: 'dist/index.js', bundle: true, format: 'esm', target: 'es2023',
  jsx: 'automatic', packages: 'external', logLevel: 'warning',
});
