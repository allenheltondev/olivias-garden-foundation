import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// The authorizer looks the grower's tier up on every authorization, but that
// only reaches the next request if API Gateway asks it every time. A cached
// policy replays the tier it was built with, and leaving ReauthorizeEvery out
// means API Gateway's default of 300 seconds, so an upgrade or a downgrade would
// be ignored for up to five minutes. Nothing in the Rust code can see that.

const template = readFileSync(new URL("../../template.yaml", import.meta.url), "utf-8");

test("API Gateway asks the authorizer on every request", () => {
  const authorizer = template.match(/^( *)LambdaAuthorizer:\n(?:\1 +.*\n)+/m)?.[0];

  assert.ok(authorizer, "expected a LambdaAuthorizer under the API's Authorizers");
  assert.match(authorizer, /^ *ReauthorizeEvery: 0$/m);
  // Without an identity source a request with no token would reach the
  // authorizer and answer 403 instead of 401.
  assert.match(authorizer, /^ *- Authorization$/m);
});
