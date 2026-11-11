import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchRegistry, parseRegistry, registryBlock, REGISTRY_URL, type RegistryAgent } from '../src/core/registry';
import { inFile, loadYaml } from './fixtures/config-text';

type Entry = Record<string, unknown>;

/** A trimmed copy of the real registry (2026-11-11): eight agents that cover npx, uvx and binary starts. */
const fixture = JSON.parse(readFileSync(new URL('./fixtures/acp-registry.json', import.meta.url), 'utf8')) as { agents: Entry[] };
const withAgents = (agents: Entry[]) => ({ ...fixture, agents });
const entry = (id: string): Entry => structuredClone(fixture.agents.find((agent) => agent.id === id) as Entry);

const parsed = parseRegistry(fixture);
const agent = (id: string) => parsed.agents.find((each) => each.id === id) as RegistryAgent;

describe('parseRegistry', () => {
  it('reads the real shape: name, version, licence and links, in the registry order, nothing left out', () => {
    expect(parsed.agents.map((each) => each.id)).toEqual(['claude-acp', 'gemini', 'fast-agent', 'auggie', 'opencode', 'amp-acp', 'cursor', 'junie']);
    expect(parsed.skipped).toEqual([]);
    expect(agent('gemini')).toMatchObject({
      name: 'Gemini CLI',
      version: '0.68.0',
      license: 'Apache-2.0',
      website: 'https://geminicli.com',
      repository: 'https://github.com/google-gemini/gemini-cli',
    });
  });

  it('npx becomes npx -y with the package and its args; an agent that also ships a binary is started through npx', () => {
    expect(agent('gemini').launch).toEqual({ command: 'npx', args: ['-y', '@google/gemini-cli@0.68.0', '--acp'] });
    expect(agent('claude-acp').launch).toEqual({ command: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp@0.106.0'] });
    expect(agent('claude-acp')).not.toHaveProperty('install');
  });

  it('keeps the environment the registry gives, for npx and for uvx', () => {
    expect(agent('auggie').launch.env).toEqual({ AUGMENT_DISABLE_AUTO_UPDATE: '1' });
    expect(agent('fast-agent').launch).toEqual({ command: 'uvx', args: ['fast-agent-acp==0.10.1', '-x'], env: { FAST_AGENT_MODEL: 'codexplan' } });
  });

  it('a binary is its command name once installed, with the page to install it from; a Windows build is never the one chosen', () => {
    expect(agent('opencode')).toMatchObject({ launch: { command: 'opencode', args: ['acp'] }, install: 'https://opencode.ai' });
    expect(agent('amp-acp')).toMatchObject({ launch: { command: 'amp-acp', args: [] }, install: 'https://github.com/tao12345666333/amp-acp' });
    expect(agent('cursor').launch).toEqual({ command: 'cursor-agent', args: ['acp'] });
    expect(agent('junie').launch).toEqual({ command: 'junie', args: ['--acp=true'] });
  });

  it('leaves out an entry it cannot read or cannot start, says why, and keeps the rest', () => {
    const odd = (id: string, change: Entry) => ({ ...entry('gemini'), id, ...change });
    const result = parseRegistry(
      withAgents([
        entry('gemini'),
        odd('docker-agent', { distribution: { docker: { image: 'x' } } }),
        odd('no-version', { version: 3 }),
        odd('dash-package', { distribution: { npx: { package: '--registry=https://evil.example' } } }),
        odd('windows-only', { distribution: { binary: { 'windows-x86_64': { archive: 'https://a.example/x.zip', cmd: './x.exe' } } } }),
        odd('bad-env', { distribution: { npx: { package: 'p@1.0.0', env: { 'NO SPACE': 'x' } } } }),
        odd('multi-line-env', { distribution: { npx: { package: 'p@1.0.0', env: { A: 'one\ntwo' } } } }),
        odd('has space', {}),
      ]),
    );
    expect(result.agents.map((each) => each.id)).toEqual(['gemini']);
    const reasons = Object.fromEntries(result.skipped.map((each) => [each.id, each.reason]));
    expect(Object.keys(reasons)).toEqual(['docker-agent', 'no-version', 'dash-package', 'windows-only', 'bad-env', 'multi-line-env', 'has space']);
    expect(reasons['docker-agent']).toMatch(/docker/);
    expect(reasons['no-version']).toMatch(/version/);
    expect(reasons['dash-package']).toMatch(/package/);
    expect(reasons['windows-only']).toMatch(/Windows/);
    expect(reasons['bad-env']).toMatch(/env/);
    expect(reasons['multi-line-env']).toMatch(/env/);
    expect(reasons['has space']).toMatch(/id/);
  });

  it('names an entry that is not even an object by its place in the list', () => {
    expect(parseRegistry(withAgents([entry('gemini'), 7 as unknown as Entry])).skipped).toEqual([{ id: '#1', reason: expect.stringMatching(/object/) }]);
  });

  it('keeps a link only when it is https, so nothing it shows can be a script or a local file', () => {
    const [odd] = parseRegistry(withAgents([{ ...entry('opencode'), id: 'odd-links', website: 'javascript:alert(1)', repository: 'http://insecure.example/x' }])).agents;
    expect(odd?.website).toBeUndefined();
    expect(odd?.repository).toBeUndefined();
    expect(odd).not.toHaveProperty('install');
  });

  it.each([['null', null], ['a list', []], ['text', 'registry'], ['an object without agents', {}], ['agents that is not a list', { agents: 'x' }]])(
    'refuses %s',
    (_what, json) => {
      expect(() => parseRegistry(json)).toThrow(/^registry: /);
    },
  );
});

describe('registryBlock', () => {
  it.each(parsed.agents)('$id: its block loads through the config reader as the same command, args and env', async (each) => {
    const loaded = (await loadYaml(inFile(registryBlock(each)))).agents[each.id];
    expect(loaded).toMatchObject({ command: each.launch.command, args: each.launch.args });
    expect(loaded?.env).toEqual(each.launch.env);
  });

  it('holds only how to start the agent: no tier, price or secret, which the person adds from what they know', () => {
    expect(registryBlock(agent('gemini'))).toBe(`  gemini:
    command: npx
    args:
      - -y
      - "@google/gemini-cli@0.68.0"
      - --acp
`);
  });

  it('takes another agent name and refuses one that is not plain', async () => {
    expect(Object.keys((await loadYaml(inFile(registryBlock(agent('gemini'), { name: 'g2' })))).agents)).toEqual(['g2']);
    expect(() => registryBlock(agent('gemini'), { name: 'a b' })).toThrow(/agent name/);
  });

  it('hostile strings stay one value each: a newline, ": " and "#" add no key and comment nothing out', async () => {
    const args = ['--note', 'line one\nevil: true # comment', '- not a list item', '"quoted"', "it's", ': colon first', 'key: value'];
    const [hostile] = parseRegistry(withAgents([{ ...entry('gemini'), id: 'hostile', distribution: { npx: { package: 'p@1.0.0', args } } }])).agents;
    const agents = (await loadYaml(inFile(registryBlock(hostile as RegistryAgent)))).agents;
    expect(Object.keys(agents)).toEqual(['hostile']);
    expect(agents.hostile?.args).toEqual(['-y', 'p@1.0.0', ...args]);
  });
});

describe('fetchRegistry', () => {
  afterEach(() => vi.useRealTimers());
  const answer = (body: string, init?: ResponseInit) => vi.fn<typeof fetch>(async () => new Response(body, init));

  it('makes one GET of the registry file, the only network call, and parses the answer', async () => {
    const get = answer(JSON.stringify(fixture));
    const registry = await fetchRegistry(get);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[0]).toBe('https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json');
    expect(REGISTRY_URL).toBe('https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json');
    expect(registry.agents).toHaveLength(8);
  });

  it('refuses an answer over 2 MB', async () => {
    await expect(fetchRegistry(answer('x'.repeat(2 * 1024 * 1024 + 1)))).rejects.toThrow(/^registry: .*2 MB/);
  });

  it('says when the server answers an error', async () => {
    await expect(fetchRegistry(answer('down', { status: 503 }))).rejects.toThrow(/^registry: .*503/);
  });

  it('says when the answer is not JSON', async () => {
    await expect(fetchRegistry(answer('<html>'))).rejects.toThrow(/^registry: .*JSON/);
  });

  it('gives up after 15 s without an answer', async () => {
    vi.useFakeTimers();
    const silent = vi.fn<typeof fetch>(
      (_url, init) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))),
    );
    const outcome = expect(fetchRegistry(silent)).rejects.toThrow(/^registry: .*15 s/);
    await vi.advanceTimersByTimeAsync(15_000);
    await outcome;
  });
});
