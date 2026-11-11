// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Preset, Role, RoleAssignment } from '../shared/ipc';
import { StartRun } from './StartRun';

afterEach(cleanup);

const QUICK: RoleAssignment = { roles: { writer: 'gemini' }, reasons: { writer: 'cheapest tier that is not local (fast)' } };
const CAREFUL: RoleAssignment = {
  roles: { planner: 'claude', writer: 'gemini', critic: 'claude' },
  reasons: { planner: 'highest tier available (strong)', writer: 'cheapest tier that is not local (fast)', critic: 'another agent of another family' },
};

/** The cockpit's rules as the page sees them: the person's choices win, the rest is what the rules would pick. */
const suggest = vi.fn(async (preset: Preset, override: Partial<Record<Role, string>>): Promise<RoleAssignment> => {
  const base = preset === 'quick' ? QUICK : CAREFUL;
  return { roles: { ...base.roles, ...override }, reasons: { ...base.reasons, ...Object.fromEntries(Object.keys(override).map((role) => [role, 'you chose it'])) } };
});

const props = () => ({ agents: ['claude', 'gemini'], nextId: 'r1', busy: false, suggest, onStart: vi.fn(), onCancel: vi.fn() });
const settled = () => act(async () => {});

describe('StartRun', () => {
  it('shows who would do the role of a quick run, and why, and starts with the id and task typed', async () => {
    const p = props();
    render(<StartRun {...p} />);
    await settled();

    expect(screen.getByText('gemini: cheapest tier that is not local (fast)')).toBeTruthy();
    expect(screen.queryByLabelText('planner')).toBeNull();
    expect((screen.getByLabelText('Run id') as HTMLInputElement).value).toBe('r1');
    const start = screen.getByRole('button', { name: 'Start run' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true); // no task yet

    fireEvent.change(screen.getByLabelText('Task'), { target: { value: '  add a login page ' } });
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    expect(p.onStart).toHaveBeenCalledExactlyOnceWith({ id: 'r1', prompt: 'add a login page', preset: 'quick', override: {} });
  });

  it('asks again for the roles when the preset changes: a careful run has a planner and a critic', async () => {
    render(<StartRun {...props()} />);
    await settled();
    fireEvent.click(screen.getByLabelText('Careful'));
    await settled();

    expect(suggest).toHaveBeenLastCalledWith('careful', {});
    expect(screen.getByText('claude: highest tier available (strong)')).toBeTruthy();
    expect(screen.getByText('claude: another agent of another family')).toBeTruthy();
    expect(screen.getByLabelText('planner')).toBeTruthy();
    expect(screen.getByLabelText('critic')).toBeTruthy();
  });

  it('sends the agent the person chose for a role, and only for the roles of the preset it starts', async () => {
    const p = props();
    render(<StartRun {...p} />);
    await settled();
    fireEvent.click(screen.getByLabelText('Careful'));
    await settled();
    fireEvent.change(screen.getByLabelText('planner'), { target: { value: 'gemini' } });
    await settled();
    expect(suggest).toHaveBeenLastCalledWith('careful', { planner: 'gemini' });
    expect(screen.getByText('gemini: you chose it')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Quick')); // a planner choice does not apply to a quick run
    await settled();
    expect(suggest).toHaveBeenLastCalledWith('quick', {});
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'go' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    expect(p.onStart).toHaveBeenCalledExactlyOnceWith({ id: 'r1', prompt: 'go', preset: 'quick', override: {} });
  });

  it('goes back to the automatic pick when the choice is cleared', async () => {
    render(<StartRun {...props()} />);
    await settled();
    fireEvent.change(screen.getByLabelText('writer'), { target: { value: 'claude' } });
    await settled();
    fireEvent.change(screen.getByLabelText('writer'), { target: { value: '' } });
    await settled();
    expect(suggest).toHaveBeenLastCalledWith('quick', {});
  });

  it('says why a preset cannot be filled and does not let the run start', async () => {
    suggest.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:suggestRoles': Error: preset free needs an agent with tier local"));
    const p = props();
    render(<StartRun {...p} />);
    await settled();

    expect(screen.getByRole('alert').textContent).toBe('preset free needs an agent with tier local');
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'go' } });
    expect((screen.getByRole('button', { name: 'Start run' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not start while it is already starting, and cancels', async () => {
    const p = { ...props(), busy: true };
    render(<StartRun {...p} />);
    await settled();
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'go' } });
    expect((screen.getByRole('button', { name: 'Start run' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(p.onCancel).toHaveBeenCalledOnce();
  });

  it('starts with a budget when one is typed, and with none when the field is empty or not above zero', async () => {
    const p = props();
    render(<StartRun {...p} />);
    await settled();
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'go' } });
    const budget = screen.getByLabelText('Budget in dollars (optional)') as HTMLInputElement;
    const start = screen.getByRole('button', { name: 'Start run' }) as HTMLButtonElement;

    fireEvent.change(budget, { target: { value: '2.5' } });
    fireEvent.click(start);
    expect(p.onStart).toHaveBeenLastCalledWith({ id: 'r1', prompt: 'go', preset: 'quick', override: {}, maxUsd: 2.5 });

    fireEvent.change(budget, { target: { value: '0' } });
    expect(start.disabled).toBe(true); // a budget of nothing would stop the run before it began

    fireEvent.change(budget, { target: { value: '' } });
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    expect(p.onStart).toHaveBeenLastCalledWith({ id: 'r1', prompt: 'go', preset: 'quick', override: {} });
    expect(p.onStart.mock.lastCall?.[0]).not.toHaveProperty('maxUsd');
  });
});
