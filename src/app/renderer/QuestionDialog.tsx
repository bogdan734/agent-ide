import { useState, type FormEvent } from 'react';
import type { QuestionAnswer, QuestionEvent, QuestionField } from '../shared/ipc';
import { t } from '../shared/text';

/** What the person has entered, by field name: text as typed, a number as typed, a yes/no or a list of options. A field not touched has no entry. */
type Entered = Record<string, string | boolean | string[]>;

const blank = (value: string): boolean => value.trim() === '';

/** The answer for what was entered, or undefined while a required field has none (or a number is not the kind wanted). Fields left blank are left out. */
function answerOf(fields: QuestionField[], entered: Entered): QuestionAnswer | undefined {
  const answer: QuestionAnswer = {};
  for (const field of fields) {
    const value = entered[field.name];
    switch (field.kind) {
      case 'text':
      case 'choice':
        if (typeof value === 'string' && !blank(value)) answer[field.name] = value;
        break;
      case 'number': {
        if (typeof value !== 'string' || blank(value)) break;
        const number = Number(value);
        if (!Number.isFinite(number) || (field.integer && !Number.isInteger(number))) return undefined;
        answer[field.name] = number;
        break;
      }
      case 'yesno':
        if (typeof value === 'boolean') answer[field.name] = value;
        break;
      case 'multi':
        if (Array.isArray(value) && value.length > 0) answer[field.name] = value;
        break;
    }
    if (field.required && answer[field.name] === undefined) return undefined;
  }
  return answer;
}

function Control(p: { field: QuestionField; id: string; value: Entered[string] | undefined; onChange(value: Entered[string]): void }) {
  const { field, value } = p;
  switch (field.kind) {
    case 'text':
      return <textarea id={p.id} rows={2} required={field.required} value={typeof value === 'string' ? value : ''} onChange={(event) => p.onChange(event.target.value)} />;
    case 'number':
      return (
        <input
          id={p.id}
          type="number"
          step={field.integer ? 1 : 'any'}
          required={field.required}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => p.onChange(event.target.value)}
        />
      );
    case 'choice':
      return (
        <select id={p.id} required={field.required} value={typeof value === 'string' ? value : ''} onChange={(event) => p.onChange(event.target.value)}>
          <option value="">{t('Choose…')}</option>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case 'yesno':
      return (
        <div className="options">
          {[true, false].map((answer) => (
            <label key={String(answer)}>
              <input type="radio" name={p.id} checked={value === answer} onChange={() => p.onChange(answer)} />
              {answer ? t('Yes') : t('No')}
            </label>
          ))}
        </div>
      );
    case 'multi': {
      const chosen = Array.isArray(value) ? value : [];
      return (
        <div className="options">
          {field.options.map((option) => (
            <label key={option.value}>
              <input
                type="checkbox"
                checked={chosen.includes(option.value)}
                onChange={(event) => p.onChange(event.target.checked ? [...chosen, option.value] : chosen.filter((item) => item !== option.value))}
              />
              {option.label}
            </label>
          ))}
        </div>
      );
    }
  }
}

/** The agent's question as a form. Declining is always possible: the agent carries on without an answer. */
export function QuestionDialog(p: { chat: string; question: QuestionEvent; onAnswer(answer: QuestionAnswer | 'decline'): void }) {
  const { fields } = p.question;
  const [entered, setEntered] = useState<Entered>({});
  const answer = answerOf(fields, entered);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (answer !== undefined) p.onAnswer(answer);
  };

  return (
    <div className="backdrop">
      <form className="dialog question" role="dialog" aria-modal="true" aria-labelledby="question-heading" aria-describedby="question-ask" onSubmit={submit}>
        <h2 id="question-heading">{t('{chat} asks', { chat: p.chat })}</h2>
        <p id="question-ask" className="ask">
          {p.question.title}
        </p>
        {fields.map((field, index) => {
          const id = `question-${index}`;
          const set = (value: Entered[string]) => setEntered((state) => ({ ...state, [field.name]: value }));
          const grouped = field.kind === 'yesno' || field.kind === 'multi';
          const heading = (
            <>
              {field.label}
              {field.required && <span aria-hidden="true"> *</span>}
            </>
          );
          return (
            <div key={field.name} className="field">
              {grouped ? (
                <fieldset aria-describedby={field.description === undefined ? undefined : `${id}-hint`}>
                  <legend>{heading}</legend>
                  <Control field={field} id={id} value={entered[field.name]} onChange={set} />
                </fieldset>
              ) : (
                <>
                  <label htmlFor={id}>{heading}</label>
                  <Control field={field} id={id} value={entered[field.name]} onChange={set} />
                </>
              )}
              {field.description !== undefined && (
                <small id={`${id}-hint`} className="muted">
                  {field.description}
                </small>
              )}
            </div>
          );
        })}
        <div className="choices">
          <button type="submit" className="primary" disabled={answer === undefined}>
            {t('Send')}
          </button>
          <button type="button" onClick={() => p.onAnswer('decline')}>
            {t('Decline')}
          </button>
        </div>
      </form>
    </div>
  );
}
