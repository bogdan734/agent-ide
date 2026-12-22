// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatList } from './ChatList';
import type { SubChat } from './chats';
import { at, lane, run } from './lane-fixture';

afterEach(cleanup);

const handlers = () => ({ onSelect: vi.fn(), onSelectSub: vi.fn(), onSelectRun: vi.fn(), onStart: vi.fn(), subs: new Map<string, SubChat[]>() });
const titles = () => screen.getAllByRole('listitem').map((row) => row.querySelector('strong')?.textContent);

describe('ChatList', () => {
  it('lists chats and runs in one list, newest first, each by the first line of its task', () => {
    render(<ChatList lanes={[lane('a1', { prompt: '\nadd a login page\nwith tests' }), lane('b2', { prompt: '' })]} runs={[run('r1', { prompt: 'rewrite the parser' })]} {...handlers()} />);
    expect(titles()).toEqual(['rewrite the parser', 'b2', 'add a login page']);
    expect(screen.queryByText(/a1 ·/)).toBeNull();
  });

  it('says a state only when the work is going on or needs the person, and warns of overlapping chats', () => {
    const overlap = { a: 'a1', b: 'b2', paths: ['src/x.ts'] };
    const lanes = [lane('a1', { state: 'running', overlaps: [overlap] }), lane('b2', { state: 'review', overlaps: [overlap] }), lane('c3', { state: 'gate-ok' })];
    render(<ChatList lanes={lanes} runs={[run('r1', { state: 'awaiting-plan' })]} {...handlers()} />);

    const rows = screen.getAllByRole('listitem');
    expect(within(at(rows, 0)).getByText('awaiting-plan')).toBeTruthy();
    expect(within(at(rows, 1)).queryByText('gate-ok')).toBeNull();
    expect(within(at(rows, 2)).queryByText('review')).toBeNull();
    expect(within(at(rows, 3)).getByText('running')).toBeTruthy();
    // both sides of an overlap see it, and a chat with none shows none
    expect(within(at(rows, 3)).getByText(/overlaps with task of b2 on src\/x\.ts/)).toBeTruthy();
    expect(within(at(rows, 2)).getByText(/overlaps with task of a1 on src\/x\.ts/)).toBeTruthy();
    expect(within(at(rows, 1)).queryByText(/overlaps/)).toBeNull();
  });

  it('keeps a chat’s sub-chats folded until its arrow is clicked, and open while one of them is on screen', () => {
    const h = handlers();
    h.subs.set('a1', [{ lane: lane('a0', { state: 'gate-failed' }), label: 'Earlier attempt · weak' }]);
    const { rerender } = render(<ChatList lanes={[lane('a1'), lane('b2')]} runs={[]} {...h} />);
    expect(screen.queryByText('Earlier attempt · weak')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sub-chats of task of b2' })).toBeNull(); // it has none
    const arrow = screen.getByRole('button', { name: 'Sub-chats of task of a1' });
    expect(arrow.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(arrow);
    fireEvent.click(screen.getByRole('button', { name: /Earlier attempt · weak/ }));
    expect(h.onSelectSub).toHaveBeenCalledExactlyOnceWith('a0');
    fireEvent.click(arrow);
    expect(screen.queryByText('Earlier attempt · weak')).toBeNull();

    rerender(<ChatList lanes={[lane('a1')]} runs={[]} {...h} selected="a0" />);
    expect(screen.getByRole('button', { name: /Earlier attempt · weak/ }).getAttribute('aria-current')).toBe('true');
  });

  it('says nothing about a helper that did its work and is gone', () => {
    const h = handlers();
    h.subs.set('a1', [{ lane: lane('a1-plan', { readOnly: true, state: 'rejected' }), label: 'Plan · strong' }]);
    render(<ChatList lanes={[lane('a1')]} runs={[]} {...h} selected="a1-plan" />);
    expect(screen.getByRole('button', { name: /Plan · strong/ }).textContent).toBe('Plan · strong');
  });

  it('marks the one on screen, reports clicks and says when there are none', () => {
    const h = handlers();
    const { rerender } = render(<ChatList lanes={[]} runs={[]} {...h} />);
    expect(screen.getByText('No chats yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(h.onStart).toHaveBeenCalledOnce();

    rerender(<ChatList lanes={[lane('a1')]} runs={[run('r1')]} selected="a1" {...h} />);
    const [chat, whole] = [screen.getByRole('button', { name: /^task of a1/ }), screen.getByRole('button', { name: /^task of r1/ })];
    expect([chat.getAttribute('aria-current'), whole.getAttribute('aria-current')]).toEqual(['true', null]);
    fireEvent.click(chat);
    expect(h.onSelect).toHaveBeenCalledExactlyOnceWith('a1');
    fireEvent.click(whole);
    expect(h.onSelectRun).toHaveBeenCalledExactlyOnceWith('r1');
  });
});
