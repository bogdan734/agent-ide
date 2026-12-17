import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The part of the screen the person selects, with macOS's own tool; undefined when they leave it with Esc. */
export async function captureRegion(tool = '/usr/sbin/screencapture'): Promise<Uint8Array | undefined> {
  const dir = await mkdtemp(join(tmpdir(), 'agent-ide-shot-'));
  const file = join(dir, 'screen.png');
  try {
    const said = await new Promise<string>((resolve) => execFile(tool, ['-i', '-x', file], (error, _stdout, stderr) => resolve(stderr.trim() || (error?.code === 'ENOENT' ? error.message : ''))));
    return await readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      if (said !== '') throw new Error(`the screenshot failed: ${said}`); // silence is the person pressing Esc
      return undefined;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
