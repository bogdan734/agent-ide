// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LaneList } from './LaneList';
import { at, lane } from './lane-fixture';

afterEach(cleanup);

describe('LaneList', () => {
  it('calls a chat by the first line of its task, and by its id when there is none', () => {
    render(<LaneList lanes={[lane('a1', { prompt: '\nadd a login page\nwith tests' }), lane('b2', { prompt: '' })]} onSelect={vi.fn()} onStart={vi.fn()} />);
    expect(screen.getAllByRole('listitem').map((row) => row.querySelector('strong')?.textContent)).toEqual(['add a login page', 'b2']);
    expect(screen.getByText('a1 · fake')).toBeTruthy();
  });

  it('LaneList shows a state badge and an overlap warning per lane', () => {
    const overlap = { a: 'a1', b: 'b2', paths: ['src/x.ts'] };
    const lanes = [
      lane('a1', { state: 'running', overlaps: [overlap] }),
      lane('b2', { state: 'review', overlaps: [overlap] }),
      lane('c3', { state: 'gate-ok' }),
    ];
    render(<LaneList lanes={lanes} onSelect={vi.fn()} onStart={vi.fn()} />);

    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(at(rows, 0)).getByText('running')).toBeTruthy();
    expect(within(at(rows, 1)).getByText('review')).toBeTruthy();
    expect(within(at(rows, 2)).getByText('gate-ok')).toBeTruthy();
    // both sides of an overlap see it, and a lane with no overlap shows none
    expect(within(at(rows, 0)).getByText(/overlaps with b2 on src\/x\.ts/)).toBeTruthy();
    expect(within(at(rows, 1)).getByText(/overlaps with a1 on src\/x\.ts/)).toBeTruthy();
    expect(within(at(rows, 2)).queryByText(/overlaps/)).toBeNull();
  });

  it('LaneList marks the selected lane, reports clicks and says when there are no lanes', () => {
    const onSelect = vi.fn();
    const onStart = vi.fn();
    const { rerender } = render(<LaneList lanes={[]} onSelect={onSelect} onStart={onStart} />);
    expect(screen.getByText('No lanes yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New lane' }));
    expect(onStart).toHaveBeenCalledOnce();

    rerender(<LaneList lanes={[lane('a1'), lane('b2')]} selected="b2" onSelect={onSelect} onStart={onStart} />);
    const [a1, b2] = [screen.getByRole('button', { name: /^task of a1/ }), screen.getByRole('button', { name: /^task of b2/ })];
    expect(b2.getAttribute('aria-current')).toBe('true');
    expect(a1.getAttribute('aria-current')).toBeNull();
    fireEvent.click(a1);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('a1');
  });
});
