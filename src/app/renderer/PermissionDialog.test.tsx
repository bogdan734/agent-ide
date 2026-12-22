// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermissionDialog } from './PermissionDialog';
import { at } from './lane-fixture';
import type { PermissionEvent } from '../shared/ipc';

afterEach(cleanup);

const request: PermissionEvent = {
  type: 'permission',
  requestId: 'r1',
  title: 'remove the build folder',
  options: [
    { id: 'allow-once', label: 'Allow once', kind: 'allow' },
    { id: 'allow-always', label: 'Always allow', kind: 'allow' },
    { id: 'reject-once', label: 'Reject', kind: 'reject' },
  ],
};

describe('PermissionDialog', () => {
  it('PermissionDialog focuses reject first and calls onAnswer', () => {
    const onAnswer = vi.fn();
    render(<PermissionDialog chat="add a login page" request={request} onAnswer={onAnswer} />);
    expect(screen.getByRole('heading').textContent).toBe('add a login page asks permission');

    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('remove the build folder')).toBeTruthy();
    const buttons = within(dialog).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Reject', 'Allow once', 'Always allow', 'Cancel the turn']);
    expect(document.activeElement).toBe(at(buttons, 0));

    for (const index of [0, 1, 3]) fireEvent.click(at(buttons, index));
    expect(onAnswer.mock.calls).toEqual([['reject-once'], ['allow-once'], ['cancel']]);
  });

  it('PermissionDialog focuses the first option when the agent offers no reject', () => {
    const allowOnly: PermissionEvent = { ...request, options: [{ id: 'go', label: 'Go ahead', kind: 'allow' }] };
    render(<PermissionDialog chat="add a login page" request={allowOnly} onAnswer={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Go ahead' }));
  });
});
