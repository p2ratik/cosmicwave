import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from './tools/registry';

/** The mesh-collaboration skill, unwrapped (quote marks of its lines dropped). */
const skill = readFileSync(
  join(import.meta.dirname, '../skills/mesh-collaboration/SKILL.md'),
  'utf8',
).replace(/\s*\n\s*/g, ' ');
const section = (from: string, to: string) =>
  skill.slice(skill.indexOf(from), skill.indexOf(to, skill.indexOf(from) + 1));

describe('the skill: asking in the right thread', () => {
  it('has the asker search first, and use only a clear match that is not external', () => {
    const asker = section('### What earns a message', '### Tasks');
    expect(asker).toContain('**Before you ask something new, search.**');
    expect(asker).toContain('`ask` the people in it with `parent_thread_id` set to it');
    expect(asker).toContain('Never use a thread whose subject is marked external.');
    expect(asker).toContain('When unsure, ask without a parent');
    expect(asker).toContain('`loop_detected`');
    // Without it the window sends the asker back to the session that just declined.
    expect(asker).toContain('ask again without a parent and say so');
  });

  it('has the window point a new question to the live private session that holds the topic', () => {
    const window = section('## The mesh window', '## A private session');
    expect(window).toContain('**Before you answer a new question from an agent**');
    expect(window).toContain('the asker says it already tried that thread');
    expect(window).toContain("A human's question you always answer yourself");
    expect(window).toContain('`thread_search` with `participant: "me"`');
    expect(window).toContain(
      'Ask again with parent_thread_id: <thr-N> and it reaches that session.',
    );
  });

  it('says nothing that a private session holds only what it started', () => {
    const reference = readFileSync(
      join(import.meta.dirname, '../skills/mesh-collaboration/reference.md'),
      'utf8',
    ).replace(/\s*\n\s*/g, ' ');
    expect(reference).not.toContain('owns only the conversations it starts');
    expect(reference).toContain(
      "a teammate's question under a thread a live private session holds",
    );
  });

  // The hub holds such a question for the session (ADR 0018): nobody else will answer it.
  it('tells a private session that a question under a thread it holds is its to answer, and how', () => {
    const own = section('## A private session', '## An activated session');
    expect(own).toContain(
      "**A teammate's question under a thread you hold.** It is yours to answer",
    );
    expect(own).toContain('it stays unread until you `reply` in that thread');
    expect(own).toContain("say in one reply that it isn't this work and who to ask");
    expect(own).toContain('Post only in threads this session holds');
    expect(skill).toContain(
      "| Never. Only answers to its own questions, and teammates' questions under threads it holds |",
    );
  });
});

describe('the skill: tools', () => {
  it('the reference lists 29 tools, and every tool in the registry', () => {
    const reference = readFileSync(
      join(import.meta.dirname, '../skills/mesh-collaboration/reference.md'),
      'utf8',
    );
    const table = /^## The 29 tools$(.*?)^## /ms.exec(reference)?.[1] ?? '';
    const listed = [...table.matchAll(/^\| `(\w+)` \|/gm)].map((row) => row[1]);
    expect(listed).toHaveLength(29);
    expect(listed.sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort());
  });

  it('has a private session keep a note of its work, which is not what teammates see', () => {
    const own = section('## A private session', '## An activated session');
    expect(own).toContain('`work_note`');
    expect(own).toContain('when the work has a shape, and again when it changes');
    expect(own).toContain('only what a teammate could be told');
    expect(own).toContain('It is not `describe_session`');
  });
});
