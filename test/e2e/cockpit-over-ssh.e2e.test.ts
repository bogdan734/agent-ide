import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCockpit, type Cockpit } from '../../src/core/cockpit';
import { createRunner, type Runner } from '../../src/core/runner';
import { ensureRepository, inspectFolder } from '../../src/core/setup';
import { createTerminals } from '../../src/core/terminals';
import { waitForLaneState } from '../helpers/cockpit';
import { startSshd, type Sshd } from '../fixtures/sshd';

const REPO = '/home/cockpit/repo';
// A repo on the server with a gate that says where it ran, and the scripted agent as the only agent.
const SETUP = `
set -e
git init -q -b main ${REPO}
cd ${REPO}
git config user.name Cockpit
git config user.email cockpit@example.com
printf 'one\\n' > a.txt
cat > .cockpit.yml <<'YAML'
gate: 'echo "checking on $(uname -s)"; ls hello*.txt > /dev/null 2>&1 || { echo "hello.txt is missing"; exit 1; }'
agents:
  fake:
    command: node
    args: [/opt/acp/fake-agent.mjs]
YAML
git add -A
git commit -q -m init
`;

// COCKPIT_E2E=1: the whole cockpit against a repo on a real sshd. Git, the gate and the agents all run on the server.
describe.skipIf(process.env.COCKPIT_E2E !== '1')('cockpit over ssh', () => {
  let sshd: Sshd;
  let runner: Runner;
  let cockpit: Cockpit | undefined;

  beforeAll(async () => {
    sshd = await startSshd();
    runner = createRunner(sshd.ws, { sshOptions: sshd.sshOptions });
    const setup = await runner.exec(['sh', '-c', SETUP]);
    if (setup.code !== 0) throw new Error(`repo setup on the server failed: ${setup.stderr.trim()}`);
    cockpit = await createCockpit({ workspace: { ...sshd.ws, path: REPO }, runner });
  }, 300_000);

  afterAll(async () => {
    await cockpit?.close();
    await runner?.close();
    await sshd?.stop();
  });

  it('runs two lanes at once, gates them on the server and merges both', { timeout: 120_000 }, async () => {
    const c = cockpit;
    if (c === undefined) throw new Error('no cockpit');
    await Promise.all([
      c.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt from a1' }),
      c.startLane({ id: 'b2', agent: 'fake', prompt: 'edit hello2.txt from b2' }),
    ]);
    expect(c.lanes().map((lane) => [lane.id, lane.state])).toEqual([
      ['a1', 'review'],
      ['b2', 'review'],
    ]);
    expect((await c.review('a1')).map((change) => change.path)).toEqual(['hello.txt']);
    expect(await c.fileAt('b2', 'hello2.txt', 'lane')).toBe('from b2');

    const gates = await Promise.all([c.runGate('a1'), c.runGate('b2')]);
    expect(gates.map((gate) => gate.tail)).toEqual(['checking on Linux', 'checking on Linux']); // the server, not this Mac

    const merges = await Promise.all([c.merge('a1'), c.merge('b2')]);
    expect(merges.map((result) => result.merged)).toEqual([true, true]);
    const log = await runner.exec(['git', 'log', '--format=%s', 'main'], { cwd: REPO });
    expect(log.stdout.trim().split('\n')).toEqual(['edit hello2.txt from b2', 'edit hello.txt from a1', 'init']);
    expect((await runner.exec(['cat', 'hello.txt'], { cwd: REPO })).stdout).toBe('from a1');
  });

  it('a permission request crosses ssh and the answer resumes the lane', { timeout: 60_000 }, async () => {
    const c = cockpit;
    if (c === undefined) throw new Error('no cockpit');
    const started = c.startLane({ id: 'c3', agent: 'fake', prompt: 'ask remove the build folder' });
    const waiting = await waitForLaneState(c, 'c3', 'awaiting-permission');
    expect(waiting.pendingPermission?.title).toBe('remove the build folder');
    c.answerPermission('c3', waiting.pendingPermission?.requestId ?? '', 'allow');
    await started;
    expect(c.lanes().find((lane) => lane.id === 'c3')?.state).toBe('review');
    await c.reject('c3');
    expect((await runner.exec(['git', 'branch', '--list', 'cockpit/*'], { cwd: REPO })).stdout.trim()).toBe('');
  });

  it('a lane left by an earlier cockpit comes back after a restart and its agent starts again on a prompt', { timeout: 60_000 }, async () => {
    const before = cockpit;
    if (before === undefined) throw new Error('no cockpit');
    const task = `edit hello4.txt it's "quoted" $HOME \`x\``; // all of it has to cross the ssh command line intact
    await before.startLane({ id: 'd4', agent: 'fake', prompt: `${task}\nand a second line`, claims: ['src/d'] });
    await before.close(); // the agent stops, the worktree stays on the server

    cockpit = await createCockpit({ workspace: { ...sshd.ws, path: REPO }, runner });
    expect(cockpit.lanes().find((lane) => lane.id === 'd4')).toMatchObject({ agent: 'fake', prompt: task, state: 'review', claims: ['src/d'] });

    await cockpit.prompt('d4', 'edit hello5.txt second run');
    expect((await cockpit.review('d4')).map((change) => change.path)).toEqual(['hello4.txt', 'hello5.txt']);
    await cockpit.reject('d4');
  });

  it('lists, reads and saves files of the repository on the server, and refuses to leave it', { timeout: 60_000 }, async () => {
    const c = cockpit;
    if (c === undefined) throw new Error('no cockpit');
    const name = 'a dir/it\'s "quoted"\nand lined.txt';
    const made = await runner.exec(['sh', '-c', 'mkdir -p "a dir" && printf "x\\n" > "$1" && chmod 755 "$1" && ln -s /etc/hostname a-link && seq 1 5000 > big.txt', 'sh', name], { cwd: REPO });
    expect(made.stderr).toBe('');

    expect(await c.tree()).toContainEqual({ path: name, change: '?' });
    const read = await c.readFile(undefined, name);
    if (!('text' in read)) throw new Error('read as binary');
    expect(read.text).toBe('x\n');
    await c.writeFile(undefined, name, 'y\n', read.sha);
    expect((await runner.exec(['cat', '--', name], { cwd: REPO })).stdout).toBe('y\n');
    expect((await runner.exec(['stat', '-c', '%a', '--', name], { cwd: REPO })).stdout.trim()).toBe('755');
    await expect(c.writeFile(undefined, name, 'z\n', read.sha)).rejects.toThrow(/changed on disk/);
    await expect(c.readFile(undefined, 'a-link')).rejects.toThrow(/links are not opened/);
    // GNU base64 wraps its output into lines, which must not break a long file
    const big = await c.readFile(undefined, 'big.txt');
    expect('text' in big ? big.text.split('\n').length : 0).toBe(5001);
    await runner.exec(['rm', '-rf', 'a dir', 'a-link', 'big.txt'], { cwd: REPO });
  });

  it('opens a shell on the server in a pseudo-terminal, in the folder asked for', { timeout: 60_000 }, async () => {
    const terminals = createTerminals();
    let printed = '';
    const ended = new Promise<number>((resolve) => terminals.onEvent((event) => ('data' in event ? (printed += event.data) : resolve(event.exit))));
    const id = terminals.open(runner.shell(REPO), { cols: 100, rows: 24 });
    terminals.write(id, 'echo "on $(uname -s): $((6*7))"; pwd; tty; exit\n');
    expect(await ended).toBe(0);
    expect(printed).toContain('on Linux: 42');
    expect(printed).toContain(REPO);
    expect(printed).toMatch(/\/dev\/pts\/\d+/); // a real terminal on the server, so sign-ins can ask there
  });

  it('starts a repository in a folder on the server and opens it with the agents found', { timeout: 60_000 }, async () => {
    const folder = '/home/cockpit/fresh';
    const made = await runner.exec(['sh', '-c', 'git config --global user.name Cockpit && git config --global user.email cockpit@example.com && mkdir -p "$1" && printf \'{"scripts":{"test":"true"}}\' > "$1/package.json" && printf "K=1\\n" > "$1/.env"', 'sh', folder], { cwd: '/home/cockpit' });
    expect(made.stderr).toBe('');
    expect(await inspectFolder(runner, folder)).toMatchObject({ root: folder, git: false, config: false, check: 'npm install --no-audit --no-fund --no-save && npm test' });

    await ensureRepository(runner, folder);
    expect((await runner.exec(['git', 'ls-files'], { cwd: folder })).stdout.trim().split('\n')).toEqual(['package.json']);
    const found = async () => ({ fake: { id: 'fake', command: 'node', args: ['/opt/acp/fake-agent.mjs'] } });
    const opened = await createCockpit({ workspace: { ...sshd.ws, path: folder }, runner, detect: found });
    expect(opened.config()).toMatchObject({ detected: true, gate: 'npm install --no-audit --no-fund --no-save && npm test' });
    await opened.close();
  });
});
