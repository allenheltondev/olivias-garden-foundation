/**
 * The MCP server, built per request for one verified key (docs/mcp-server.md).
 * After kids-and-dragons' mcp/server.ts.
 *
 * A tool belongs to an area. A key with `<area>:write` gets every tool in it;
 * a key with `<area>:read` gets only the tools annotated readOnlyHint, and
 * that annotation is the single source of truth for it. A tool the key may
 * not use is never registered: it is absent from tools/list, and calling it
 * is an unknown-tool error. A tool whose service is not connected in this
 * environment is not registered either.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { READ, guarded } from './shared.mjs';
import { registerStoreTools } from './tools/store.mjs';
import { registerWorkshopTools } from './tools/workshops.mjs';
import { registerContentTools } from './tools/content.mjs';
import { registerQueueTools } from './tools/queues.mjs';
import { registerBulkMailTools } from './tools/bulk-mail.mjs';
import { registerSeedHandoutTools } from './tools/seed-handouts.mjs';
import { registerExpenseTools } from './tools/expenses.mjs';
import { registerInKindTools } from './tools/in-kind.mjs';
import { registerOfflineDonationTools } from './tools/offline-donations.mjs';
import { registerPartnerTools } from './tools/partners.mjs';
import { registerReportTools } from './tools/reports.mjs';

export const SERVER_INFO = { name: 'olivias-garden-operator', version: '1.0.0' };

const INSTRUCTIONS =
  "Operate Olivia's Garden Foundation's sites as the site operator. " +
  'Start with whats_pending for what needs attention (donor bees to laser cut, seed requests to send, okra photos to review, API access requests, ' +
  'and with expenses access, in-kind, cash and check donors owed an acknowledgment). ' +
  'Store tools manage store products and list orders; workshop tools manage workshops and their signups; ' +
  'content tools edit the impact metrics and testimonials on the site; queue tools mark seed requests done and review submissions; ' +
  'bulk mail tools track a batch of seed mailings (packets and envelopes ready), then close it to export the oldest ' +
  'requests\' addresses, and mark it sent only when the operator says it went in the mail. ' +
  'Seed packets handed out in person with no request are recorded with record_seed_handout. ' +
  'Expense tools list spending, show receipts, record and void expenses. Correct a confirmed void with a new entry ID. ' +
  'They also track in-kind gifts (donated goods, services, use of facilities) at fair market value, ' +
  'and money donated by cash or check (offline donations), and which donors have been sent a written acknowledgment. ' +
  'Partner tools track partner organizations: outreach, follow-ups, seed packs, signs, website listings and satellite growers. ' +
  'Their contact details are private; only set_partner_public_permission publishes anything, and only text the partner approved. ' +
  'Report tools read activity, revenue and dashboard stats. Every change is made as the key\'s operator and recorded in the ' +
  'owning service exactly as an admin-app change would be. Prices are in cents. whoami says what this key may do.';

export function buildServer(key, deps) {
  const server = new McpServer(SERVER_INFO, {
    instructions: `${INSTRUCTIONS} This key may: ${key.scopes.join(', ') || 'nothing'}.`
  });

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description: "This key's label, scopes, expiry, and the operator it acts as.",
      inputSchema: z.object({}),
      annotations: READ
    },
    guarded(async () => ({
      label: key.label,
      scopes: key.scopes,
      expires_at: key.expiresAt,
      operator: { email: key.operator.email ?? null }
    }), deps.logger)
  );

  const ctx = {
    backends: deps.backends,
    logger: deps.logger ?? console,
    // Shared across requests: made once by the endpoint (handler.mjs).
    locateSeedPin: deps.locateSeedPin,
    // Lets a tool in one area include data from another only when the key may see it.
    scopes: key.scopes
  };
  registerStoreTools(scoped(server, 'store', key.scopes), ctx);
  registerWorkshopTools(scoped(server, 'workshops', key.scopes), ctx);
  registerContentTools(scoped(server, 'content', key.scopes), ctx);
  registerQueueTools(scoped(server, 'queues', key.scopes), ctx);
  registerBulkMailTools(scoped(server, 'queues', key.scopes), ctx);
  registerSeedHandoutTools(scoped(server, 'queues', key.scopes), ctx);
  registerExpenseTools(scoped(server, 'expenses', key.scopes), ctx);
  // In-kind gifts and offline donations are part of the finance ledger, so they share its scope.
  registerInKindTools(scoped(server, 'expenses', key.scopes), ctx);
  registerOfflineDonationTools(scoped(server, 'expenses', key.scopes), ctx);
  registerPartnerTools(scoped(server, 'partners', key.scopes), ctx);
  registerReportTools(scoped(server, 'reports', key.scopes), ctx);
  return server;
}

/**
 * The tools of one area that these scopes reach; the rest are silently not
 * registered. Tool modules call `register(name, config, handler, { service })`;
 * a tool needing a service the deployment has not connected is skipped too.
 */
export function scoped(server, area, scopes) {
  const write = scopes.includes(`${area}:write`);
  const read = write || scopes.includes(`${area}:read`);
  return {
    area,
    allows(config) {
      return write || (read && config.annotations?.readOnlyHint === true);
    },
    register(name, config, handler, { backends, services = [] } = {}) {
      if (!this.allows(config)) return false;
      if (backends && !services.every((s) => backends.has(s))) return false;
      server.registerTool(name, config, handler);
      return true;
    }
  };
}
