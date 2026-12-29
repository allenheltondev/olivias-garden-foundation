import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// The authorizer reads `users.tier` every time it runs, but a tier change only
// reaches the next request if API Gateway runs it for every request. Without
// this setting API Gateway replays each caller's last result for 300 seconds,
// so a grower who just paid for Pro would stay on Free until it expired.
test("API Gateway does not cache authorizer results", () => {
  const template = readFileSync(new URL("../../template.yaml", import.meta.url), "utf-8");
  const authorizer = template.match(/^ {10}LambdaAuthorizer:\n(?: {11,}\S.*\n)+/m)?.[0] ?? "";

  assert.match(authorizer, /^ {14}ReauthorizeEvery: 0$/m);
});
