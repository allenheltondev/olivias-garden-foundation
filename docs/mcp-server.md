# Operator MCP server

The foundation exposes a [Model Context Protocol](https://modelcontextprotocol.io)
server for the **site operator**: point an AI agent (Claude Code, Claude Desktop,
any MCP client) at it and run the back office in conversation — add or change
store products and workshops, mark seed requests done, review okra photos and
API access requests, edit the site's impact numbers, testimonials and site-wide
announcement, manage expenses and receipts, track in-kind contributions and cash or check donations, and read
activity and revenue.

It is modeled on kids-and-dragons' MCP server (`packages/server/src/mcp/` there):
spec revision **2026-07-28** over Streamable HTTP, served statelessly by
`@modelcontextprotocol/server`, with 2025-era clients (those that open with
`initialize`) served through the SDK's stateless fallback.

- **Endpoint:** `POST https://api.<domain>/mcp` (stack output `McpServerUrl` of
  `ogf-mcp-<env>`). One per environment: a staging key does nothing on prod.
- **Auth:** `Authorization: Bearer ogfmcp_…`, a key from the admin app's
  **AI assistant** page (`https://admin.<domain>/ai-assistant`) or `npm run mcp:keys`.
- **Code:** `services/mcp-api/`: `src/mcp/handler.mjs` (key, operator and origin
  checks, the SDK), `src/mcp/server.mjs` (assembly and scopes), `src/mcp/tools/*.mjs`
  (one module per area), `src/mcp/keys.mjs` (minting and checking keys),
  `src/mcp/backends.mjs` (how tools reach the services). The Lambda adapter is
  `src/handlers/mcp.mjs`. The admin app's key endpoints are `src/keys/api.mjs`
  behind `src/handlers/keys.mjs`.

## Connecting a client

**Claude Code in this repository** picks the server up from the checked-in
[`.mcp.json`](../.mcp.json) as `ogf-operator`. It holds no key: set yours in the
environment before starting Claude Code, and approve the project server when
asked.

```powershell
# Once, as a user environment variable (Windows). Paste the key at the prompt so it
# stays out of your command history, then restart Claude (the desktop app too).
[Environment]::SetEnvironmentVariable('OGF_MCP_KEY', (Read-Host 'Paste your MCP key'), 'User')
```

```bash
# macOS / Linux, in your shell profile
export OGF_MCP_KEY='ogfmcp_…'
```

It points at prod (`https://api.oliviasgarden.org/mcp`). For staging, also set
`OGF_MCP_URL` to the `McpServerUrl` output of `ogf-mcp-staging`, with a staging
key. Without `OGF_MCP_KEY` the server shows as failing to connect and nothing
else is affected. Check it with `claude mcp list`, then ask *"whoami"*.

**Anywhere else**, add it yourself:

```bash
# Claude Code, outside this repository (the same in PowerShell)
claude mcp add --transport http --scope user ogf-operator https://api.<domain>/mcp \
  --header 'Authorization: Bearer ${OGF_MCP_KEY}'
```

Keep the single quotes. Neither shell expands `${OGF_MCP_KEY}` inside them, so
the key is never a process argument and is never written to `~/.claude.json`.
Claude Code stores the reference by name and expands it from the environment
each time it connects, as it does for `.mcp.json`.

The admin app's AI assistant page shows these same steps, for Windows or
macOS/Linux, right after it creates a key.

Any client that speaks Streamable HTTP and can send a header works the same way.
Then ask, for example: *"What's pending?"*, *"Mark the Austin seed request done,
mailed today"*, *"Create a draft $18 okra tee in S/M/L"*, *"Close sign-ups for the
spring workshop"*.

## Keys

### From the admin app

The **AI assistant** page (`/ai-assistant`) lists every key (label, whose it
is, scopes, expiry, last use; never the key), creates a key, and revokes any
key. It calls `https://api.<domain>/mcp/keys` (stack output `McpKeysUrl`)
with the admin's Cognito access token:

| | |
|---|---|
| `GET /keys` | Every key, the server address, the areas, the per-admin limit, and `mintAllowedUntil` (null: sign in again before minting). |
| `POST /keys` | `{ label, scopes, days }` → `201 { key, info, serverUrl }`. The key is in this response only. |
| `DELETE /keys/{id}` | `204`, also when the key is already gone. Any admin may revoke any key. |

Errors are `{ error, message }`: `401 unauthorized`, `403 forbidden` (not an
admin, by the token's groups and by Cognito now), `403 reauth_required`,
`409 key_limit`, and `400` for a bad label, scope or lifetime.

Because a key outlives the session that made it, minting is held to more than
reading:

- **A recent sign-in.** Only a session signed in within the last 15 minutes
  (the access token's `auth_time`) may mint. Otherwise the page offers **Sign
  in again**, which signs out of the admin app and sends the person to the
  foundation's `/login?reauth=1`. That drops the foundation's stored session
  too, so the new token comes from a real sign-in. (Google sign-in may be
  renewed by the hosted UI without a password; that still counts.)
- **Only as yourself.** The key's operator is the caller (sub and username from
  the token, email from Cognito); the request body cannot name anyone else.
- **At most 5 live keys per admin**, held atomically. Each admin has five slot
  items in the keys table (`SLOT#<sub>#<n>`, holding the key id and its
  expiry). A mint claims a slot that is free or whose key has expired, in the
  same transaction that writes the key, so concurrent mints cannot get past
  the limit. Revoking frees the slot. The CLI mints through the same slots.
  Live keys minted before slots existed are adopted into slots on their
  owner's next mint (each adoption conditional on the key still existing and
  still having no slot), so they count too, and the API agrees with the
  admin page's count. A key is revoked without a slot only while it still has
  none, so a revoke that races an adoption never leaves a slot held.

`KeysFunction` is separate from the MCP server's function: it may write the
keys table, which the MCP server's role may only read, and has no other
permissions than that table and looking the caller up in Cognito.

The page derives the keys URL from the admin API's shared-domain URL
(`https://api.<domain>/admin`), as on prod. `VITE_MCP_KEYS_URL` sets it
explicitly: staging's admin build waits for the MCP deploy in the same run and
takes its `mcp-keys-url` output (the stack's `McpKeysUrl`), failing if there
is none, since staging's execute-api URLs leave nothing to derive.
Without either, the page says keys aren't available; use the CLI.

### From the command line

| | |
|---|---|
| Mint | `npm run mcp:keys -w services/mcp-api -- create --env prod --label "laptop claude" --operator you@example.org --scope all:write [--days 90]` |
| List | `npm run mcp:keys -w services/mcp-api -- list --env prod` (label, operator, scopes, expiry, last use; never the key) |
| Revoke | `npm run mcp:keys -w services/mcp-api -- revoke --env prod <id>`. The next request with it is refused. |

Run with your AWS credentials against the environment's keys table (the
`McpKeysTableName` output of `ogf-mcp-<env>`; `--table` overrides it). The CLI
can mint for any admin; the admin app only for the signed-in admin. No MCP tool
can mint a key, and a key cannot mint another: the keys endpoints accept only a
Cognito session.

**A key acts as an operator.** From the admin app that is whoever mints it. With
the CLI, `--operator` names an admin user by email; the CLI finds them in the Cognito user pool and refuses anyone not in the `admin` group.
On **every** request the server checks the key's row (so revoking is immediate)
and then asks Cognito whether that person is still an admin (so removing someone
from the admin group switches off all their keys at once; if Cognito cannot
answer, the request is refused). Every change a tool makes is recorded in the
owning service as that person, exactly as if they had used the admin app.

A key is `ogfmcp_<id>.<secret>`, shown once. The row keeps the SHA-256 of the
secret, the scopes, the operator, the expiry (90 days by default, at most 366) and
when it was last used. Expired, revoked, unknown and wrong keys are all refused
the same way.

## Scopes

A key is granted per area: `store`, `workshops`, `content`, `queues`, `reports`,
`expenses` (which also covers in-kind gifts and offline donations) and `partners`, each `:read` or `:write` (`all:read` / `all:write` grant every area). With
`<area>:write` a key gets every tool in that area; with `<area>:read` only the
tools annotated `readOnlyHint`. A tool a key may not use is never registered: it
is absent from `tools/list`, and calling it is an unknown-tool error.

## Tools

| Tool | Area | What it does |
|---|---|---|
| `whoami` | every key | The key's label, scopes, expiry and its operator's email. |
| `list_store_products` | `store:read` | Every product, drafts and archived included, as compact rows; filter by status or search. |
| `get_store_product` | `store:read` | One product in full, by id or slug. |
| `list_store_orders` | `store:read` | Orders, newest first (up to 500 returned), filtered by payment and fulfillment status before the limit; `total` counts every match. |
| `set_store_order_fulfillment` | `store:write` | Mark a paid order fulfilled, shipped or delivered, or back to unfulfilled. Safe to repeat. |
| `create_store_product` | `store:write` | Add a product (and its Stripe product and price). Starts as a draft. |
| `update_store_product` | `store:write` | Change only the given fields; images, options and everything else are kept. |
| `archive_store_product` | `store:write` | Take a product out of the store (archived, restorable). |
| `request_product_image_upload` / `complete_product_image_upload` | `store:write` | A presigned URL to PUT a photo to, then start its processing. |
| `list_workshops` / `get_workshop` / `list_workshop_signups` | `workshops:read` | Workshops with sign-up counts; one workshop; who signed up. |
| `create_workshop` / `update_workshop` | `workshops:write` | Add a workshop; change only the given fields (open or close sign-ups, mark past). |
| `delete_workshop` | `workshops:write` | Permanently delete; the slug must be passed to confirm. Prefer status `past`. |
| `request_workshop_image_upload` | `workshops:write` | A presigned URL for a cover image; set the returned `s3Key` as `image_s3_key`. |
| `get_impact_metrics` / `get_testimonials` | `content:read` | The site's impact numbers and testimonials. |
| `set_impact_metrics` / `set_testimonials` | `content:write` | Replace the whole list (get it first, send it back changed). |
| `get_site_announcement` | `content:read` | The announcement at the top of every page of the public site: on or off, message, optional link. |
| `set_site_announcement` | `content:write` | Turn it on or off and set its message (at most 280 characters) and optional link (a site path or https). Replaces the whole announcement; turning it off keeps the message. |
| `list_donor_bees` | `queues:read` | List pending (default) or cut acrylic bee signs, oldest first. |
| `set_donor_bee_status` | `queues:write` | Set a sign's status to `cut` or `pending` by ID. |
| `whats_pending` | `queues:read` | Pending donor bees, open seed requests, bulk mail batches in progress, okra photos to review, API access requests to decide: counts and the few waiting longest. With `expenses:read` or `expenses:write` too, also in-kind and cash or check donors of $250 or more still owed a written acknowledgment. |
| `list_seed_requests` / `list_okra_submissions` / `list_api_access_requests` | `queues:read` | Each queue by status. Seed requests list newest first, or `order: "oldest"`. |
| `review_seed_requests` | `queues:read` | Checks recent requests for fakes: failed address checks, the same email, address or IP on several requests, busy networks, disposable emails, bursts; plus where they came from. See "Verifying seed requests". |
| `mark_seed_request_done` | `queues:write` | Seeds sent: counts the packet and, as the admin app does, pins it on the public map (see "Seed request pins"). Optional `actual_cost_cents` records what mailing it really cost. |
| `list_seed_waitlist` | `queues:read` | The optional seed request waitlist in release order (first come, first served; donations never change it), with positions and whether it is on. |
| `set_seed_waitlist_enabled` | `queues:write` | Set `enabled` to true or false for new mailed requests only. Returns `previousWaitlistEnabled`, `waitlistEnabled`, `changed` and the current waitlist `total`. If the count lookup fails, `total` is `null` and the settings result remains confirmed. Repeats leave the audited settings version unchanged. |
| `release_seed_waitlist` | `queues:write` | Move the oldest waitlisted requests into the open queue, through a named request (`through_id`, safe to retry) or the next `count`. |
| `list_bulk_mail_batches` / `get_bulk_mail_batch` | `queues:read` | Batches of seed requests mailed together: packets and envelopes ready, the requests set aside and where each stands. See "Mailing seeds in bulk". |
| `record_bulk_mail_progress` | `queues:write` | "I have 500 in seed packets", "300 in envelopes": sets (or adds to) the counts of the batch being prepared, starting one if none is. Marks nothing sent. |
| `get_seed_batch_readiness` | `queues:read` | Open mail counts by tier, available counts, default batch size and duplicate requests with keeper IDs. |
| `close_bulk_mail_batch` | `queues:write` | Done preparing: sets aside the oldest eligible mail requests (as many as envelopes, else packets, or a `count`) and returns the mailing list as a CSV file for a nonprofit mail shop. They stay open. |
| `export_bulk_mail_addresses` | `queues:read` | A closed batch's mailing list again. |
| `mark_bulk_mail_batch_sent` | `queues:write` | The batch went in the mail: marks each request in it done, as `mark_seed_request_done` would (packet count, cost, city-level map pin). Safe to repeat. |
| `cancel_bulk_mail_batch` | `queues:write` | Drop a batch not yet marked sent; its requests go back to the open queue. |
| `add_seed_request_map_pin` | `queues:write` | Pin a done request that has none: one done before pins existed, or whose city could not be found. |
| `cancel_seed_request` / `reopen_seed_request` | `queues:write` | Close an open or waitlisted request without sending; move back to open (undoing "done" un-counts it and removes the pin; one cancelled from the waitlist goes back to its place there). |
| `list_seed_handouts` | `queues:read` | Packets handed out in person with no seed request, between two inclusive dates, with the active packet total. See "Seed hand-outs". |
| `record_seed_handout` | `queues:write` | Record packets handed out in person (market table, event, neighbour): counts them and, with a city, pins it on the public map. |
| `void_seed_handout` | `queues:write` | Void a hand-out while keeping its history: un-counts its packets and removes its pin. |
| `review_okra_submission` | `queues:write` | Approve onto the map, or deny with a reason. |
| `decide_api_access_request` | `queues:write` | Approve or deny Good Roots Network API access. |
| `list_expenses` | `expenses:read` | List expenses between two inclusive dates, with the active total in cents. |
| `get_expense_receipt` | `expenses:read` | Return an image or embedded PDF, including for voided expenses. |
| `record_expense` | `expenses:write` | Save a purchase with an optional receipt. |
| `attach_expense_receipt` | `expenses:write` | Add a missing PDF or image to an active expense by ID. |
| `void_expense` | `expenses:write` | Void an expense while keeping its history and receipt. |
| `list_in_kind_contributions` | `expenses:read` | In-kind gifts received between two inclusive dates, with active totals in cents overall and by category; `unacknowledged_only` lists donors still owed a written acknowledgment. |
| `record_in_kind_contribution` | `expenses:write` | Save donated goods, services or use of facilities at fair market value, with how the value was determined. |
| `acknowledge_in_kind_contribution` | `expenses:write` | Record the date the donor was sent a written acknowledgment (once per contribution). |
| `void_in_kind_contribution` | `expenses:write` | Void a contribution while keeping its history. |
| `list_offline_donations` | `expenses:read` | Cash, check and other money gifts received by hand or in the mail between two inclusive dates, with the active total in cents; `unacknowledged_only` lists named donors still owed a written acknowledgment. |
| `record_offline_donation` | `expenses:write` | Save a money gift received by hand or in the mail. It counts as donation income in `get_revenue`. |
| `acknowledge_offline_donation` | `expenses:write` | Record the date the donor was sent a written acknowledgment (once per donation). |
| `void_offline_donation` | `expenses:write` | Void a donation while keeping its history. |
| `list_partners` / `search_partners` / `get_partner` | `partners:read` | Partners by type, status, source or follow-up due; find one; everything about one, private contact details included. See "Partners". |
| `get_partner_report` | `partners:read` | Counts by status and type, packs, signs, listings verified both ways, active satellite growers and follow-ups due. |
| `create_partner` / `update_partner` | `partners:write` | Add a partner (refused if it may be a duplicate, unless `allow_duplicate`); change only the given fields. |
| `set_partner_status` / `set_partner_followup` | `partners:write` | Move a partner along, keeping its status history; set or clear the next follow-up. |
| `log_partner_outreach` | `partners:write` | Record an email, call or visit, either direction, with an optional next step and follow-up. |
| `record_partner_pack` / `record_partner_sign` / `record_partner_listing` | `partners:write` | Seed packs with their contents; the garden sign; website listings each way. |
| `record_satellite_commitment` | `partners:write` | What a satellite grower agreed to grow in a year, and what came back. |
| `set_partner_public_permission` | `partners:write` | The public name, text and map pin a partner approved, or taking them down. |
| `get_dashboard_stats` / `list_activity` / `get_revenue` | `reports:read` | Dashboard numbers, the activity feed, revenue by day, week or month (cash and check gifts separately, as `donationOfflineCents`). |
| `get_pay_it_forward_report` | `reports:read` | The gift asked for after a seed request: eligible requests (a gift ref was issued; not proof it was seen), requests that opened checkout, eligible-request conversion, checkout completion, average gift, gross and net (refunds and Stripe fees off; estimated fees labelled), revenue per request, by self-reported channel. Cohort (by request date) and settlement (by payment date) totals. Aggregates only. |
| `get_sponsorship_report` | `reports:read` | Seed program sponsorships (#456) apart from request-associated and ordinary gifts, so nothing is counted twice: settled gross, refunds, fees (estimated ones labelled), net, counts by status, pending delayed gifts, individual vs organization, anonymous and recognition-consent counts, backend checkout completion, and estimated funded packet equivalents at the current packet cost (an estimate, not people or families helped). Sponsorship is a reporting category, not a restricted fund. Aggregates only. |
| `get_seed_fulfillment_report` | `reports:read` | Seed mailing costs (#455): received, fulfilled, outstanding and waitlisted requests; estimated incurred cost (actuals where recorded), outstanding committed and waitlisted (uncommitted) cost; net seed program revenue (pay it forward plus sponsorships, split by kind; ordinary donations excluded), coverage and funding gap; the current budget month with a labelled projection, remaining budget and thresholds. By day, week or month in the budget time zone. Aggregates only. |
| `estimate_seed_mailing_cost` | `reports:read` | What mailing N packets is estimated to cost, now or under the cost in effect at a past date. |

Writes that the services make idempotent (store products) take an optional
`idempotency_key`; reuse it when retrying the same change.

### Expenses and receipts

In the admin app, create a key with **Expenses, receipts and in-kind gifts** set to read or
write. Existing keys keep the scopes they had at creation, including keys
originally minted with `all:write`. Check `whoami` for `expenses:read` or
`expenses:write`. Reports access alone does not grant access to receipts.

For example, “Record $24.50 for acrylic sheets on March 10, 2026” uses
`record_expense` with these arguments.

```json
{"id":"7912cfa7-47da-4c62-b33f-1bb0248298ba","entry_date":"2026-03-10","description":"Acrylic sheets","amount_cents":2450}
```

Generate a new UUID for each purchase. If a call times out, retry with the
same ID and identical fields. An ID conflict means you should check the
original date with `list_expenses` before entering anything else. Use
`from` and `to` as YYYY-MM-DD and `status` as `active` (default), `voided`
or `all`. The list excludes income and its total excludes voided entries.

Use `record_expense` with an optional `receipt`, or look up an active expense
with `hasReceipt: false` and call `attach_expense_receipt` with its `id` and
`receipt`. Send the raw base64 of a PDF, JPEG, PNG or WebP file up to 2 MiB
decoded, without a data URL prefix. Images must decode within 16 megapixels
across all frames. PDFs must be readable, unencrypted and
contain at least one page. The client must supply the file contents.
The server cannot read paths on your device. The admin ledger also offers
a file picker and resizes uploaded images to JPEG.

Each expense has one receipt. Retrying an attachment with identical bytes
succeeds. A different file cannot overwrite it. Only fetch a receipt by ID
when needed, since its contents enter the conversation. Images return as MCP
image content and PDFs as embedded binary resources. Clients without PDF
support can use the admin ledger's download link.

To correct an amount, date, description or receipt, confirm the original ID
and accounting date, then call `void_expense` with `id` and `entry_date`.
Voids are permanent. Verify the void before recording a replacement with a
fresh UUID. Set `receipt_from_id` to the original ID to reuse its receipt,
or provide a new `receipt`. These are separate writes. If the replacement
fails, retry that step with the replacement UUID.

### In-kind contributions

In-kind contributions are non-cash gifts: **goods** (items), **services**
(donated professional work), **facilities** (use of space or equipment) or
**other**. Money is not recorded here: card donations come from the payment
systems, and cash and checks go in `record_offline_donation`. The tools belong to the `expenses` area (**Expenses, receipts
and in-kind gifts** in the admin app), so any key with `expenses:read` can list
them and `expenses:write` can record, acknowledge and void them. In the admin
app they are on the **Finance** page, under the manual ledger.

For example, “Rio Farm Supply donated twenty bags of compost on March 1, worth
$240 by their invoice” uses `record_in_kind_contribution`:

```json
{"id":"5b0d6f4e-2c1a-4f7e-9a3b-8d2e6c1f0a47","received_date":"2026-03-01","donor_name":"Rio Farm Supply","donor_email":"orders@example.org","category":"goods","description":"Twenty bags of compost","value_cents":24000,"valuation_basis":"Donor invoice"}
```

Value is fair market value in cents; `valuation_basis` records how it was
determined (invoice, retail price, comparable hourly rate), which an auditor or
Form 990 Schedule M preparer will ask for. Like expenses, a contribution is
immutable: retry with the same UUID and identical fields, and correct one by
voiding it with `void_in_kind_contribution` and recording a new UUID.

Donors of $250 or more need a written acknowledgment for their own taxes. Use
`list_in_kind_contributions` with `unacknowledged_only: true` to find who is
still owed one, and `acknowledge_in_kind_contribution` with the date it was
sent. `whats_pending` also lists them under `in_kind_acknowledgments` (count,
oldest first, plus how many smaller gifts are unacknowledged), looking back to
January 1 of last year so last year's gifts stay visible through tax season.
That section appears only for keys that also have expenses access, because it
carries donor names and emails. The date is set once; repeating it succeeds, a different date is a 409.

The admin API endpoint is `GET /admin/finance/in-kind?from=&to=` (returns
`{ contributions }`) and `PUT /admin/finance/in-kind` with a contribution, or
`{ id, action: "acknowledge", acknowledgedOn }`, or `{ id, action: "void" }`.

### Offline donations

Offline donations are money given by hand or in the mail: `cash`, `check` or
`other`. Donations made online by card are recorded automatically, so never enter
them here. The tools belong to the `expenses` area, like in-kind gifts.

For example, “Pat Example mailed a $250 check, number 1042, on March 1” uses
`record_offline_donation`:

```json
{"id":"7d1e8c52-93b4-4f0a-8e6d-2b5c9a7f1e30","received_date":"2026-03-01","amount_cents":25000,"method":"check","check_number":"1042","donor_name":"Pat Example","donor_email":"pat@example.org"}
```

`check_number`, `donor_name`, `donor_email` and `note` are optional; leave out
`donor_name` for an anonymous gift. The date cannot be in the future. Records are
immutable: retry with the same UUID and identical fields, and correct one by
voiding it with `void_offline_donation` and recording a new UUID.

`get_revenue` counts active offline donations in `donationOfflineCents`, apart
from online gifts (`donationOneTimeCents`, `donationRecurringCents`), and in
`totalCents`, on the Central-time day they were received. Income typed into the
admin app's manual ledger is not in that report and the Finance page adds it on
top, so record each gift in one place only. Offline donations carry no Stripe fee
and are not in the pay-it-forward, sponsorship or seed fulfillment reports.

Named donors of $250 or more need a written acknowledgment, tracked as for
in-kind gifts: `unacknowledged_only`, `acknowledge_offline_donation`, and
`offline_donation_acknowledgments` in `whats_pending` (for keys that also have
expenses access). Anonymous gifts are never listed as owed one.

The admin API endpoint is `GET /admin/finance/offline-donations?from=&to=`
(returns `{ donations, totalCents }`, voided donations listed but not totalled)
and `PUT /admin/finance/offline-donations` with a donation, or
`{ id, action: "acknowledge", acknowledgedOn }`, or `{ id, action: "void" }`.

### Partners

Seed packs, signs, listings and satellite growing are tracked per partner. Money
donors stay in the donor records, and in-kind gifts in `record_in_kind_contribution`;
`seed_donor` is for people who gave seed. Keys keep the scopes they had at
creation, including `all:write` keys, so mint a new key to use the partner tools.

**Private and public.** Contacts, addresses, notes and outreach are private.
The website reads one database view, `public_partners`, which has no private
column and alone decides who appears. A partner appears only when all of these hold:

- Permission for the partners page or the map is recorded, with the date, who
  gave it, and `exact_text_approved: true` for exactly the public text sent.
- The status is `listed` or `active_satellite`, or they agreed to be shown
  sooner. `declined`, `paused` and `inactive` partners are always hidden.
- They are not a `for_profit_resource_sharer`, as their type or a tag.

The map pin follows from that permission, so no tool adds one separately. It
marks the city, rounded to about a kilometer, unless the partner approved their
exact location. Public pages are cached for five minutes, so a change can take
that long to show.

**Retries.** Creating a partner and logging outreach or a pack need a fresh UUID
from the caller. Retry with the same one and nothing is saved twice.

**Counts.** In the report, a partner counts under its primary type and each tag,
as the `type` filter matches, so the types can add up to more than the total.
`follow_up: this_week` lists what the report counts as due this week; `week` adds
what is overdue.

The admin app's **Partners** page uses the same endpoints, under
`/admin/partners`: `GET` and `POST` there, `GET /report`, `GET /export` (CSV),
`GET` and `PUT /{id}`, then under `/{id}`: `POST /status`, and `PUT` for
`/follow-up`, `/outreach/{uuid}`, `/packs/{uuid}`, `/sign`, `/listing`,
`/satellite/{year}` and `/public`. The public reads are `GET /partners` and
`GET /partners/map` on the web API.

### Seed request pins

`mark_seed_request_done` places the public "seeds sent" pin the way the admin
app's **Mark done** does. When the requester may have a pin (the okra API's
`pinVisibility`), it looks up their location using the admin app's rules
(`src/mcp/seed-pins.mjs`, after `apps/admin/src/services/seed-pin-geocoder.ts`):
a mailed request is located from city, region, postal code and country only,
never its street lines, name or email. A street is looked up only for an
in-person exchange an admin gave a map address. Nothing is looked up for a
request told it would get no pin, or when the caller passes `map_location`.

The lookup uses **Amazon Location Service** (Geo Places `Geocode`, through the
function's IAM role), not the public Nominatim the admin app calls from the
browser. Nominatim's [usage policy](https://operations.osmfoundation.org/policies/nominatim/)
allows at most one request per second across the whole application and
expects bulk users to cache. A server that agents call in parallel can't
safely share that budget with the admin app, so the MCP server sends Nominatim
nothing.
- **Storage use:** requests set `IntendedUse: "Storage"`, which Amazon
  Location's terms require because the okra API stores the pin's coordinates.
- **Load:** within a container, identical lookups share one call and are
  cached, and calls run one at a time. Marking a batch of requests from one
  town costs a single lookup. A failed call isn't cached, so it is retried
  next time.

The result's `map_pin` says what happened: `placed`, or a `reason` (no pin was
promised) or a `warning` (the city could not be found). In that last case the
seeds are still recorded as sent, and `add_seed_request_map_pin` adds the pin
later, with a lookup or a given `map_location`.

The okra API lists seed requests newest first. For `whats_pending` and
`order: "oldest"`, the tools read the total and fetch the last pages, so the
requests waiting longest come first.

### Seed hand-outs

Packets the operator gives out in person, with no seed request behind them, are
recorded with `record_seed_handout`. For example, "I handed out 40 packets at
the McKinney farmers market on December 5":

```json
{"id":"8f1c2a4e-6b3d-4c9f-8a21-5d7e9b0c3f16","handed_out_on":"2026-12-05","packets":40,"description":"Farmers market table, McKinney","city":"McKinney","region":"TX"}
```

Never record recipients' names or contact details. If the person filed a seed
request, use `mark_seed_request_done` instead, or the packet is counted twice.
Like expenses, a hand-out is immutable: retry with the same UUID and identical
fields, and correct one by voiding it and recording a new UUID.

| Figure | Hand-outs |
|---|---|
| Public "seed packets sent" (`seed_packets_sent` in `GET /okra/stats`) | Included |
| `get_dashboard_stats` | In `seedPacketsDistributed`; on their own in `seedPacketsHandedOut` |
| `get_seed_fulfillment_report` | On their own in `handedOut` and added to `packetsDistributed`. Not in received, fulfilled, incurred cost, budget or projection |
| `get_pay_it_forward_report`, `get_sponsorship_report`, `estimate_seed_mailing_cost` | Not included: they are about requests, gifts and mailing capacity |
| `get_impact_metrics` | Not included: those numbers are typed in by hand |

With a city, the hand-out gets the same anonymous city-level pin an in-person
request can have, looked up as described under "Seed request pins". If the
lookup or the pin fails, the packets still count and `map_pin` says so; repeat
the call with the same UUID to add the pin.

The okra admin API endpoints are `GET /admin/seed-handouts?from=&to=`,
`POST /admin/seed-handouts` and `POST /admin/seed-handouts/{id}/void`
(`services/okra-api/openapi.yaml`). Deploy okra-api before mcp-api.

## Mailing seeds in bulk

When there are more seed requests than one sitting can mail, send them in
batches (okra API `/admin/requests/bulk-mail`,
`services/okra-api/src/services/bulk-mail-batches.mjs`):

1. **Prepare.** Tell the assistant how far along you are: *"I have 500 in seed
   packets"*, *"300 are in envelopes"*, *"50 more envelopes"*.
   `record_bulk_mail_progress` keeps those counts on the batch being prepared
   (it starts one the first time). Totals are set, so saying the same total
   twice changes nothing; "more" adds.
2. **Close.** *"I'm done with this batch."* `close_bulk_mail_batch` sets aside
   the oldest eligible requests, as many as there are envelopes (else
   packets, or a count you give), and returns a mailing list to hand to a
   nonprofit mail shop (see below). Requests already in another batch,
   in-person and waitlisted requests, and duplicate households are passed over.
   Open reservations take priority over age. Only open requests count, so review
   duplicates before sending. The first close fixes `tiers` for retries. Omit
   them to resume or provide the same set. A different set returns HTTP 400.
   `passedOver.tiers` counts unreserved requests excluded by tier. The
   `duplicates` count covers holds within the selected tiers. Defaults are
   `ready` (verified US) and `corrected` (US mismatch or uncertain with a
   usable match). Explicitly include `risky` (failed or unusable matches),
   `unchecked` or `international` as needed. International selection adds
   Country to every CSV page and prevents recording USPS nonprofit terms. If there are fewer open requests
   than envelopes, `shortfall` says so. The requests are **still open**.
3. **Sent.** *"Batch sent."* Only now does `mark_bulk_mail_batch_sent` mark each
   request in it done, through the same path as `mark_seed_request_done`:
   packet count, cost snapshot and a city-level map pin where the requester may
   have one. Requests cancelled since the batch closed are skipped and listed.

The mailing list (`services/okra-api/src/services/mailing-list.mjs`) is a CSV
file, with a suggested file name, in the shape mail shops import: one row per
piece, oldest request first, with the columns `Seq, Record ID, Full Name,
First Name, Last Name, Address 1, Address 2, City, State, ZIP, ZIP+4`. States
are two-letter USPS codes ("Texas" becomes `TX`), the ZIP and ZIP+4 are
separate text columns (leading zeros kept), lines end in CRLF, and `Record ID`
matches the shop's output back to the request. First and last name are split
from the one name field on a best-effort basis; Full Name is what was entered.
`issues` lists rows the shop may need to fix (state or ZIP not recognised, or
the address check failed), and `notes` warns when the batch is under the USPS
Marketing Mail minimum of 200 pieces. The shop still CASS-certifies,
NCOA-updates and presorts the list.

While a batch holds a request, `mark_seed_request_done` (and the admin app's
**Mark done**) refuses it, so nothing is mailed twice: mark the batch sent,
cancel the batch, or cancel and reopen the request to take it out first. A
request taken out of a batch never rejoins that batch; if it is taken out
while the batch is still closing, its place stays used and the export lists it
under `excluded`, so the batch mails one fewer piece than it set aside.

A batch can be cancelled until it is marked sent; its requests go back to the
open queue in their place. Reopening a request that was sent in a batch takes
it out of that batch, so it can join the next one.

Membership is kept on the batch (`requestIds`) and on each request
(`bulkMailBatchId`), and a request joins in one transaction that writes both:
the request must be open and in no batch, and the batch must still be closing
with room. So two batches (or two closes of one batch) never share or overfill,
and nothing joins a cancelled batch. Marking a batch sent only handles
requests still in it. Closing, sending and cancelling work a few seconds at a
time; the tools call the okra API again until it finishes, and if a big batch
outlasts one call they return `complete: false` and say to call again. All are
safe to repeat.

## Verifying seed requests

Every seed request row (`list_seed_requests`, `review_seed_requests`) carries
two things recorded for review:

- **`addressCheck`**: whether the mailing address exists. After a mailed
  request is stored, the okra API's `SeedRequestAddressCheckFunction` looks the
  address up with Amazon Location (`services/okra-api/src/services/address-check.mjs`)
  and records one of:
  - `verified`: this exact house number and street (the same words in the
    same order), a match score of at least 0.9, and agreeing postal code and
    state.
  - `uncertain`: nothing disagrees, but the match isn't exact enough to call
    verified. The street only partly matches (`street_partial`: words
    reordered, added or left out, like a missing "North"), the house
    number's place on the street was estimated (`interpolated`, common for
    real addresses), the match scored low (`low_score`), or a field to
    compare was missing on either side, the score and house number included
    (`unconfirmed`).
  - `mismatch`: an address was found, but its house number, street, postal
    code or state disagree.
  - `street_not_found`: only the street, town or postal code matched.
  - `not_found`: nothing matched.

  US addresses get USPS delivery point data from Google Address Validation
  (CASS mode) instead when its key is configured (`provider: 'usps'` on the
  result). There, `verified` needs USPS to confirm the delivery point. A
  missing or unrecognized apartment or unit (`unit_missing`,
  `unit_unconfirmed`), an address USPS lists as vacant (`vacant`) or as
  no-stat, not receiving delivery (`no_stat`), or one USPS didn't run DPV on
  (`unconfirmed`) is `uncertain`, and an address USPS can't deliver to is
  `not_found` (`undeliverable`). A USPS correction of a deliverable
  address is kept in `matchedComponents` and used as the mailing address.

  `issues` names every reason. A different city alone is listed there but
  isn't a mismatch: the lookup often names the incorporated town or
  neighbourhood where people write their mailing city.
  Null until checked and for in-person requests. Requests from before the
  check existed are checked with
  `npm run seed-requests:check-addresses -w services/okra-api -- --table <SeedRequestsTableName>`
  (the output of `ogf-okra-<env>`; `--status all`, `--force`, `--dry-run`).
- **`source`**: where the request came from (`services/okra-api/src/services/submission-context.mjs`).
  The site records the first external page that sent the visitor in that tab
  (origin and path only), the landing page, UTM tags and the page the form was
  sent from; the server adds `ipHash` (a keyed hash: equal for the same IP, not
  reversible), `ipNetwork` (the /24 or /48), the user agent and, when the edge
  supplies it, `ipCountry`. The request record never holds the raw IP. (The
  existing per-IP rate limiter, separately, keys a counter row by the raw IP
  for its one-hour window.) Null for requests made before this was recorded.

`review_seed_requests` (default: open requests from the last 7 days) turns
these into counts, duplicate groups (`email`, `address`, `ip`), busy networks
(3+ requests from one /24), failed or weak address checks, a source breakdown (referrers, UTM sources, landing
pages, IP countries, "heard about us"), requests by state, day and UTC hour,
and a `flagged` list with reasons. A flag is a reason to look, not proof. Ask,
for example: *"Review this week's seed requests. Which look fake, and where is
the surge coming from?"*, then cancel what you agree with by id.

## How tools reach the services

The MCP function holds no database connection and no business rules. Each tool
invokes the **owning service's existing API Lambda** directly (IAM
`lambda:InvokeFunction`) with an API Gateway REST proxy event built in
`backends.mjs`. The event carries the authorizer context that service's own
authorizer attaches for an admin — `userId`/`isAdmin` for admin-api, store-api
and grn-api, `sub`/`groups` for the okra admin API — with the key's operator in
it, plus an `x-correlation-id` that is also returned to the MCP client.

So a tool runs exactly the code path an admin-app click does: the same
validation, idempotency, audit rows, Stripe calls and domain events. There is no
second implementation to drift.

| Service | Function (stack output) | Used for |
|---|---|---|
| admin-api | `ApiFunctionArn` of `ogf-admin-<env>` | products, product images, workshops, impact metrics, testimonials, site announcement, activity, revenue |
| okra-api | `AdminApiFunctionArn` of `ogf-okra-<env>` | seed requests, okra submissions, dashboard stats |
| store-api | `ApiFunctionArn` of `ogf-store-<env>` | orders |
| grn-api | `ApiFunctionArn` of `ogf-grn-<env>` | API access requests |

Only an IAM principal allowed to invoke a function can deliver such an event:
through API Gateway, `requestContext.authorizer` is written by API Gateway itself
and a client cannot set it. store-api has no authorizer and verifies its bearer
token in the handler, so it now also honors an authorizer context when one is
present (`services/store-api/src/services/auth.mjs`), as the other three do.

### What a tool returns

Whatever a tool returns goes into the model's context. The queue tools return
what supporters wrote — names and mailing addresses for seed requests — because
the operator needs them to send seeds; that is why they need an operator's own
key and `queues:read`. Lists of products and workshops return compact rows.

## Deploying

Apply admin-api migrations `0041_expense_receipts.sql`, `0042_in_kind_contributions.sql` and `0044_offline_donations.sql` before deploying the updated admin API, then deploy the admin app and MCP server.

`services/mcp-api/scripts/deploy.sh` reads the four function ARNs from their
stacks' outputs and deploys `ogf-mcp-<env>`, so it runs after them: the
`deploy-mcp-backend` job in `deploy-main.yml`, and `deploy-staging-mcp` in PR
staging validation. With a domain configured the server is mapped to
`https://api.<domain>/mcp` on the shared API domain.

The keys table belongs to the stack. Deleting or replacing the stack deletes it,
which revokes every key: that fails safe, and new keys are minted the same way.
A first create that fails leaves the stack in `ROLLBACK_COMPLETE`; the deploy
script deletes such a stack (it holds nothing) and creates it again.

## Testing

- Unit tests: `npm --workspace services/mcp-api test` — keys, event building, the
  endpoint end-to-end through the SDK with fake services, scopes, merge-updates.
- API tests: `postman/collections/Operator MCP`. The Auth folder (every request
  without a live key is refused the same way) runs on every staging validation.
  The Tools folder runs only when `mcpKey` is set to a live staging key. The
  Keys folder pins that the admin app's key endpoints refuse every request
  without an admin session and answer CORS preflights. In staging validation
  it also runs the real admin flow: CI signs its CI admin in through okra's
  `CiAuthTokenFunction` just before the run (a fresh Cognito sign-in), then
  lists keys, mints a one-day read-only key, calls whoami and tools/list with
  it, revokes it, and checks the revoked key is refused. `requireAdminFlow=true`
  makes a missing token a failure rather than a skip.
- Key limit under concurrency: `test/dynamo-keys.test.mjs` races mints against
  `DynamoKeyStore` with a DynamoDB double that interleaves requests and applies
  condition expressions and transactions atomically.
- Admin app: `apps/admin/src/pages/McpKeysPage.test.tsx` (minting, the one-time
  key, re-sign-in, limits, revoking, setup steps).

## Donor bee signs

Run web-api migrations through `0013_bee_settlement_order.sql` before deploying the
updated donation form, okra-api and mcp-api. Ask “Which donor bees still need
laser cutting?” or “I cut Ada's bee. Mark it cut.” Confirm the ID when names
match. Repeating a cut preserves its timestamp. Reopening clears it. Refresh
page one after updating a batch.

Reconcile historical signs against the garden before cutting. Only paid gifts
with a positive balance qualify. Use the requested dedication, falling back to
the donor name on older named gifts without one. Repeat gifts with matching
inscriptions and donor email share a bee. Sponsorships require public recognition
consent and use the organization or donor name. Anonymous sponsors are excluded.

Anonymous gifts use the dedication exactly as entered after trimming. A blank
gets a randomly assigned name like “Anonymous • Bumble McShy”. The old form
submitted “Anonymous donor” for blanks, so historical anonymous gifts with
that exact text are treated as blank. The updated form distinguishes an explicit
“Anonymous donor” from a blank. Each anonymous checkout has its own bee even
when nicknames match. Renewals use the original subscription inscription.
