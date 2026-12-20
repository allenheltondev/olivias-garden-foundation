
### Seed mail readiness and verification

Deploy Okra before the admin and MCP clients. SAM creates a separate, disposable household index. Existing request records need no migration or address rewrite.
The first open-queue read derives each mailing address, tier and household keeper
across all pages. Repeating the read backfills the same fields and reflects changes to open
membership. The submitted shipping address remains available. A US mismatch or uncertain
result without a usable numbered address goes to risky. Street-level results cannot replace the submission. International takes precedence over every check.

The creation event runs Amazon Location verification and queries the household index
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
