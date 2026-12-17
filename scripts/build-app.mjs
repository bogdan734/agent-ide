// Bundles the Electron app into out/. The main process (ESM) and the preload (CommonJS: a sandboxed preload cannot
// load ESM) go through esbuild, the page through vite. Packages stay external and load from node_modules.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { build as buildPage } from 'vite';
import { buildBridge } from './build-bridges.mjs';

const path = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));
const node = { bundle: true, platform: 'node', target: 'node22', packages: 'external', logLevel: 'warning' };

await build({ ...node, entryPoints: [path('src/app/main/main.ts')], format: 'esm', outfile: path('out/main/main.js') });
await build({ ...node, entryPoints: [path('src/app/preload.ts')], format: 'cjs', outfile: path('out/preload/preload.cjs') });
await buildPage({
  root: path('src/app/renderer'),
  base: './',
  logLevel: 'warning',
  build: { outDir: path('out/renderer'), emptyOutDir: true },
});
await buildBridge('manus-acp');
await buildBridge('claude-cli-acp');
