import type { ElicitationSchema } from '@agentclientprotocol/sdk';

export type QuestionOption = { value: string; label: string };

/** One input of a form the agent asks the person to fill in. `required` means the answer must carry it. */
export type QuestionField = { name: string; label: string; description?: string; required: boolean } & (
  | { kind: 'text' }
  | { kind: 'number'; integer: boolean }
  | { kind: 'yesno' }
  | { kind: 'choice'; options: QuestionOption[] }
  | { kind: 'multi'; options: QuestionOption[] }
);

/** What the person answered, by field name. A field left blank is left out, not sent as an empty value. */
export type QuestionAnswer = Record<string, string | number | boolean | string[]>;

/** A form the cockpit cannot show; the message says what part of it. */
class Unshowable extends Error {}

type Property = Record<string, unknown>;

const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** Plain strings (`enum`) and `{ const, title }` objects (`oneOf`, `anyOf`) both list options. */
function optionsOf(name: string, list: unknown): QuestionOption[] {
  if (!Array.isArray(list) || list.length === 0) throw new Unshowable(`field "${name}" has no options`);
  return list.map((item) => {
    if (typeof item === 'string') return { value: item, label: item };
    const { const: value, title } = (item ?? {}) as { const?: unknown; title?: unknown };
    if (typeof value !== 'string') throw new Unshowable(`field "${name}" has an option that is not text`);
    return { value, label: textOf(title) ?? value };
  });
}

function fieldOf(name: string, property: Property, required: boolean): QuestionField {
  const description = textOf(property.description);
  const base = { name, label: textOf(property.title) ?? name, required, ...(description === undefined ? {} : { description }) };
  switch (property.type) {
    case 'string': {
      const choices = property.oneOf ?? property.enum;
      return choices == null ? { ...base, kind: 'text' } : { ...base, kind: 'choice', options: optionsOf(name, choices) };
    }
    case 'number':
      return { ...base, kind: 'number', integer: false };
    case 'integer':
      return { ...base, kind: 'number', integer: true };
    case 'boolean':
      return { ...base, kind: 'yesno' };
    case 'array': {
      const items = (property.items ?? {}) as Property;
      return { ...base, kind: 'multi', options: optionsOf(name, items.anyOf ?? items.enum) };
    }
    default:
      throw new Unshowable(`field "${name}" has the type "${String(property.type)}"`);
  }
}

/** The fields of an agent's form, or why the cockpit cannot show it: one field it does not know spoils the whole form. */
export function fieldsOf(schema: ElicitationSchema): { fields: QuestionField[] } | { problem: string } {
  const required = new Set(schema.required ?? []);
  try {
    const fields = Object.entries(schema.properties ?? {}).map(([name, property]) => fieldOf(name, property as Property, required.has(name)));
    return { fields };
  } catch (error) {
    if (error instanceof Unshowable) return { problem: error.message };
    throw error;
  }
}

function checkValue(field: QuestionField, value: unknown): void {
  const { name } = field;
  switch (field.kind) {
    case 'text':
      if (typeof value !== 'string') throw new Error(`${name} must be text`);
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${name} must be a number`);
      if (field.integer && !Number.isInteger(value)) throw new Error(`${name} must be a whole number`);
      return;
    case 'yesno':
      if (typeof value !== 'boolean') throw new Error(`${name} must be true or false`);
      return;
    case 'choice':
    case 'multi': {
      const offered = field.options.map((option) => option.value);
      const chosen = field.kind === 'multi' ? value : [value];
      if (!Array.isArray(chosen)) throw new Error(`${name} must be a list of options`);
      for (const item of chosen) {
        if (typeof item !== 'string' || !offered.includes(item)) throw new Error(`${name}: "${String(item)}" is not one of ${offered.join(', ')}`);
      }
    }
  }
}

/**
 * Throws, naming the field, when `answer` does not fit the form: a field it has not got, a required one left out or
 * blank, a value of the wrong kind or not among the options. It takes `unknown` because the answer comes from the page.
 */
export function checkAnswer(fields: QuestionField[], answer: unknown): void {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('an answer is an object of field values, or "decline"');
  const given = answer as Record<string, unknown>;
  const names = new Set(fields.map((field) => field.name));
  for (const name of Object.keys(given)) {
    if (!names.has(name)) throw new Error(`the question has no field ${name}`);
  }
  for (const field of fields) {
    const value = given[field.name];
    const blank = value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
    if (blank && field.required) throw new Error(`${field.name} is required`);
    if (value !== undefined) checkValue(field, value);
  }
}
