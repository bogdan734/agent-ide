import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { captureRegion } from '../src/app/main/screenshot';

const dir = mkdtempSync(join(tmpdir(), 'screenshot-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for macOS's screencapture: the file it is asked for is its last argument. */
function tool(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe('captureRegion', () => {
  it('gives back what the tool wrote', async () => {
    const shot = tool('shot', 'for last; do :; done; printf PNG > "$last"');
    expect(Buffer.from((await captureRegion(shot)) as Uint8Array).toString()).toBe('PNG');
  });

  it('gives nothing when the person left without selecting', async () => {
    expect(await captureRegion(tool('cancel', 'exit 1'))).toBeUndefined();
  });

  it('says what the tool said when it could not take the picture', async () => {
    await expect(captureRegion(tool('denied', 'echo "could not create image from rect" >&2; exit 1'))).rejects.toThrow('could not create image from rect');
  });
});
