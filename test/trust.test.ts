import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileTrustStore } from '../src/app/main/trust';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'trust-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('fileTrustStore', () => {
  it('trusts nothing until told, then exactly that workspace with that fingerprint', () => {
    const store = fileTrustStore(join(dir, 'trusted.json'));
    expect(store.has('/work/repo', 'f1')).toBe(false); // no file yet

    store.add('/work/repo', 'f1');
    expect(store.has('/work/repo', 'f1')).toBe(true);
    expect(store.has('/work/repo', 'f2')).toBe(false); // the config changed
    expect(store.has('ssh://box/work/repo', 'f1')).toBe(false); // another workspace
    expect(store.has('constructor', 'f1')).toBe(false);
  });

  it('a newer fingerprint replaces the older one for the same workspace', () => {
    const store = fileTrustStore(join(dir, 'trusted.json'));
    store.add('/work/repo', 'f1');
    store.add('/work/repo', 'f2');
    store.add('/other', 'g1');
    expect([store.has('/work/repo', 'f1'), store.has('/work/repo', 'f2'), store.has('/other', 'g1')]).toEqual([false, true, true]);
  });

  it('remembers across stores on the same file, which only its owner can read, and makes the folder it lives in', () => {
    const file = join(dir, 'user-data', 'trusted.json');
    fileTrustStore(file).add('/work/repo', 'f1');

    expect(fileTrustStore(file).has('/work/repo', 'f1')).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('refuses a file that is not a trust list, and names it', () => {
    const file = join(dir, 'trusted.json');
    for (const content of ['not json', '[]', 'null', '{"/work/repo": 7}']) {
      writeFileSync(file, content);
      const store = fileTrustStore(file);
      expect(() => store.has('/work/repo', 'f1')).toThrow(file);
      expect(() => store.add('/work/repo', 'f1')).toThrow(file); // and does not overwrite what it could not read
    }
  });
});
