// Bundles a bridge into one file with everything in it, so it can be copied to a server that has Node and nothing else.
// usage: node scripts/build-bridges.mjs <name> [outfile]   (name is a folder of src/: manus-acp or claude-cli-acp;
// default out/<name>/main.mjs). npm run build calls it too.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const path = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));

export async function buildBridge(name, outfile = path(`out/${name}/main.mjs`)) {
  await build({
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'warning',
    entryPoints: [path(`src/${name}/main.ts`)],
    outfile,
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await buildBridge(process.argv[2], process.argv[3]);
