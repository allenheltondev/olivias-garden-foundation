import { evaluateBudgetAlerts } from '../services/seed-budget-alerts.mjs';

// Scheduled hourly (template.yaml). Projected expense moves with the
// calendar as well as with requests, so it is checked on a clock rather than
// on the public request path. Admin settings changes also run a check.
export const handler = (event) => evaluateBudgetAlerts({ correlationId: event?.id });
