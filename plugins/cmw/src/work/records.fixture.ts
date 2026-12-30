// One conversation's facts and note, for the tests of the files that keep them.
import type { Facts, Note } from './records';

export const AGENT = 'bob-agent';
export const PROJECT = '0123456789abcdef';
export const CONVERSATION = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
export const NOW = Date.parse('2026-11-05T10:00:00.000Z');
export const DAY = 24 * 3600_000;
export const ago = (ms: number) => new Date(NOW - ms).toISOString();

/** A made-up token, assembled here so that secret scanners don't take this file for a leak. */
export const TOKEN = ['ghp', '_', '0123456789abcdefghijklmnopqrstuvwxyzAB'].join('');

const names = { version: 1, agent: AGENT, project: PROJECT, conversation: CONVERSATION } as const;

export const facts = (change: Partial<Facts> = {}): Facts => ({
  ...names,
  folder: '/work/app',
  branch: 'feature/login',
  startedAt: ago(3 * 3600_000),
  lastPromptAt: ago(60_000),
  prompts: 4,
  claudePid: 4242,
  mode: 'acceptEdits',
  modePid: 4242,
  endedAt: null,
  wentOn: false,
  askedAt: null,
  ...change,
});

export const note = (change: Partial<Note> = {}): Note => ({
  ...names,
  now: 'Moving the login form to the new client.',
  canAnswer: 'How the old client kept its session, and why that changed.',
  branch: 'feature/login',
  prompts: 3,
  at: ago(120_000),
  ...change,
});
