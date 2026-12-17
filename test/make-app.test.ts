import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const SCRIPT = join(ROOT, 'scripts', 'make-app.sh');

// sips and iconutil are macOS tools
describe.skipIf(process.platform !== 'darwin')('the desktop launcher', () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'app-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is an app with our icon that starts this checkout', () => {
    execFileSync(SCRIPT, [dir]);
    const app = join(dir, 'agent-ide.app', 'Contents');
    expect(readFileSync(join(app, 'Info.plist'), 'utf8')).toContain('<string>launch</string>');
    accessSync(join(app, 'MacOS', 'launch'), constants.X_OK);
    expect(readFileSync(join(app, 'MacOS', 'launch'), 'utf8')).toContain(`cd '${ROOT}'`);
    expect(existsSync(join(app, 'Resources', 'AppIcon.icns'))).toBe(true);
    execFileSync(SCRIPT, [dir]); // made again over itself
  });

  it('never replaces an app it did not make', () => {
    mkdirSync(join(dir, 'agent-ide.app', 'Contents'), { recursive: true });
    writeFileSync(join(dir, 'agent-ide.app', 'Contents', 'Info.plist'), 'someone else');
    expect(() => execFileSync(SCRIPT, [dir], { stdio: 'pipe' })).toThrow('was not made by this script');
    expect(readFileSync(join(dir, 'agent-ide.app', 'Contents', 'Info.plist'), 'utf8')).toBe('someone else');
  });
});
