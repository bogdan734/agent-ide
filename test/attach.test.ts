import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveImage } from '../src/core/attach';
import { createRunner, type Runner } from '../src/core/runner';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 1, 2]);

let repo: TempRepo;
let runner: Runner;
let outside: string;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
  outside = mkdtempSync(join(realpathSync(tmpdir()), 'attach-outside-'));
});

afterEach(async () => {
  await runner.close();
  repo.remove();
  rmSync(outside, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('saveImage', () => {
  it('writes the image inside the repository, where git does not see it, and gives its path', async () => {
    const path = await saveImage(runner, repo.dir, PNG);
    expect(path).toMatch(new RegExp(`^${repo.dir}/\\.cockpit/attachments/[0-9a-f]{16}\\.png$`));
    expect(readFileSync(path)).toEqual(PNG);
    expect(repo.git(['status', '--porcelain'])).toBe('');
  });

  it('names the file by what it holds, so the same image is kept once', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]);
    const first = await saveImage(runner, repo.dir, jpeg);
    expect(await saveImage(runner, repo.dir, jpeg)).toBe(first);
    expect(first).toMatch(/\.jpg$/);
    expect(readdirSync(join(repo.dir, '.cockpit/attachments'))).toHaveLength(1);
  });

  it('knows gif and webp too', async () => {
    expect(await saveImage(runner, repo.dir, Buffer.from('GIF89a..'))).toMatch(/\.gif$/);
    expect(await saveImage(runner, repo.dir, Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toMatch(/\.webp$/);
  });

  it('refuses what is not an image, and one over 10 MB', async () => {
    await expect(saveImage(runner, repo.dir, Buffer.from('#!/bin/sh\n'))).rejects.toThrow('only a png, jpeg, gif or webp image');
    const big = Buffer.alloc(10 * 1024 * 1024 + 1);
    PNG.copy(big);
    await expect(saveImage(runner, repo.dir, big)).rejects.toThrow('at most 10 MB');
    await expect(saveImage(runner, repo.dir, 'a string' as unknown as Uint8Array)).rejects.toThrow('only a png');
  });

  it('writes nothing through a link that leads out of the repository', async () => {
    mkdirSync(join(repo.dir, '.cockpit'));
    symlinkSync(outside, join(repo.dir, '.cockpit/attachments'));
    await expect(saveImage(runner, repo.dir, PNG)).rejects.toThrow('cannot attach the image');
    expect(readdirSync(outside)).toEqual([]);
  });
});
