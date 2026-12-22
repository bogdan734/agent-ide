// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TreeEntry } from '../shared/ipc';
import { FileTree } from './FileTree';

afterEach(cleanup);

const entries: TreeEntry[] = [{ path: 'README.md' }, { path: 'src/app/main.ts', change: 'M' }, { path: 'src/util.ts' }, { path: 'docs/guide.md' }];
const row = (name: RegExp) => screen.queryByRole('button', { name });

describe('FileTree', () => {
  it('opens the folders that hold a change, and marks what changed and what the lane claims', () => {
    const onOpen = vi.fn();
    render(<FileTree entries={entries} claims={['src/util.ts']} onOpen={onOpen} />);

    expect(row(/^src/)?.getAttribute('aria-expanded')).toBe('true');
    expect(row(/^app/)?.getAttribute('aria-expanded')).toBe('true');
    expect(row(/^docs/)?.getAttribute('aria-expanded')).toBe('false');
    expect(row(/^main\.ts/)?.textContent).toContain('M');
    expect(row(/^util\.ts/)?.textContent).toContain('◆');
    expect(row(/^guide\.md/)).toBeNull();

    fireEvent.click(row(/^docs/) as HTMLElement);
    fireEvent.click(row(/^guide\.md/) as HTMLElement);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('docs/guide.md');
    fireEvent.click(row(/^src/) as HTMLElement);
    expect(row(/^util\.ts/)).toBeNull();
  });

  it('puts folders before files, each by name', () => {
    render(<FileTree entries={[{ path: 'b.txt' }, { path: 'a.txt' }, { path: 'z/c.txt' }]} claims={[]} onOpen={vi.fn()} />);
    // the names as they are read out: the signs before them are hidden from that
    const names = screen.getAllByRole('button').map((button) => [...button.childNodes].filter((node) => !(node instanceof Element && node.getAttribute('aria-hidden') === 'true')).map((node) => node.textContent).join(''));
    expect(names).toEqual(['z', 'a.txt', 'b.txt']);
  });
});
