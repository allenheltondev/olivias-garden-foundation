import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { expireExpiredTrials } from "../trial-expiry.mjs";

// -- Fake pg client ----------------------------------------------------------
// The fake parses the SQL text the job actually sends: conditions are read
// from the WHERE clause, assignments from the SET clause, and inserted values
// from the INSERT's SELECT list. The tests therefore exercise the real
// statements rather than a re-implementation of them, and statement shapes
// the fake does not recognize throw so that SQL drift fails loudly instead of
// passing silently. timestamptz values are normalized to ISO strings and
// jsonb to parsed objects, mirroring what pg returns.

function ms(value) {
  if (value === null || value === undefined) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

function whereClauseOf(sql) {
  const match = /\bwhere\b([\s\S]*?)(?:\breturning\b|$)/i.exec(sql);
  if (!match) throw new Error(`No WHERE clause found in: ${sql}`);
  return match[1];
}

function setClauseOf(sql) {
  const match = /\bset\b([\s\S]*?)\bwhere\b/i.exec(sql);
  if (!match) throw new Error(`No SET clause found in: ${sql}`);
  return match[1];
}

function compilePredicate(whereClause, params) {
  const checks = [];

  const tier = /\btier\s*=\s*'([^']*)'/i.exec(whereClause);
  if (tier) checks.push((user) => user.tier === tier[1]);

  const status = /\bsubscription_status\s*=\s*'([^']*)'/i.exec(whereClause);
  if (status) checks.push((user) => user.subscription_status === status[1]);

  if (/\bpro_expires_at\s+is\s+not\s+null/i.test(whereClause)) {
    checks.push((user) => user.pro_expires_at !== null && user.pro_expires_at !== undefined);
  }

  const expiry = /\bpro_expires_at\s*<=\s*\$(\d+)/i.exec(whereClause);
  if (expiry) {
    const bound = ms(params[Number(expiry[1]) - 1]);
    checks.push((user) => {
      const value = ms(user.pro_expires_at);
      return value !== null && bound !== null && value <= bound;
    });
  }

  if (/\bdeleted_at\s+is\s+null/i.test(whereClause)) {
    checks.push((user) => user.deleted_at === null || user.deleted_at === undefined);
  }

  const idAny = /\bid\s*=\s*any\s*\(\s*\$(\d+)/i.exec(whereClause);
  if (idAny) {
    const ids = params[Number(idAny[1]) - 1] ?? [];
    checks.push((user) => ids.includes(user.id));
  }

  if (checks.length === 0) {
    throw new Error(`Unrecognized WHERE clause: ${whereClause}`);
  }
  return (user) => checks.every((check) => check(user));
}

function parseAssignments(setClause) {
  const assignments = [];
  const pattern = /(\w+)\s*=\s*('[^']*'|null|now\(\))/gi;
  let match;
  while ((match = pattern.exec(setClause)) !== null) {
    const [, column, rawValue] = match;
    let value;
    if (rawValue.toLowerCase() === "null") value = null;
    else if (rawValue.toLowerCase() === "now()") value = new Date().toISOString();
    else value = rawValue.slice(1, -1);
    assignments.push([column, value]);
  }
  if (assignments.length === 0) {
    throw new Error(`Unrecognized SET clause: ${setClause}`);
  }
  return assignments;
}

function resolveInsertExpr(expr, { alias, sourceColumn, rowId, params, column }) {
  if (new RegExp(`^${alias}\\.${sourceColumn}$`, "i").test(expr)) return rowId;

  const literal = /^'([^']*)'$/.exec(expr);
  if (literal) return literal[1];

  const param = /^\$(\d+)/.exec(expr);
  if (param) {
    const raw = params[Number(param[1]) - 1];
    if (raw === null || raw === undefined) return null;
    if (column === "metadata" && typeof raw === "string") return JSON.parse(raw);
    if (column === "occurred_at") return new Date(raw).toISOString();
    return raw;
  }

  throw new Error(`Unsupported INSERT expression: ${expr}`);
}

function applyInsert(sql, params, state) {
  const columnsMatch = /insert\s+into\s+pro_analytics_events\s*\(([^)]*)\)/i.exec(sql);
  if (!columnsMatch) throw new Error(`Unrecognized INSERT columns: ${sql}`);
  const columns = columnsMatch[1].split(",").map((column) => column.trim());

  const selectMatch = /\bselect\b([\s\S]*?)\bfrom\b/i.exec(sql);
  if (!selectMatch) throw new Error(`Unrecognized INSERT SELECT list: ${sql}`);
  // The job's SELECT list carries no commas inside literals or casts, so a
  // plain split is exact for these statements.
  const exprs = selectMatch[1].split(",").map((expr) => expr.trim());

  const sourceMatch = /\bfrom\s+unnest\(\s*\$(\d+)[^)]*\)\s*as\s+(\w+)\s*\(\s*(\w+)\s*\)/i.exec(sql);
  if (!sourceMatch) throw new Error(`Unrecognized INSERT source: ${sql}`);
  const ids = params[Number(sourceMatch[1]) - 1] ?? [];
  const alias = sourceMatch[2];
  const sourceColumn = sourceMatch[3];

  if (columns.length !== exprs.length) {
    throw new Error(`INSERT column/expression count mismatch: ${sql}`);
  }

  for (const id of ids) {
    const row = {};
    columns.forEach((column, index) => {
      row[column] = resolveInsertExpr(exprs[index], { alias, sourceColumn, rowId: id, params, column });
    });
    state.events.push(row);
  }
  return ids.length;
}

function createFakeDb(seedUsers) {
  const state = {
    users: seedUsers.map((user) => ({ ...user })),
    events: [],
  };
  const calls = [];

  function makeClient(hooks = {}) {
    return {
      async query(sql, params = []) {
        calls.push({ sql, params });
        const text = sql.replace(/\s+/g, " ").trim();

        if (/^select\b/i.test(text) && /\bfrom\s+users\b/i.test(text)) {
          const predicate = compilePredicate(whereClauseOf(sql), params);
          const rows = state.users.filter(predicate).map((user) => ({ id: user.id }));
          return { rows, rowCount: rows.length };
        }

        if (/^update\s+users\b/i.test(text)) {
          // Lets a test commit a competing change (for example a paid
          // conversion) after the selection but before the write re-checks
          // eligibility, the way a row lock would serialize it in Postgres.
          if (hooks.beforeUpdate) await hooks.beforeUpdate(state, { sql, params });
          const predicate = compilePredicate(whereClauseOf(sql), params);
          const assignments = parseAssignments(setClauseOf(sql));
          const rows = [];
          for (const user of state.users) {
            if (!predicate(user)) continue;
            for (const [column, value] of assignments) user[column] = value;
            rows.push({ id: user.id });
          }
          return { rows, rowCount: rows.length };
        }

        if (/^insert\s+into\s+pro_analytics_events\b/i.test(text)) {
          const rowCount = applyInsert(sql, params, state);
          return { rows: [], rowCount };
        }

        throw new Error(`Unexpected query: ${sql}`);
      },
    };
  }

  return { state, calls, makeClient };
}

// -- Fixtures ----------------------------------------------------------------

const NOW = "2026-03-01T00:00:00Z";
const NOW_ISO = "2026-03-01T00:00:00.000Z";
const PAST = "2026-02-01T00:00:00.000Z";
const FUTURE = "2026-04-01T00:00:00.000Z";

const EXPIRED = "11111111-1111-4111-8111-111111111111";
const EXPIRED_2 = "22222222-2222-4222-8222-222222222222";
const UNEXPIRED = "33333333-3333-4333-8333-333333333333";
const CONVERTED = "44444444-4444-4444-8444-444444444444";
const DELETED = "55555555-5555-4555-8555-555555555555";
const NO_EXPIRY = "66666666-6666-4666-8666-666666666666";
const FREE_TIER = "77777777-7777-4777-8777-777777777777";

function makeUser(id, overrides = {}) {
  return {
    id,
    tier: "pro",
    subscription_status: "trialing",
    pro_expires_at: null,
    deleted_at: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function findUser(state, id) {
  return state.users.find((user) => user.id === id);
}

function snapshotUsers(state) {
  return state.users.map((user) => ({ ...user }));
}

// -- Tests -------------------------------------------------------------------

describe("expireExpiredTrials", () => {
  it("downgrades an expired trial and records exactly one event", async () => {
    const db = createFakeDb([makeUser(EXPIRED, { pro_expires_at: PAST })]);

    const result = await expireExpiredTrials(db.makeClient(), { now: NOW, correlationId: "corr-1" });

    assert.deepEqual(result, {
      downgradedCount: 1,
      downgradedUserIds: [EXPIRED],
      asOf: NOW_ISO,
    });
    assert.equal(db.calls.length, 3);

    const user = findUser(db.state, EXPIRED);
    assert.equal(user.tier, "free");
    assert.equal(user.subscription_status, "none");
    assert.equal(user.pro_expires_at, null);

    assert.equal(db.state.events.length, 1);
    const [event] = db.state.events;
    assert.equal(event.user_id, EXPIRED);
    assert.equal(event.event_name, "subscription.trial_expired");
    assert.equal(event.event_source, "trial_expiry_job");
    assert.equal(event.occurred_at, NOW_ISO);
    assert.deepEqual(event.metadata, { correlationId: "corr-1" });
  });

  it("leaves an unexpired trial untouched", async () => {
    const db = createFakeDb([makeUser(UNEXPIRED, { pro_expires_at: FUTURE })]);
    const before = snapshotUsers(db.state);

    const result = await expireExpiredTrials(db.makeClient(), { now: NOW });

    assert.deepEqual(result, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW_ISO });
    assert.deepEqual(db.state.users, before);
    assert.equal(db.state.events.length, 0);
    // Only the selection ran; no write was attempted.
    assert.equal(db.calls.length, 1);
  });

  it("leaves a grower who already converted to paid untouched", async () => {
    const db = createFakeDb([
      makeUser(CONVERTED, { subscription_status: "active", pro_expires_at: PAST }),
    ]);
    const before = snapshotUsers(db.state);

    const result = await expireExpiredTrials(db.makeClient(), { now: NOW });

    assert.deepEqual(result, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW_ISO });
    assert.deepEqual(db.state.users, before);
    assert.equal(db.state.events.length, 0);
    assert.equal(db.calls.length, 1);
  });

  it("re-checks eligibility in the UPDATE itself when a grower converts mid-run", async () => {
    const db = createFakeDb([makeUser(EXPIRED, { pro_expires_at: PAST })]);
    const client = db.makeClient({
      // Simulate the paid conversion committing while this UPDATE waited on
      // the row lock: the grower was trialing at selection time but is
      // active by write time.
      beforeUpdate: async (state) => {
        findUser(state, EXPIRED).subscription_status = "active";
      },
    });

    const result = await expireExpiredTrials(client, { now: NOW });

    assert.deepEqual(result, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW_ISO });
    // The grower was selected and handed to the UPDATE, so the earlier
    // selection alone would have downgraded them; the conditional write is
    // what leaves them untouched.
    assert.equal(db.calls.length, 2);
    assert.deepEqual(db.calls[1].params[0], [EXPIRED]);

    const user = findUser(db.state, EXPIRED);
    assert.equal(user.tier, "pro");
    assert.equal(user.subscription_status, "active");
    assert.equal(user.pro_expires_at, PAST);
    assert.equal(db.state.events.length, 0);
  });

  it("is a no-op on a second run (replay-safe)", async () => {
    const db = createFakeDb([makeUser(EXPIRED, { pro_expires_at: PAST })]);
    const client = db.makeClient();

    const first = await expireExpiredTrials(client, { now: NOW });
    const eventsAfterFirst = JSON.stringify(db.state.events);
    const second = await expireExpiredTrials(client, { now: NOW });

    assert.equal(first.downgradedCount, 1);
    assert.deepEqual(second, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW_ISO });
    // The second run only re-selects; it never writes or re-events, and the
    // existing event row is left exactly as it was (append-only).
    assert.equal(db.calls.length, 4);
    assert.match(db.calls[3].sql, /^\s*select\b/i);
    assert.equal(db.state.events.length, 1);
    assert.equal(JSON.stringify(db.state.events), eventsAfterFirst);
  });

  it("downgrades only the eligible growers in a mixed batch", async () => {
    const db = createFakeDb([
      makeUser(EXPIRED, { pro_expires_at: PAST }),
      makeUser(EXPIRED_2, { pro_expires_at: PAST }),
      makeUser(UNEXPIRED, { pro_expires_at: FUTURE }),
      makeUser(CONVERTED, { subscription_status: "active", pro_expires_at: PAST }),
      makeUser(DELETED, { pro_expires_at: PAST, deleted_at: PAST }),
      makeUser(NO_EXPIRY),
      makeUser(FREE_TIER, { tier: "free", pro_expires_at: PAST }),
    ]);
    const untouchedIds = [UNEXPIRED, CONVERTED, DELETED, NO_EXPIRY, FREE_TIER];
    const untouchedBefore = new Map(
      untouchedIds.map((id) => [id, { ...findUser(db.state, id) }])
    );

    const result = await expireExpiredTrials(db.makeClient(), { now: NOW });

    assert.equal(result.downgradedCount, 2);
    assert.deepEqual(new Set(result.downgradedUserIds), new Set([EXPIRED, EXPIRED_2]));
    assert.equal(result.asOf, NOW_ISO);

    for (const id of [EXPIRED, EXPIRED_2]) {
      const user = findUser(db.state, id);
      assert.equal(user.tier, "free");
      assert.equal(user.subscription_status, "none");
      assert.equal(user.pro_expires_at, null);
    }
    for (const [id, before] of untouchedBefore) {
      assert.deepEqual(findUser(db.state, id), before, `user ${id} should be untouched`);
    }

    assert.equal(db.state.events.length, 2);
    assert.deepEqual(
      new Set(db.state.events.map((event) => event.user_id)),
      new Set([EXPIRED, EXPIRED_2])
    );
    for (const event of db.state.events) {
      assert.equal(event.event_name, "subscription.trial_expired");
      assert.equal(event.event_source, "trial_expiry_job");
    }

    // The job never updates or deletes event rows: the log is append-only.
    const mutatingEventCalls = db.calls.filter(
      ({ sql }) => /^\s*(update|delete)\b/i.test(sql) && /pro_analytics_events/i.test(sql)
    );
    assert.deepEqual(mutatingEventCalls, []);
  });

  it("downgrades each grower at most once when two runs execute concurrently", async () => {
    const db = createFakeDb([makeUser(EXPIRED, { pro_expires_at: PAST })]);

    // Both clients share one database state. The fake's query bodies are
    // synchronous unless a hook awaits, so both selections land before either
    // write and the second UPDATE is forced to re-check eligibility against
    // the row the first run already downgraded.
    const [first, second] = await Promise.all([
      expireExpiredTrials(db.makeClient(), { now: NOW }),
      expireExpiredTrials(db.makeClient(), { now: NOW }),
    ]);

    assert.equal(first.downgradedCount + second.downgradedCount, 1);
    assert.equal(db.state.events.length, 1);

    const user = findUser(db.state, EXPIRED);
    assert.equal(user.tier, "free");
    assert.equal(user.subscription_status, "none");
    assert.equal(user.pro_expires_at, null);
  });

  it("rejects when a client query fails", async () => {
    const client = {
      query: async () => {
        throw new Error("connection reset");
      },
    };

    await assert.rejects(expireExpiredTrials(client, { now: NOW }), /connection reset/);
  });

  it("rejects when the conditional update fails, without recording an event", async () => {
    const db = createFakeDb([makeUser(EXPIRED, { pro_expires_at: PAST })]);
    const client = db.makeClient();
    const query = client.query;
    let callCount = 0;
    client.query = async (sql, params) => {
      callCount += 1;
      if (callCount === 2) throw new Error("deadlock detected");
      return query(sql, params);
    };

    await assert.rejects(expireExpiredTrials(client, { now: NOW }), /deadlock detected/);

    const user = findUser(db.state, EXPIRED);
    assert.equal(user.tier, "pro");
    assert.equal(user.subscription_status, "trialing");
    assert.equal(db.state.events.length, 0);
  });

  it("normalizes now to an ISO asOf whether given a Date, a string, or nothing", async () => {
    const fromDate = await expireExpiredTrials(createFakeDb([]).makeClient(), {
      now: new Date(NOW_ISO),
    });
    assert.equal(fromDate.asOf, NOW_ISO);

    const fromString = await expireExpiredTrials(createFakeDb([]).makeClient(), { now: NOW });
    assert.deepEqual(fromString, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW_ISO });

    const before = Date.now();
    const fromDefault = await expireExpiredTrials(createFakeDb([]).makeClient());
    const after = Date.now();
    const asOfMs = new Date(fromDefault.asOf).getTime();
    assert.ok(asOfMs >= before && asOfMs <= after, `asOf ${fromDefault.asOf} outside run window`);
  });

  it("rejects an invalid now value before issuing any query", async () => {
    const db = createFakeDb([]);

    await assert.rejects(
      expireExpiredTrials(db.makeClient(), { now: "not-a-date" }),
      /Invalid "now" value/
    );
    assert.equal(db.calls.length, 0);
  });

  it("records null event metadata when no correlationId is given", async () => {
    const db = createFakeDb([makeUser(EXPIRED, { pro_expires_at: PAST })]);

    await expireExpiredTrials(db.makeClient(), { now: NOW });

    assert.equal(db.state.events.length, 1);
    assert.equal(db.state.events[0].metadata, null);
  });
});
