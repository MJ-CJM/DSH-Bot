import assert from 'node:assert/strict';

// Verify the Host record independently of the plugin's accounting code.
export async function receipt(ctx, id) {
  if (typeof ctx.sessionController.inspect === 'function') return ctx.sessionController.inspect(id);
  const live = ctx.sessions.get(id);
  if (live) {
    assert.equal(live.header.id, id);
    return { meta: live.header, events: live.snapshotEvents() };
  }
  const reader = await ctx.sessionPersistence.open(id, 'read');
  try {
    assert.equal(reader.header.id, id);
    return { meta: reader.header, events: (await reader.read()).events };
  } finally {
    await reader.close();
  }
}
