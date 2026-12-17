// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentBlock, MANUS_NOTES, manusBlock, RECIPES, SIGNED_IN, signedInBlock } from '../../core/providers';
import { REGISTRY_URL } from '../../core/registry';
import type { Registry } from '../shared/ipc';
import { AgentSetup } from './AgentSetup';

afterEach(cleanup);

const MINIMAX = RECIPES[0];
const OLLAMA = RECIPES[3];
if (MINIMAX === undefined || OLLAMA === undefined) throw new Error('the recipes changed: update this test');

const REGISTRY: Registry = {
  agents: [
    { id: 'gemini', name: 'Gemini CLI', version: '0.68.0', description: "Google's official CLI for Gemini", license: 'Apache-2.0', launch: { command: 'npx', args: ['-y', '@google/gemini-cli@0.68.0', '--acp'] } },
    { id: 'opencode', name: 'OpenCode', version: '2.2.7', description: 'The open source coding agent', license: 'MIT', launch: { command: 'opencode', args: ['acp'] }, install: 'https://opencode.ai' },
    { id: 'fast-agent', name: 'fast-agent', version: '0.10.1', description: 'Multi-provider agents', license: 'Apache 2.0', launch: { command: 'uvx', args: ['fast-agent-acp==0.10.1', '-x'], env: { FAST_AGENT_MODEL: 'codexplan' } } },
  ],
  skipped: [{ id: 'docker-agent', reason: 'distribution has no kind this cockpit can start (docker)' }],
};

const props = (over: Partial<Parameters<typeof AgentSetup>[0]> = {}) => ({ loadRegistry: vi.fn(async () => REGISTRY), server: false, onClose: vi.fn(), ...over });
const settled = () => act(async () => {});
const block = () => (screen.getByLabelText('Block for .cockpit.yml') as HTMLElement).textContent;

function clipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}

describe('AgentSetup', () => {
  it('lists the recipes and a server of your own, and leaves the registry alone until asked', () => {
    const p = props();
    render(<AgentSetup {...p} />);
    for (const recipe of RECIPES) expect(screen.getByRole('button', { name: recipe.label })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Another Anthropic-compatible server' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load the ACP registry' })).toBeTruthy();
    expect(screen.getByText(REGISTRY_URL, { exact: false })).toBeTruthy(); // the one fetch is shown with its address
    expect(p.loadRegistry).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Block for .cockpit.yml')).toBeNull();
  });

  it('gives an agent on your own account: its block, and how to sign a second account in', () => {
    render(<AgentSetup {...props()} />);
    const codex = SIGNED_IN.find((agent) => agent.id === 'codex') as (typeof SIGNED_IN)[number];
    fireEvent.click(screen.getByRole('button', { name: codex.label }));
    expect(screen.getByText(codex.notes[0] as string)).toBeTruthy();
    expect(block()).toBe(signedInBlock(codex));

    fireEvent.change(screen.getByLabelText('Account folder (for a second account)'), { target: { value: '/home/u/.codex-work' } });
    expect(block()).toBe(signedInBlock(codex, { account: '/home/u/.codex-work' }));
    expect(screen.getByText("mkdir -p '/home/u/.codex-work' && CODEX_HOME='/home/u/.codex-work' npx -y @openai/codex login")).toBeTruthy();
  });

  it('asks for the bridge of Claude Code, and shows the block once it has its path', () => {
    render(<AgentSetup {...props({ server: true })} />);
    const claude = SIGNED_IN.find((agent) => agent.id === 'claude') as (typeof SIGNED_IN)[number];
    fireEvent.click(screen.getByRole('button', { name: claude.label }));
    expect(screen.queryByLabelText('Block for .cockpit.yml')).toBeNull();
    fireEvent.change(screen.getByLabelText('Path to the bridge'), { target: { value: '/srv/claude-cli-acp.mjs' } });
    expect(block()).toBe(signedInBlock(claude, { bridge: '/srv/claude-cli-acp.mjs' }));
  });

  it('a recipe shows its notes, the variable that holds the key and the block, ready to paste', () => {
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: MINIMAX.label }));

    expect(screen.getByText(MINIMAX.notes[0] as string)).toBeTruthy();
    expect(screen.getByText(/MINIMAX_API_KEY/, { selector: 'code' })).toBeTruthy();
    expect(screen.getByText(`${MINIMAX.docs}`, { exact: false })).toBeTruthy();
    expect(block()).toBe(agentBlock(MINIMAX));
    expect(block()).toContain('ANTHROPIC_AUTH_TOKEN=$MINIMAX_API_KEY');
  });

  it('picking another recipe starts its fields from that recipe, not from what was typed for the last one', () => {
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: MINIMAX.label }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'cheap' } });

    fireEvent.click(screen.getByRole('button', { name: RECIPES[1]?.label as string }));
    expect((screen.getByLabelText('Agent name') as HTMLInputElement).value).toBe('kimi');
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe(RECIPES[1]?.model);
  });

  it('the block follows the name, model and address typed', () => {
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: MINIMAX.label }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'cheap' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'MiniMax-M3' } });
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'https://api.minimaxi.com/anthropic' } });

    expect(block()).toBe(agentBlock(MINIMAX, { name: 'cheap', model: 'MiniMax-M3', baseUrl: 'https://api.minimaxi.com/anthropic' }));
  });

  it('a value that is refused shows the reason in place of the block, and nothing to copy', () => {
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: MINIMAX.label }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'has space' } });

    expect(screen.getByRole('alert').textContent).toMatch(/agent name/);
    expect(screen.queryByLabelText('Block for .cockpit.yml')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });

  it('the local recipe says no key is needed instead of naming a variable', () => {
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: OLLAMA.label }));
    expect(screen.getByText('No key needed.')).toBeTruthy();
    expect(screen.queryByText(/export /)).toBeNull();
    expect(block()).toBe(agentBlock(OLLAMA));
  });

  it('Copy puts exactly the block on the clipboard and says so; a copy that fails says why', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    clipboard(writeText);
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: MINIMAX.label }));

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await settled();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(agentBlock(MINIMAX));
    expect(screen.getByRole('status').textContent).toBe('Copied');

    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'other' } });
    expect(screen.queryByRole('status')).toBeNull(); // a new block has not been copied

    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await settled();
    expect(screen.getByRole('status').textContent).toMatch(/Could not copy: denied/);
  });

  it('your own server: the block appears once the address, model and key variable are typed, and a bad one is refused', () => {
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Another Anthropic-compatible server' }));
    expect(screen.queryByLabelText('Block for .cockpit.yml')).toBeNull(); // nothing typed yet, and no error either
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'api.deepseek.com' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'deepseek-chat' } });
    fireEvent.change(screen.getByLabelText('Key variable'), { target: { value: 'DEEPSEEK_API_KEY' } });
    expect(screen.getByRole('alert').textContent).toMatch(/address/);

    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'https://api.deepseek.com/anthropic' } });
    expect(block()).toContain('ANTHROPIC_BASE_URL: https://api.deepseek.com/anthropic');
    expect(block()).toContain('ANTHROPIC_AUTH_TOKEN=$DEEPSEEK_API_KEY');
  });

  it('Manus: says what it does not see and which variable holds the key, and shows the block once the path to the bridge is typed', () => {
    const bridge = '/opt/agent-ide/out/manus-acp/main.mjs';
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manus' }));

    for (const note of MANUS_NOTES) expect(screen.getByText(note)).toBeTruthy();
    expect(screen.getByText(/MANUS_API_KEY/, { selector: 'code' })).toBeTruthy();
    expect(screen.queryByLabelText('Block for .cockpit.yml')).toBeNull(); // no path yet, and no error either
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(screen.getByLabelText('Path to the bridge'), { target: { value: ` ${bridge} ` } });
    expect(block()).toBe(manusBlock({ bridge }));
    expect(block()).toContain('worktree: false');
    expect(block()).toContain('- MANUS_API_KEY');
  });

  it('Manus: the block follows the name and the profile; a path that is not a full path or a profile it does not know is refused in place of the block', () => {
    const bridge = '/opt/agent-ide/out/manus-acp/main.mjs';
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manus' }));

    fireEvent.change(screen.getByLabelText('Path to the bridge'), { target: { value: 'out/manus-acp/main.mjs' } });
    expect(screen.getByRole('alert').textContent).toMatch(/bridge/);
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Path to the bridge'), { target: { value: bridge } });
    fireEvent.change(screen.getByLabelText('Profile (optional)'), { target: { value: 'fast' } });
    expect(screen.getByRole('alert').textContent).toMatch(/MANUS_AGENT_PROFILE/);

    fireEvent.change(screen.getByLabelText('Profile (optional)'), { target: { value: 'max' } });
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'research' } });
    expect(block()).toBe(manusBlock({ bridge, name: 'research', profile: 'max' }));
  });

  it('loads the registry on request, lists what it holds, and shows the block of the one picked', async () => {
    const p = props();
    render(<AgentSetup {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load the ACP registry' }));
    await settled();

    expect(p.loadRegistry).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: /Gemini CLI/ }).textContent).toContain('Apache-2.0');
    fireEvent.click(within(screen.getByRole('group', { name: 'From the ACP registry' })).getByRole('button', { name: /OpenCode/ }));
    expect(screen.getByText('The open source coding agent', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText(/https:\/\/opencode\.ai/)).toBeTruthy(); // where to install a program that is not fetched for you
    expect(block()).toBe('  opencode:\n    command: opencode\n    args:\n      - acp\n');

    fireEvent.click(screen.getByRole('button', { name: /fast-agent/ }));
    expect(block()).toContain('FAST_AGENT_MODEL: codexplan');
    expect(screen.getByText(/uv must be installed/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'fa' } });
    expect(block()).toMatch(/^ {2}fa:/);
  });

  it('says how many registry entries it could not use, and why', async () => {
    render(<AgentSetup {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load the ACP registry' }));
    await settled();

    const details = screen.getByText('1 entry could not be used').closest('details') as HTMLElement;
    expect(within(details).getByText(/docker-agent: distribution has no kind/)).toBeTruthy();
  });

  it('a registry that cannot be loaded says why and can be tried again', async () => {
    const loadRegistry = vi.fn<() => Promise<Registry>>().mockRejectedValueOnce(new Error('registry: no answer in 15 s')).mockResolvedValueOnce(REGISTRY);
    render(<AgentSetup {...props({ loadRegistry })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load the ACP registry' }));
    await settled();
    expect(screen.getByRole('alert').textContent).toBe('registry: no answer in 15 s');

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settled();
    expect(loadRegistry).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: /Gemini CLI/ })).toBeTruthy();
  });

  it('Close asks to close', () => {
    const p = props();
    render(<AgentSetup {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(p.onClose).toHaveBeenCalledOnce();
  });

  it('the first recipe has the focus when the window opens, and Escape closes it', () => {
    const p = props();
    render(<AgentSetup {...p} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: MINIMAX.label }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(p.onClose).toHaveBeenCalledOnce();
  });
});
