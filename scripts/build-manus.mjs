// Bundles the Manus bridge into one file with everything in it, so it can be copied to a server that has Node and nothing else.
// usage: node scripts/build-manus.mjs [outfile]   (default out/manus-acp/main.mjs); npm run build calls it too.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const path = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));

export async function buildManus(outfile = path('out/manus-acp/main.mjs')) {
  await build({
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'warning',
    entryPoints: [path('src/manus-acp/main.ts')],
    outfile,
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await buildManus(process.argv[2]);
