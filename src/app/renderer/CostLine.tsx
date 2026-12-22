import { dollars, type CostView, type Uncounted } from '../shared/ipc';
import { msg, speaking, t } from '../shared/text';

const LEFT_OUT: Record<Uncounted['why'], string> = { unpriced: msg('has no price in .cockpit.yml'), unreported: msg('did not report its tokens') };
const count = (tokens: number): string => tokens.toLocaleString(speaking() === 'ru' ? 'ru-RU' : 'en-US');

/** What was spent. A total that leaves something out says so: it is never shown as if it were complete. */
export function CostLine({ cost }: { cost: CostView }) {
  const { tokens } = cost;
  return (
    <p className="cost">
      <strong>{dollars(cost.usd)}</strong>
      <span className="muted">
        {' '}
        {t('{in} tokens in, {out} out, {cached} cached', { in: count(tokens.inputTokens), out: count(tokens.outputTokens), cached: count(tokens.cachedReadTokens) })}
      </span>
      {cost.uncounted.length > 0 && (
        <span role="note" className="warn">
          {' '}
          {t('Left out of the total: {list}.', { list: cost.uncounted.map((left) => `${left.agent} ${t(LEFT_OUT[left.why])}`).join('; ') })}
        </span>
      )}
    </p>
  );
}
