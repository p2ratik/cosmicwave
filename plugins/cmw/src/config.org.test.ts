import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveConfig } from './config';

const missingFile = join(tmpdir(), 'cosmicwave-does-not-exist.json');
const enrolled = { COSMICWAVE_AGENT_ID: 'alice-agent', COSMICWAVE_NATS_URL: 'tls://hub:4222' };

describe('COSMICWAVE_ORG', () => {
  it('changes nothing when it is unset or empty', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal placeholder Claude Code may pass through
    for (const COSMICWAVE_ORG of [undefined, '', '  ', '${user_config.org}']) {
      expect(resolveConfig({ ...enrolled, COSMICWAVE_ORG }, missingFile)).toEqual({
        ok: true,
        config: {
          agentId: 'alice-agent',
          servers: ['tls://hub:4222'],
          prefix: 'mesh',
          heartbeatSeconds: 20,
        },
      });
    }
  });

  it('is the organization and the prefix when it is set', () => {
    expect(resolveConfig({ ...enrolled, COSMICWAVE_ORG: ' acme ' }, missingFile)).toEqual({
      ok: true,
      config: {
        agentId: 'alice-agent',
        servers: ['tls://hub:4222'],
        prefix: 'acme',
        org: 'acme',
        heartbeatSeconds: 20,
      },
    });
  });

  it('wins over a prefix set elsewhere, and says so', () => {
    const other = resolveConfig(
      { ...enrolled, COSMICWAVE_PREFIX: 'team', COSMICWAVE_ORG: 'acme' },
      missingFile,
    );
    expect(other).toMatchObject({ ok: true, config: { prefix: 'acme', org: 'acme' } });
    expect(other.ok && other.warnings).toEqual([
      'ignoring the prefix "team": COSMICWAVE_ORG sets "acme"',
    ]);
    const same = resolveConfig(
      { ...enrolled, COSMICWAVE_PREFIX: 'acme', COSMICWAVE_ORG: 'acme' },
      missingFile,
    );
    expect(same.ok && same.warnings).toBeUndefined();
  });

  it("wins over agent.json's prefix too, and names that one", () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cosmicwave-')), 'agent.json');
    writeFileSync(
      file,
      JSON.stringify({ agentId: 'alice-agent', natsUrl: 'tls://hub:4222', prefix: 'mesh' }),
    );
    const result = resolveConfig(
      { ...enrolled, COSMICWAVE_PREFIX: 'team', COSMICWAVE_ORG: 'acme' },
      file,
    );
    expect(result).toMatchObject({ ok: true, config: { prefix: 'acme', org: 'acme' } });
    expect(result.ok && result.warnings).toEqual([
      'ignoring the prefix "mesh": COSMICWAVE_ORG sets "acme"',
    ]);
  });

  it('is a configuration problem when it is not a valid prefix', () => {
    for (const COSMICWAVE_ORG of ['Acme', '9acme', 'ac.me', 'a'.repeat(32)]) {
      expect(resolveConfig({ ...enrolled, COSMICWAVE_ORG }, missingFile)).toEqual({
        ok: false,
        problems: [`COSMICWAVE_ORG "${COSMICWAVE_ORG}" is not valid`],
        unenrolled: false,
      });
    }
  });
});
