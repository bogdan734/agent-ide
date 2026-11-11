/** Two lanes whose claims touch the same paths; `a` sorts before `b`. `paths` are the more specific path of each clash. */
export type Overlap = { a: string; b: string; paths: string[] };

function normalize(path: string): string {
  if (path.startsWith('/') || path.split('/').includes('..')) throw new Error(`claims are repo-relative paths: "${path}"`);
  return path.split('/').filter((part) => part !== '' && part !== '.').join('/'); // '' is the repo root
}

/** `outer` is `inner` itself or a directory above it; src/a covers src/a/b.ts but not src/ab. */
function covers(outer: string, inner: string): boolean {
  return outer === '' || outer === inner || inner.startsWith(`${outer}/`);
}

function sharedPaths(first: Set<string>, second: Set<string>): string[] {
  const shared = new Set<string>();
  for (const x of first) {
    for (const y of second) {
      if (covers(x, y)) shared.add(y);
      else if (covers(y, x)) shared.add(x);
    }
  }
  return [...shared].map((path) => (path === '' ? '.' : path)).sort();
}

/** Which lanes plan to touch the same paths. Warns only: nothing here blocks a lane. */
export class LeaseTable {
  private readonly claims = new Map<string, Set<string>>();

  /** Adds repo-relative paths (files or directories, no globs) to the lane's claims; returns the lane's overlaps with other lanes. */
  claim(laneId: string, paths: string[]): Overlap[] {
    const added = paths.map(normalize); // all or nothing: a bad path must not leave half a claim behind
    const mine = this.claims.get(laneId) ?? new Set<string>();
    for (const path of added) mine.add(path);
    this.claims.set(laneId, mine);
    return this.overlaps().filter((overlap) => overlap.a === laneId || overlap.b === laneId);
  }

  release(laneId: string): void {
    this.claims.delete(laneId);
  }

  /** Every pair of lanes that clash, once each. */
  overlaps(): Overlap[] {
    const lanes = [...this.claims].sort(([x], [y]) => x.localeCompare(y));
    const found: Overlap[] = [];
    for (const [i, [a, first]] of lanes.entries()) {
      for (const [b, second] of lanes.slice(i + 1)) {
        const paths = sharedPaths(first, second);
        if (paths.length > 0) found.push({ a, b, paths });
      }
    }
    return found;
  }
}
