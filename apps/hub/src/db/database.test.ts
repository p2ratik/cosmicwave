import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Db } from './database';

let db: Db;
beforeEach(() => {
  db = new Db(':memory:');
});
afterEach(() => db.close());

describe('afterCommit()', () => {
  const ran: string[] = [];
  const note = (name: string) => db.afterCommit(() => ran.push(name));
  beforeEach(() => {
    ran.length = 0;
  });

  it('runs at once outside a transaction, and after the outermost one commits', () => {
    note('outside');
    expect(ran).toEqual(['outside']);
    db.transaction(() => {
      note('a');
      db.transaction(() => note('b'));
      expect(ran).toEqual(['outside']);
    });
    expect(ran).toEqual(['outside', 'a', 'b']);
    db.transaction(() => {});
    expect(ran).toHaveLength(3);
  });

  it('never runs what was noted in a part that was rolled back', () => {
    const fails = (name: string) => () => {
      note(name);
      throw new Error('no');
    };
    db.transaction(() => {
      note('kept');
      expect(() => db.transaction(fails('inner'))).toThrow('no');
    });
    expect(() => db.transaction(fails('outer'))).toThrow('no');
    db.transaction(() => {});
    expect(ran).toEqual(['kept']);
  });

  it('a callback that throws does not undo what was committed', () => {
    db.exec('CREATE TABLE t (n INTEGER)');
    const write = () => {
      db.run('INSERT INTO t VALUES (1)');
      db.afterCommit(() => {
        throw new Error('late');
      });
    };
    expect(() => db.transaction(write)).toThrow('late');
    expect(db.all('SELECT n FROM t')).toHaveLength(1);
    expect(db.transaction(() => 'next')).toBe('next');
  });
});
