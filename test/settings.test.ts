import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileSettings } from '../src/app/main/settings';

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'settings-'));
  path = join(dir, 'settings.json');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('settings', () => {
  it('starts with bypass off', () => {
    expect(fileSettings(path).get()).toEqual({ bypass: false });
  });

  it('keeps a change for the next start', () => {
    expect(fileSettings(path).set({ bypass: true })).toEqual({ bypass: true });
    expect(fileSettings(path).get()).toEqual({ bypass: true });
  });

  it('refuses a key it does not know and a value of the wrong kind', () => {
    expect(() => fileSettings(path).set({ nope: true } as never)).toThrow(/nope/);
    expect(() => fileSettings(path).set({ bypass: 'yes' } as never)).toThrow(/bypass/);
    expect(fileSettings(path).get()).toEqual({ bypass: false });
  });

  it('says so when the file is broken, instead of guessing', () => {
    writeFileSync(path, '[1]');
    expect(() => fileSettings(path).get()).toThrow(/settings/);
  });
});
