import { useEffect, useState, type FormEvent } from 'react';
import { dollars, type PlanTask, type RunState, type RunStep, type RunView } from '../shared/ipc';
import { CostLine } from './CostLine';
import { PlanEditor } from './PlanEditor';
import { StateBadge } from './StateBadge';

const ACTIVE: RunState[] = ['planning', 'awaiting-plan', 'awaiting-budget', 'writing', 'gating', 'reviewing'];
const LABEL: Record<RunStep['kind'], string> = { plan: 'Plan', write: 'Write', gate: 'Gate', critic: 'Critic' };
// What a step's `ok` means, per kind: [when true, when false].
const RESULT: Record<RunStep['kind'], [string, string]> = {
  plan: ['planned', 'failed'],
  write: ['done', 'failed'],
  gate: ['passed', 'failed'],
  critic: ['passed', 'asked for changes'],
};

function outcome(step: RunStep): string {
  if (step.endedAt === undefined) return 'running';
  if (step.ok === undefined) return 'no verdict';
  return RESULT[step.kind][step.ok ? 0 : 1];
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** The time now, renewed every second while `ticking`. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** A run stopped at its budget: what it has spent, and the amount to go on with, which has to be above that. */
function BudgetForm({ run, onContinue }: { run: RunView; onContinue(maxUsd: number): void }) {
  const [text, setText] = useState(() => String(Number(((run.maxUsd ?? 0) * 2).toFixed(2))));
  const amount = text.trim() === '' ? Number.NaN : Number(text);
  const enough = amount > run.cost.usd;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (enough) onContinue(amount);
  };
  return (
    <form className="budget" onSubmit={submit}>
      <p>
        The run has spent {dollars(run.cost.usd)} of its {dollars(run.maxUsd ?? 0)} budget and waits for you.
      </p>
      <label>
        New budget in dollars
        <input type="number" min="0" step="0.01" value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <button type="submit" className="primary" disabled={!enough}>
        Continue
      </button>
    </form>
  );
}

function Step({ step, onOpenLane }: { step: RunStep; onOpenLane(id: string): void }) {
  const seconds = step.endedAt === undefined ? undefined : ((step.endedAt - step.startedAt) / 1000).toFixed(1);
  return (
    <li className="step" data-ok={step.ok === undefined ? 'none' : String(step.ok)}>
      <span className="step-line">
        <strong>{LABEL[step.kind]}</strong>
        {step.agent !== undefined && <span>{step.agent}</span>}
        <span className="step-outcome">{outcome(step)}</span>
        {seconds !== undefined && <span className="muted">{seconds} s</span>}
        {(step.kind === 'write' || step.kind === 'gate') && (
          <button type="button" onClick={() => onOpenLane(step.lane)}>
            Open lane {step.lane}
          </button>
        )}
      </span>
      {step.note !== undefined && <span className="muted">{step.note}</span>}
      {step.output !== undefined && (
        <details>
          <summary>Output of {LABEL[step.kind].toLowerCase()} in {step.lane}</summary>
          <pre>{step.output}</pre>
        </details>
      )}
    </li>
  );
}

export function RunPanel(p: {
  run: RunView;
  onApprove(plan: PlanTask[]): void;
  onReject(): void;
  onAbort(): void;
  onContinue(maxUsd: number): void;
  onOpenLane(laneId: string): void;
}) {
  const { run } = p;
  const [confirming, setConfirming] = useState(false);
  const going = run.endedAt === undefined;
  const now = useNow(going);
  const assigned = Object.entries(run.roles.roles);

  return (
    <section className="run-detail" aria-label={`Run ${run.id}`}>
      <header>
        <h2>{run.id}</h2>
        <StateBadge state={run.state} />
        <span className="muted">
          {run.preset}, round {run.round} of {run.maxRounds}
        </span>
      </header>
      <p className="task">{run.prompt}</p>
      <p className="muted">{assigned.map(([role, agent]) => `${role}: ${agent}`).join(' · ')}</p>
      <CostLine cost={run.cost} />
      <p className="muted">
        <span>{going ? `running for ${formatDuration(now - run.startedAt)}` : `took ${formatDuration((run.endedAt ?? now) - run.startedAt)}`}</span>
        {run.maxUsd !== undefined && (
          <>
            {' · '}
            <span>Budget {dollars(run.maxUsd)}</span>
          </>
        )}
      </p>
      {run.state === 'awaiting-budget' && <BudgetForm key={`${run.id}-${run.maxUsd}`} run={run} onContinue={p.onContinue} />}
      {run.error !== undefined && (
        <p role="alert" className="error">
          {run.error}
        </p>
      )}
      {run.state === 'awaiting-plan' && run.plan !== undefined ? (
        <PlanEditor key={run.id} plan={run.plan} onApprove={p.onApprove} onReject={p.onReject} />
      ) : (
        run.plan !== undefined && (
          <ol className="plan-tasks" aria-label="Approved plan">
            {run.plan.map((task, index) => (
              <li key={index}>
                <strong>{task.title}</strong>
                {task.claims.length > 0 && <span className="muted"> touches {task.claims.join(', ')}</span>}
              </li>
            ))}
          </ol>
        )
      )}
      <ol className="steps" aria-label="Steps">
        {run.steps.map((step, index) => (
          <Step key={index} step={step} onOpenLane={p.onOpenLane} />
        ))}
      </ol>
      {ACTIVE.includes(run.state) && (
        <div className="actions">
          {confirming ? (
            <span className="confirm">
              <span>Abort this run? Lanes that are working are discarded.</span>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setConfirming(false);
                  p.onAbort();
                }}
              >
                Abort
              </button>
              <button type="button" onClick={() => setConfirming(false)}>
                Keep going
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirming(true)}>
              Abort run
            </button>
          )}
        </div>
      )}
    </section>
  );
}
