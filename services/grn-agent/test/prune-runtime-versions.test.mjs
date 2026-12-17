import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prune, versionsToDelete } from '../scripts/prune-runtime-versions.mjs';

const v = n => ({ agentRuntimeVersion: String(n) });

test('keeps the newest versions and deletes the rest oldest first', () => {
  const versions = [5, 1, 3, 2, 4, 6].map(v);
  assert.deepEqual(versionsToDelete(versions, [], 3), ['1', '2', '3']);
});

test('never deletes a version an endpoint serves or is moving to', () => {
  const versions = [1, 2, 3, 4, 5, 6].map(v);
  const endpoints = [{ liveVersion: '2', targetVersion: '3' }, { liveVersion: '6' }];
  assert.deepEqual(versionsToDelete(versions, endpoints, 2), ['1', '4']);
});

test('deletes nothing when there are no more versions than it keeps', () => {
  assert.deepEqual(versionsToDelete([1, 2].map(v), [], 3), []);
});

class Command { constructor(input) { this.input = input; } }
const commands = {
  ListAgentRuntimeVersionsCommand: class extends Command { kind = 'versions'; },
  ListAgentRuntimeEndpointsCommand: class extends Command { kind = 'endpoints'; },
  DeleteAgentRuntimeCommand: class extends Command { kind = 'delete'; }
};

function fakeClient({ versions, endpoints, failOn = {} }) {
  const deleted = [];
  return {
    deleted,
    async send(command) {
      if (command.kind === 'versions') {
        // Two pages, to cover pagination.
        const half = Math.ceil(versions.length / 2);
        return command.input.nextToken
          ? { agentRuntimes: versions.slice(half).map(v) }
          : { agentRuntimes: versions.slice(0, half).map(v), nextToken: 'p2' };
      }
      if (command.kind === 'endpoints') return { runtimeEndpoints: endpoints };
      const version = command.input.agentRuntimeVersion;
      if (failOn[version]) {
        const error = new Error('nope');
        error.name = failOn[version];
        throw error;
      }
      deleted.push([command.input.agentRuntimeId, version]);
      return {};
    }
  };
}

test('prune pages through versions and deletes each old version by id', async () => {
  const client = fakeClient({ versions: [1, 2, 3, 4, 5], endpoints: [{ liveVersion: '5' }] });
  const result = await prune({ client, commands, agentRuntimeId: 'rt-1', keep: 2, log: () => {} });
  assert.deepEqual(client.deleted, [['rt-1', '1'], ['rt-1', '2'], ['rt-1', '3']]);
  assert.deepEqual(result, { total: 5, deleted: 3, failed: [] });
});

test('prune skips versions already gone and stops when access is denied', async () => {
  const client = fakeClient({
    versions: [1, 2, 3, 4, 5, 6],
    endpoints: [],
    failOn: { 1: 'ResourceNotFoundException', 2: 'AccessDeniedException' }
  });
  const result = await prune({ client, commands, agentRuntimeId: 'rt-1', keep: 2, log: () => {} });
  assert.deepEqual(client.deleted, []);
  assert.deepEqual(result.failed, ['2 (AccessDeniedException)']);
  assert.equal(result.deleted, 0);
});
