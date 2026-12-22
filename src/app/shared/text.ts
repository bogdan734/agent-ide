import { RU } from './ru';

/** What the person chose: the system's language, or one of the two the app speaks. */
export type Language = 'system' | 'en' | 'ru';
export type Spoken = Exclude<Language, 'system'>;

export const spokenBy = (choice: Language, system: string): Spoken => (choice !== 'system' ? choice : /^ru\b/i.test(system) ? 'ru' : 'en');

let spoken: Spoken = 'en';

export const speak = (language: Spoken): void => {
  spoken = language;
};

export const speaking = (): Spoken => spoken;

/** A text in the language spoken; the English text is its key. `{name}` takes its value from `values`. */
export function t(english: string, values: Record<string, string | number> = {}): string {
  const text = spoken === 'ru' ? (RU[english] ?? english) : english;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

/** Marks a text kept in a table, which `t` translates when it is shown. */
export const msg = (english: string): string => english;
