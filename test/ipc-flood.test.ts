import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerIpc, type IpcMainLike } from '../src/app/main/ipc';
import { createCockpit, type LaneView } from '../src/core/cockpit';
import { createTerminals } from '../src/core/terminals';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const FAKE_AGENT = new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname;
const CHUNKS = 2000;
const PAGE = '/app/out/renderer/index.html';

let repo: TempRepo;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.write('.cockpit.yml', `gate: "true"\nagents:\n  fake:\n    command: node\n    args: [${JSON.stringify(FAKE_AGENT)}]\n`);
  repo.commitAll('init');
});

afterEach(() => {
  repo.remove();
  vi.unstubAllEnvs();
});

/** What the page would receive: every call of `send`, in order, and the bytes the structured clone would carry. */
function pageSpy() {
  const received: LaneView[] = [];
  const sender = { send: (_channel: string, view: LaneView) => void received.push(view), isDestroyed: () => false };
  const senderFrame = { url: pathToFileURL(PAGE).href, parent: null };
  const handlers = new Map<string, (event: { sender: typeof sender; senderFrame: typeof senderFrame }, ...args: unknown[]) => unknown>();
  const ipcMain: IpcMainLike = { handle: (channel, listener) => void handlers.set(channel, listener) };
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({ sender, senderFrame }, ...args);
  return { received, ipcMain, call, bytes: () => received.reduce((sum, view) => sum + JSON.stringify(view).length, 0) };
}

async function until(done: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('a long agent answer', () => {
  it('reaches the page as a few snapshots, the last of them whole', async () => {
    const page = pageSpy();
    const ipc = registerIpc(
      page.ipcMain,
      (workspace) => createCockpit({ workspace: { kind: 'local', path: workspace } }),
      { has: () => true, add: () => undefined }, // this test is about the flood, not about trust
      PAGE,
      async () => ({ agents: [], skipped: [] }), // nor about the registry,
      createTerminals(),
      { screenshot: async () => undefined, dictate: () => undefined, pickFolder: async () => undefined, projects: '/nowhere', recents: { list: () => [], add: () => undefined }, settings: { get: () => ({ bypass: false, autoApply: false, language: 'system' }), set: () => ({ bypass: false, autoApply: false, language: 'system' }) }, notes: () => ({ list: () => [], add: () => undefined, remove: () => undefined }), detect: async () => ({ agents: {}, accounts: [] }) },
    );
    try {
      await page.call('cockpit:open', repo.dir);
      await page.call('cockpit:startLane', { id: 'a1', agent: 'fake', prompt: `chatter ${CHUNKS}` });
      await until(() => page.received.at(-1)?.state === 'review', 'the lane to reach review');

      const last = page.received.at(-1) as LaneView;
      const text = last.log.map((entry) => (entry.type === 'message' ? entry.text : '')).join('');
      expect(text).toHaveLength(CHUNKS * 12); // nothing was lost on the way
      expect(text.endsWith(`chunk ${String(CHUNKS - 1).padStart(5, '0')} `)).toBe(true);
      // Unthrottled this was one snapshot per chunk: 2004 of them, 24 MB for a 24 KB answer.
      expect(page.received.length).toBeLessThan(CHUNKS / 10);
      expect(page.bytes()).toBeLessThan(2_000_000);
    } finally {
      await ipc.close();
    }
  }, 30_000);
});
