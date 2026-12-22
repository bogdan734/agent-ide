import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectWorkspace, newProject, sshHosts } from '../src/app/main/folders';
import { menuTemplate } from '../src/app/main/menu';
import { speak } from '../src/app/shared/text';
import { fileRecents } from '../src/app/main/recents';
import type { Runner } from '../src/core/runner-types';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'app-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the recent workspaces', () => {
  it('keep the last ten, newest first, each once', () => {
    const recents = fileRecents(join(dir, 'recent.json'));
    expect(recents.list()).toEqual([]);
    for (let n = 1; n <= 12; n++) recents.add(`/repo/${n}`);
    recents.add('/repo/5');
    expect(recents.list().slice(0, 3)).toEqual(['/repo/5', '/repo/12', '/repo/11']);
    expect(recents.list()).toHaveLength(10);
  });

  it('refuse a file that is not a list, rather than guess', () => {
    writeFileSync(join(dir, 'recent.json'), '{}');
    expect(() => fileRecents(join(dir, 'recent.json')).list()).toThrow('is not a list of workspaces');
  });
});

describe('folders', () => {
  it('make a project for a task that has none, named after it, with a repository and nothing to run', async () => {
    const parent = join(dir, 'projects');
    const made = await newProject(parent, 'Зроби мені сайт: a landing page, please');
    expect(made.workspace).toBe(join(parent, 'зроби-мені-сайт-a'));
    expect(made.fingerprint).toBeTypeOf('string');
    expect(await inspectWorkspace(made.workspace)).toMatchObject({ git: true, check: 'true' });
    expect((await newProject(parent, 'Зроби мені сайт: a shop')).workspace).toBe(join(parent, 'зроби-мені-сайт-a-2'));
    expect((await newProject(parent, '!!!')).workspace).toBe(join(parent, 'project'));
  });

  it('gives the url of the top of a repository on a server', async () => {
    const answer = { code: 0, stdout: 'git:/srv/my repo\n', stderr: '' };
    const runner = { kind: 'ssh', exec: vi.fn(async () => answer), close: vi.fn(async () => {}) } as unknown as Runner;
    const found = await inspectWorkspace('ssh://me@host:2222/srv/my%20repo/src', () => runner);
    expect(found.workspace).toBe('ssh://me@host:2222/srv/my%20repo');
    expect(runner.close).toHaveBeenCalledOnce();
  });

  it('reads the hosts of an ssh config, and none when there is no config', async () => {
    writeFileSync(join(dir, 'config'), 'Host box\n');
    expect(await sshHosts(join(dir, 'config'))).toEqual(['box']);
    expect(await sshHosts(join(dir, 'nothing'))).toEqual([]);
  });
});

describe('the menu', () => {
  it('offers opening folders and the recent ones, and tells the page what was chosen', () => {
    const send = vi.fn();
    const file = menuTemplate({ recents: ['/repo/a'], send }).find((menu) => menu.label === 'File')!.submenu as Electron.MenuItemConstructorOptions[];
    const open = file.find((item) => item.label === 'Open Folder…')!;
    expect(open.accelerator).toBe('CmdOrCtrl+O');
    (open.click as () => void)();
    ((file.find((item) => item.label === 'Open Recent')!.submenu as Electron.MenuItemConstructorOptions[])[0]!.click as () => void)();
    expect(send.mock.calls).toEqual([[{ action: 'openFolder' }], [{ action: 'openRecent', workspace: '/repo/a' }]]);
  });

  it('words every entry in the language spoken, Electron’s own ones too', () => {
    speak('ru');
    const labels = menuTemplate({ recents: [], send: vi.fn() }).flatMap((menu) => [menu.label, ...(menu.submenu as Electron.MenuItemConstructorOptions[]).map((item) => item.label)]);
    speak('en');
    expect(labels).toContain('Открыть папку…');
    expect(labels).toContain('Вставить');
    expect(labels.filter((label) => label !== undefined && label !== 'agent-ide' && !/[а-я]/i.test(label))).toEqual([]);
  });
});
