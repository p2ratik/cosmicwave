import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLAUDE_SESSION_SLACK_MS,
  claudeSessionFile,
  deleteClaudeSession,
  ownersTurn,
  pruneSessionRecords,
  readClaudeSession,
  readSwitch,
  writeClaudeSession,
} from './claude-session';

const UUID = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
const NOW = new Date('2026-11-05T10:00:00.000Z');
const input = { session_id: UUID, source: 'startup' };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'am-claude-session-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the conversation record', () => {
  it('writes, reads and deletes the record of a Claude Code process', () => {
    writeClaudeSession(dir, '4242', input, NOW);
    const file = join(dir, 'cc-4242.json');
    const at = NOW.toISOString();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...input, owner: false, at });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readClaudeSession(dir, 4242, NOW.getTime())).toBe(UUID);
    expect(readClaudeSession(dir, 4243, NOW.getTime())).toBeNull();
    deleteClaudeSession(dir, '4242', UUID);
    expect(readdirSync(dir)).toEqual([]);
    expect(readClaudeSession(dir, 4242, NOW.getTime())).toBeNull();
    deleteClaudeSession(dir, '4242', UUID);
  });

  // Review M3: on /clear the old conversation's SessionEnd may run after the new one's SessionStart.
  it('deletes only the record of the conversation that ended', () => {
    const next = '7d1e0c3a-2b4f-4e6a-8c9d-1a2b3c4d5e6f';
    writeClaudeSession(dir, '4242', { session_id: next, source: 'clear' }, NOW);
    for (const ended of [UUID, undefined, 'not-a-uuid']) deleteClaudeSession(dir, '4242', ended);
    expect(readClaudeSession(dir, 4242, NOW.getTime())).toBe(next);
    deleteClaudeSession(dir, '4242', next);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('stays when the process goes on, and the next start says whom it follows', () => {
    const next = '7d1e0c3a-2b4f-4e6a-8c9d-1a2b3c4d5e6f';
    const read = () => JSON.parse(readFileSync(join(dir, 'cc-4242.json'), 'utf8'));
    const write = (session_id: string, source: string) =>
      writeClaudeSession(dir, 4242, { session_id, source }, NOW);
    for (const how of ['clear', 'resume']) {
      write(UUID, 'prompt');
      deleteClaudeSession(dir, 4242, UUID, how);
      expect(readClaudeSession(dir, 4242, NOW.getTime())).toBe(UUID);
      expect(readSwitch(dir, 4242)).toBeNull();
      write(next, how);
      expect(read()).toMatchObject({ session_id: next, owner: false, left: UUID });
      expect(readSwitch(dir, 4242)).toEqual({ from: UUID, to: next });
      expect(readSwitch(dir, 4243)).toBeNull();
      write(next, 'prompt');
      expect(read()).not.toHaveProperty('left');
      expect(readSwitch(dir, 4242)).toBeNull();
    }
    for (const source of ['startup', 'fork', 'compact']) {
      write(UUID, source);
      expect(read()).not.toHaveProperty('left');
      write(next, 'prompt');
    }
    deleteClaudeSession(dir, 4242, next, 'other');
    write(UUID, 'resume');
    expect(read()).not.toHaveProperty('left');
  });

  it('writes nothing for a bad process id or conversation id', () => {
    for (const pid of [undefined, '', 'abc', '12345678901', '../1', '1/2', -1, 1.5]) {
      expect(claudeSessionFile(pid)).toBeNull();
      writeClaudeSession(dir, pid, input, NOW);
    }
    for (const id of [undefined, 'not-a-uuid', UUID.toUpperCase(), `${UUID}\n`, 42]) {
      writeClaudeSession(dir, '4242', { session_id: id, source: 'startup' }, NOW);
    }
    expect(readdirSync(dir)).toEqual([]);
    expect([claudeSessionFile(4242), claudeSessionFile('7')]).toEqual([
      'cc-4242.json',
      'cc-7.json',
    ]);
  });

  it('reads no id that is not a UUID', () => {
    const at = NOW.toISOString();
    for (const body of ['{', 'null', JSON.stringify({ session_id: '../x', at })]) {
      writeFileSync(join(dir, 'cc-4242.json'), body);
      expect(readClaudeSession(dir, 4242, NOW.getTime())).toBeNull();
    }
  });

  // Review Focus 5: Windows reuses process ids, so an old record must not name this session.
  it('refuses a record written long before the server started', () => {
    expect(CLAUDE_SESSION_SLACK_MS).toBe(60_000);
    const startedAt = NOW.getTime();
    writeClaudeSession(dir, 4242, input, new Date(startedAt - 61_000));
    expect(readClaudeSession(dir, 4242, startedAt)).toBeNull();
    writeClaudeSession(dir, 4242, input, new Date(startedAt - 59_000));
    expect(readClaudeSession(dir, 4242, startedAt)).toBe(UUID);
  });

  it('says that the owner began the turn only from a record of this process and server', () => {
    const startedAt = NOW.getTime();
    const turn = (pid = 4242) => ownersTurn(dir, pid, startedAt);
    const typed = { session_id: UUID, source: 'prompt', owner: true };
    expect(turn()).toBe(false);
    writeClaudeSession(dir, 4242, typed, NOW);
    expect([turn(), turn(4243)]).toEqual([true, false]);
    writeClaudeSession(dir, 4242, typed, new Date(startedAt - 59_000));
    expect(turn()).toBe(true);
    writeClaudeSession(dir, 4242, typed, new Date(startedAt - 61_000));
    expect(turn()).toBe(false);
    writeClaudeSession(dir, 4242, input, NOW);
    expect(turn()).toBe(false);
    const at = NOW.toISOString();
    for (const owner of ['true', 1, null, undefined]) {
      const body = JSON.stringify({ session_id: UUID, source: 'prompt', owner, at });
      writeFileSync(join(dir, 'cc-4242.json'), body);
      expect(turn(), body).toBe(false);
    }
  });

  it('without a conversation id it takes only the owner’s mark away', () => {
    const typed = { session_id: UUID, source: 'prompt', owner: true };
    writeClaudeSession(dir, 4242, typed, NOW);
    const later = new Date(NOW.getTime() + 5_000);
    writeClaudeSession(dir, 4242, { session_id: undefined, source: undefined }, later);
    const record = JSON.parse(readFileSync(join(dir, 'cc-4242.json'), 'utf8'));
    expect(record).toEqual({ ...typed, owner: false, at: NOW.toISOString() });
  });

  it('a compaction leaves the record of its own conversation as it is', () => {
    const file = join(dir, 'cc-4242.json');
    const start = new Date(NOW.getTime() + 90_000);
    const compact = (session_id = UUID) =>
      writeClaudeSession(dir, 4242, { session_id, source: 'compact' }, start);
    for (const owner of [true, false]) {
      writeClaudeSession(dir, 4242, { session_id: UUID, source: 'prompt', owner }, NOW);
      const before = readFileSync(file, 'utf8');
      compact();
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
    // A server that takes the prompt's record for a dead process's still does.
    expect(readClaudeSession(dir, 4242, start.getTime())).toBeNull();
    const next = '7d1e0c3a-2b4f-4e6a-8c9d-1a2b3c4d5e6f';
    const at = start.toISOString();
    writeClaudeSession(dir, 4242, { session_id: UUID, source: 'prompt', owner: true }, NOW);
    compact(next);
    const nobodys = { session_id: next, source: 'compact', owner: false, at };
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(nobodys);
    rmSync(file);
    compact();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...nobodys, session_id: UUID });
  });

  // Every prompt waits for this write. Windows refuses to rename onto a folder as onto a busy file.
  it('gives up soon when the record cannot be replaced', () => {
    mkdirSync(join(dir, 'cc-4242.json'));
    const began = Date.now();
    expect(() => writeClaudeSession(dir, 4242, input, NOW)).toThrow();
    expect(Date.now() - began).toBeLessThan(1_500);
    expect(readdirSync(dir)).toEqual(['cc-4242.json']);
  });

  it('prunes records older than a day, and nothing else', () => {
    const old = new Date(NOW.getTime() - 25 * 3600_000);
    const session = (id: string) => `mesh-bob-agent-s-${id.repeat(12)}.json`;
    const dead = ['cc-1.json', 'cc-2.json.tmp', `sess-${session('a')}`, `sess-${session('b')}.tmp`];
    dead.push('hold-1.json', 'hold-1.json.77.tmp');
    const live = ['cc-3.json', 'hold-3.json', `sess-${session('c')}`];
    const others = [`pull-${session('a')}`, `push-${session('a')}`, 'events-bob-agent-7.jsonl'];
    others.push(`note-${UUID}.json`, 'guard-alive.json', 'sess-A.json');
    for (const name of [...dead, ...live, ...others]) {
      writeFileSync(join(dir, name), '{}');
      utimesSync(join(dir, name), old, old);
    }
    for (const name of live) utimesSync(join(dir, name), NOW, NOW);
    pruneSessionRecords(dir, NOW.getTime());
    expect(readdirSync(dir).sort()).toEqual([...live, ...others].sort());
    pruneSessionRecords(join(dir, 'missing'), NOW.getTime());
  });
});
