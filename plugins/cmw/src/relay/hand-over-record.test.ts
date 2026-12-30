import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEND_DENIED } from '../guard/send';
import { readPin, writePin } from '../work/pin';
import {
  FORWARD_TTL_MS,
  forwardFile,
  forwardState,
  sweepExpired,
  withdrawForwards,
  writeForward,
} from './forward-record';
import {
  FIELDS,
  HEX,
  ID,
  LIFE,
  NAME,
  type Send,
  sendPointer,
  writeHandOver,
} from './hand-over.fixture';

/** Runs just before a file is deleted: it throws for a file in use. */
const disk = vi.hoisted(() => ({ beforeUnlink: null as ((path: string) => void) | null }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const unlinkSync = (path: string) => {
    disk.beforeUnlink?.(path);
    fs.unlinkSync(path);
  };
  return { ...fs, unlinkSync };
});

const OTHER_HEX = 'b'.repeat(32);
const OTHER_ID = 'msg-01JC9Z8Q4W6Y7X5V3T2R1P0N9N';
const PLAIN = forwardFile(HEX, ID) as string;
const PASSED = { kind: 'pass', claimed: { message: ID, thread: 'thr-12' } };
const denied = (code: string) => ({ kind: 'deny', reason: SEND_DENIED, code });

let base: string;
let dir: string;
let home: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'cmw-hand-'));
  dir = join(base, 'data');
  home = join(base, '.cosmicwave');
});
afterEach(() => {
  disk.beforeUnlink = null;
  rmSync(base, { recursive: true, force: true });
});

const handOver = (fields = FIELDS, hex = HEX, now = Date.now()) =>
  writeHandOver(dir, fields, hex, now);
const reply = (fields = FIELDS) => writeForward(dir, HEX, fields, Date.now() + FORWARD_TTL_MS);
const send = (o: Send = {}) => sendPointer(dir, { pin: () => readPin(home), ...o });
const busy = (code: string, path = '') => {
  disk.beforeUnlink = (p) => {
    if (p.endsWith(path)) throw Object.assign(new Error(code), { code });
  };
};

describe("a hand-over's pointer and the pin", () => {
  it('passes once with no pin, or with the pin at answer', () => {
    for (const pin of ['follow', 'answer'] as const) {
      writePin(home, pin);
      handOver();
      expect(send()).toEqual(PASSED);
      expect(send()).toEqual(denied('send.no_record'));
      expect(withdrawForwards(dir, [ID])).toBe(true);
    }
  });

  it('the pin goes to off between the push and the send: refused, and the record is not used up', () => {
    handOver();
    writePin(home, 'off');
    expect(send()).toEqual(denied('send.pinned'));
    expect(readdirSync(dir)).toEqual([NAME]);
    writePin(home, 'answer');
    expect(send()).toEqual(PASSED);
  });

  it("a pin that can't be read, or that the guard was not given, is off", () => {
    handOver();
    mkdirSync(home);
    for (const text of ['', '{', 'null', '{"version":1,"level":"work"}']) {
      writeFileSync(join(home, 'hand-over.json'), text);
      expect(send()).toEqual(denied('send.pinned'));
    }
    rmSync(join(home, 'hand-over.json'));
    mkdirSync(join(home, 'hand-over.json'));
    expect(send()).toEqual(denied('send.pinned'));
    rmSync(home, { recursive: true });
    expect(send({ pin: undefined })).toEqual(denied('send.pinned'));
    expect(send()).toEqual(PASSED);
  });

  it('the pin is read only for a hand-over', () => {
    const pin = vi.fn(() => 'off' as const);
    reply();
    expect(send({ pin })).toEqual(PASSED);
    expect(send({ pin, marked: false })).toEqual({ kind: 'pass' });
    expect(pin).not.toHaveBeenCalled();
  });
});

describe("a hand-over's record", () => {
  it('a record older than its minutes is refused', () => {
    const now = Date.now();
    handOver(FIELDS, HEX, now);
    expect(send({ now: now + LIFE + 1 })).toEqual(denied('send.no_record'));
    expect(send({ now: now + LIFE })).toEqual(PASSED);
  });

  it('an expiry further ahead than its minutes, or than a day, is refused', () => {
    const now = Date.now();
    writeForward(dir, HEX, FIELDS, now + LIFE + 1, { returnMinutes: 30 });
    expect(send({ now })).toEqual(denied('send.no_record'));
    writeForward(dir, HEX, FIELDS, now + FORWARD_TTL_MS + 1, { returnMinutes: 100_000 });
    expect(send({ now })).toEqual(denied('send.no_record'));
  });

  it('is refused without whole minutes above zero, when written and when read', () => {
    for (const returnMinutes of [0, -1, 1.5, Number.NaN]) {
      expect(() => writeForward(dir, HEX, FIELDS, Date.now(), { returnMinutes })).toThrow();
    }
    handOver();
    const record = JSON.parse(readFileSync(join(dir, NAME), 'utf8'));
    for (const returnMinutes of [undefined, null, '30', 0, 1.5]) {
      writeFileSync(join(dir, NAME), JSON.stringify({ ...record, returnMinutes }));
      expect(send()).toEqual(denied('send.no_record'));
    }
  });

  it("has a name that an older plugin and guard don't read, and leaves today's record as it was", () => {
    // 0.9.0 reads, sweeps and prunes only names that start with `fwd-`.
    expect(NAME).toBe(`hand-${HEX}-${ID}.json`);
    expect(PLAIN).toBe(`fwd-${HEX}-${ID}.json`);
    const expiresAt = Date.now() + FORWARD_TTL_MS;
    writeForward(dir, HEX, FIELDS, expiresAt);
    expect(readdirSync(dir)).toEqual([PLAIN]);
    expect(readFileSync(join(dir, PLAIN), 'utf8')).toBe(JSON.stringify({ ...FIELDS, expiresAt }));
  });

  it('an expired one is swept once, and an old claim marker is pruned', () => {
    handOver(FIELDS, HEX, Date.now() - LIFE - 1000);
    handOver({ ...FIELDS, messageId: OTHER_ID });
    expect(sweepExpired(dir, Date.now())).toEqual([FIELDS]);
    expect(sweepExpired(dir, Date.now())).toEqual([]);
    expect(readdirSync(dir)).toEqual([forwardFile(HEX, OTHER_ID, true)]);
    const marker = join(dir, `${NAME}.claimed`);
    writeFileSync(marker, '');
    const old = (Date.now() - FORWARD_TTL_MS - 60_000) / 1000;
    utimesSync(marker, old, old);
    reply();
    expect(existsSync(marker)).toBe(false);
  });

  it('a claim that the disk refuses passes nothing, and the pointer can still go later', () => {
    handOver();
    busy('EBUSY', '.json');
    expect(send()).toEqual(denied('send.claim_failed'));
    disk.beforeUnlink = null;
    expect(readdirSync(dir)).toEqual([NAME]);
    expect(send()).toEqual(PASSED);
  });
});

describe('withdrawForwards', () => {
  it('withdrawn: refused, at every address', () => {
    handOver();
    handOver(FIELDS, OTHER_HEX);
    handOver({ ...FIELDS, messageId: OTHER_ID });
    expect(withdrawForwards(dir, [ID])).toBe(true);
    expect(send()).toEqual(denied('send.no_record'));
    expect(send({ hex: OTHER_HEX })).toEqual(denied('send.no_record'));
    expect(readdirSync(dir)).toEqual([forwardFile(HEX, OTHER_ID, true)]);
    expect(withdrawForwards(dir, [ID, OTHER_ID])).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('withdrawn, then handed over again: passes once', () => {
    for (const sentBefore of [false, true]) {
      handOver();
      if (sentBefore) expect(send()).toEqual(PASSED);
      expect(forwardState(dir, HEX, NAME, Date.now())).toBe(sentBefore ? 'forwarded' : 'waiting');
      expect(withdrawForwards(dir, [ID])).toBe(true);
      expect(forwardState(dir, HEX, NAME, Date.now())).toBeNull();
      handOver();
      expect(send()).toEqual(PASSED);
      expect(send()).toEqual(denied('send.no_record'));
      expect(withdrawForwards(dir, [ID])).toBe(true);
    }
  });

  it('an ordinary reply pointer to the same thread is untouched by all of this', () => {
    const next = { ...FIELDS, messageId: OTHER_ID };
    reply();
    reply(next);
    handOver();
    writePin(home, 'off');
    expect(withdrawForwards(dir, [ID, OTHER_ID])).toBe(true);
    expect(readdirSync(dir).sort()).toEqual([PLAIN, forwardFile(HEX, OTHER_ID)].sort());
    handOver();
    expect(send()).toEqual(PASSED);
    expect(send()).toEqual(denied('send.pinned'));
    expect(send({ fields: next }).kind).toBe('pass');
    // Its claim marker stays too, so it can't go a second time.
    expect(withdrawForwards(dir, [ID])).toBe(true);
    expect(readdirSync(dir)).toContain(`${PLAIN}.claimed`);
    reply();
    expect(send()).toEqual(denied('send.claim_failed'));
    // A reply pointer that is stuck does not hold up a hand-over of the same message.
    writePin(home, 'follow');
    handOver();
    expect(send()).toEqual(PASSED);
  });

  it.each(['EPERM', 'EBUSY', 'EACCES'])(
    'a file in use is reported as not withdrawn: %s',
    (code) => {
      handOver();
      handOver({ ...FIELDS, messageId: OTHER_ID });
      busy(code, NAME);
      expect(withdrawForwards(dir, [ID, OTHER_ID])).toBe(false);
      expect(readdirSync(dir)).toEqual([NAME]);
      disk.beforeUnlink = null;
      expect(withdrawForwards(dir, [ID, OTHER_ID])).toBe(true);
      // The marker of a pointer that went: left behind, it would stop the next hand-over.
      handOver();
      expect(send()).toEqual(PASSED);
      busy(code, '.claimed');
      expect(withdrawForwards(dir, [ID])).toBe(false);
    },
  );

  it('an expired record counts as gone, even in use', () => {
    handOver(FIELDS, HEX, Date.now() - LIFE - 1);
    busy('EBUSY');
    expect(withdrawForwards(dir, [ID])).toBe(true);
    // One that can't be read may still be good.
    writeFileSync(join(dir, NAME), '{');
    expect(withdrawForwards(dir, [ID])).toBe(false);
  });

  it('an id outside its pattern names nothing, and a missing folder holds nothing', () => {
    expect(withdrawForwards(join(dir, 'missing'), [ID])).toBe(true);
    handOver();
    writeFileSync(join(base, 'keep.json'), '');
    expect(withdrawForwards(dir, ['', '*', '../keep', `${ID}/../../keep`, `${ID}.json`])).toBe(
      true,
    );
    expect(withdrawForwards(dir, [])).toBe(true);
    expect(readdirSync(dir)).toEqual([NAME]);
    expect(existsSync(join(base, 'keep.json'))).toBe(true);
    expect(withdrawForwards(join(base, 'keep.json'), [ID])).toBe(false);
  });

  it('a folder or a huge file with the name of a record changes nothing', () => {
    mkdirSync(join(dir, NAME), { recursive: true });
    expect(send()).toEqual(denied('send.no_record'));
    expect(withdrawForwards(dir, [ID])).toBe(true);
    expect(sweepExpired(dir, Date.now())).toEqual([]);
    rmSync(join(dir, NAME), { recursive: true });
    handOver();
    const text = readFileSync(join(dir, NAME), 'utf8');
    writeFileSync(join(dir, NAME), text + ' '.repeat(5000));
    expect(send()).toEqual(denied('send.no_record'));
    expect(withdrawForwards(dir, [ID])).toBe(true);
  });

  it('a link with the name of a record is never followed', (t) => {
    handOver();
    const target = join(base, 'elsewhere.json');
    writeFileSync(target, readFileSync(join(dir, NAME)));
    rmSync(join(dir, NAME));
    try {
      symlinkSync(target, join(dir, NAME));
    } catch {
      return t.skip('this machine cannot make a symbolic link');
    }
    expect(send()).toEqual(denied('send.no_record'));
    expect(withdrawForwards(dir, [ID])).toBe(true);
    expect(existsSync(target)).toBe(true);
  });
});
