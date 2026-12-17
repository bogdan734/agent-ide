import { createHash } from 'node:crypto';
import type { Runner } from './runner-types';
import { collect } from './stdio';
import { EXCLUDE_SCRIPT } from './worktrees';

const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

const STORE = [
  `(${EXCLUDE_SCRIPT})`, // in a subshell: it leaves early when there is nothing to add
  'set -e',
  'dir="$PWD/.cockpit/attachments"',
  'mkdir -p "$dir"',
  '[ "$(cd "$dir" && pwd -P)" = "$(pwd -P)/.cockpit/attachments" ] || exit 9', // a planted link would lead out
  'temp=$(mktemp "$dir/.new.XXXXXX")',
  'trap \'rm -f "$temp"\' EXIT',
  'cat > "$temp" && mv -f "$temp" "$dir/$1"',
].join('\n');

/** Puts an image where the agents of this repository can read it, on whichever machine holds it, and gives its path. */
export async function saveImage(runner: Runner, repoRoot: string, data: Uint8Array): Promise<string> {
  const extension = extensionOf(data);
  if (data.length > MAX_BYTES) throw new Error('an attached image must be at most 10 MB');
  const name = `${createHash('sha256').update(data).digest('hex').slice(0, 16)}.${extension}`;
  const proc = await runner.spawn(['sh', '-c', STORE, 'sh', name], { cwd: repoRoot });
  proc.stdin.write(data);
  const result = await collect(proc, TIMEOUT_MS);
  if (result.code !== 0) throw new Error(`cannot attach the image: ${result.stderr.trim() || 'its folder leads out of the repository'}`);
  return `${repoRoot}/.cockpit/attachments/${name}`;
}

function extensionOf(data: Uint8Array): string {
  const head = data instanceof Uint8Array ? Buffer.from(data.subarray(0, 12)).toString('latin1') : '';
  if (head.startsWith('\x89PNG')) return 'png';
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (head.startsWith('GIF8')) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'webp';
  throw new Error('only a png, jpeg, gif or webp image can be attached');
}
