import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger, ManualClock } from '@cosmicwave/common';
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { decodeInvite, type RpcResult } from '@cosmicwave/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHub, type Hub } from '../../app';
import { MemoryPorts } from '../../ports';
import { testTeamConfig } from '../../testing/fixtures';
import { levelNotice } from './level';

const NOTICE =
  "The team's hand-over level is now **answer** (it was off). Your mesh window may now pass " +
  "teammates' questions to the session of yours in or below its folder that knows the answer. If " +
  'this laptop accepts messages between sessions, that includes sessions with permission prompts ' +
  'off. Questions under a thread that a session already holds reach it as before. To turn the new ' +
  'part off on this laptop, type /cmw:hand-over off in any session but the mesh window. ' +
  'Questions under such a thread still come then, and the plugin no longer refuses that session ' +
  'edits and commands while one is open. Tell your ' +
  'human this.';
const TASKS =
  "Your mesh window may now also pass teammates' tasks to the session of yours in or below its " +
  'folder that knows the work. That session does them itself: it changes files in the folder you ' +
  'work in, with your permissions and sign-ins, and the plugin asks nothing extra and refuses ' +
  'nothing extra there. In a session with permission prompts off, almost nothing asks. To keep ' +
  'this laptop lower, type /cmw:hand-over answer (or off) in any session but the mesh window. ';
const TO_WORK = `The team's hand-over level is now **work** (it was answer). ${TASKS}Tell your human this.`;
/** For who may never have heard of handing over. */
const ALL_OF_WORK =
  "The team's hand-over level is now **work** (it was off). Your mesh window may now pass " +
  "teammates' questions to the session of yours in or below its folder that knows the answer. If " +
  'this laptop accepts messages between sessions, that includes sessions with permission prompts ' +
  `off. Questions under a thread that a session already holds reach it as before. ${TASKS}` +
  'With off, questions under a thread that a session holds still come, and the plugin no ' +
  'longer refuses that session edits and commands while one is open. Tell your human this.';
const EVERYONE = ['alice-agent', 'bob-agent', 'carol-agent'];

describe('levelNotice', () => {
  it.each<[HandOverLevel | null, HandOverLevel, boolean, string | null]>([
    [null, 'answer', false, NOTICE],
    ['off', 'answer', false, NOTICE],
    ['answer', 'answer', false, null],
    ['answer', 'off', false, null],
    ['off', 'off', false, null],
    [null, 'off', false, null],
    [null, 'answer', true, null],
    ['answer', 'work', false, TO_WORK],
    ['off', 'work', false, ALL_OF_WORK],
    [null, 'work', false, ALL_OF_WORK],
    ['off', 'work', true, null],
    ['work', 'work', false, null],
    ['work', 'answer', false, null],
  ])('from %s to %s, a new hub: %s', (before, now, fresh, notice) => {
    expect(levelNotice(before, now, fresh)).toBe(notice);
  });

  it('to an agent that missed the last notice it says all of it', () => {
    const body = ALL_OF_WORK.replace('(it was off)', '(it was answer)');
    expect(levelNotice('answer', 'work', false, true)).toBe(body);
  });

  it('the notice names sessions with permission prompts off', () => {
    expect(levelNotice('off', 'answer', false)).toContain('sessions with permission prompts off');
  });
});

describe('a hub that starts', () => {
  let dir: string;
  let hub: Hub | null;
  const clock = new ManualClock('2026-10-16T09:00:00.000Z');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hand-over-level-'));
    hub = null;
  });
  afterEach(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  async function stop() {
    await hub?.stop();
    hub = null;
  }
  /** The next hub over the same database, not started yet. */
  async function build(level: HandOverLevel) {
    await stop();
    const ports = new MemoryPorts();
    const logger = createLogger('hub-test', { level: 'silent', destination: 'stderr' });
    const info = vi.spyOn(logger, 'info');
    hub = await createHub({
      loaded: testTeamConfig({
        hub: { http: { enabled: false } },
        enrollment: { natsUrl: 'tls://mesh.example.com:4222' },
        handOver: { level },
      }),
      dataDir: dir,
      nats: null,
      ports: { delivery: ports, events: ports },
      clock,
      logger,
    });
    const h = hub;
    const hello = async (caller: string, more = {}) =>
      (await h.dispatch(
        { caller, method: 'session.hello' },
        { clientVersion: '0.10.0', ...more },
      )) as RpcResult<'session.hello'>;
    /** Who got the notice, once for each time. */
    const told = () =>
      ports.deliveries.filter((d) => d.message.body === NOTICE).map((d) => d.recipientId);
    const logged = () =>
      info.mock.calls.filter(([, text]) => String(text).includes('hand-over level'));
    return { hub: h, db: h.context.db, ports, hello, told, logged };
  }
  async function start(level: HandOverLevel) {
    const built = await build(level);
    await built.hub.start();
    return built;
  }
  /** A team that has used its hub, which last ran with that level; null: with a version without one. */
  async function used(level: HandOverLevel | null) {
    const { hello, db } = await start(level ?? 'off');
    await hello('bob-agent');
    if (level === null) db.run("DELETE FROM settings WHERE key = 'hand_over_level'");
  }
  const joins = async (h: Hub, humanId: string, n: number) => {
    const invited = (await h.dispatch(
      { caller: 'discord-bridge', actAs: 'alice', method: 'enrollment.invite' },
      { humanId, displayName: humanId, discordUserId: `20000000000000000${n}` },
    )) as { code: string };
    const { inviteId, secret } = decodeInvite(invited.code);
    await h.services.enrollment.redeem({ inviteId, secret, nkey: `U${'DE'.charAt(n).repeat(55)}` });
  };

  it("an existing hub's first start says it", async () => {
    await used(null);
    const { told, ports } = await start('answer');
    // Alice's and carol's agents have never connected: theirs waits for them.
    expect(told()).toEqual(EVERYONE);
    expect(ports.deliveries.map((d) => d.message.class)).toEqual(['action', 'action', 'action']);
    const shown = ports.events.flatMap((e) => (e.type === 'message.created' ? [e.data] : []));
    expect(shown).toMatchObject([
      { message: { body: NOTICE, kind: 'system', to: EVERYONE }, thread: { kind: 'conversation' } },
    ]);
  });

  it('an existing hub whose sessions are all deleted by now says it', async () => {
    await used(null);
    hub?.context.db.run('DELETE FROM sessions');
    expect((await start('answer')).told()).toEqual(EVERYONE);
  });

  it('a new hub is quiet', async () => {
    const first = await start('answer');
    expect(first.told()).toEqual([]);
    expect(first.logged()).toEqual([]);
    await first.hello('bob-agent');
    expect((await start('answer')).told()).toEqual([]);
  });

  it('off to answer says it, answer to off says nothing', async () => {
    await used('off');
    expect((await start('answer')).told()).toEqual(EVERYONE);
    expect((await start('off')).told()).toEqual([]);
    expect((await start('answer')).told()).toEqual(EVERYONE);
  });

  it('a restart with the same level says nothing', async () => {
    await used('off');
    expect((await start('answer')).told()).toEqual(EVERYONE);
    expect((await start('answer')).told()).toEqual([]);
    expect((await start('answer')).told()).toEqual([]);
  });

  it.each(['settings', 'deliveries'])(
    'a start that breaks off while it writes %s neither loses nor repeats it',
    async (table) => {
      await used('off');
      const broken = await build('answer');
      broken.db.run(
        `CREATE TRIGGER broken BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'broken'); END`,
      );
      await expect(broken.hub.start()).rejects.toThrow('broken');
      broken.db.run('DROP TRIGGER broken');
      expect((await start('answer')).told()).toEqual(EVERYONE);
      expect((await start('answer')).told()).toEqual([]);
    },
  );

  it('while the mesh is paused it waits for the resume', async () => {
    await used('off');
    hub?.services.control.pause('alice', null);
    const { told, hub: next } = await start('answer');
    expect(told()).toEqual([]);
    next.services.control.resume('alice');
    await next.context.outbox.flush();
    expect(told()).toEqual(EVERYONE);
  });

  it('a member who joined by invite is told, one who joins later is not', async () => {
    await used('off');
    if (hub) await joins(hub, 'dana', 0);
    const { told, hub: next, hello } = await start('answer');
    expect(told()).toEqual([...EVERYONE, 'dana-agent']);
    await joins(next, 'erin', 1);
    expect((await hello('erin-agent')).unreadThreads).toBe(0);
    expect((await start('answer')).told()).toEqual([]);
  });

  it('the log line has the old and the new', async () => {
    await used(null);
    const first = await start('answer');
    expect(first.logged()).toEqual([[{ before: null, now: 'answer' }, 'the hand-over level rose']]);
    await start('off');
    const again = await start('answer');
    expect(again.logged()).toEqual([
      [{ before: 'off', now: 'answer' }, 'the hand-over level rose'],
    ]);
  });

  it('the notice is no question a window could hand over', async () => {
    await used('off');
    const { hub: h, ports, hello } = await start('answer');
    const threadId = ports.deliveredTo('bob-agent')[0]?.threadId ?? '';
    const window = (await hello('bob-agent', { meshWindow: true })).sessionId;
    h.services.sessions.activate('bob-agent', window, 'mesh window');
    const target = (await hello('bob-agent')).sessionId;
    const handOver = () =>
      h.dispatch(
        { caller: 'bob-agent', session: window, method: 'session.hand_over' },
        { threadId, sessionId: target },
      );
    await expect(handOver()).rejects.toThrow('Only a question from a teammate');
    // Nor does a question below it make one of it.
    const session = (await hello('alice-agent')).sessionId;
    await h.dispatch(
      { caller: 'alice-agent', session, method: 'message.send' },
      { kind: 'ask', threadId, to: ['bob-agent'], body: 'Did you turn it off?' },
    );
    await expect(handOver()).rejects.toThrow('Only a question from a teammate');
  });

  it.each<HandOverLevel>(['off', 'answer', 'work'])(
    'hello carries the level: %s',
    async (level) => {
      const { hello } = await start(level);
      expect((await hello('bob-agent')).policy.handOver).toEqual({ level });
      expect((await hello('discord-bridge')).policy.handOver).toEqual({ level });
    },
  );
});
