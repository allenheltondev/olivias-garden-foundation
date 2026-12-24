import { describe, it } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { handler } from "../trial-expiry-worker.mjs";

// -- pg stub -----------------------------------------------------------------
// node:test's module mocks require a flag this repo's test script does not
// pass, so the worker's `new pg.Client(...)` is stubbed by swapping the Client
// property on the shared pg module object. The original is restored after
// each test.

const EXPIRED = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-03-01T00:00:00Z";
const NOW_ISO = "2026-03-01T00:00:00.000Z";

function stubPgClient(t, script) {
  const instances = [];
  const original = pg.Client;

  class FakeClient {
    constructor(config) {
      this.config = config;
      this.queries = [];
      this.connected = false;
      this.ended = false;
      instances.push(this);
    }

    async connect() {
      this.connected = true;
    }

    async end() {
      this.ended = true;
    }

    async query(sql, params = []) {
      this.queries.push({ sql, params });
      const text = sql.replace(/\s+/g, " ").trim().toLowerCase();
      const respond = (key) => {
        const value = script[key] ?? { rows: [], rowCount: 0 };
        if (value instanceof Error) throw value;
        return value;
      };
      if (text.startsWith("select")) return respond("select");
      if (text.startsWith("update")) return respond("update");
      if (text.startsWith("insert")) return respond("insert");
      throw new Error(`Unexpected query: ${sql}`);
    }
  }

  pg.Client = FakeClient;
  t.after(() => {
    pg.Client = original;
  });
  return instances;
}

// -- Tests -------------------------------------------------------------------

describe("trial-expiry-worker handler", () => {
  it("passes event.time through as now and returns the expiry result", async (t) => {
    const instances = stubPgClient(t, {
      select: { rows: [{ id: EXPIRED }], rowCount: 1 },
      update: { rows: [{ id: EXPIRED }], rowCount: 1 },
      insert: { rows: [], rowCount: 1 },
    });

    const result = await handler({ time: NOW, id: "evt-1" });

    assert.deepEqual(result, {
      downgradedCount: 1,
      downgradedUserIds: [EXPIRED],
      asOf: NOW_ISO,
    });

    assert.equal(instances.length, 1);
    const [client] = instances;
    assert.equal(client.connected, true);
    assert.equal(client.ended, true);
    assert.equal(client.queries.length, 3);
    // now flows into the statements as the as-of parameter.
    assert.deepEqual(client.queries[0].params, [new Date(NOW_ISO)]);
    // The event id is propagated as the correlation id into the event metadata.
    assert.deepEqual(client.queries[2].params[2], [EXPIRED]);
    assert.equal(client.queries[2].params[1], JSON.stringify({ correlationId: "evt-1" }));
  });

  it("defaults now to the current time when the event carries no time", async (t) => {
    stubPgClient(t, {});

    const before = Date.now();
    const result = await handler();
    const after = Date.now();

    const asOfMs = new Date(result.asOf).getTime();
    assert.ok(asOfMs >= before && asOfMs <= after, `asOf ${result.asOf} outside run window`);
    assert.equal(result.downgradedCount, 0);
    assert.deepEqual(result.downgradedUserIds, []);
  });

  it("rejects and still closes the client when a query fails", async (t) => {
    const instances = stubPgClient(t, {
      select: { rows: [{ id: EXPIRED }], rowCount: 1 },
      update: new Error("deadlock detected"),
    });

    await assert.rejects(handler({ time: NOW }), /deadlock detected/);

    assert.equal(instances.length, 1);
    assert.equal(instances[0].connected, true);
    assert.equal(instances[0].ended, true);
  });
});
