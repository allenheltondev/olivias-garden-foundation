import assert from "node:assert/strict";
import test from "node:test";

import { expireExpiredTrials } from "../trial-expiry.mjs";

const NOW = "2025-06-15T12:00:00.000Z";
const EXPIRED_AT = "2025-06-01T00:00:00.000Z";
const UNEXPIRED_AT = "2025-07-01T00:00:00.000Z";

// ── in-memory Postgres emulation ─────────────────────────────────────────────
//
// The fake evaluates the WHERE clause of each statement against the current
// row state at statement time, mirroring how Postgres rechecks a conditional
// UPDATE's predicates after waiting on a row lock. That is what makes the
// converted-mid-run and concurrent-run scenarios below meaningful: the tests
// exercise the SQL text itself, not a JavaScript mirror of it.

function createFakeDb(seedUsers) {
  const users = new Map(seedUsers.map((u) => [u.id, { ...u }]));
  const events = [];
  return { users, events };
}

function extractWhere(sql) {
  const m = sql.match(/where([\s\S]*?)(?:\breturning\b|;|$)/i);
  if (!m) throw new Error(`fake client found no WHERE clause in: ${sql}`);
  return m[1].trim();
}

function splitConditions(whereSql) {
  return whereSql
    .split(/\s+and\s+/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

function matchCondition(user, condition, params) {
  let m;
  if ((m = condition.match(/^id\s*=\s*\$(\d+)$/i))) {
    return user.id === params[Number(m[1]) - 1];
  }
  if ((m = condition.match(/^tier\s*=\s*'([^']+)'$/i))) {
    return user.tier === m[1];
  }
  if ((m = condition.match(/^subscription_status\s*=\s*'([^']+)'$/i))) {
    return user.subscription_status === m[1];
  }
  if (/^pro_expires_at\s+is\s+not\s+null$/i.test(condition)) {
    return user.pro_expires_at != null;
  }
  if ((m = condition.match(/^pro_expires_at\s*<=\s*\$(\d+)(?:::[\w]+)?$/i))) {
    if (user.pro_expires_at == null) return false;
    return Date.parse(user.pro_expires_at) <= Date.parse(params[Number(m[1]) - 1]);
  }
  if (/^deleted_at\s+is\s+null$/i.test(condition)) {
    return user.deleted_at == null;
  }
  throw new Error(`fake client cannot evaluate condition: ${condition}`);
}

function matchesWhere(user, whereSql, params) {
  return splitConditions(whereSql).every((condition) =>
    matchCondition(user, condition, params)
  );
}

function applySet(user, setSql, params) {
  const assignments = setSql
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  for (const assignment of assignments) {
    const m = assignment.match(/^(\w+)\s*=\s*([\s\S]+)$/);
    if (!m) throw new Error(`fake client cannot parse assignment: ${assignment}`);
    const [, column, rawValue] = m;
    const value = rawValue.trim();
    const param = value.match(/^\$(\d+)$/);
    let parsed;
    if (/^'([^']*)'$/.test(value)) {
      parsed = value.slice(1, -1);
    } else if (/^null$/i.test(value)) {
      parsed = null;
    } else if (/^now\(\)$/i.test(value)) {
      parsed = new Date().toISOString();
    } else if (param) {
      parsed = params[Number(param[1]) - 1];
    } else {
      throw new Error(`fake client cannot parse value: ${value}`);
    }
    user[column] = parsed;
  }
}

function createFakeClient(db, { afterQuery } = {}) {
  const calls = [];

  async function execute(sql, params) {
    const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

    if (normalized.startsWith("select") && normalized.includes("from users")) {
      const where = extractWhere(sql);
      const rows = [...db.users.values()]
        .filter((user) => matchesWhere(user, where, params))
        .map((user) => ({ id: user.id }));
      return { rows, rowCount: rows.length };
    }

    if (normalized.startsWith("update users")) {
      const where = extractWhere(sql);
      const setSql = sql.match(/set([\s\S]*?)\bwhere\b/i)?.[1];
      if (!setSql) throw new Error(`fake client found no SET clause in: ${sql}`);
      const updated = [];
      for (const user of db.users.values()) {
        if (matchesWhere(user, where, params)) {
          applySet(user, setSql, params);
          updated.push({ id: user.id });
        }
      }
      return { rows: updated, rowCount: updated.length };
    }

    if (normalized.startsWith("insert into pro_analytics_events")) {
      const literals = sql.match(
        /values\s*\(\s*\$1\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*\$2/i
      );
      if (!literals) {
        throw new Error(`fake client cannot parse event insert: ${sql}`);
      }
      db.events.push({
        user_id: params[0],
        event_name: literals[1],
        event_source: literals[2],
        metadata: params[1] == null ? null : JSON.parse(params[1]),
      });
      return { rows: [], rowCount: 1 };
    }

    throw new Error(`fake client received unexpected SQL: ${sql}`);
  }

  return {
    calls,
    async query(sql, params = []) {
      calls.push([sql, params]);
      const result = await execute(sql, params);
      if (afterQuery) await afterQuery(sql, params, result);
      return result;
    },
  };
}

function trialingUser(id, overrides = {}) {
  return {
    id,
    tier: "pro",
    subscription_status: "trialing",
    pro_expires_at: EXPIRED_AT,
    deleted_at: null,
    ...overrides,
  };
}

// ── acceptance scenarios ─────────────────────────────────────────────────────

test("expired trial is downgraded and recorded as one immutable event", async () => {
  const db = createFakeDb([trialingUser("u-expired")]);
  const client = createFakeClient(db);

  const result = await expireExpiredTrials(client, { now: NOW, correlationId: "corr-1" });

  assert.deepEqual(result, {
    downgradedCount: 1,
    downgradedUserIds: ["u-expired"],
    asOf: NOW,
  });

  const stored = db.users.get("u-expired");
  assert.equal(stored.tier, "free");
  assert.equal(stored.subscription_status, "none");
  assert.equal(stored.pro_expires_at, null);

  assert.equal(db.events.length, 1);
  assert.deepEqual(db.events[0], {
    user_id: "u-expired",
    event_name: "subscription.trial_expired",
    event_source: "trial_expiry_job",
    metadata: { correlationId: "corr-1", asOf: NOW },
  });
});

test("a trial whose pro_expires_at equals now is due (inclusive boundary)", async () => {
  const db = createFakeDb([trialingUser("u-boundary", { pro_expires_at: NOW })]);
  const client = createFakeClient(db);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 1);
  assert.deepEqual(result.downgradedUserIds, ["u-boundary"]);
  assert.equal(db.events.length, 1);
});

test("unexpired trial is untouched and produces no event", async () => {
  const db = createFakeDb([trialingUser("u-unexpired", { pro_expires_at: UNEXPIRED_AT })]);
  const client = createFakeClient(db);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.deepEqual(result, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW });
  assert.deepEqual(db.users.get("u-unexpired"), trialingUser("u-unexpired", { pro_expires_at: UNEXPIRED_AT }));
  assert.equal(db.events.length, 0);
  // Only the candidate selection ran; no write was attempted.
  assert.equal(client.calls.length, 1);
});

test("converted grower with an active paid subscription is untouched", async () => {
  const db = createFakeDb([
    trialingUser("u-paid", { subscription_status: "active" }),
  ]);
  const client = createFakeClient(db);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.deepEqual(result, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW });
  assert.equal(db.users.get("u-paid").tier, "pro");
  assert.equal(db.users.get("u-paid").subscription_status, "active");
  assert.equal(db.users.get("u-paid").pro_expires_at, EXPIRED_AT);
  assert.equal(db.events.length, 0);
});

test("a grower who converts to paid after selection but before the write is untouched", async () => {
  const db = createFakeDb([trialingUser("u-convert")]);
  let converted = false;
  const client = createFakeClient(db, {
    afterQuery: async (sql) => {
      // Simulate the billing webhook converting the grower to an active paid
      // subscription in the gap between the candidate selection and the
      // conditional UPDATE.
      if (!converted && /^\s*select/i.test(sql)) {
        converted = true;
        db.users.get("u-convert").subscription_status = "active";
      }
    },
  });

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.deepEqual(result, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW });
  const stored = db.users.get("u-convert");
  assert.equal(stored.tier, "pro");
  assert.equal(stored.subscription_status, "active");
  assert.equal(stored.pro_expires_at, EXPIRED_AT);
  assert.equal(db.events.length, 0);
  // The conditional UPDATE was attempted but its WHERE recheck matched no row.
  assert.equal(client.calls.length, 2);
});

test("a double run is a no-op: no second downgrade and no duplicate event", async () => {
  const db = createFakeDb([trialingUser("u-twice")]);
  const client = createFakeClient(db);

  const first = await expireExpiredTrials(client, { now: NOW });
  const second = await expireExpiredTrials(client, { now: NOW });

  assert.equal(first.downgradedCount, 1);
  assert.deepEqual(second, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW });
  assert.equal(db.events.length, 1);
  // First run: select + update + insert. Second run: select only.
  assert.equal(client.calls.length, 4);

  // The job only ever selects users, conditionally updates users, and appends
  // event rows; it never updates or deletes event rows.
  for (const [sql] of client.calls) {
    const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();
    assert.ok(
      normalized.startsWith("select") ||
        normalized.startsWith("update users") ||
        normalized.startsWith("insert into pro_analytics_events"),
      `unexpected statement issued by the job: ${sql}`
    );
  }
});

test("concurrent runs downgrade and event each grower at most once", async () => {
  const db = createFakeDb([trialingUser("u-race")]);
  const clientA = createFakeClient(db);
  const clientB = createFakeClient(db);

  const [resultA, resultB] = await Promise.all([
    expireExpiredTrials(clientA, { now: NOW }),
    expireExpiredTrials(clientB, { now: NOW }),
  ]);

  assert.equal(resultA.downgradedCount + resultB.downgradedCount, 1);
  assert.equal(db.events.length, 1);
  assert.equal(db.events[0].user_id, "u-race");
  const stored = db.users.get("u-race");
  assert.equal(stored.tier, "free");
  assert.equal(stored.subscription_status, "none");
  assert.equal(stored.pro_expires_at, null);
});

test("one invocation processes every due grower and leaves everyone else untouched", async () => {
  const db = createFakeDb([
    trialingUser("u-due"),
    trialingUser("u-not-due", { pro_expires_at: UNEXPIRED_AT }),
    trialingUser("u-paid", { subscription_status: "active" }),
    trialingUser("u-deleted", { deleted_at: "2025-05-01T00:00:00.000Z" }),
    trialingUser("u-no-expiry", { pro_expires_at: null }),
    trialingUser("u-free", { tier: "free", subscription_status: "none", pro_expires_at: null }),
  ]);
  const client = createFakeClient(db);
  const before = new Map([...db.users.entries()].map(([id, u]) => [id, { ...u }]));

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 1);
  assert.deepEqual(result.downgradedUserIds, ["u-due"]);
  assert.equal(db.events.length, 1);
  assert.equal(db.events[0].user_id, "u-due");
  for (const [id, user] of db.users) {
    if (id === "u-due") continue;
    assert.deepEqual(user, before.get(id), `${id} should be untouched`);
  }
});

// ── contract details ─────────────────────────────────────────────────────────

test("asOf is the ISO form of now and defaults to the current time", async () => {
  const db = createFakeDb([]);
  const client = createFakeClient(db);

  const fromDate = await expireExpiredTrials(client, { now: new Date(NOW) });
  assert.equal(fromDate.asOf, NOW);

  const fromString = await expireExpiredTrials(client, { now: NOW });
  assert.equal(fromString.asOf, NOW);

  const before = Date.now();
  const defaulted = await expireExpiredTrials(client);
  const after = Date.now();
  assert.ok(Date.parse(defaulted.asOf) >= before);
  assert.ok(Date.parse(defaulted.asOf) <= after);

  // The candidate selection compares pro_expires_at against asOf.
  assert.deepEqual(client.calls[0][1], [fromDate.asOf]);
  assert.deepEqual(client.calls[2][1], [defaulted.asOf]);
});

test("an invalid now rejects instead of running the job", async () => {
  const db = createFakeDb([trialingUser("u-expired")]);
  const client = createFakeClient(db);

  await assert.rejects(expireExpiredTrials(client, { now: "not-a-date" }), RangeError);
  assert.equal(client.calls.length, 0);
});

test("client failures reject rather than returning a success object", async () => {
  const selectFails = {
    query: async () => {
      throw new Error("connection reset");
    },
  };
  await assert.rejects(expireExpiredTrials(selectFails, { now: NOW }), /connection reset/);

  const db = createFakeDb([trialingUser("u-expired")]);

  const updateFails = createFakeClient(db);
  const originalUpdateQuery = updateFails.query;
  updateFails.query = async (sql, params) => {
    if (/update users/i.test(sql)) throw new Error("deadlock detected");
    return originalUpdateQuery(sql, params);
  };
  await assert.rejects(expireExpiredTrials(updateFails, { now: NOW }), /deadlock detected/);

  const insertFails = createFakeClient(db);
  const originalInsertQuery = insertFails.query;
  insertFails.query = async (sql, params) => {
    if (/insert into pro_analytics_events/i.test(sql)) throw new Error("insert failed");
    return originalInsertQuery(sql, params);
  };
  await assert.rejects(expireExpiredTrials(insertFails, { now: NOW }), /insert failed/);
});
