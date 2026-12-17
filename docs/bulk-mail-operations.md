# Mailing through a vendor

Use an operator key with `queues:read` for status and exports and `queues:write` for changes. The closing tool also returns the mailing list. Keep results and exports in approved private storage. Use synthetic data in tests.

1. Call `set_nonprofit_authorization` with the pending application, submission date, CRID and five-digit BMEU ZIP. Keep identifiers as strings. After approval, send the full record again with `number` and `approved`. Use ISO calendar dates throughout. Include `lastUsed` for historical mailings outside this system. Check `get_nonprofit_authorization` or `whats_pending` for the two-year use deadline.
2. Count unused supplies and call `set_bulk_mail_supplies` with revision 1. For later physical counts add one to the current revision from `get_bulk_mail_supplies`. Reuse the original revision on retries. Each prepared packet consumes one sachet. Each stuffed envelope consumes one envelope and one card. Cancellation releases requests and leaves consumption intact. Recount if supplies are recovered.
3. Before closing, call `set_bulk_mail_address_quality` with up to 50 rows per call. Each row includes `id` and a `quality` object with `source`, `date` and `status` (verified, suspect or bad). Manual audits take precedence for holding. Unchecked addresses remain eligible.
4. Use progress totals. Call `close_bulk_mail_batch` with `hold_flagged: true` on the first call to leave suspect and bad addresses in the open queue. The hold count covers flagged unassigned US requests at close. Otherwise review export issues. Re-export uses frozen membership. Repeat incomplete closes and sends with the same batch ID. Maximum batch size is 5,000.
   Batch details and exports return at most 100 entries per page. For exports, pass the first page’s revision with every subsequent offset. A 409 means the export changed or the revision was missing. Discard all pages and restart from zero. Follow MCP `next_offset` with `offset` on `get_bulk_mail_batch` or `export_bulk_mail_addresses` until null. REST clients use `nextOffset`. The close response contains only the first page. Combine the CSV pages in order, keeping the first header only. Check that the combined data row count matches `pieces` before induction. Restart the export if membership changes.
5. Supply `mailing` on the first `mark_bulk_mail_batch_sent` call. Include vendor, induction, postage_class, permit, rate_mills (thousandths of a dollar per piece), postage_cents, service_cents and nonprofit. Only explicitly nonprofit mailings with an approved record advance last use. The first send freezes the terms. Existing clients may omit them. If a send started without terms, pass the batch ID, mailing and record_missing_terms=true in a separate call. This sends no requests. Resume sending normally afterward. Each send reports batch-wide cancellation and departure totals in skippedCounts. The skipped array lists errors from that call. Explicit retries must match recorded terms.
6. After send, pass `batch_id` and `csv` to `import_bulk_mail_results`. Keep Seq and Record ID from the export. Record ID identifies the request. Seq is the frozen membership position, so excluded records leave gaps. Seq must be unique and within the batch size. Submit one row per ID in a file. Send later returns in a separate file.

```csv
Seq,Record ID,Status,Reason,Address 1,Address 2,City,State,ZIP,ZIP+4
1,00000000-0000-4000-8000-000000000001,corrected,,10 Example St,,Boston,MA,02111,0001
2,00000000-0000-4000-8000-000000000002,dropped,Vacant,,,,,,
3,00000000-0000-4000-8000-000000000003,returned,Moved,,,,,,
```

Corrections replace the full shipping address. Dropped (also accepted as undeliverable) and returned require a reason. Mailed defaults to sent minus dropped. Returned pieces were mailed. Corrected can overlap either outcome. These delivery outcomes preserve handled status and original fulfillment accounting. Check batch results for vendor totals.

Imports commit up to 50 rows at a time. If incomplete, reuse the identical CSV with next_offset as offset. Earlier chunks remain committed on failure. Replay from the beginning is safe. Conflicting final outcomes and different corrections for an already corrected record require manual review.

## Local Postman verification

The shared Okra collection checks operations and invalid writes without changing live settings. Run the separate postman/local/mail.postman_collection.json only against an isolated loopback admin handler with a synthetic operator and an empty settings table. Seed the first two IDs above as US mail requests, close and send batch aaaaaaaa-0000-4000-8000-000000000001 with just the first request, then run Newman with --env-var port=PORT. Never point this fixture at a shared deployment.
