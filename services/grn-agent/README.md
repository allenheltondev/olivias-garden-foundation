# Good Roots agent runtime

The garden guide for guided plans (epic #469, issue #482). It hosts the
published [`@readysetcloud/agent`](https://www.npmjs.com/package/@readysetcloud/agent)
package on AgentCore Runtime behind a WebSocket. Growers connect with the
foundation Cognito session they already have, and the guide calls Good Roots
through `grn-mcp` as that grower.

The host is adapted from rsc-core's `agent-runtime/src/index.ts`. It is not
rsc-core's deployment: this stack owns its runtime, chat table and role.

## Pieces

| File | What it does |
| --- | --- |
| `src/index.mjs` | Starts `BedrockAgentCoreApp` and wires the real dependencies. |
| `src/identity.mjs` | Reads the verified grower (`sub`) and bearer token that AgentCore's JWT authorizer passed through. |
| `src/chat-entitlement.mjs` | The Pro gate: reads the grower's entitlements from grn-api before every turn, and fails closed. |
| `src/sessions.mjs` | Starts and opens guided sessions, binds storage to the grower, checks ownership, and holds the per-conversation turn lease. |
| `src/plans.mjs` | The plans a grower can start (`first-garden`) and each session's prompt, model and MCP server. |
| `src/mcp.mjs` | The `MCP_ALLOWED_HOSTS` check and the grn-mcp client. The grower's token goes only to allowlisted hosts. |
| `src/correlation.mjs` | One correlation id per turn, sent on every grn-mcp request. |
| `src/connection.mjs` | One socket: message validation, ordered turns, error codes. |
| `src/fenced-storage.mjs` | Conversation snapshots that only the current turn-lease holder can write. |
| `src/agent.mjs` | Builds the session's assistant with `createAssistant` and the fenced snapshot store. |

## Security checks

- **Sign-in.** AgentCore validates the grower's Cognito access token
  against the foundation pool (`OGF-UserPoolId`) and the Good Roots app
  client (`AllowedClients`, since access tokens carry `client_id` rather than
  `aud`) before anything reaches the runtime. A socket without a verified
  `sub` is closed with `unauthenticated`.
- **Pro only.** Before every turn, new or resumed, the runtime calls
  grn-api's `GET /me/entitlements` as the grower (`GRN_API_URL`, the GRN
  stack's `ApiUrl`) and requires `ai.assistant.chat`. Without it, or when the
  lookup fails for any reason, no session is opened, no history is loaded and
  no model is called. The answer is not cached, so an upgrade or downgrade
  applies to the next message.
- **Session ownership.** A conversation is stored under
  `storageSessionId(sub, session_id)`, a digest of the verified grower and
  the browser's UUID. Another grower presenting the same UUID gets an empty
  conversation of their own, even after the ownership rows expire while the
  package's snapshots (whose TTL is renewed on every write) survive. Only the
  runtime creates sessions, with the verified grower as owner, and
  `openGuidedSession` still refuses a config or plan row that names anyone
  else before building an agent or loading history.
- **One turn at a time per conversation, and no stale writes.** Two sockets
  (two tabs, or a reconnect while a turn is running) must not both write a
  conversation. Each turn takes a `TURN_LEASE` row with a conditional write
  that sets its unique holder id and advances a fencing `epoch`, renews it
  while it runs and frees it at the end. A second socket gets
  `session_busy`. A lease whose holder stops renewing lapses after two
  minutes and another socket may take over.
- **Fenced snapshots.** The runtime passes `createAssistant` its own snapshot
  store (`fenced-storage.mjs`) instead of the package's unconditional one.
  Same keys and item shapes, but every snapshot, pointer and manifest write is
  a transaction that also checks the lease still names this turn's holder and
  epoch. A turn that stalled past its lease is refused at its next write and
  the grower gets `turn_superseded`; it can never overwrite the newer
  history. Reads are strongly consistent. A socket reuses its in-memory agent
  only when its next lease is the very next epoch after its own last clean
  turn; otherwise (another socket's turn, a takeover, a failed turn) it
  rebuilds and reloads first.
- **Token forwarding.** The grower's token also goes to grn-api for the
  entitlement check, over https only and without following redirects.
  Sessions list only `grn-mcp`, with
  `forwardConnectionToken`. `MCP_ALLOWED_HOSTS` holds only the grn-mcp host,
  which `scripts/deploy.sh` derives from the grn-mcp stack. An empty list
  allows nothing, and a session naming any other host is refused, not
  connected without the token.
- **No transactional writes.** The runtime role can read and write its own
  chat table and the guidance *derived* table. It has no grant on the
  guidance core table. Confirmed progress is written by grn-api, as the
  grower. `update_guidance_objective` stays out of the grn-mcp tool catalog,
  so the model cannot call it. The confirmation step belongs to #473.

## Wire protocol

This is the `@readysetcloud/agent` protocol (`ServerMessage` and
`ClientMessage`) with optional fields added on top. The browser opens:

```text
new WebSocket(
  `${websocketUrl}?X-Amzn-Bedrock-AgentCore-Runtime-Session-Id=${sessionId}`,
  [`base64UrlBearerAuthorization.${base64url(accessToken)}`, 'base64UrlBearerAuthorization']
)
```

`websocketUrl` is the stack's `AgentWebSocketUrl` output (and the deploy
job's `websocket-url` output). It is `wss://agent.<domain>/ws` when the
stack has a domain, which keeps the account id off the client. Use the
Cognito **access token**, as for grn-api. Use a new UUID as `sessionId` for a
new conversation.

Client messages:

```json
{
  "request": "Let's plan my first garden",
  "session_id": "0b5c1c38-0d47-4d55-9d3b-2f7d0c3e9a11",
  "plan_id": "first-garden",
  "correlation_id": "6f1c2d9e-3b0a-4c47-9a51-0e8f3f6f2b11",
  "reply": { "label": "Yard", "value": "yard" }
}
```

- `plan_id` starts the session on its first message. It may be sent again
  later, but must name the same plan. A message for an unknown session
  without it is refused with `not_found`.
- `correlation_id` is optional (8–64 letters, digits or dashes). The runtime
  generates one otherwise. It is logged and sent to grn-mcp, which passes it
  to grn-api.
- `reply` is the quick reply the grower tapped (rsc-core#302). It comes from
  the browser, so the turn loop checks it against what was offered.

Errors are `{ "type": "error", "error": "<code>", "message": "...", "correlation_id": "..." }`
with codes `unauthenticated`, `invalid_json`, `invalid_message`,
`invalid_session`, `unknown_plan`, `not_found`, `forbidden`, `plan_mismatch`,
`session_busy` (retry shortly), `turn_superseded` (the reply was not saved
because another window took over) and `internal_error`. Internal details are only logged.

The Pro gate's two errors have no `message`. They carry the upgrade fields of
grn-api's `FeatureLockedErrorResponse` (in snake_case) and `retryable`:

```json
{
  "type": "error",
  "error": "feature_locked",
  "entitlement_key": "ai.assistant.chat",
  "required_tier": "pro",
  "upgrade_hint_key": "upgrade.pro",
  "retryable": false,
  "correlation_id": "..."
}
```

`entitlement_lookup_failed` has the same fields with `retryable: true`: the
runtime could not check the plan, so the client should offer a retry rather
than an upgrade. A reconnect refreshes an expired token.

Each connection handles one turn at a time, in arrival order. The grower's
token is captured at connect, so a reconnect picks up a refreshed token.

## Data

The agent chat table holds `SESSION#<storageSessionId>` partitions: the
package's `CONFIG` row and snapshots, plus this runtime's `GUIDED_PLAN` and
`TURN_LEASE` rows. Messages to the browser carry its own `session_id`, never
the storage id. All rows expire
after 30 days through `expiresAt`. AgentCore Memory is off unless
`EnableAgentMemory=true`, and is then scoped per grower by `sub`.

Before real growers use the guide, account deletion must also clear their
sessions here and their derived-table records (see
`services/grn-api/guidance/README.md`). The deletion workflow does not do
that yet.

## Develop

```bash
npm --workspace services/grn-agent run test
npm --workspace services/grn-agent run lint
npm --workspace services/grn-agent run build     # dist/index.js
npm --workspace services/grn-agent run package   # .artifact/ for AgentCore, from the root lockfile
```

`scripts/package-artifact.mjs` installs the production dependencies with
`npm ci` from the committed root lockfile for linux-arm64 and keeps the
monorepo layout, so the artifact resolves the same versions the tests use.
CI packages and boots that same artifact. `scripts/deploy.sh` packages the runtime, uploads it under a
commit-versioned key (a fixed key would leave the old bundle running), and
deploys `template.yaml`. CI deploys it after the GRN backend and grn-mcp.

The pins are exact where the package needs them: `@readysetcloud/agent`
0.3.4 (guided plans, quick replies and the `beforeTurn` hook from
rsc-core #300, #302 and #303), `@strands-agents/sdk` 1.9.0 and
`bedrock-agentcore` 0.4.0.
