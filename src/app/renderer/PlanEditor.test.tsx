// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanEditor } from './PlanEditor';

afterEach(cleanup);

const PLAN = [
  { title: 'parser', claims: ['src/parse.ts', 'src/lex.ts'], prompt: 'write the parser' },
  { title: 'docs', claims: [], prompt: 'document it' },
];

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('PlanEditor', () => {
  it('shows the planner\'s tasks and approves them as they are', () => {
    const onApprove = vi.fn();
    render(<PlanEditor plan={PLAN} onApprove={onApprove} onReject={vi.fn()} />);

    expect((screen.getByLabelText('Title of task 1') as HTMLInputElement).value).toBe('parser');
    expect((screen.getByLabelText('Claims of task 1') as HTMLInputElement).value).toBe('src/parse.ts, src/lex.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect(onApprove).toHaveBeenCalledExactlyOnceWith(PLAN);
  });

  it('approves what the person changed: text, claims split by spaces or commas, a task removed, a task added', () => {
    const onApprove = vi.fn();
    render(<PlanEditor plan={PLAN} onApprove={onApprove} onReject={vi.fn()} />);

    type('Title of task 1', '  lexer and parser ');
    type('Claims of task 1', 'src/a.ts,src/b.ts  src/c.ts');
    type('Prompt of task 1', 'write both');
    fireEvent.click(screen.getByRole('button', { name: 'Remove task 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    type('Title of task 2', 'tests');
    type('Prompt of task 2', 'test it');
    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }));

    expect(onApprove).toHaveBeenCalledExactlyOnceWith([
      { title: 'lexer and parser', claims: ['src/a.ts', 'src/b.ts', 'src/c.ts'], prompt: 'write both' },
      { title: 'tests', claims: [], prompt: 'test it' },
    ]);
  });

  it('shows which tasks go to the strong model, and lets the person change that', () => {
    const onApprove = vi.fn();
    render(<PlanEditor plan={[{ title: 'hard', claims: [], prompt: 'do it', size: 'large' }, { title: 'easy', claims: [], prompt: 'do that' }]} onApprove={onApprove} onReject={vi.fn()} />);

    const strong = (n: number) => screen.getByLabelText(`Strong model for task ${n}`) as HTMLInputElement;
    expect([strong(1).checked, strong(2).checked]).toEqual([true, false]);
    fireEvent.click(strong(1));
    fireEvent.click(strong(2));
    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect(onApprove).toHaveBeenCalledExactlyOnceWith([
      { title: 'hard', claims: [], prompt: 'do it' },
      { title: 'easy', claims: [], prompt: 'do that', size: 'large' },
    ]);
  });

  it('cannot approve a task without a title or a prompt, cannot remove the last task, and rejects on request', () => {
    const onReject = vi.fn();
    render(<PlanEditor plan={[PLAN[0] ?? { title: '', claims: [], prompt: '' }]} onApprove={vi.fn()} onReject={onReject} />);

    expect((screen.getByRole('button', { name: 'Remove task 1' }) as HTMLButtonElement).disabled).toBe(true);
    const approve = screen.getByRole('button', { name: 'Approve plan' }) as HTMLButtonElement;
    type('Title of task 1', ' ');
    expect(approve.disabled).toBe(true);
    type('Title of task 1', 'parser');
    type('Prompt of task 1', '');
    expect(approve.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Reject plan' }));
    expect(onReject).toHaveBeenCalledOnce();
  });

  it('stops adding tasks at the most the cockpit takes', () => {
    render(<PlanEditor plan={PLAN} onApprove={vi.fn()} onReject={vi.fn()} />);
    const add = screen.getByRole('button', { name: 'Add task' }) as HTMLButtonElement;
    for (let n = 0; n < 6; n++) fireEvent.click(add);
    expect(screen.getAllByRole('group')).toHaveLength(8);
    expect(add.disabled).toBe(true);
  });
});
