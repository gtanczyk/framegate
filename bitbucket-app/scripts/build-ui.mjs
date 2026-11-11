import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const outDir = resolve(root, 'static/pr-card/dist');

mkdirSync(outDir, { recursive: true });
copyFileSync(resolve(root, 'static/pr-card/index.html'), resolve(outDir, 'index.html'));

await build({
  entryPoints: [resolve(root, 'static/pr-card/src/main.ts')],
  bundle: true,
  minify: true,
  platform: 'browser',
  target: ['es2020'],
  outfile: resolve(outDir, 'bundle.js'),
});

console.log('[FrameGate Bitbucket UI] Built static/pr-card/dist/bundle.js');
