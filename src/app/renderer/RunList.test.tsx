// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { at, run } from './lane-fixture';
import { RunList } from './RunList';

afterEach(cleanup);

describe('RunList', () => {
  it('shows each run with its state, its preset and the first line of its task', () => {
    const runs = [run('r1', { state: 'awaiting-plan', preset: 'careful', prompt: '\nadd a login page\nwith tests' }), run('r2', { state: 'review' })];
    render(<RunList runs={runs} onSelect={vi.fn()} onStart={vi.fn()} />);

    const rows = screen.getAllByRole('listitem');
    expect(within(at(rows, 0)).getByText('awaiting-plan')).toBeTruthy();
    expect(within(at(rows, 0)).getByText('add a login page')).toBeTruthy();
    expect(within(at(rows, 0)).getByText('r1 · careful')).toBeTruthy();
    expect(within(at(rows, 1)).getByText('review')).toBeTruthy();
  });

  it('marks the selected run, reports clicks and says when there are no runs', () => {
    const onSelect = vi.fn();
    const onStart = vi.fn();
    const { rerender } = render(<RunList runs={[]} onSelect={onSelect} onStart={onStart} />);
    expect(screen.getByText('No runs yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New run' }));
    expect(onStart).toHaveBeenCalledOnce();

    rerender(<RunList runs={[run('r1'), run('r2')]} selected="r2" onSelect={onSelect} onStart={onStart} />);
    expect(screen.getByRole('button', { name: /^task of r2/ }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: /^task of r1/ }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^task of r1/ }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('r1');
  });
});
