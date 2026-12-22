import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectAgents } from '../src/core/detect';
import { createRunner, type Runner } from '../src/core/runner';

const BRIDGE = '/app/out/claude-cli-acp/main.mjs';

let dir: string;
let runner: Runner;
let keys: Record<string, string>;

/** A program on the PATH that prints what it is told, whatever its arguments. */
const program = (name: string, script: string) => {
  const file = join(dir, 'bin', name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
};
const file = (path: string, text: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};

const detect = (bridge: string | undefined = BRIDGE) => detectAgents(runner, { bridge, variables: (name) => keys[name] });
const account = async (id: string, bridge?: string) => (await detect(bridge)).accounts.find((one) => one.id === id);

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'detect-'));
  mkdirSync(join(dir, 'bin'));
  runner = createRunner({ kind: 'local', path: dir });
  keys = {};
  vi.stubEnv('PATH', `${join(dir, 'bin')}:/usr/bin:/bin`);
  vi.stubEnv('HOME', dir);
  for (const name of ['CODEX_HOME', 'COPILOT_HOME', 'XDG_DATA_HOME']) vi.stubEnv(name, '');
  program('npx', 'exit 0');
});

afterEach(async () => {
  await runner.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const claude = (loggedIn: boolean) => program('claude', `printf '{\\n  "loggedIn": ${loggedIn},\\n  "email": "someone@example.com"\\n}\\n'`);

describe('the agents that need no config', () => {
  it('gives Claude Code, signed in, as a fast and a strong agent', async () => {
    claude(true);
    const { agents, accounts } = await detect();
    expect(Object.keys(agents)).toEqual(['claude-fast', 'claude']);
    expect(agents['claude']).toMatchObject({ id: 'claude', command: 'node', args: [BRIDGE], tier: 'strong', family: 'claude', env: { ANTHROPIC_API_KEY: '', ANTHROPIC_MODEL: 'opus' } });
    expect(agents['claude-fast']).toMatchObject({ tier: 'fast', env: { ANTHROPIC_MODEL: 'sonnet' } });
    expect(accounts).toContainEqual({ id: 'claude', state: 'ready', agents: ['claude-fast', 'claude'] });
    // the status of a sign-in holds an email address: only whether there is one comes back
    expect(JSON.stringify({ agents, accounts })).not.toContain('someone@example.com');
  });

  it('says when Claude Code is signed out, missing, or has no bridge where it runs', async () => {
    expect(await account('claude')).toEqual({ id: 'claude', state: 'missing', agents: [] });
    claude(false);
    expect(await account('claude')).toEqual({ id: 'claude', state: 'signed-out', agents: [] });
    claude(true);
    expect(await account('claude', '')).toEqual({ id: 'claude', state: 'missing', agents: [] });
    expect((await detect('')).agents).toEqual({});
  });

  it('takes a Codex sign-in from its auth file', async () => {
    expect(await account('codex')).toMatchObject({ state: 'signed-out' });
    file('.codex/auth.json', '{}');
    expect(Object.keys((await detect()).agents)).toEqual(['codex-fast', 'codex']);
    expect(await account('codex')).toMatchObject({ state: 'ready' });
  });

  it('takes a Copilot sign-in from its config', async () => {
    file('.copilot/config.json', '{\n  "trusted_folders": []\n}\n');
    expect(await account('copilot')).toMatchObject({ state: 'signed-out' });
    file('.copilot/config.json', '{\n  "loggedInUsers": [\n    { "login": "someone" }\n  ]\n}\n');
    expect(await account('copilot')).toMatchObject({ state: 'ready', agents: ['copilot'] });
  });

  it('takes OpenCode 2 with a provider connected: an older one would not ask before it acts', async () => {
    program('opencode', 'echo 1.19.6');
    file('.local/share/opencode/auth.json', '{ "openrouter": { "type": "api" } }');
    expect(await account('opencode')).toMatchObject({ state: 'missing' });
    program('opencode', 'echo 2.0.1');
    expect(await account('opencode')).toMatchObject({ state: 'ready', agents: ['opencode'] });
    file('.local/share/opencode/auth.json', '{}');
    expect(await account('opencode')).toMatchObject({ state: 'signed-out' });
  });

  it('takes Antigravity when its program is there', async () => {
    expect(await account('antigravity')).toMatchObject({ state: 'missing' });
    program('agy', 'exit 0');
    expect(await account('antigravity')).toMatchObject({ state: 'ready', agents: ['antigravity'] });
  });

  it('uses the keys of the shell only when no plan is signed in, and a local model only when there is neither', async () => {
    program('ollama', `printf 'NAME            ID\\nllama3.2:3b     1\\nqwen2.5-coder:7b 2\\n'`);
    expect((await detect()).agents).toMatchObject({ local: { tier: 'local', env: { ANTHROPIC_MODEL: 'qwen2.5-coder:7b' } } });
    expect(await account('ollama')).toEqual({ id: 'ollama', state: 'ready', agents: ['local'] });

    keys = { MOONSHOT_API_KEY: 'sk-not-real' };
    const withKey = await detect();
    expect(Object.keys(withKey.agents)).toEqual(['kimi']);
    expect(withKey.agents['kimi']).toMatchObject({ envPass: ['ANTHROPIC_AUTH_TOKEN=$MOONSHOT_API_KEY'] });
    expect(JSON.stringify(withKey)).not.toContain('sk-not-real');
    expect(await account('ollama')).toEqual({ id: 'ollama', state: 'ready', agents: [] });

    claude(true);
    expect(Object.keys((await detect()).agents)).toEqual(['claude-fast', 'claude']);
  });

  it('finds nothing on a bare machine', async () => {
    rmSync(join(dir, 'bin', 'npx'));
    const { agents, accounts } = await detect();
    expect(agents).toEqual({});
    expect(accounts.map((one) => [one.id, one.state])).toEqual([
      ['claude', 'missing'],
      ['codex', 'missing'],
      ['copilot', 'missing'],
      ['antigravity', 'missing'],
      ['opencode', 'missing'],
      ['ollama', 'missing'],
    ]);
  });
});
