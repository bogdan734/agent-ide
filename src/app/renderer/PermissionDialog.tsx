import type { PermissionEvent } from '../shared/ipc';

/** Reject options come first and the first one has focus, so a stray Enter refuses rather than allows. */
export function PermissionDialog(p: { laneId: string; request: PermissionEvent; onAnswer(optionId: string | 'cancel'): void }) {
  const { options } = p.request;
  const ordered = [...options.filter((o) => o.kind === 'reject'), ...options.filter((o) => o.kind === 'allow')];
  return (
    <div className="backdrop">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="permission-heading" aria-describedby="permission-ask">
        <h2 id="permission-heading">Lane {p.laneId} asks permission</h2>
        <p id="permission-ask" className="ask">
          {p.request.title}
        </p>
        <div className="choices">
          {ordered.map((option, index) => (
            <button key={option.id} type="button" className={option.kind} autoFocus={index === 0} onClick={() => p.onAnswer(option.id)}>
              {option.label}
            </button>
          ))}
          <button type="button" onClick={() => p.onAnswer('cancel')}>
            Cancel the turn
          </button>
        </div>
      </div>
    </div>
  );
}
