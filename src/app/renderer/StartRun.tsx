import { useEffect, useState, type FormEvent } from 'react';
import type { Preset, Role, RoleAssignment, StartRunRequest } from '../shared/ipc';
import { messageOf } from './message';
import { msg, t } from '../shared/text';

type Override = Partial<Record<Role, string>>;

// The roles a run of each preset uses; the cockpit's own list is longer (a worker nothing runs yet).
const ROLES: Record<Preset, Role[]> = { quick: ['writer'], careful: ['planner', 'writer', 'critic'], free: ['planner', 'writer', 'critic'] };
const PRESETS: { preset: Preset; label: string; about: string }[] = [
  { preset: 'quick', label: msg('Quick'), about: msg('One writer, then the gate.') },
  { preset: 'careful', label: msg('Careful'), about: msg('A planner splits the task and you approve the plan, writers work in parallel, the gate checks each lane, a critic reviews.') },
  { preset: 'free', label: msg('Free'), about: msg('As careful, but only with agents of tier local: no API bill.') },
];

const ROLE_WORDS: Record<Role, string> = { planner: msg('planner'), writer: msg('writer'), critic: msg('critic'), worker: msg('worker') };

/** The choices that apply to the preset: one made for a role it does not have would be refused. */
function overrideFor(preset: Preset, chosen: Override): Override {
  return Object.fromEntries(ROLES[preset].flatMap((role) => (chosen[role] === undefined ? [] : [[role, chosen[role]]])));
}

/**
 * Who does what in a run: the cockpit's pick for each role and why, and a choice of agent to override it.
 * `suggest` must be the same function on every render, or the picks are asked for again each time.
 */
export function StartRun(p: {
  agents: string[];
  nextId: string;
  busy: boolean;
  suggest(preset: Preset, override: Override): Promise<RoleAssignment>;
  onStart(request: StartRunRequest): void;
  onCancel(): void;
}) {
  const [id, setId] = useState(p.nextId);
  const [prompt, setPrompt] = useState('');
  const [preset, setPreset] = useState<Preset>('quick');
  const [chosen, setChosen] = useState<Override>({});
  const [budget, setBudget] = useState('');
  const [picked, setPicked] = useState<{ roles: RoleAssignment } | { problem: string }>();

  const { suggest } = p;
  useEffect(() => {
    let stale = false;
    setPicked(undefined);
    suggest(preset, overrideFor(preset, chosen)).then(
      (roles) => void (!stale && setPicked({ roles })),
      (error: unknown) => void (!stale && setPicked({ problem: messageOf(error) })),
    );
    return () => {
      stale = true;
    };
  }, [suggest, preset, chosen]);

  const roles = picked !== undefined && 'roles' in picked ? picked.roles : undefined;
  const maxUsd = budget.trim() === '' ? undefined : Number(budget);
  const ready = id.trim() !== '' && prompt.trim() !== '' && roles !== undefined && (maxUsd === undefined || maxUsd > 0);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) p.onStart({ id: id.trim(), prompt: prompt.trim(), preset, override: overrideFor(preset, chosen), ...(maxUsd === undefined ? {} : { maxUsd }) });
  };

  return (
    <form className="start-run" onSubmit={submit}>
      <h2>{t('Plan with several agents')}</h2>
      <label>
        {t('Run id')}
        <input value={id} onChange={(event) => setId(event.target.value)} />
      </label>
      <label>
        {t('Task')}
        <textarea autoFocus rows={5} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
      </label>
      <fieldset>
        <legend>{t('Preset')}</legend>
        {PRESETS.map((option) => (
          <div key={option.preset} className="choice">
            <label className="inline">
              <input
                type="radio"
                name="preset"
                aria-describedby={`about-${option.preset}`}
                checked={preset === option.preset}
                onChange={() => setPreset(option.preset)}
              />
              {t(option.label)}
            </label>
            <small id={`about-${option.preset}`} className="muted">
              {t(option.about)}
            </small>
          </div>
        ))}
      </fieldset>
      <fieldset>
        <legend>{t('Who does what')}</legend>
        {picked !== undefined && 'problem' in picked && (
          <p role="alert" className="error">
            {picked.problem}
          </p>
        )}
        {ROLES[preset].map((role) => (
          <div key={role} className="role">
            <label>
              {t(ROLE_WORDS[role])}
              <select
                value={chosen[role] ?? ''}
                onChange={(event) => setChosen((current) => ({ ...current, [role]: event.target.value === '' ? undefined : event.target.value }))}
              >
                <option value="">{t('Automatic')}</option>
                {p.agents.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {roles?.roles[role] !== undefined && (
              <small className="muted">
                {roles.roles[role]}: {roles.reasons[role]}
              </small>
            )}
          </div>
        ))}
      </fieldset>
      <label>
        {t('Budget in dollars (optional)')}
        <input type="number" min="0" step="0.01" aria-describedby="about-budget" value={budget} onChange={(event) => setBudget(event.target.value)} />
      </label>
      <small id="about-budget" className="muted">
        {t('The run waits for you before a step that would start once this much is spent. Every agent it uses needs a price in .cockpit.yml.')}
      </small>
      <div className="actions">
        <button type="submit" className="primary" disabled={p.busy || !ready}>
          {t('Start run')}
        </button>
        <button type="button" onClick={p.onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}
