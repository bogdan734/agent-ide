// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CostView } from '../shared/ipc';
import { CostLine } from './CostLine';

afterEach(cleanup);

const cost = (patch: Partial<CostView> = {}): CostView => ({ usd: 0.1234, tokens: { inputTokens: 1200, outputTokens: 300, cachedReadTokens: 800 }, uncounted: [], ...patch });

describe('CostLine', () => {
  it('shows the money and the tokens it comes from', () => {
    render(<CostLine cost={cost()} />);
    expect(screen.getByText('$0.12')).toBeTruthy();
    expect(screen.getByText(/1,200 tokens in, 300 out, 800 cached/)).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('says what the total leaves out, so a low total is not taken for a complete one', () => {
    render(<CostLine cost={cost({ uncounted: [{ agent: 'gemini', why: 'unpriced' }, { agent: 'claude', why: 'unreported' }] })} />);
    const note = screen.getByRole('note').textContent ?? '';
    expect(note).toContain('gemini has no price in .cockpit.yml');
    expect(note).toContain('claude did not report its tokens');
  });
});
