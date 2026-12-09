# Okra

A simple, maintainable web app for Olivia's Garden Foundation to show where Clemson Spineless Okra seeds are being grown around the world.

## Goals (MVP)

- Public submission form for growers to share:
  - relative location (map pin)
  - at least one photo (required)
  - optional name and story
  - signed-in contributors can revise their own submissions
- Admin review queue to approve or deny submissions.
- Public world map showing **approved** submissions only.
- Clickable pins that show photos and optional details.
- Edits to approved submissions stay private until approved; the current approved pin remains visible.

## Non-goals (MVP)

- No advanced alerting/monitoring workflows.
- No complex role systems.
- No heavy analytics stack.
- No anonymous self-service edit links; anonymous contributors contact the foundation to request changes.

## Tech Stack (AWS, Node.js 24)

- **Frontend:** absorbed into `apps/web`
- **Hosting:** media assets served from S3 + CloudFront
- **API:** API Gateway HTTP API + Lambda (Node.js 24)
- **Database:** PostgreSQL (Neon)
- **Auth:** Cognito (optional for non-admin in later phase; admin-ready)
- **Storage:** S3 for image originals + normalized derivatives
- **Image Processing:** Lambda (Node.js 24 + sharp)

## Engineering Baseline (match Good Roots Network style)

- Use **AWS SAM** templates for backend/API/image-processor infrastructure.
- Use **esbuild** for Lambda bundling.
- Include **linting + unit tests** from day one.
- Keep one-repo, one-person-operable workflows (minimal moving parts).
- Prefer explicit env/config outputs over hidden/manual config.

## Cognito Reuse Strategy

- Reuse the **existing Good Roots Network Cognito User Pool** where applicable.
- Infrastructure should support either:
  - importing pool/client IDs as parameters, or
  - reading them from stack exports/SSM parameters.
- For MVP, admin access should work with shared user pool claims/groups.

## Monorepo Layout

- `apps/web/` - foundation web app, including the public Okra experience
- `services/okra-api/` - Lambda handlers, SAM template, tests, and DB scripts
- `services/okra-api/db/ddl.sql` - PostgreSQL schema reference for MVP
- `services/okra-api/db/migrations/` - ordered SQL migrations applied by the Okra backend migration runner
- `docs/okra/issues.md` - dependency-ordered issue plan

## Quick Start

```bash
npm install
npm run lint
npm run test
```

### Database migration + seed (PostgreSQL / Neon)

Migrations and seeding now use a standard PostgreSQL connection string.

Use these environment variables locally:

```bash
cd services/okra-api
set DATABASE_URL="postgresql://user:password@host:5432/database?sslmode=require"
npm run db:migrate
npm run db:seed
```

In this monorepo, Okra CI should be wired through the top-level GitHub workflows rather than a nested copied workflow set.

Backend local invoke example:

```bash
cd services/okra-api
sam build
sam local invoke HealthFunction
```

Deploy stack (creates APIs plus media bucket/CloudFront):

```bash
cd services/okra-api
# Use the same EnvironmentName as Web API (dev, staging, prod, or pr).
sam deploy --guided
```

Okra deployment integration should be folded into the monorepo workflow set rather than using copied nested workflow files.

## Runtime Baseline

- Node.js: **24.x** for all Lambda functions and tooling.
- Keep architecture boring and solo-maintainable.
- Default backend toolchain: SAM + esbuild + eslint + unit tests.

See [seed request key setup](seed-request-keys.md) for the Parameter Store rollout.

## Slack seed request digests

Production posts one aggregate to the existing Slack destination shortly
after **9 a.m. and 4 p.m. Central**. Each covers new requests since the prior
boundary, the current open queue, and the top recorded referring domains.
Missing referrers are counted separately. The digest contains no requester
names, email addresses, postal addresses, or referrer URLs. Individual
requests still appear in Activity and the admin queue. Paid donation
notifications are unchanged.

The Okra function scans a limited projection of the existing seed request
table, then publishes a digest event to the notifications service. The
consumer records Activity and Slack delivery separately by window. The
consumer retries a failed webhook call via Lambda's async retry schedule, up
to three sends. A timeout can mean Slack accepted the message without
returning a response, so retrying can produce a duplicate in that case;
confirmed delivery blocks future retries. The consumer logs exhausted
deliveries and sends failed invocations through its existing async retry and
DLQ policy. The timetable follows Central daylight time;
nonmatching UTC triggers exit before reading DynamoDB. The first live digest
arrives at the next scheduled slot after both stacks deploy. Use the
admin queue for individual requests and Operator MCP for a deeper source
breakdown.

## Seed fulfillment costs, budget and waitlist (#455)

Admins manage these on the admin **Finance** page ("Seed mailing costs"); the
operator MCP server reads the same report (`get_seed_fulfillment_report`,
`estimate_seed_mailing_cost`). Nothing needs a deploy.

### Settings

`GET/PUT /okra-admin/settings/seed-fulfillment`. Stored in the seed requests
table as `config#seed-fulfillment` plus an immutable snapshot per version
(`config#seed-fulfillment#v000001`, ...), each recording who changed which
fields, when, and an optional note. Saves are conditional on the version the
admin edited (409 on a concurrent save); saving unchanged values is a no-op.

| Setting | Default |
| --- | --- |
| Postage per packet | $0.82 (assumed one-ounce letter) |
| Envelope / packaging | $0.07 (assumed) |
| Estimated cost per packet | $0.89 (the sum) |
| Monthly mailing budget | unset (no alerts) |
| Budget time zone | America/Chicago |
| Alert thresholds | 75%, 90%, 100% |
| Waitlist | off |

Money is integer cents (USD), validated nonnegative. The packet cost is an
**estimate**, not an accounting fact: verify real postage and machinability
separately. `estimateMailingCost` in
`services/okra-api/src/services/seed-fulfillment-settings.mjs` is the only
place packet costs are multiplied; the report, alerts and
`GET /okra-admin/reports/seed-fulfillment/estimate` (also for future
sponsorship impact estimates) all use it.

### Historical estimates

When a mailed request is marked done it keeps the estimate in effect then
(`estimatedCostCents`, `costSettingsVersion`), and optionally the actual cost
(`actual_cost_cents`). Requests marked done before this existed use the
settings version in effect at their `handledAt`. Changing the cost therefore
never rewrites past months; undoing "done" drops the snapshot, and the request
is costed again when it is next marked done.

### Report and forecast

`GET /okra-admin/reports/seed-fulfillment?from&to&granularity`. Plain dates are
local midnight in the budget time zone; buckets (day, ISO week from Monday,
month) start at local midnight. It defaults to the current budget month by day.

- A request is in exactly one state. **Incurred** cost is a mailed request
  marked done, in the month of its `handledAt`; **outstanding committed** cost
  is every open mailed request at the current packet cost, whenever it was
  made, so last month's unsent requests carry over once and are incurred when
  sent. **Waitlisted** requests are uncommitted and reported separately.
  In-person exchanges cost nothing to mail.
- Incurred cost is reported as `estimatedCents` (all estimates),
  `actual` (only packets with a recorded actual cost) and `bestKnownCents`
  (actual where recorded, estimate otherwise), which the budget uses.
- **Net seed-associated donations** are pay-it-forward gifts (USD), one per
  payment (duplicate rows collapse), by the day the money arrived, net of
  refunds and Stripe fees at their current state. A refund comes off the
  month the gift was paid. Coverage is net donations ÷ best-known incurred
  cost; the net funding gap is cost minus net donations.
- The budget is **gross**: it is compared with expense, never expense net of
  donations.
- **Projection** (labelled as such):
  `projectedEndOfMonth = incurred + outstandingCommitted + projectedNewRequests × costPerPacket`,
  where `projectedNewRequests = (mailed requests made this month and not
  cancelled ÷ max(elapsedDays, 1)) × remainingDays`, and `elapsedDays` is the
  elapsed fraction of the budget month times its number of days. While the
  waitlist is on, new requests join the waitlist, so `projectedNewRequests` is
  0 and `projectedWaitlistAdditions` reports them instead. It assumes every
  outstanding request is mailed this month.

### Alerts

An hourly function (`SeedBudgetAlertFunction`) and every settings change
check the current budget month. When committed or projected expense reaches a
threshold, okra-api publishes `okra.seed-requests` /
`seed-budget.threshold-crossed`, which services/notifications records in
Activity and posts to Slack, naming the basis (committed, projected or both)
that crossed. Each budget month and threshold is published once: a conditional
claim item (`budget-alert#2026-12#075`) admits one run, a failed publish hands
the claim back for the next run, and the claim then says `published` (accepted
by EventBridge, not yet proof Slack got it). The consumer keys the Activity row
and a Slack delivery record (`NOTIFICATION_DELIVERY` /
`okra-seed-budget-alert#2026-12#075`, the same mechanism as the seed digest) on
that id. A failed or unconfigured Slack post is retried up to 3 attempts in
all, then recorded as `failed` and left in the consumer's dead-letter queue.
Delivery is at least once within those attempts, not exactly once: Slack
webhooks take no idempotency key, so a post whose response was lost may be
repeated. No budget, no alerts. Alerts never block requests or turn on the
waitlist.

### Waitlist

Off by default and only turned on by an admin; there is no daily cap.

- **On:** new *mailed* requests are stored as `waitlisted` (in-person requests
  are unaffected). The requester is told they are on a waitlist, served in
  the order requests came in, that it may take longer, with no shipping date,
  and that giving does not change their place. Existing open requests are
  untouched. Duplicate protection (Idempotency-Key, rate limit) is unchanged.
- **Order:** first come, first served by `createdAt` (then id). Donations never
  affect it.
- **Release:** `POST /okra-admin/requests/waitlist/releases` with `through_id`
  releases every waitlisted request up to and including that one, oldest
  first, into the open queue (then the usual "mark done" flow). Each release
  is a versioned conditional write, so concurrent or retried releases never
  release a request twice. A request someone else released or cancelled
  meanwhile is skipped. One still waiting that keeps changing under the
  release (3 attempts) stops the batch there: nothing younger is released
  ahead of it, the response says `complete: false` and `stoppedAt`, and a
  retry with the same `through_id` carries on. If `through_id` already left
  the waitlist, a retry still releases anything older that is waiting, so it
  finishes the batch; once nothing older waits it releases nothing. The
  waitlist is read with a consistent scan; a request reopened back onto the
  waitlist while a batch runs may be released after younger ones in that
  batch. At most 100 per call. Waitlisted requests can be cancelled; reopening one cancelled from the
  waitlist puts it back in its place. They can't be marked done until released.
- **Off:** new requests go straight to the open queue again. Everyone already
  on the waitlist stays there, in order, until released or cancelled.
- Waitlisted requests hold the same private data as any seed request, are
  only visible through the admin API (Admin group) and operator MCP keys, and
  keep the table's existing five-year expiry. Reports return aggregates only.

