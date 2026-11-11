import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startAgentSession, type AgentEvent, type AgentSession, type PermissionEvent } from '../../src/core/agent-session';
import { createRunner, type Runner } from '../../src/core/runner';
import { startSshd, type Sshd } from '../fixtures/sshd';

// COCKPIT_E2E=1: the scripted ACP agent runs on a real sshd and the client talks to it over ssh stdio.
describe.skipIf(process.env.COCKPIT_E2E !== '1')('ACP over ssh', () => {
  let sshd: Sshd;
  let runner: Runner;
  let session: AgentSession | undefined;

  beforeAll(async () => {
    sshd = await startSshd();
    runner = createRunner(sshd.ws, { sshOptions: sshd.sshOptions });
  }, 300_000);

  afterEach(async () => {
    await session?.close();
    session = undefined;
  });

  afterAll(async () => {
    await runner?.close();
    await sshd?.stop();
  });

  it('prompt round trip with a permission request over real sshd', { timeout: 60_000 }, async () => {
    session = await startAgentSession({
      runner,
      agent: { id: 'fake', command: 'node', args: ['/opt/acp/fake-agent.mjs'] },
      cwd: sshd.ws.path,
    });
    const events: AgentEvent[] = [];
    session.subscribe((e) => events.push(e));

    // a plain turn, then an edit that lands on the server's disk
    await session.prompt('hi');
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
    await session.prompt('edit out/hello.txt written over ssh');
    expect((await sshd.exec('cat /home/cockpit/out/hello.txt')).stdout).toBe('written over ssh');

    // a turn that waits for the user across the ssh link
    const turn = session.prompt('ask remove the build folder');
    const request = await vi.waitFor(() => {
      const found = events.find((e): e is PermissionEvent => e.type === 'permission');
      if (found === undefined) throw new Error('no permission event yet');
      return found;
    });
    expect(request.title).toBe('remove the build folder');
    session.answerPermission(request.requestId, 'allow');
    await turn;
    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'allowed' });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
  });
});
