
### Seed mail readiness and verification

Deploy Okra before the admin and MCP clients. No table migration or address rewrite is needed.
The first open-queue read derives each mailing address, tier and older household keeper
across all pages. Repeating the read backfills the same fields and reflects changes to open
membership. The submitted shipping address remains available. A US mismatch or uncertain
result without a usable match goes to risky. International takes precedence over every check.

The creation event runs Amazon Location verification and checks the open queue for duplicates.
A daily EventBridge sweep logs the duplicate count. The admin seed queue and MCP
`get_seed_batch_readiness` recompute flags on demand. Later copies are held out of batch
selection while the keeper is open. They are never cancelled automatically.

From services/okra-api, set TABLE to the SeedRequestsTableName stack output and select the
target AWS account and region. Preview the work, then run the job.

```sh
npm run seed-requests:check-addresses -- --table "$TABLE" --dry-run
npm run seed-requests:check-addresses -- --table "$TABLE" --interval-ms 500
```

The job checks open mail only, sequentially. Use `--limit 25` for a small pass.
Repeat the command after interruption or failure. Completed checks are skipped,
including results written by an intake worker. The minimum interval is 250 ms.
A failed lookup leaves the row eligible for retry and sets a nonzero exit code.
