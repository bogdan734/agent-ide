import { readdirSync, readFileSync } from 'node:fs';
import { tsxLanguage } from '@codemirror/lang-javascript';
import { afterEach, describe, expect, it } from 'vitest';
import { RU } from '../src/app/shared/ru';
import { speak, spokenBy, t } from '../src/app/shared/text';
import { MANUS_NOTES, RECIPES, SIGNED_IN } from '../src/core/providers';

const sources = ['src/app/renderer', 'src/app/main', 'src/app/shared'].flatMap((folder) =>
  readdirSync(folder)
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.|fixture|\.d\.ts$|^ru\.ts$/.test(name))
    .map((name) => ({ file: `${folder}/${name}`, code: readFileSync(`${folder}/${name}`, 'utf8') })),
);
const unquoted = (literal: string): string => literal.slice(1, -1).replace(/\\(.)/g, '$1');
/** Every text asked for by `t`, or kept for it by `msg`. */
const asked = sources.flatMap(({ code }) => [...code.matchAll(/\b(?:t|msg)\(\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g)].map((found) => unquoted(found[1] as string)));
/** What the add-agent window reads from the engine. A name with no Russian entry is a product's own and stays as it is. */
const recipes = [...RECIPES, ...SIGNED_IN];
const engine = [...recipes.flatMap((recipe) => recipe.notes), ...MANUS_NOTES, ...recipes.map((recipe) => recipe.label).filter((label) => label in RU)];
const places = (text: string): string[] => (text.match(/\{\w+\}/g) ?? []).sort();

afterEach(() => speak('en'));

describe('the Russian text', () => {
  it('is there for everything the window and the menu say', () => {
    expect([...asked, ...engine].filter((english) => !(english in RU))).toEqual([]);
  });

  it('holds nothing that is never said', () => {
    const said = new Set([...asked, ...engine]);
    expect(Object.keys(RU).filter((english) => !said.has(english))).toEqual([]);
  });

  it('is asked for while drawing, not while the file loads, when the language is not known yet', () => {
    const early: string[] = [];
    for (const { file, code } of sources) {
      const cursor = tsxLanguage.parser.parse(code).cursor();
      do {
        if (cursor.name !== 'CallExpression' || !code.startsWith('t(', cursor.from)) continue;
        let above = cursor.node.parent;
        while (above !== null && !/Function|Arrow|Method/.test(above.name)) above = above.parent;
        if (above === null) early.push(`${file}: ${code.slice(cursor.from, cursor.to)}`);
      } while (cursor.next());
    }
    expect(early).toEqual([]);
  });

  it('names the same values as the English', () => {
    for (const [english, russian] of Object.entries(RU)) expect(places(russian), english).toEqual(places(english));
  });

  it('leaves the window no text of its own that skips it', () => {
    // names, and examples of a value (a path, an address, a variable), which no language words differently
    const own = new Set(['agent-ide', '.cockpit.yml', 'agents:', 'envPass:', 'conversations.json', 'export', 'Manus']);
    const example = /^\S*[/@_]\S*$/;
    const bare: string[] = [];
    for (const { file, code } of sources.filter((source) => source.file.endsWith('.tsx'))) {
      const cursor = tsxLanguage.parser.parse(code).cursor();
      do {
        if (cursor.name !== 'JSXText' && cursor.name !== 'JSXAttribute') continue;
        const text = code.slice(cursor.from, cursor.to).trim();
        const found = cursor.name === 'JSXText' ? text : /^(?:title|aria-label|placeholder|label)="(.*)"$/.exec(text)?.[1];
        if (found !== undefined && /[A-Za-z]{3}/.test(found) && !own.has(found) && !example.test(found)) bare.push(`${file}: ${found}`);
      } while (cursor.next());
    }
    expect(bare).toEqual([]);
  });
});

describe('the language spoken', () => {
  it('is the chosen one, or the system’s when none was chosen', () => {
    expect([spokenBy('system', 'ru-UA'), spokenBy('system', 'uk-UA'), spokenBy('en', 'ru-UA'), spokenBy('ru', 'en-US')]).toEqual(['ru', 'en', 'en', 'ru']);
  });

  it('gives a text with its values in', () => {
    expect(t('{n} running', { n: 2 })).toBe('2 running');
    speak('ru');
    expect(t('{n} running', { n: 2 })).toBe('работают: 2');
  });
});
