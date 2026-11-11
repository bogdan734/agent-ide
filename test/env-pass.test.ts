import { describe, expect, it } from 'vitest';
import { passedVariable } from '../src/core/env-pass';

describe('passedVariable', () => {
  it('reads NAME as the shell variable of that name, and NAME=$SOURCE as NAME taken from SOURCE', () => {
    expect(passedVariable('ANTHROPIC_API_KEY')).toEqual({ name: 'ANTHROPIC_API_KEY', from: 'ANTHROPIC_API_KEY' });
    expect(passedVariable('ANTHROPIC_AUTH_TOKEN=$ZAI_API_KEY')).toEqual({ name: 'ANTHROPIC_AUTH_TOKEN', from: 'ZAI_API_KEY' });
  });

  it.each(['', 'A=B', 'A=$', '=$B', 'A=$B C', 'A=$B=$C', '1A', 'A-B', 'A $B', '$A', 'A=${B}'])('does not read %j', (entry) => {
    expect(passedVariable(entry)).toBeUndefined();
  });
});
