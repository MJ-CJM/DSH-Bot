import assert from 'node:assert/strict';

// Both paths call the fixture twice. Only the desktop adapter bills an
// additional truncated draft before it forwards the two plans to the endpoint.
export function checkCorrection(job, calls, task, relay) {
  assert.equal(job.source, 'channel');
  assert.equal(job.state, 'completed');
  assert.deepEqual(
    calls.map((call) => [call.task, call.feedback]),
    [[task, undefined], [task, 1]]
  );
  assert.equal(job.calls, relay ? 3 : 2);
  assert.deepEqual(
    job.attempts.map((a) => [a.code, a.passed, a.stdout.trim()]),
    [[1, false, '3'], [0, true, '2']]
  );
  assert.equal(job.result.trim(), '2');
}

// The channel adds exactly one classification per assignment. Check persisted
// totals after shutdown, including cancellation and final delivery.
export function checkChannelTotals(messages, relay) {
  const jobs = Object.values(messages)
    .filter((row) => row.action === 'computer')
    .map((row) => [row.ticket, row.state, row.calls, row.delivery])
    .sort(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(jobs, [
    ['T3', 'done', relay ? 4 : 3, 'sent'],
    ['T4', 'stopped', 2, 'sent'],
  ]);
  return jobs;
}
