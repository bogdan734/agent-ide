import { dollars, type CostView, type Uncounted } from '../shared/ipc';

const LEFT_OUT: Record<Uncounted['why'], string> = { unpriced: 'has no price in .cockpit.yml', unreported: 'did not report its tokens' };
const count = (tokens: number): string => tokens.toLocaleString('en-US');

/** What was spent. A total that leaves something out says so: it is never shown as if it were complete. */
export function CostLine({ cost }: { cost: CostView }) {
  const { tokens } = cost;
  return (
    <p className="cost">
      <strong>{dollars(cost.usd)}</strong>
      <span className="muted">
        {' '}
        {count(tokens.inputTokens)} tokens in, {count(tokens.outputTokens)} out, {count(tokens.cachedReadTokens)} cached
      </span>
      {cost.uncounted.length > 0 && (
        <span role="note" className="warn">
          {' '}
          Left out of the total: {cost.uncounted.map((left) => `${left.agent} ${LEFT_OUT[left.why]}`).join('; ')}.
        </span>
      )}
    </p>
  );
}
