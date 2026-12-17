// node-pty 1.1.0 ships its macOS spawn-helper without the right to run it, so every terminal fails with
// "posix_spawnp failed" until it gets that right. Run by npm after an install.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const prebuilds = fileURLToPath(new URL('../node_modules/node-pty/prebuilds/', import.meta.url));
for (const platform of existsSync(prebuilds) ? readdirSync(prebuilds) : []) {
  const helper = `${prebuilds}${platform}/spawn-helper`;
  if (existsSync(helper)) chmodSync(helper, 0o755);
}
