import { useState } from 'react';
import type { PlanTask } from '../shared/ipc';
import { t } from '../shared/text';

// The most tasks the cockpit accepts in a plan (MAX_TASKS in core/run.ts).
const MAX_TASKS = 8;

/** A task as typed: its claims are one text field, split when the plan is approved. */
type Draft = { title: string; claims: string; prompt: string; large: boolean };

const draftOf = (task: PlanTask): Draft => ({ title: task.title, claims: task.claims.join(', '), prompt: task.prompt, large: task.size === 'large' });
const taskOf = (draft: Draft): PlanTask => ({
  title: draft.title.trim(),
  claims: draft.claims.split(/[\s,]+/).filter((path) => path !== ''),
  prompt: draft.prompt,
  ...(draft.large ? { size: 'large' as const } : {}),
});

/** The planner's plan, to read and change before any agent writes. Approving sends the tasks as they stand here. */
export function PlanEditor(p: { plan: PlanTask[]; onApprove(plan: PlanTask[]): void; onReject(): void }) {
  const [drafts, setDrafts] = useState<Draft[]>(() => p.plan.map(draftOf));
  const ready = drafts.every((draft) => draft.title.trim() !== '' && draft.prompt.trim() !== '');
  const change = (index: number, patch: Partial<Draft>) =>
    setDrafts((current) => current.map((draft, at) => (at === index ? { ...draft, ...patch } : draft)));

  return (
    <section className="plan" aria-label={t('Plan')}>
      <h3>{t('Plan: check it before any agent writes')}</h3>
      {drafts.map((draft, index) => (
        <fieldset key={index}>
          <legend>{t('Task {n}', { n: index + 1 })}</legend>
          <label>
            {t('Title')}
            <input aria-label={t('Title of task {n}', { n: index + 1 })} value={draft.title} onChange={(event) => change(index, { title: event.target.value })} />
          </label>
          <label>
            {t('Claims')}
            <input aria-label={t('Claims of task {n}', { n: index + 1 })} value={draft.claims} onChange={(event) => change(index, { claims: event.target.value })} />
          </label>
          <label>
            {t('Prompt')}
            <textarea aria-label={t('Prompt of task {n}', { n: index + 1 })} rows={3} value={draft.prompt} onChange={(event) => change(index, { prompt: event.target.value })} />
          </label>
          <label className="inline">
            <input type="checkbox" aria-label={t('Strong model for task {n}', { n: index + 1 })} checked={draft.large} onChange={(event) => change(index, { large: event.target.checked })} />
            {t('Needs the strong model')}
          </label>
          <button type="button" disabled={drafts.length === 1} onClick={() => setDrafts((current) => current.filter((_, at) => at !== index))}>
            {t('Remove task {n}', { n: index + 1 })}
          </button>
        </fieldset>
      ))}
      <div className="actions">
        <button type="button" className="primary" disabled={!ready} onClick={() => p.onApprove(drafts.map(taskOf))}>
          {t('Approve plan')}
        </button>
        <button type="button" disabled={drafts.length >= MAX_TASKS} onClick={() => setDrafts((current) => [...current, { title: '', claims: '', prompt: '', large: false }])}>
          {t('Add task')}
        </button>
        <button type="button" onClick={p.onReject}>
          {t('Reject plan')}
        </button>
      </div>
    </section>
  );
}
