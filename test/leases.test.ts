import { describe, expect, it } from 'vitest';
import { LeaseTable } from '../src/core/leases';

describe('LeaseTable', () => {
  it('prefix overlap respects segments: src/a and src/ab do not overlap', () => {
    const table = new LeaseTable();
    table.claim('one', ['src/a']);
    expect(table.claim('two', ['src/ab'])).toEqual([]);
    expect(table.overlaps()).toEqual([]);
  });

  it('src/a overlaps src/a/b.ts', () => {
    const table = new LeaseTable();
    table.claim('one', ['src/a']);
    expect(table.claim('two', ['src/a/b.ts'])).toEqual([{ a: 'one', b: 'two', paths: ['src/a/b.ts'] }]);
  });

  it('claim returns overlaps with other lanes only', () => {
    const table = new LeaseTable();
    table.claim('l1', ['src/a', 'docs']);
    table.claim('l2', ['docs/guide.md']); // overlaps l1, but not what l3 is about to ask
    expect(table.claim('l3', ['src/a/x.ts', 'src/a/y.ts'])).toEqual([
      { a: 'l1', b: 'l3', paths: ['src/a/x.ts', 'src/a/y.ts'] },
    ]);
    expect(table.claim('l3', ['src/a/x.ts'])).toHaveLength(1); // its own claims never overlap each other
  });

  it('leading ./ and trailing slashes are normalized', () => {
    const table = new LeaseTable();
    table.claim('one', ['./src//a/']);
    expect(table.claim('two', ['src/a/b.ts/'])).toEqual([{ a: 'one', b: 'two', paths: ['src/a/b.ts'] }]);
  });

  it('a claim on the repo root overlaps everything', () => {
    const table = new LeaseTable();
    table.claim('one', ['.']);
    expect(table.claim('two', ['docs/x.md'])).toEqual([{ a: 'one', b: 'two', paths: ['docs/x.md'] }]);
    expect(table.claim('three', ['./'])).toContainEqual({ a: 'one', b: 'three', paths: ['.'] });
  });

  it('release removes a lane\'s claims', () => {
    const table = new LeaseTable();
    table.claim('one', ['src']);
    table.claim('two', ['src/x.ts']);
    table.release('one');
    expect(table.overlaps()).toEqual([]);
    expect(table.claim('three', ['src/x.ts'])).toEqual([{ a: 'three', b: 'two', paths: ['src/x.ts'] }]);
  });

  it('overlaps lists each pair once', () => {
    const table = new LeaseTable();
    table.claim('b', ['src']);
    table.claim('a', ['src/x.ts']);
    table.claim('c', ['src/x.ts', 'lib']);
    expect(table.overlaps()).toEqual([
      { a: 'a', b: 'b', paths: ['src/x.ts'] },
      { a: 'a', b: 'c', paths: ['src/x.ts'] },
      { a: 'b', b: 'c', paths: ['src/x.ts'] },
    ]);
  });

  it('claims must be repo-relative, and a rejected claim leaves nothing behind', () => {
    const table = new LeaseTable();
    table.claim('one', ['src']);
    expect(() => table.claim('one', ['lib', '/etc'])).toThrow(/repo-relative/);
    expect(() => table.claim('one', ['src/../x'])).toThrow(/repo-relative/);
    expect(table.claim('two', ['lib/a.ts'])).toEqual([]); // "lib" was not half-claimed
  });
});
