import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { latestPerKey } from '../src/app/main/coalesce';

type Snapshot = { n: number };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const sent: [string, number][] = [];
  const out = latestPerKey<Snapshot>(50, (key, value) => void sent.push([key, value.n]));
  return { sent, ...out };
}

describe('latestPerKey', () => {
  it('sends the first value of a key at once', () => {
    const { sent, push } = setup();
    push('a1', { n: 1 });
    expect(sent).toEqual([['a1', 1]]);
  });

  it('collapses values inside the interval to the newest, sent when the interval ends', () => {
    const { sent, push } = setup();
    for (let n = 1; n <= 100; n++) push('a1', { n });
    expect(sent).toEqual([['a1', 1]]);

    vi.advanceTimersByTime(49);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([['a1', 1], ['a1', 100]]);
  });

  it('keeps to one value per interval while values keep coming', () => {
    const { sent, push } = setup();
    for (let ms = 0; ms < 500; ms += 5) {
      push('a1', { n: ms });
      vi.advanceTimersByTime(5);
    }
    expect(sent.length).toBeGreaterThanOrEqual(9);
    expect(sent.length).toBeLessThanOrEqual(11);
    expect(sent.at(-1)?.[1]).toBeGreaterThanOrEqual(490); // what was pushed last is not lost
  });

  it('sends the next value of a key that went quiet at once again', () => {
    const { sent, push } = setup();
    push('a1', { n: 1 });
    vi.advanceTimersByTime(50); // nothing was waiting, so nothing goes out and the key is free
    expect(sent).toHaveLength(1);
    push('a1', { n: 2 });
    expect(sent).toEqual([['a1', 1], ['a1', 2]]);
  });

  it('does not let one key hold another back', () => {
    const { sent, push } = setup();
    for (let n = 1; n <= 10; n++) push('a1', { n });
    push('b2', { n: 7 });
    expect(sent).toEqual([['a1', 1], ['b2', 7]]);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual([['a1', 1], ['b2', 7], ['a1', 10]]);
  });

  it('stop drops what is waiting and sends nothing after it', () => {
    const { sent, push, stop } = setup();
    push('a1', { n: 1 });
    push('a1', { n: 2 });
    stop();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([['a1', 1]]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
