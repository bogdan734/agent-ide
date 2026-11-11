import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const coreDir = join(root, 'src', 'core');
const appDir = join(root, 'src', 'app');

const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

/** Specifiers in `source` that a file under src/core must not import. */
function forbiddenImports(file: string, source: string): string[] {
  const bad: string[] = [];
  for (const match of source.matchAll(IMPORT_SPECIFIER)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    const target = specifier.startsWith('.') ? resolve(dirname(file), specifier) : specifier;
    const intoApp = target === appDir || target.startsWith(appDir + sep);
    if (/^(electron|react|react-dom)(\/|$)/.test(specifier) || intoApp) bad.push(specifier);
  }
  return bad;
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|js|mjs)$/.test(name) ? [path] : [];
  });
}

describe('core is headless', () => {
  it('no file under src/core imports electron, react or src/app', () => {
    const offenders = sourceFiles(coreDir).flatMap((file) =>
      forbiddenImports(file, readFileSync(file, 'utf8')).map((s) => `${file}: ${s}`),
    );
    expect(offenders).toEqual([]);
  });

  it('the matcher flags electron, react, react-dom and src/app imports', () => {
    const source = [
      "import { app } from 'electron';",
      "import React from 'react';",
      "import { createRoot } from 'react-dom/client';",
      "import { ipc } from '../app/shared/ipc';",
      "const main = await import('../../src/app/main');",
      "export * from '../app/preload';",
    ].join('\n');
    expect(forbiddenImports(join(coreDir, 'x.ts'), source)).toEqual([
      'electron',
      'react',
      'react-dom/client',
      '../app/shared/ipc',
      '../../src/app/main',
      '../app/preload',
    ]);
  });

  it('the matcher allows node builtins, other core files and look-alike package names', () => {
    const source = [
      "import { spawn } from 'node:child_process';",
      "import { shQuote } from './runner';",
      "import reactive from 'reactive-lib';",
    ].join('\n');
    expect(forbiddenImports(join(coreDir, 'x.ts'), source)).toEqual([]);
  });
});
