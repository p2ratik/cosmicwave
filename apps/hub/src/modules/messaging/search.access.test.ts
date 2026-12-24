import { describe, expect, it } from 'vitest';
import { type Params, startSearch } from './search.fixture';

describe('thread.search: who may call it, and what it leaves behind', () => {
  it('refuses humans and services, and an agent without its own session', async () => {
    const { open, searchAs } = await startSearch();
    const query = { query: 'ledger' };
    await expect(searchAs('discord-bridge', null, query, { actAs: 'alice' })).rejects.toMatchObject(
      {
        code: 'forbidden',
      },
    );
    await expect(searchAs('discord-bridge', null, query)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(searchAs('bob-agent', null, query)).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(searchAs('bob-agent', open('alice-agent'), query)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('refuses a query with no word, or one that is too long', async () => {
    const { search } = await startSearch();
    await expect(search({ query: '🎉 -- "' })).rejects.toMatchObject({
      code: 'invalid_request',
      message: 'Search needs at least one word or number',
    });
    await expect(search({ query: 'x'.repeat(201) })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('costs a token like any other call', async () => {
    const { search } = await startSearch({ rpcBurst: 2 });
    await search({ query: 'ledger' });
    await search({ query: 'ledger' });
    await expect(search({ query: 'ledger' })).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('stores no result when the call carries an idempotency key', async () => {
    const { h, thread, bob, searchAs } = await startSearch();
    thread('x', 'the zanzibar ledger');
    const { threads } = await searchAs(
      'bob-agent',
      bob,
      { query: 'zanzibar' },
      { idempotencyKey: 'k1' },
    );
    expect(threads).toHaveLength(1);
    const kept = h.context.db.all('SELECT * FROM rpc_idempotency');
    expect(kept).toHaveLength(1);
    expect(JSON.stringify(kept)).not.toContain('zanzibar');
  });

  it('never logs or records the words, whether it works or fails', async () => {
    const { h, logged, search } = await startSearch();
    const word = 'zanzibar';
    const refusals: unknown[] = [];
    const attempt = (params: Params) => search(params).catch((e) => refusals.push(e));
    await attempt({ query: word });
    await attempt({ query: word.repeat(30) });
    h.context.db.exec('DROP TABLE message_search');
    await attempt({ query: word });
    expect(refusals).toHaveLength(2);
    h.context.events.flush();
    const events = h.context.db.all<{ body: string }>('SELECT body FROM events');
    // The failures were recorded, by code: the check below is not looking at nothing.
    expect(JSON.stringify(events)).toContain('thread.search');
    const said = refusals.map((e) => `${e} ${JSON.stringify(e)}`);
    expect(JSON.stringify([logged, events, said])).not.toContain(word);
  });
});
