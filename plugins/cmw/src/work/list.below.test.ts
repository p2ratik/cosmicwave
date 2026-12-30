// The list of a window whose folder holds several repositories.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Laptop, laptop } from '../relay/hand-over-relay.fixture';
import { listSessions } from './list';
import { checkout, worktree } from './project.fixture';
import type { Facts } from './records';
import { CONVERSATION } from './records.fixture';

// Many sessions at once: the process ids below 90000 run.
vi.mock('./alive', () => ({ isAlive: (pid: number) => pid < 90_000 }));

let l: Laptop;
let work: string;
let web: string;
let api: string;
beforeEach(() => {
  l = laptop();
  work = join(l.base, 'work');
  web = checkout(work, 'web');
  api = checkout(work, 'api');
});
afterEach(() => l.remove());

const conversation = (n: number) => CONVERSATION.replace(/^.{8}/, String(n).padStart(8, '0'));
const session = (n: number) => `s-${String(n).padStart(12, '0')}`;
const ENDED = { endedAt: new Date(0).toISOString() };

/** Session `n` with its facts and its record, both naming `folder`. */
function add(n: number, folder: string, change: Partial<Facts> = {}) {
  const pid = 1000 + n;
  const lastPromptAt = new Date(Date.now() - n * 60_000).toISOString();
  const own = { conversation: conversation(n), claudePid: pid, modePid: pid, lastPromptAt };
  l.writeFacts({ folder, ...own, ...change });
  const ids = { hubSessionId: session(n), claudeSessionId: conversation(n), claudePid: pid };
  l.writeRecord({ ...ids, projectDir: folder });
}

const list = (project = work) =>
  listSessions(l.place, l.dataDir, {
    ...{ project, prefix: 'mesh', platform: 'win32', accepts: false, pin: null },
    paths: { platform: l.platform, home: l.home },
    own: { session: 's-wwwwwwwwwwww', uds: null, conversation: null },
    nowMs: Date.now() + 1000,
  });
const ids = (project?: string) => list(project).map((s) => s.session);

it('has the sessions of every repository below it, and those in the folder itself', () => {
  const notes = join(work, 'notes');
  mkdirSync(notes);
  add(1, web);
  add(2, api);
  add(3, work);
  add(4, notes);
  add(5, worktree(web, 'x', join(work, 'web-x')));
  add(6, checkout(l.base, 'work2'));
  add(7, worktree(web, 'y', join(l.base, 'web-y')));
  expect(ids()).toEqual([1, 2, 3, 4, 5].map(session));
  expect(ids(web)).toEqual([session(1)]);
});

it("has the sessions of a repository inside the window's checkout", () => {
  add(1, web);
  add(2, checkout(web, 'vendor', 'lib'));
  expect(ids(web)).toEqual([session(1), session(2)]);
});

it('a closed session whose folder is gone stays only when it was filed under this very window', () => {
  const [inWork, inWeb] = [join(work, 'gone'), join(web, 'gone')];
  for (const at of [inWork, inWeb]) mkdirSync(at);
  add(1, inWork, ENDED);
  add(2, inWeb, ENDED);
  add(3, web, ENDED);
  for (const at of [inWork, inWeb]) rmSync(at, { recursive: true });
  // The first was a project of its own. Whose folder it was is not known any more.
  expect(list().map((s) => s.facts.conversation)).toEqual([conversation(3)]);
  expect(list(web).map((s) => s.facts.conversation)).toEqual([2, 3].map(conversation));
});

it('one whose folder is gone and that is not closed is dropped', () => {
  const gone = join(work, 'gone');
  mkdirSync(gone);
  add(1, gone);
  rmSync(gone, { recursive: true });
  expect(list()).toEqual([]);
});

it('facts left under the project a folder was in before are not a second session', () => {
  const notes = join(work, 'notes');
  mkdirSync(notes);
  add(1, notes);
  // The folder around it became a repository, and the next prompt filed the same conversation under that.
  checkout(work);
  add(1, notes);
  expect(ids()).toEqual([session(1)]);
});

it('a conversation that went on in another repository can be asked only as the one it is now', () => {
  add(1, web);
  add(1, api);
  expect(list().map((s) => [s.facts.folder, s.session])).toEqual(
    expect.arrayContaining([
      [web, null],
      [api, session(1)],
    ]),
  );
  expect(list().find((s) => s.facts.folder === web)?.why).toBe('it runs in another folder');
});
