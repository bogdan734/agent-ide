import { gitOut } from './git';
import { collect } from './stdio';
import type { Runner } from './runner-types';

export type TreeEntry = { path: string; change?: 'M' | 'A' | 'D' | '?' };
export type ReadResult = { text: string; sha: string; truncated: boolean } | { binary: true; bytes: number };

const MAX_BYTES = 1024 * 1024;
const WRITE_TIMEOUT_MS = 30_000;

// Paths arrive as arguments, never inside a script. A script goes on only for a file that lies inside the tree after
// links are followed, is not itself a link and is not git's own, whatever the case of the name.
const INSIDE = [
  'root=$(cd "$1" 2>/dev/null && pwd -P) || { echo "the tree is gone" >&2; exit 2; }',
  'file=$root/$2',
  '[ ! -L "$file" ] || { echo "links are not opened" >&2; exit 2; }',
  'dir=$(cd "$(dirname "$file")" 2>/dev/null && pwd -P) || { echo "no such folder" >&2; exit 2; }',
  'case "$dir/" in "$root"/*) ;; *) echo "outside the tree" >&2; exit 2 ;; esac',
  'case "/$(printf %s "${dir#"$root"}" | tr "[:upper:]" "[:lower:]")/" in */.git/*) echo "inside git" >&2; exit 2 ;; esac',
];

// Prints "<bytes> <object id> <NUL bytes among the first 8000>", then the content in base64 unless it is binary.
const READ = [
  ...INSIDE,
  '[ -f "$file" ] || { echo "not a file" >&2; exit 2; }',
  'bytes=$(($(wc -c < "$file")))',
  'id=$(git hash-object --no-filters -- "$file") || exit 2',
  'nul=$(($(head -c 8000 "$file" | LC_ALL=C tr -dc "\\000" | wc -c)))',
  'echo "$bytes $id $nul"',
  '[ "$nul" -ne 0 ] || head -c "$3" "$file" | base64',
  'exit 0',
].join('\n');

// Replaces the file only while it still is the one whose id is $3 (exit 9 when not): a copy keeps its mode, takes the
// new content from stdin and is renamed over it, so a reader never sees half a file.
const WRITE = [
  ...INSIDE,
  '[ -f "$file" ] && [ "$(git hash-object --no-filters -- "$file")" = "$3" ] || exit 9',
  'temp=$(mktemp "$dir/.agent-ide.XXXXXX") || exit 2',
  'trap \'rm -f "$temp"\' EXIT',
  'cp -p "$file" "$temp" && cat > "$temp" && mv -f "$temp" "$file" && git hash-object --no-filters -- "$file"',
].join('\n');

const names = (output: string): string[] => output.split('\0').filter((name) => name !== '');

/** A path of a file inside a tree, as git lists it: relative, nothing that climbs out or reaches into `.git`. */
function inTree(path: string): string {
  const parts = path.split('/');
  if (path.includes('\0') || parts.some((part) => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error(`not a file of the tree: ${JSON.stringify(path)}`);
  }
  return path;
}

/**
 * Every file of the tree at `root`, tracked or new, ignored ones left out, sorted; `change` marks what differs from the
 * point where the tree left `base`. Deleted files stay in the list, marked.
 */
export async function listTree(runner: Runner, root: string, base = 'HEAD'): Promise<TreeEntry[]> {
  const fork = (await gitOut(runner, root, ['merge-base', base, 'HEAD'])).trim();
  const [listed, untracked, changed] = await Promise.all([
    gitOut(runner, root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
    gitOut(runner, root, ['ls-files', '-z', '--others', '--exclude-standard']),
    gitOut(runner, root, ['diff', '--name-status', '-z', '--no-renames', fork, '--']),
  ]);
  const changes = new Map<string, TreeEntry['change']>();
  const fields = names(changed); // status, path, status, path, ...
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const status = fields[i];
    changes.set(fields[i + 1] as string, status === 'A' || status === 'D' ? status : 'M');
  }
  for (const path of names(untracked)) changes.set(path, '?');
  return [...new Set([...names(listed), ...changes.keys()])].sort().map((path) => {
    const change = changes.get(path);
    return change === undefined ? { path } : { path, change };
  });
}

/**
 * The content of a file of the tree, with the id a write must give back. Text is UTF-8 with its byte-order mark and line
 * ends as they are; anything else is `binary`. A file longer than `maxBytes` comes cut, as `truncated`.
 */
export async function readText(runner: Runner, root: string, path: string, o: { maxBytes?: number } = {}): Promise<ReadResult> {
  const max = o.maxBytes ?? MAX_BYTES;
  const result = await runner.exec(['sh', '-c', READ, 'sh', root, inTree(path), String(max)]);
  if (result.code !== 0) throw new Error(`cannot open ${JSON.stringify(path)}: ${result.stderr.trim()}`);
  const headerEnd = result.stdout.indexOf('\n');
  const [bytes, sha = '', nul] = result.stdout.slice(0, headerEnd).split(' ');
  const binary: ReadResult = { binary: true, bytes: Number(bytes) };
  if (nul !== '0') return binary;
  const content = Buffer.from(result.stdout.slice(headerEnd + 1), 'base64');
  const truncated = Number(bytes) > max;
  try {
    // a cut may split a character, which a read-only view can show as a stand-in; a whole file must decode exactly
    return { text: new TextDecoder('utf-8', { fatal: !truncated, ignoreBOM: true }).decode(content), sha, truncated };
  } catch {
    return binary; // not UTF-8: opening it as text and saving it again would damage it
  }
}

/** Saves `text` over a file of the tree that still has the id it was read with. Rejects "changed on disk" otherwise. */
export async function writeText(runner: Runner, root: string, path: string, text: string, expectedSha: string): Promise<{ sha: string }> {
  const proc = await runner.spawn(['sh', '-c', WRITE, 'sh', root, inTree(path), expectedSha]);
  proc.stdin.write(text);
  const result = await collect(proc, WRITE_TIMEOUT_MS);
  if (result.code === 9) throw new Error(`${path} changed on disk since it was read`);
  if (result.code !== 0) throw new Error(`cannot save ${JSON.stringify(path)}: ${result.stderr.trim()}`);
  return { sha: result.stdout.trim() };
}
