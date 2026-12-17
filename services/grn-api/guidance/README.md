# First-garden host contract

[The first-garden plan](plans/first-garden.json) supplies the prompts and reply vocabulary. The [reference functions](first-garden.mjs) and [tests](../functions/tests/guidance-plans.test.mjs) specify the rules for the runtime (#482) and progress API (#471). Both consumers must apply these rules before recording or deriving completion.

## Runtime (#482)

The runtime host is [services/grn-agent](../../grn-agent/README.md). The turn loop that applies these rules on it is #473.

1. Treat the replies returned by nextStep as candidates. Use repliesForTurn to hide confirmation until the host has summarized a valid proposal. A normal answer only proposes a value. A blocked answer, a help request, or a date-entry request clears any pending proposal and keeps the objective open.
2. Normalize free text to the same facts as chips. For an objective with propose actions, only their stable values qualify. For other text fields, establish a concrete answer to the prompt before summarizing it. Ask a follow-up if uncertain.
3. Bind the summary to the grower, session, plan, objective, exact captures and current progress revision. Accept a confirmation chip or explicit yes only in response to that current summary. A changed answer or context invalidates it. Never treat model output as confirmation.
4. Send only the confirmed values to #471. Keep incomplete work visible on resume. If a required objective was skipped or marked n/a, offer to revisit it rather than inferring completion from an empty next step.

## Progress API (#471)

All eleven objectives are required for their milestone. Store skipped and n/a as distinct responses. Neither satisfies a required objective. Use validProposal to validate a done capture against the current grower's progress on write and when recomputing milestones. Ignore model claims and derivedFrom hints. A changed crop or starting method invalidates a mismatched planting window.

A confirmed plantingWindow has the following shape.

```json
{
  "crop": "Tomatoes",
  "method": "indoor-sow",
  "start": "2027-03-08",
  "end": "2027-03-15"
}
```

Use local calendar dates including the year, without UTC conversion. Omit end for one date. The crop and method must match the confirmed choices. Methods are direct-sow, indoor-sow and transplant. Ask for the year or dates if missing. Leave unknown dates open. On resume show the saved dates and ask the grower to revisit a missed window before suggesting action. An indoor sowing date never stands for a transplant date. Indoor starts still require transplanting to complete plant-crop.

## Reopening required work (#471 and #482)

- The public PUT still accepts only done, skipped and n/a. After checking the request ID and progress revision, #471 replaces the targeted answer, then applies recomputeProgress in dependency order. A done answer requires a valid confirmed capture and met prerequisites. Clear old captures on skip or n/a.
- A crop or method change makes an incompatible window open immediately. Clear its captures and reset completed objectives in every milestone whose prerequisites are no longer met. Reopening planting also clears the moisture check. Independent answers in the same milestone stay intact. Recompute milestone flags and plan completion in the same conditional transaction as the answer and request ID. A replay returns the prior result without resetting newer answers or repeating events.
- Open is an internal reset with an empty capture and the write timestamp. Replace the record outright so merging captures cannot resurrect stale dates. Return the new revision and current statuses on reads. Never restore downstream answers automatically when the prerequisite becomes true again.
- #482 discards pending summaries on a revision change and passes steeringProgress of the latest API snapshot to nextStep. This view reopens required skipped and n/a answers for prompting while preserving their recorded statuses in #471. A fresh explicit confirmation uses the normal done PUT. The model cannot clear or reconfirm answers on its own.

## Optional Okra Project invitation (#486)

At the first crop selection prompt, #482 calls firstGardenSeedOffer from seed-offer.mjs alongside the host-filtered objective replies. Use the current grower's access token, the configured Okra API base URL, the correlation ID and a durable opaque turn ID. Retry a lost response with the same turn ID. Use a new ID on later turns. Never expose the token or the lookup to model tools. Pass the beforeTurn abort signal to the helper. The API reserves a 60-second lease. A failed model call, timeout or disconnected socket must not acknowledge presentation. After the lease expires a new turn can claim the offer. Keep the turn ID with the invitation and discard stale responses after timeout.

After #472 renders the invitation or prior-request message, send a display receipt to #482. Call acknowledgeSeedOffer with that turn ID and a fresh request signal. Retry a lost acknowledgement with the same ID. A 409 means another turn owns the invitation. Deduplicate display by turn ID and retain the receipt until acknowledged. Only acknowledged delivery permanently hides the offer, including after dismissal. A receipt lost before reaching the server can permit redisplay after the lease expires.

Both request-history indexes are eventually consistent. A zero count is advisory. Never tell a grower they have no request. Recheck history on each pending retry. During rollout wait for email-createdAt-index to become ACTIVE before enabling offers. An unavailable index returns 503 without a new reservation. Retry on a later turn. Only the existing POST /requests flow creates orders and deduplicates submissions with the same Idempotency-Key for 24 hours. Separate requests using distinct keys are not guaranteed unique.

Offer even when the grower prefers another crop. #475 may set noWindowEvenWithIndoorStart only from reliable local guidance or warm-season and frost evidence for Clemson Spineless. Winter lows alone cannot decide this. For a missed planting window use tooLateThisSeason. Missing climate evidence keeps the default invitation.

In #472 render the optional invitation separately. Handle both dismissal replies locally and resolve open_seed_request against the configured foundation site. That page opens the existing request flow with current shipping limits and waitlist handling. Never submit a request, change the chosen crop, confirm an objective or grant map consent from these replies. A null result leaves the normal plan unchanged.

## Saving confirmed progress

Read `GET /guidance/plans/first-garden/progress` to get the signed-in grower's
snapshot. A new plan starts at revision zero. After a chip tap or explicit yes,
the grower client sends `PUT /guidance/plans/first-garden/objectives/choose-spot`
with a fresh request UUID and the displayed revision.

```json
{
  "requestId": "982cb73d-433a-4c48-8ea8-3620ad016828",
  "expectedRevision": 0,
  "confirmed": true,
  "status": "done",
  "captured": { "locationType": "Yard" }
}
```

Only a grower session can confirm an update. The assistant may propose an
answer. Keep unconfirmed answers out of the progress endpoint. Omit captures
for `skipped` and `n/a`. Neither status satisfies a required objective.

Retry an uncertain response with the same UUID and payload to retrieve the
original snapshot. A changed request with that UUID or a stale revision on
a fresh request returns 409. Refresh before asking for another confirmation.

The API atomically stores progress and an immutable request receipt under
`USER#<sub>` in the core table. Repeating an unchanged answer with a new UUID
only records the receipt. The stream publisher forwards completion facts
from committed receipts to EventBridge. Consumers deduplicate at-least-once
delivery by `detail.eventId`. Captures stay out of the event payload.

Agent turn logs and pending extractions belong in the derived table (#482).
Every derived item must include numeric `expiresAt` in Unix seconds for TTL.

## Retention and account deletion

The core table holds one current snapshot per grower and plan until plan or
account deletion. Each request receipt contains the original answer and result
snapshot. The API sets `expiresAt` to 30 days after commit for replay and
delivery recovery. DynamoDB TTL deletion is asynchronous. Identical retries
can still return the original response while the row remains. After 30 days
reload progress and use a fresh UUID for any new confirmation. Never reuse IDs.
Before deployment to existing environments, remove pre-TTL test receipts or
backfill expiry from their original creation time.

Track these rollout requirements with #482 before accepting real user data:

- Partition derived items by the same `USER#<sub>` as core. Set a maximum
  30-day TTL at creation and ignore expired items even before physical deletion.
- Account deletion must stop writes and agent processing, then query both
  tables by that partition key, paginate through every page, and delete all
  snapshots, receipts and derived records. Retry unprocessed keys and verify
  both partitions are empty with consistent reads before reporting success.
  For plan deletion, restrict cleanup to that plan and its child records.
- Wire this cleanup into the foundation deletion workflow and test deletion
  during retries before launch. The current web-api flow does not perform it.
  Until then, use the same procedure manually for test account deletion.
  Do not log captures or copy them into recovery files.

## Recovering completion events

Publisher errors and iterator lag of five minutes trigger the
`GuidanceDeliveryFailures` and `GuidanceDeliveryLag` CloudWatch alarms. They
have no notification action yet: check them in CloudWatch. To be paged, add an
SNS topic as their `AlarmActions` and grant the deploy role the SNS permissions
first. After five retries the stream
can move on. A cleared alarm does not prove that missed events were delivered.

After fixing the publisher, use Python 3.11 with boto3 and the target AWS
profile and region. The operator needs cloudformation:DescribeStacks,
dynamodb:Scan on the core table and lambda:InvokeFunction on the publisher.
From this directory, preview the affected UTC interval, including any backlog:

```sh
python redrive.py STACK 2026-12-01T00:00:00Z 2026-12-01T01:00:00Z
```

Check the stack and count, then repeat with `--publish` within 30 days of
the original writes. The command scans all pages for facts from the start
timestamp up to but excluding the end. It sends only facts through the same
publisher and stops on invocation errors. Repeat the interval after fixing
any errors. Previously delivered events retain their event IDs. Verify the
publisher logs and downstream deduplication before closing the incident.
Run `python -m unittest discover` here to test recovery locally.
