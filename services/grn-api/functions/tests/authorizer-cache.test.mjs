import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// The authorizer reads `users.tier` every time it runs, but a tier change only
// reaches the caller's next request if API Gateway runs it for that request.
// Left out, ReauthorizeEvery means 300 seconds, so absence has to fail too.

const template = readFileSync(new URL("../../template.yaml", import.meta.url), "utf-8");

test("API Gateway never reuses an authorizer result", () => {
  assert.match(
    template,
    /^ {12}Identity:\n(?: {14}.*\n)* {14}ReauthorizeEvery: 0$/m,
    "LambdaAuthorizer must set ReauthorizeEvery: 0"
  );
});
