
### Seed mail readiness and verification

Deploy Okra before the admin and MCP clients. SAM creates a separate, disposable household index. Existing request records need no migration or address rewrite.
The first open-queue read derives each mailing address, tier and household keeper
across all pages. Repeating the read backfills the same fields and reflects changes to open
membership. The submitted shipping address remains available. A US mismatch or uncertain
result without a usable numbered address goes to risky. Street-level results cannot replace the submission. International takes precedence over every check.

The creation event runs address verification (USPS for US addresses when configured, see below; Amazon Location otherwise) and queries the household index
using hashes of the submitted and corrected addresses. Each candidate is checked against
the current request. Intake stores the keeper ID on a duplicate request.
Batch reservation checks that this flag has not changed since selection.
A daily EventBridge sweep refreshes open memberships, reconciles saved flags, logs the
duplicate count and leaves stale memberships to expire after seven days. The admin seed queue and MCP
`get_seed_batch_readiness` recompute flags on demand. The oldest open request is the keeper unless a matching
open request is already reserved. A reservation wins even if an older request gets
a matching correction later. This guard only covers open requests. Once the keeper
is handled or cancelled, another open request can become eligible. Resolve unwanted
duplicates before sending. Nothing is automatically cancelled.

To populate the index immediately after deployment or a large verification pass,
set WORKER to the SeedRequestAddressCheckFunctionName stack output and invoke the sweep.
The sweep is safe to repeat. Until it completes, intake logs may miss older matches.
Admin, MCP and batch close continue to check the open queue independently.

```sh
aws lambda invoke --function-name "$WORKER" --cli-binary-format raw-in-base64-out \
  --payload '{"sweep":true}' --cli-read-timeout 310 /tmp/household-sweep.json
```

From services/okra-api, set TABLE to the SeedRequestsTableName stack output and select the
target AWS account and region. Preview the work, then run the job.

```sh
npm run seed-requests:check-addresses -- --table "$TABLE" --dry-run
npm run seed-requests:check-addresses -- --table "$TABLE" --interval-ms 500
```

The job checks unreserved open mail sequentially. A verification finishing after reservation is discarded to keep exports stable. Use `--limit 25` for a small pass.
Repeat the command after interruption or failure. Completed checks are skipped,
including results written by an intake worker. The minimum interval is 250 ms.
A failed lookup leaves the row eligible for retry and sets a nonzero exit code.

### USPS address verification

US addresses get USPS delivery point data (DPV and ZIP+4) from the Google Maps Platform
Address Validation API in CASS mode once its key exists; until then, and for every other
country, checks use Amazon Location.

1. In a Google Cloud project with billing enabled, enable the Address Validation API and
   create an API key restricted to it.
2. Cap usage so it stays within the free monthly calls: in Google Maps Platform > Quotas,
   set a daily limit for the Address Validation API (for example 30 per day).
3. Store the key as a SecureString for the environment (EnvironmentName as deployed):

```sh
aws ssm put-parameter --type SecureString --name "/ogf/okra/$ENV/google-address-validation-api-key" \
  --value '<api key>'
```

The worker picks the key up on its next check; no deploy is needed. A quota error, or USPS
processing being suspended for an address, counts as a failed lookup: the event is retried
and the request stays unchecked until it succeeds.

To move existing open requests onto USPS data, run the backfill with `--usps` and a `--limit`
that fits the daily cap, once a day. `--usps` picks only US requests without a USPS verdict
(Amazon-checked or unchecked), so each run moves on to new rows; requests USPS can't be asked
about (no state, or no city and ZIP) keep their Amazon result. It needs the key: set
`GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME` to the parameter name, or
`GOOGLE_ADDRESS_VALIDATION_API_KEY` to the key.

```sh
GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME="/ogf/okra/$ENV/google-address-validation-api-key" \
  npm run seed-requests:check-addresses -- --table "$TABLE" --usps --limit 25
```

Add `--unsure` to check only the requests Amazon Location didn't verify: flagged ones and
ones never checked. Add `--dry-run` to see how many that is first.

A confirmed deliverable USPS address is stored in `matchedComponents` and is what gets mailed:
tier `ready` when it matches the submission, `corrected` when USPS changed it (PO Boxes
included). A missing house number on either side, a unit USPS doesn't confirm or match, a
vacant or no-stat address (USPS doesn't deliver there), or one USPS didn't run DPV on is
`uncertain` with no correction (tier `risky`). An address USPS says it can't deliver to
(DPV N) is `not_found`. An incomplete response is retried, never saved.
