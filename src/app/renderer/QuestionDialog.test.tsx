// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuestionDialog } from './QuestionDialog';
import type { QuestionEvent } from '../shared/ipc';

afterEach(cleanup);

const question: QuestionEvent = {
  type: 'question',
  requestId: 'ask-1',
  title: 'which color?',
  fields: [
    {
      name: 'color',
      label: 'Color',
      required: true,
      kind: 'choice',
      options: [
        { value: 'red', label: 'Red' },
        { value: 'blue', label: 'Blue' },
      ],
    },
    {
      name: 'toppings',
      label: 'Toppings',
      required: false,
      kind: 'multi',
      options: [
        { value: 'nuts', label: 'Nuts' },
        { value: 'jam', label: 'Jam' },
      ],
    },
    { name: 'note', label: 'Note', description: 'anything else', required: false, kind: 'text' },
    { name: 'count', label: 'How many', required: false, kind: 'number', integer: true },
    { name: 'ok', label: 'Sure', required: false, kind: 'yesno' },
  ],
};

const send = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
const type = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

describe('QuestionDialog', () => {
  it('QuestionDialog shows what the agent asks, which chat asks, and one control per field', () => {
    render(<QuestionDialog chat="add a login page" question={question} onAnswer={vi.fn()} />);
    expect(screen.getByRole('heading').textContent).toBe('add a login page asks');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('which color?')).toBeTruthy();
    expect(within(dialog).getByRole('combobox', { name: /Color/ })).toBeTruthy();
    expect(within(dialog).getByRole('group', { name: /Toppings/ })).toBeTruthy();
    expect(within(dialog).getByRole('checkbox', { name: 'Nuts' })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: /Note/ })).toBeTruthy();
    expect(within(dialog).getByText('anything else')).toBeTruthy();
    expect(within(dialog).getByRole('spinbutton', { name: /How many/ })).toBeTruthy();
    expect(within(dialog).getByRole('group', { name: /Sure/ })).toBeTruthy();
    expect(within(dialog).getByRole('radio', { name: 'No' })).toBeTruthy();
  });

  it('QuestionDialog keeps Send disabled until the required field is answered, then sends what was entered, numbers as numbers', () => {
    const onAnswer = vi.fn();
    render(<QuestionDialog chat="add a login page" question={question} onAnswer={onAnswer} />);
    expect(send().disabled).toBe(true);

    type(/Color/, 'red');
    expect(send().disabled).toBe(false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Jam' }));
    type(/Note/, 'extra');
    type(/How many/, '1.5');
    expect(send().disabled).toBe(true); // a whole number is wanted
    type(/How many/, '2');
    fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
    fireEvent.click(send());

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ color: 'red', toppings: ['jam'], note: 'extra', count: 2, ok: true });
  });

  it('QuestionDialog leaves a field that was not answered out of the answer', () => {
    const onAnswer = vi.fn();
    render(<QuestionDialog chat="add a login page" question={question} onAnswer={onAnswer} />);
    type(/Color/, 'blue');
    type(/Note/, '   ');
    fireEvent.click(send());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ color: 'blue' });
  });

  it('QuestionDialog asks for every required field, of whatever kind', () => {
    const required: QuestionEvent = {
      ...question,
      fields: [
        { name: 'files', label: 'Files', required: true, kind: 'multi', options: [{ value: 'a', label: 'A' }] },
        { name: 'ok', label: 'Sure', required: true, kind: 'yesno' },
        { name: 'why', label: 'Why', required: true, kind: 'text' },
        { name: 'n', label: 'Share', required: true, kind: 'number', integer: false },
      ],
    };
    const onAnswer = vi.fn();
    render(<QuestionDialog chat="add a login page" question={required} onAnswer={onAnswer} />);

    fireEvent.click(screen.getByRole('checkbox', { name: 'A' }));
    fireEvent.click(screen.getByRole('radio', { name: 'No' })); // false is an answer
    type(/Why/, '   ');
    type(/Share/, '0.5');
    expect(send().disabled).toBe(true); // a blank text is not one
    type(/Why/, 'because');
    expect(send().disabled).toBe(false);
    fireEvent.click(send());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ files: ['a'], ok: false, why: 'because', n: 0.5 });
  });

  it('QuestionDialog declines without anything filled in', () => {
    const onAnswer = vi.fn();
    render(<QuestionDialog chat="add a login page" question={question} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('decline');
  });
});
