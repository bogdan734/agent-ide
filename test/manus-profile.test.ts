import { describe, expect, it } from 'vitest';
import { profileOf } from '../src/core/manus-profile';

describe('profileOf', () => {
  it.each(['standard', 'lite', 'max', 'max-medium', 'max-high', 'max-extra', 'max-ultra', '1.6', 'manus-1.6-lite', '1.6-max-high'])('takes %s', (profile) => {
    expect(profileOf(profile)).toBe(profile);
  });

  it('takes none', () => {
    expect(profileOf(undefined)).toBeUndefined();
    expect(profileOf('')).toBeUndefined();
  });

  it.each(['fast', 'MAX', 'lite; drop', '1.6-huge'])('refuses %s and does not repeat it', (profile) => {
    expect(() => profileOf(profile)).toThrow('manus: MANUS_AGENT_PROFILE must be standard, lite, max, max-medium, max-high, max-extra, max-ultra or a version such as 1.6-lite');
    try {
      profileOf(profile);
    } catch (error) {
      expect((error as Error).message).not.toContain(profile);
    }
  });
});
