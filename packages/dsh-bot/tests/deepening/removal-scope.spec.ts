import { expect, it } from 'vitest';
import { command, v2Fixture } from './v2-fixtures.js';

it('reviews pending private versions too and prevents same-count replacements during approval', async () => {
  const f = await v2Fixture();
  try {
    const memory = await f.alpha.save({ content: 'Synthetic private note' });
    const proposal = command(f);
    for (const v of proposal.versions) v.status = 'proposed';
    await f.kernel.commit(proposal);
    const scope = await f.alpha.removalScope();
    expect(await f.alpha.count()).toBe(1);
    expect(scope).toEqual({ count: 2, token: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await f.beta.save({ content: 'Another identity' });
    expect(await f.alpha.removalScope()).toEqual(scope);
    await f.store.update('alpha', memory.id, { content: 'Replaced while dialog open' });
    await expect(f.store.removeByBot('alpha', scope.token)).rejects.toMatchObject({ code: 'bot/conflict' });
    const latest = await f.alpha.removalScope();
    expect(latest.count).toBe(scope.count);
    expect(latest.token).not.toBe(scope.token);
    expect(await f.store.removeByBot('alpha', latest.token)).toBe(2);
    expect(await f.beta.count()).toBe(1);
  } finally { await f.close(); }
});
