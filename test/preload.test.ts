import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type CockpitApi } from '../src/app/shared/ipc';

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn<(name: string, api: unknown) => void>() },
  webUtils: { getPathForFile: vi.fn((file: { name: string }) => `/dropped/${file.name}`) },
  ipcRenderer: {
    invoke: vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(async () => 'result'),
    on: vi.fn<(channel: string, listener: (...args: unknown[]) => void) => void>(),
    removeListener: vi.fn<(channel: string, listener: (...args: unknown[]) => void) => void>(),
  },
}));
vi.mock('electron', () => electron);

/** Runs the preload script and returns what it put on `window.cockpit`. */
async function exposedApi(): Promise<CockpitApi> {
  vi.resetModules();
  await import('../src/app/preload');
  const [name, api] = electron.contextBridge.exposeInMainWorld.mock.calls[0] ?? [];
  expect(name).toBe('cockpit');
  return api as CockpitApi;
}

beforeEach(() => vi.clearAllMocks());

describe('preload', () => {
  it('exposes one cockpit object and sends each call down its own channel', async () => {
    const api = await exposedApi();
    // the api and the one helper for drops, nothing else
    expect(electron.contextBridge.exposeInMainWorld.mock.calls.map(([name]) => name)).toEqual(['cockpit', 'dropped']);
    expect(Object.keys(api).sort()).toEqual(Object.keys(IPC_CHANNELS).sort());

    for (const name of Object.keys(IPC_CHANNELS) as (keyof CockpitApi)[]) {
      if (name === 'onChange' || name === 'onRunChange' || name === 'onQueue' || name === 'onTerminal' || name === 'onMenu') continue;
      electron.ipcRenderer.invoke.mockClear();
      const call = api[name] as (...args: unknown[]) => Promise<unknown>;
      expect(await call('a1', 'second')).toBe('result');
      expect(electron.ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS[name], 'a1', 'second');
    }
  });

  it('onChange gives the callback the lane view and not the ipc event, and the returned function unsubscribes', async () => {
    const api = await exposedApi();
    const callback = vi.fn();
    const unsubscribe = api.onChange(callback);

    const [channel, listener] = electron.ipcRenderer.on.mock.calls[0] ?? [];
    expect(channel).toBe('cockpit:change');
    const view = { id: 'a1' };
    listener?.({ sender: 'the ipc event: must not reach the page' }, view);
    expect(callback).toHaveBeenCalledExactlyOnceWith(view);

    unsubscribe();
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith('cockpit:change', listener);
  });

  it('onMenu gives the page what the menu bar was asked', async () => {
    const api = await exposedApi();
    const callback = vi.fn();
    api.onMenu(callback);
    const [channel, listener] = electron.ipcRenderer.on.mock.calls[0] ?? [];
    expect(channel).toBe('cockpit:menu');
    listener?.({ sender: 'kept back' }, { action: 'newLane' });
    expect(callback).toHaveBeenCalledExactlyOnceWith({ action: 'newLane' });
  });

  it('tells the page where a dropped folder is', async () => {
    await exposedApi();
    const dropped = electron.contextBridge.exposeInMainWorld.mock.calls[1]![1] as { pathOf(file: { name: string }): string };
    expect(dropped.pathOf({ name: 'repo' })).toBe('/dropped/repo');
  });

  it('onTerminal does the same on the terminal channel', async () => {
    const api = await exposedApi();
    const callback = vi.fn();
    api.onTerminal(callback);
    const [channel, listener] = electron.ipcRenderer.on.mock.calls[0] ?? [];
    expect(channel).toBe('cockpit:terminal');
    listener?.({ sender: 'no' }, { id: 't1', data: 'x' });
    expect(callback).toHaveBeenCalledExactlyOnceWith({ id: 't1', data: 'x' });
  });

  it('onRunChange does the same on the run channel', async () => {
    const api = await exposedApi();
    const callback = vi.fn();
    const unsubscribe = api.onRunChange(callback);

    const [channel, listener] = electron.ipcRenderer.on.mock.calls[0] ?? [];
    expect(channel).toBe('cockpit:runChange');
    const view = { id: 'r1' };
    listener?.({ sender: 'the ipc event: must not reach the page' }, view);
    expect(callback).toHaveBeenCalledExactlyOnceWith(view);

    unsubscribe();
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith('cockpit:runChange', listener);
  });
});
