import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { opensInBrowser, windowOptions } from '../src/app/main/window';

const html = readFileSync(new URL('../src/app/renderer/index.html', import.meta.url), 'utf8');

/** The directives of the page's Content-Security-Policy meta tag, by name. */
function policyOf(page: string): Record<string, string[]> {
  const tag = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(page);
  if (tag?.[1] === undefined) throw new Error('index.html has no Content-Security-Policy meta tag');
  const directives = tag[1].split(';').map((directive) => directive.trim()).filter((directive) => directive !== '');
  return Object.fromEntries(
    directives.map((directive) => {
      const [name = '', ...sources] = directive.split(/\s+/);
      return [name, sources];
    }),
  );
}

describe('the renderer window', () => {
  it('hands the browser web addresses only', () => {
    expect(['https://example.com/a', 'http://localhost:3000'].filter(opensInBrowser)).toHaveLength(2);
    expect(['file:///etc/passwd', 'javascript:alert(1)', 'smb://host/share', 'ssh://host', 'not an address'].filter(opensInBrowser)).toEqual([]);
  });

  it('windowOptions keeps contextIsolation on and nodeIntegration off', () => {
    const prefs = windowOptions().webPreferences;
    expect(prefs).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true });
    expect(prefs?.webviewTag).not.toBe(true);
    expect(prefs?.preload).toMatch(/preload\.cjs$/); // a sandboxed preload has to be CommonJS
  });

  it("index.html carries a Content-Security-Policy meta tag with default-src 'self'", () => {
    const policy = policyOf(html);
    expect(policy['default-src']).toEqual(["'self'"]);
  });

  it("styles come from the page's own files and the terminal's one nonce", () => {
    expect(policyOf(html)['style-src']).toEqual(["'self'", "'nonce-agent-ide-terminal'"]);
  });

  it('the policy allows no remote origin, no eval and no inline script, and the page loads nothing remote', () => {
    const policy = policyOf(html);
    const loosened = Object.entries(policy).flatMap(([name, sources]) =>
      sources.filter((source) => /^(\*|https?:|wss?:|'unsafe-eval')/.test(source)).map((source) => `${name} ${source}`),
    );
    expect(loosened).toEqual([]);
    expect(policy['script-src'] ?? policy['default-src']).not.toContain("'unsafe-inline'");
    expect(html).not.toMatch(/\b(src|href)\s*=\s*["']?(https?:)?\/\//i);
  });
});
