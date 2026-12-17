import type { Runner } from './runner-types';

// The paths arrive as arguments, never inside the script, so a name cannot add a command to it.
const CHECK = [
  'root=$(cd "$1" 2>/dev/null && pwd -P) || exit 1',
  'shift',
  'for path in "$@"; do',
  '  case "$path" in /*) ;; *) exit 1 ;; esac',
  '  [ -L "$path" ] && exit 1',
  '  dir=$(cd "$(dirname "$path")" 2>/dev/null && pwd -P) || exit 1',
  '  case "$dir/" in "$root"/*) ;; *) exit 1 ;; esac',
  '  rel="$dir/$(basename "$path")"',
  '  rel=$(printf %s "${rel#"$root"/}" | tr "[:upper:]" "[:lower:]")', // a Mac reads .GIT and .git as one file
  '  case "/$rel/" in */.git/*) exit 1 ;; esac',
  '  [ "$rel" = .cockpit.yml ] && exit 1',
  'done',
  'exit 0', // the loop's own status is that of its last test, which is false when all is well
].join('\n');

/**
 * Whether every one of `paths` is a file in `root`, or a place for a new file in it, by the machine's own idea of the path:
 * absolute, in a folder that exists and really lies inside `root` (links are followed), not itself a link, and neither git's
 * own (`.git` anywhere) nor the config (`.cockpit.yml` at the root). False for anything that cannot be told, and for no path
 * at all, so that the person is asked instead. `root` and the paths are read where the runner runs.
 */
export async function insideLane(runner: Runner, root: string, paths: string[]): Promise<boolean> {
  if (paths.length === 0) return false;
  const result = await runner.exec(['sh', '-c', CHECK, 'sh', root, ...paths]);
  return result.code === 0;
}
