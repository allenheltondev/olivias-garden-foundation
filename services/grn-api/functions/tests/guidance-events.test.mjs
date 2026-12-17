import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliver, entriesFor } from '../guidance-events.mjs';

const facts = {
  userId: 'u1', planId: 'first-garden', revision: 12, correlationId: 'trace',
  events: [{ type: 'guidance.objective.completed', objectiveId: 'check-moisture' },
    { type: 'guidance.milestone.reached', milestoneId: 'plants-in' }, { type: 'guidance.plan.completed' }]
};
const record = { eventName: 'INSERT', dynamodb: { NewImage: {
  facts: { S: JSON.stringify(facts) }, progress: { S: 'private' }
} } };

test('only receipt inserts emit stable, correlated facts without the progress snapshot', () => {
  assert.deepEqual(entriesFor({ ...record, eventName: 'MODIFY' }, 'bus'), []);
  assert.deepEqual(entriesFor({ eventName: 'INSERT' }, 'bus'), []);
  const entries = entriesFor(record, 'bus');
  assert.deepEqual(entries, entriesFor(record, 'bus'));
  assert.deepEqual(entries.map(e => e.DetailType), facts.events.map(e => e.type));
  assert.equal(new Set(entries.map(e => JSON.parse(e.Detail).eventId)).size, 3);
  for (const entry of entries) {
    assert.equal(entry.Source, 'grn.api');
    assert.equal(entry.EventBusName, 'bus');
    assert.equal(JSON.parse(entry.Detail).correlationId, 'trace');
    assert.doesNotMatch(entry.Detail, /private/);
  }
});

test('partial EventBridge failures fail the stream invocation for retry', async () => {
  await assert.rejects(deliver([record], 'bus', async () => ({ FailedEntryCount: 1 })), /rejected/);
});
