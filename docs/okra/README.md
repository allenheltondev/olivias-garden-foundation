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
