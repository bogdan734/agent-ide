import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneRepository, cloneTarget } from '../src/core/clone';
import { createCockpit } from '../src/core/cockpit';
import { createRunner, type Runner } from '../src/core/runner';
import { ensureRepository, inspectFolder } from '../src/core/setup';
import { sshHostNames } from '../src/core/ssh-config';
import { isolateGit, makeRepo } from './helpers/repo';

let dir: string;
let runner: Runner;

beforeEach(() => {
  isolateGit();
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'setup-'));
  runner = createRunner({ kind: 'local', path: dir });
});

afterEach(async () => {
  await runner.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const git = async (...args: string[]) => (await runner.exec(['git', '-C', dir, ...args])).stdout;

describe('a folder before it is a workspace', () => {
  it('says whether it is a repository and what check its files suggest', async () => {
    writeFileSync(join(dir, 'package.json'), '{ "scripts": { "test": "vitest run" } }');
    expect(await inspectFolder(runner, dir)).toEqual({ root: dir, git: false, config: false, check: 'npm install --no-audit --no-fund --no-save && npm test' });
  });

  it('installs what a JavaScript project needs before its test, with the tool its lockfile names: a new lane has nothing installed', async () => {
    writeFileSync(join(dir, 'package.json'), '{ "scripts": { "test": "vitest run" } }');
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
    expect((await inspectFolder(runner, dir)).check).toBe('pnpm install --frozen-lockfile && pnpm test');
    rmSync(join(dir, 'pnpm-lock.yaml'));
    writeFileSync(join(dir, 'yarn.lock'), '');
    expect((await inspectFolder(runner, dir)).check).toBe('yarn install --frozen-lockfile && yarn test');
  });

  it('finds the top of its repository, and the config that is there', async () => {
    const repo = makeRepo();
    repo.write('.cockpit.yml', 'gate: "true"\n');
    repo.write('src/a.txt', 'a\n');
    repo.commitAll('init');
    expect(await inspectFolder(runner, join(repo.dir, 'src'))).toMatchObject({ root: repo.dir, git: true, config: true, check: 'true' });
    repo.remove();
  });
});

describe('starting a repository in a folder that has none', () => {
  const first = async () => (await git('show', '--name-only', '--format=%s', 'HEAD')).trim().split('\n');

  it('commits its files without secrets and dependencies, and then opens as a workspace with no config', async () => {
    writeFileSync(join(dir, 'app.js'), 'x\n');
    writeFileSync(join(dir, '.env'), 'KEY=secret\n');
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules', 'dep.js'), 'y\n');

    await ensureRepository(runner, dir);

    expect(await first()).toEqual(['first commit', '', 'app.js']);
    const cockpit = await createCockpit({ workspace: { kind: 'local', path: dir }, detect: async () => ({}) });
    expect(cockpit.config()).toMatchObject({ detected: true, gate: 'true' });
    await cockpit.close();
  });

  it('gives an empty folder its first commit too', async () => {
    await ensureRepository(runner, dir);
    expect(await first()).toEqual(['first commit']);
  });

  it('leaves a repository that has commits as it is', async () => {
    await git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    await git('add', 'a.txt');
    await git('commit', '-q', '-m', 'init');
    writeFileSync(join(dir, 'staged.txt'), 's\n');
    await git('add', 'staged.txt');

    await ensureRepository(runner, dir);

    expect((await git('log', '--format=%s')).trim()).toBe('init');
    expect((await git('status', '--porcelain')).trim()).toBe('A  staged.txt');
  });

  it("runs none of the folder's git hooks: the person has not trusted it yet", async () => {
    await git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch "${dir}/hook-ran"\nexit 1\n`);
    chmodSync(join(dir, '.git', 'hooks', 'pre-commit'), 0o755);
    await ensureRepository(runner, dir);
    expect(existsSync(join(dir, 'hook-ran'))).toBe(false);
    expect((await git('log', '--format=%s')).trim()).toBe('first commit');
  });

  it('refuses the home folder: everything in it would be committed', async () => {
    vi.stubEnv('HOME', dir);
    await expect(ensureRepository(runner, dir)).rejects.toThrow('home folder');
    expect(existsSync(join(dir, '.git'))).toBe(false);
  });
});

describe('cloning', () => {
  it('takes https, ssh and GitHub short names, and nothing that runs a program', () => {
    expect(cloneTarget('owner/name')).toEqual({ url: 'https://github.com/owner/name.git', name: 'name' });
    expect(cloneTarget(' https://example.com/a/b.git ')).toEqual({ url: 'https://example.com/a/b.git', name: 'b' });
    expect(cloneTarget('git@github.com:owner/repo.git')).toEqual({ url: 'git@github.com:owner/repo.git', name: 'repo' });
    for (const bad of ['ext::sh -c id', '--upload-pack=x', 'file:///etc', 'https://example.com/..', '']) expect(() => cloneTarget(bad), bad).toThrow('cannot clone');
  });

  it('clones into a new folder of the parent, and never into one that exists', async () => {
    const source = makeRepo();
    source.write('a.txt', 'a\n');
    source.commitAll('init');
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.${source.dir}.insteadOf`);
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://example.com/demo.git');

    expect(await cloneRepository(runner, 'https://example.com/demo.git', dir)).toBe(join(dir, 'demo'));
    expect(existsSync(join(dir, 'demo', 'a.txt'))).toBe(true);
    await expect(cloneRepository(runner, 'https://example.com/demo.git', dir)).rejects.toThrow('already exists');
    source.remove();
  });
});

describe('the hosts of ~/.ssh/config', () => {
  it('are the names it gives, without patterns, each once', () => {
    expect(sshHostNames('Host server box\n  HostName 1.2.3.4\nHost *.internal\nhost gpu\nHost !bad *\nMatch host x\n# Host commented\nHost gpu\n')).toEqual(['server', 'box', 'gpu']);
  });
});
