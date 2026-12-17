// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DiffView } from './DiffView';
import type { FileChange } from '../shared/ipc';

afterEach(cleanup);

const files: FileChange[] = [
  {
    path: 'hello.txt',
    status: 'A',
    patch: 'diff --git a/hello.txt b/hello.txt\nnew file mode 100644\n--- /dev/null\n+++ b/hello.txt\n@@ -0,0 +1 @@\n+hello\n',
  },
  {
    path: 'src/a.ts',
    oldPath: 'src/old.ts',
    status: 'R',
    patch: 'diff --git a/src/old.ts b/src/a.ts\nsimilarity index 80%\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n',
  },
];

/** The kind of the patch line with this text, as the page marks it. */
function kindOf(text: string): string | null {
  const line = within(screen.getByRole('region', { name: /^Patch of/ })).getByText(text);
  return line.getAttribute('data-kind');
}

describe('DiffView', () => {
  it('DiffView lists changed files and shows the patch of the selected one', () => {
    render(<DiffView files={files} />);

    const list = screen.getByRole('list', { name: 'Changed files' });
    expect(within(list).getByRole('button', { name: /hello\.txt/ })).toBeTruthy();
    expect(within(list).getByRole('button', { name: /src\/a\.ts/ }).textContent).toContain('src/old.ts'); // a rename names both

    // the first file is open; its header lines are not mistaken for changes
    expect(screen.getByRole('region', { name: 'Patch of hello.txt' })).toBeTruthy();
    expect(kindOf('+hello')).toBe('add');
    expect(kindOf('+++ b/hello.txt')).toBe('meta');
    expect(kindOf('--- /dev/null')).toBe('meta');
    expect(kindOf('@@ -0,0 +1 @@')).toBe('hunk');

    fireEvent.click(within(list).getByRole('button', { name: /src\/a\.ts/ }));
    expect(screen.getByRole('region', { name: 'Patch of src/a.ts' })).toBeTruthy();
    expect(kindOf('-old')).toBe('del');
    expect(kindOf('+new')).toBe('add');
    expect(kindOf('keep')).toBe('ctx');
    expect(within(list).getByRole('button', { name: /src\/a\.ts/ }).getAttribute('aria-current')).toBe('true');
  });

  it('DiffView says when nothing changed', () => {
    render(<DiffView files={[]} />);
    expect(screen.getByText('No changes.')).toBeTruthy();
  });
});

describe('the changes panel', () => {
  it('counts the added and deleted lines of each file and numbers the lines of the patch', () => {
    render(<DiffView files={files} />);
    const list = screen.getByRole('list', { name: 'Changed files' });
    expect(within(list).getByRole('button', { name: /hello\.txt/ }).textContent).toContain('+1');
    const renamed = within(list).getByRole('button', { name: /src\/a\.ts/ });
    expect(renamed.textContent).toContain('+1');
    expect(renamed.textContent).toContain('−1');

    fireEvent.click(renamed);
    const patch = within(screen.getByRole('region', { name: 'Patch of src/a.ts' }));
    const numbers = (text: string) => [patch.getByText(text).getAttribute('data-old'), patch.getByText(text).getAttribute('data-new')];
    expect(numbers('keep')).toEqual(['1', '1']);
    expect(numbers('-old')).toEqual(['2', null]);
    expect(numbers('+new')).toEqual([null, '2']);
    // git's own header lines are marked so the page can hide them; hunks and code are not
    expect(patch.getByText('similarity index 80%').hasAttribute('data-noise')).toBe(true);
    expect(patch.getByText('@@ -1,2 +1,2 @@').hasAttribute('data-noise')).toBe(false);
    expect(patch.getByText('-old').hasAttribute('data-noise')).toBe(false);
  });
});
