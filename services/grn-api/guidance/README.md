# First-garden host contract

[The first-garden plan](plans/first-garden.json) supplies the prompts and reply vocabulary. The [reference functions](first-garden.mjs) and [tests](../functions/tests/guidance-plans.test.mjs) specify the rules for the runtime (#482) and progress API (#471). Both consumers must apply these rules before recording or deriving completion.

## Runtime (#482)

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
