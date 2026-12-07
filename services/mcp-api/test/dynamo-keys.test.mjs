import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DynamoKeyStore } from '../src/mcp/dynamo-keys.mjs';
import { KeyLimitError, MAX_LIVE_KEYS_PER_OPERATOR, listKeys, mintKey, revokeKey, verifyKey } from '../src/mcp/keys.mjs';
import { StaticOperatorDirectory } from '../src/mcp/operator.mjs';
import { keysApi } from '../src/keys/api.mjs';

const NOW = new Date('2026-12-07T12:00:00Z');
const SUB = '11111111-2222-4333-8444-555555555555';
const OPERATOR = { sub: SUB, username: 'op-user', email: 'op@example.org' };

/**
 * A DynamoDB document client double for the expressions DynamoKeyStore uses.
 * Every request yields to the event loop first, so concurrent callers really
 * interleave; then it checks conditions and applies writes in one synchronous
 * step, as DynamoDB serializes each request (and each transaction) atomically.
 */
class FakeDoc {
  constructor() {
    this.items = new Map();
  }

  check(expression, item, values = {}) {
    if (!expression) return true;
    return expression.split(' OR ').some((part) => {
      const clause = part.trim();
      if (clause === 'attribute_not_exists(PK)') return !item;
      if (clause === 'attribute_exists(PK)') return Boolean(item);
      const cmp = /^(\w+) (=|<=) (:\w+)$/.exec(clause);
      if (!cmp) throw new Error(`FakeDoc cannot evaluate ${clause}`);
      if (!item) return false;
      const [, attr, op, ref] = cmp;
      return op === '=' ? item[attr] === values[ref] : item[attr] <= values[ref];
    });
  }

  async send(command) {
    await new Promise((resolve) => setImmediate(resolve));
    const name = command.constructor.name;
    const input = structuredClone(command.input);
    if (name === 'GetCommand') {
      const item = this.items.get(input.Key.PK);
      return { Item: item ? structuredClone(item) : undefined };
    }
    if (name === 'ScanCommand') {
      const prefix = input.ExpressionAttributeValues?.[':key'] ?? '';
      return { Items: [...this.items.values()].filter((i) => i.PK.startsWith(prefix)).map((i) => structuredClone(i)) };
    }
    if (name === 'PutCommand' || name === 'DeleteCommand' || name === 'UpdateCommand') {
      const key = input.Item?.PK ?? input.Key.PK;
      if (!this.check(input.ConditionExpression, this.items.get(key), input.ExpressionAttributeValues)) {
        throw Object.assign(new Error('condition'), { name: 'ConditionalCheckFailedException' });
      }
      if (name === 'PutCommand') this.items.set(key, input.Item);
      else if (name === 'DeleteCommand') this.items.delete(key);
      else this.items.get(key).lastUsedAt = input.ExpressionAttributeValues[':at'];
      return {};
    }
    if (name === 'TransactWriteCommand') {
      const ops = input.TransactItems.map((t) => (t.Put ? { put: t.Put } : { del: t.Delete }));
      const reasons = ops.map((op) => {
        const spec = op.put ?? op.del;
        const key = op.put ? spec.Item.PK : spec.Key.PK;
        return this.check(spec.ConditionExpression, this.items.get(key), spec.ExpressionAttributeValues)
          ? { Code: 'None' }
          : { Code: 'ConditionalCheckFailed' };
      });
      if (reasons.some((r) => r.Code !== 'None')) {
        throw Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: reasons });
      }
      for (const op of ops) {
        if (op.put) this.items.set(op.put.Item.PK, op.put.Item);
        else this.items.delete(op.del.Key.PK);
      }
      return {};
    }
    throw new Error(`FakeDoc does not handle ${name}`);
  }
}

const mint = (store, label, now = NOW, days) =>
  mintKey(store, { label, scopes: ['store:read'], operator: OPERATOR, now, days });

describe('DynamoKeyStore per-operator key limit', () => {
  it('lets exactly the limit through when many mints race', async () => {
    const store = new DynamoKeyStore('keys', new FakeDoc());
    const results = await Promise.allSettled(
      Array.from({ length: MAX_LIVE_KEYS_PER_OPERATOR + 4 }, (_, i) => mint(store, `k${i}`))
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected');
    assert.equal(ok.length, MAX_LIVE_KEYS_PER_OPERATOR);
    assert.ok(refused.every((r) => r.reason instanceof KeyLimitError));
    assert.equal((await listKeys(store)).length, MAX_LIVE_KEYS_PER_OPERATOR);
  });

  it('races through the admin app API the same way: 201s up to the limit, then 409', async () => {
    const store = new DynamoKeyStore('keys', new FakeDoc());
    const api = keysApi({
      keys: store,
      operators: new StaticOperatorDirectory(['op-user'], { 'op-user': 'op@example.org' }),
      verifyAccessToken: async () => ({ sub: SUB, username: 'op-user', 'cognito:groups': ['admin'], auth_time: NOW.getTime() / 1000 - 60 }),
      now: () => NOW,
      logger: { info() {}, warn() {}, error() {} }
    });
    const statuses = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        api({ method: 'POST', path: '/keys', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ label: `k${i}`, scopes: ['all:read'] }) })
          .then((r) => r.status)
      )
    );
    assert.equal(statuses.filter((s) => s === 201).length, MAX_LIVE_KEYS_PER_OPERATOR);
    assert.equal(statuses.filter((s) => s === 409).length, 8 - MAX_LIVE_KEYS_PER_OPERATOR);
  });

  it('frees a slot on revoke, and reuses a slot whose key expired', async () => {
    const doc = new FakeDoc();
    const store = new DynamoKeyStore('keys', doc);
    const first = await mint(store, 'short', new Date('2026-01-01T00:00:00Z'), 1);
    const keys = [];
    for (let i = 0; i < MAX_LIVE_KEYS_PER_OPERATOR - 1; i += 1) keys.push(await mint(store, `k${i}`));
    // The expired key's slot is taken over, so the limit counts only live keys.
    keys.push(await mint(store, 'reuses expired slot'));
    await assert.rejects(() => mint(store, 'over'), KeyLimitError);

    // Revoking the expired key leaves the slot its successor now holds alone.
    await revokeKey(store, first.info.id);
    await assert.rejects(() => mint(store, 'still over'), KeyLimitError);

    await revokeKey(store, keys[0].info.id);
    assert.equal(await verifyKey(store, keys[0].key, NOW), null);
    const again = await mint(store, 'after revoke');
    assert.notEqual(await verifyKey(store, again.key, NOW), null);
    assert.equal([...doc.items.keys()].filter((k) => k.startsWith('SLOT#')).length, MAX_LIVE_KEYS_PER_OPERATOR);
  });

  it('lists only keys, never slot rows, and keeps the slot out of what it shows', async () => {
    const store = new DynamoKeyStore('keys', new FakeDoc());
    await mint(store, 'a');
    const rows = await listKeys(store);
    assert.equal(rows.length, 1);
    assert.equal('slot' in rows[0], false);
    assert.equal('secretHash' in rows[0], false);
  });
});
