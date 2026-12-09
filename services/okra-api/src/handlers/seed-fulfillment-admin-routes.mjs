import { errorResponse } from '../services/pagination.mjs';
import {
  SettingsConflictError,
  estimateMailingCost,
  getCurrentSettings,
  getSettingsHistory,
  parseSettingsPatch,
  presentSettings,
  settingsAt,
  updateSettings,
} from '../services/seed-fulfillment-settings.mjs';
import { FulfillmentReportInputError, getSeedFulfillmentReport } from '../services/seed-fulfillment-report.mjs';
import { evaluateBudgetAlerts, loadAlerts } from '../services/seed-budget-alerts.mjs';

const MAX_ESTIMATE_PACKETS = 1_000_000;

function logError(err, endpoint, extra = {}) {
  console.error(JSON.stringify({
    level: 'error',
    message: err instanceof Error ? err.message : String(err),
    errorName: err instanceof Error ? err.name : 'UnknownError',
    endpoint,
    ...extra,
  }));
}

function correlationIdOf(ctx) {
  const headers = ctx.event?.headers ?? {};
  return headers['x-correlation-id'] ?? headers['X-Correlation-Id'] ?? ctx.event?.requestContext?.requestId ?? null;
}

/**
 * Seed fulfillment settings, reporting and cost estimates (#455), on the okra
 * admin API (Admin-group authorizer; the operator MCP server reaches the same
 * handlers with the operator's admin context).
 */
export function registerSeedFulfillmentAdminRoutes(app) {
  app.get('/settings/seed-fulfillment', async () => {
    try {
      const current = await getCurrentSettings();
      const history = await getSettingsHistory(current);
      return {
        settings: presentSettings(current),
        // Newest first; version 0 is the built-in defaults.
        history: history.reverse().map(presentSettings),
      };
    } catch (err) {
      logError(err, 'GET /admin/settings/seed-fulfillment');
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  app.put('/settings/seed-fulfillment', async (ctx) => {
    let body;
    try {
      body = JSON.parse(ctx.event.body || '{}');
    } catch {
      return errorResponse(400, 'INVALID_BODY', 'Request body must be valid JSON');
    }
    const parsed = parseSettingsPatch(body);
    if (!parsed.ok) return errorResponse(400, 'INVALID_SETTINGS', parsed.message);

    const authorizer = ctx.event.requestContext?.authorizer ?? {};
    if (!authorizer.sub) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    const correlationId = correlationIdOf(ctx);

    try {
      const result = await updateSettings(parsed.value, { cognitoSub: authorizer.sub, email: authorizer.email });
      if (result.changed) {
        // A lower budget can cross a threshold right away. Best effort: the
        // hourly check catches anything this misses.
        await evaluateBudgetAlerts({ correlationId }).catch((err) =>
          logError(err, 'PUT /admin/settings/seed-fulfillment', { step: 'budget-alerts', correlationId }));
      }
      return { changed: result.changed, settings: presentSettings(result.settings) };
    } catch (err) {
      if (err instanceof SettingsConflictError) {
        return errorResponse(409, 'SETTINGS_CONFLICT', `${err.message} (current version ${err.currentVersion})`);
      }
      logError(err, 'PUT /admin/settings/seed-fulfillment', { correlationId });
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  app.get('/reports/seed-fulfillment', async (ctx) => {
    const params = ctx.event?.queryStringParameters || {};
    try {
      return await getSeedFulfillmentReport(
        { from: params.from || undefined, to: params.to || undefined, granularity: params.granularity || undefined },
        { loadAlerts }
      );
    } catch (err) {
      if (err instanceof FulfillmentReportInputError) {
        return errorResponse(400, 'INVALID_REPORT_RANGE', err.message);
      }
      logError(err, 'GET /admin/reports/seed-fulfillment');
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  // The shared cost calculation: what mailing N packets is estimated to cost,
  // under the current settings or, with ?at=, the version in effect then.
  app.get('/reports/seed-fulfillment/estimate', async (ctx) => {
    const params = ctx.event?.queryStringParameters || {};
    const raw = params.packets ?? '1';
    if (!/^[0-9]+$/.test(String(raw)) || Number(raw) > MAX_ESTIMATE_PACKETS) {
      return errorResponse(400, 'INVALID_PACKETS', `packets must be a whole number from 0 to ${MAX_ESTIMATE_PACKETS}`);
    }
    let at = null;
    if (params.at) {
      at = new Date(params.at);
      if (Number.isNaN(at.valueOf())) return errorResponse(400, 'INVALID_AT', 'at must be a date or time, like 2026-12-01');
    }
    try {
      const current = await getCurrentSettings();
      const settings = at ? settingsAt(await getSettingsHistory(current), at) : current;
      return { ...estimateMailingCost(Number(raw), settings), at: at ? at.toISOString() : null };
    } catch (err) {
      logError(err, 'GET /admin/reports/seed-fulfillment/estimate');
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });
}
