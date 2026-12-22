// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../shared/ipc';
import { Transcript } from './Transcript';

afterEach(cleanup);

const said = (text: string): AgentEvent => ({ type: 'message', kind: 'agent', text });
const step = (id: string, status: 'running' | 'done' | 'failed' = 'done', title = `edit ${id}`): AgentEvent => ({ type: 'tool', id, title, status });

describe('Transcript', () => {
  it('renders what an agent wrote as markdown, and makes no element of its raw HTML', () => {
    render(<Transcript log={[said('## Done\n\n- **one**\n\n| a |\n|---|\n| 1 |\n\n[docs](https://example.com/x) <img src=x>')]} task="" />);
    expect(screen.getByRole('heading', { name: 'Done' })).toBeTruthy();
    expect(screen.getByRole('listitem').textContent).toBe('one');
    expect(screen.getByRole('table')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'docs' });
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('title')]).toEqual(['https://example.com/x', '_blank', 'https://example.com/x']);
    expect(document.querySelector('img')).toBeNull();
  });

  it('copies a block of code', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<Transcript log={[said('```js\nconst a = 1;\n```')]} task="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith('const a = 1;\n');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('folds steps that follow one another into a line that counts them and names the one in progress', () => {
    render(<Transcript log={[step('a'), step('b', 'failed'), step('c', 'running', 'run tests'), said('so'), step('d')]} task="" />);
    expect(screen.getByText('3 steps, 1 failed · run tests').closest('details')?.textContent).toContain('edit a');
    expect(screen.getByText(/edit d/).closest('details')).toBeNull(); // one step needs no fold
  });

  it('folds thinking away and leaves the cockpit’s own lines in sight', () => {
    render(<Transcript log={[{ type: 'message', kind: 'thought', text: 'hm' }, { type: 'message', kind: 'notice', text: 'Accepted without asking: edit a' }]} task="" />);
    expect(screen.getByText('hm').closest('details')?.querySelector('summary')?.textContent).toBe('Thinking');
    expect(screen.getByText('Accepted without asking: edit a').closest('details')).toBeNull();
  });

  it('says nothing of a turn that ended as it should, and why of one that did not', () => {
    render(<Transcript log={[{ type: 'done', stopReason: 'end_turn' }, { type: 'done', stopReason: 'max_tokens' }]} task="" />);
    expect(screen.queryByText(/end_turn/)).toBeNull();
    expect(screen.getByText('Stopped: max_tokens')).toBeTruthy();
  });

  it('says that the agent is working', () => {
    const { rerender } = render(<Transcript log={[]} task="do it" working />);
    expect(screen.getByText('Working…')).toBeTruthy();
    rerender(<Transcript log={[]} task="do it" />);
    expect(screen.queryByText('Working…')).toBeNull();
  });
});
