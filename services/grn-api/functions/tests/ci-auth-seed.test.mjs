import assert from "node:assert/strict";
import test from "node:test";
import {
  groupNamesFromListResponse,
  resetCiApiAccess,
  resetCiUserUsage,
  tierGroupsToLeave,
} from "../ci-auth-seed.mjs";

test("resetCiUserUsage clears rolling AI allowance for the seeded CI user", async () => {
  const calls = [];
  const client = {
    query: async (...args) => {
      calls.push(args);
    },
  };

  await resetCiUserUsage(client, "11111111-1111-1111-1111-111111111111");

  assert.deepEqual(calls, [
    [
      "DELETE FROM ai_usage_events WHERE user_id = $1",
      ["11111111-1111-1111-1111-111111111111"],
    ],
  ]);
});

test("groupNamesFromListResponse reads the SDK's PascalCase group shape", () => {
  const response = {
    Groups: [{ GroupName: "pro-tier" }, { GroupName: "admin" }],
  };

  assert.deepEqual(groupNamesFromListResponse(response), ["pro-tier", "admin"]);
});

test("groupNamesFromListResponse tolerates a user with no groups", () => {
  assert.deepEqual(groupNamesFromListResponse({}), []);
  assert.deepEqual(groupNamesFromListResponse({ Groups: [] }), []);
  assert.deepEqual(groupNamesFromListResponse(undefined), []);
});

test("tierGroupsToLeave takes a CI user out of every tier group", () => {
  assert.deepEqual(tierGroupsToLeave(["free-tier", "supporter-tier", "pro-tier"]), [
    "free-tier",
    "supporter-tier",
    "pro-tier",
  ]);
});

test("tierGroupsToLeave keeps non-tier groups such as admin", () => {
  assert.deepEqual(tierGroupsToLeave(["admin", "pro-tier"]), ["pro-tier"]);
  assert.deepEqual(tierGroupsToLeave(["admin"]), []);
  assert.deepEqual(tierGroupsToLeave([]), []);
});

test("resetCiApiAccess clears prior access requests so each run starts clean", async () => {
  const calls = [];
  const client = {
    query: async (...args) => {
      calls.push(args);
    },
  };

  await resetCiApiAccess(client, "22222222-2222-2222-2222-222222222222");

  assert.deepEqual(calls, [
    [
      "DELETE FROM api_access_requests WHERE user_id = $1",
      ["22222222-2222-2222-2222-222222222222"],
    ],
  ]);
});

test("resetCiApiAccess leaves issued keys alone", async () => {
  const statements = [];
  const client = {
    query: async (sql) => {
      statements.push(sql);
    },
  };

  await resetCiApiAccess(client, "22222222-2222-2222-2222-222222222222");

  // Deleting keys would orphan the API Gateway keys behind them.
  assert.equal(
    statements.some((sql) => /delete\s+from\s+api_keys/i.test(sql)),
    false
  );
});
