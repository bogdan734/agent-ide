const PROFILES = ['standard', 'lite', 'max', 'max-medium', 'max-high', 'max-extra', 'max-ultra'];
const VERSIONED = /^(?:manus-)?[0-9]+(?:\.[0-9]+)+(?:-(?:standard|lite|max(?:-(?:medium|high|extra|ultra))?))?$/;

/**
 * The agent profile to ask Manus for: one of its own names or a model version. Refuses anything else, without repeating it.
 * Shared by the bridge, which reads it from MANUS_AGENT_PROFILE, and by the window that writes the block for it.
 */
export function profileOf(text: string | undefined): string | undefined {
  if (text === undefined || text === '') return undefined;
  if (PROFILES.includes(text) || VERSIONED.test(text)) return text;
  throw new Error(`manus: MANUS_AGENT_PROFILE must be ${PROFILES.join(', ')} or a version such as 1.6-lite`);
}
