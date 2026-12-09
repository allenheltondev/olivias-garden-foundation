/**
 * Site content tools (area `content`): the impact metrics, testimonials and
 * site-wide announcement the public site shows, on the admin API. Each is saved
 * whole, as the admin app saves it, so the set_* tools replace it.
 */

import { z } from 'zod';
import { DESTRUCTIVE, READ, guarded } from '../shared.mjs';

const metric = z.object({
  label: z.string().min(1).max(80).describe('e.g. "Seed packets mailed".'),
  value: z.string().min(1).max(40).describe('Shown as written, e.g. "1,200+".'),
  caption: z.string().max(120).nullish()
});

const testimonial = z.object({
  quote: z.string().min(1),
  attribution: z.string().min(1).describe('Who said it.'),
  role: z.string().nullish().describe('e.g. "Workshop attendee".')
});

export function registerContentTools(r, { backends, logger }) {
  const admin = { backends, services: ['admin'] };

  r.register(
    'get_impact_metrics',
    {
      title: 'Get impact metrics',
      description: 'The impact numbers on the site, in display order.',
      inputSchema: z.object({}),
      annotations: READ
    },
    guarded(async () => backends.request('admin', { path: '/admin/impact-metrics' }), logger),
    admin
  );

  r.register(
    'set_impact_metrics',
    {
      title: 'Save impact metrics',
      description:
        'Replace the whole list of impact metrics (at most 24), in display order. Anything not in the list is removed: ' +
        'to change one number, get_impact_metrics first and send the full list back with the change.',
      inputSchema: z.object({ metrics: z.array(metric).max(24) }),
      annotations: DESTRUCTIVE
    },
    guarded(async ({ metrics }) =>
      backends.request('admin', { method: 'PUT', path: '/admin/impact-metrics', body: { metrics } }), logger),
    admin
  );

  r.register(
    'get_site_announcement',
    {
      title: 'Get site announcement',
      description:
        'The announcement shown at the top of every page of the public site: whether it is on, its message and ' +
        'optional link. Separate from the seed waitlist.',
      inputSchema: z.object({}),
      annotations: READ
    },
    guarded(async () => backends.request('admin', { path: '/admin/site-announcement' }), logger),
    admin
  );

  r.register(
    'set_site_announcement',
    {
      title: 'Save site announcement',
      description:
        'Turn the public site announcement on or off and set its message (at most 280 characters) and optional ' +
        'link. Every visitor sees it within a few minutes. The whole announcement is replaced: get_site_announcement ' +
        'first to keep what you are not changing. Turning it off keeps the message. Confirm the wording with the ' +
        'person before turning it on.',
      inputSchema: z.object({
        enabled: z.boolean().describe('Show it on the site.'),
        message: z.string().max(280).describe('Required when enabled.'),
        link_url: z.string().max(500).nullish().describe('A site path like "/okra" or an https:// address.'),
        link_label: z.string().max(40).nullish().describe('The link text; required with link_url.')
      }),
      annotations: DESTRUCTIVE
    },
    guarded(async ({ enabled, message, link_url, link_label }) =>
      backends.request('admin', {
        method: 'PUT',
        path: '/admin/site-announcement',
        body: { enabled, message, link_url: link_url ?? null, link_label: link_label ?? null }
      }), logger),
    admin
  );

  r.register(
    'get_testimonials',
    {
      title: 'Get testimonials',
      description: 'The testimonials on the site, in display order.',
      inputSchema: z.object({}),
      annotations: READ
    },
    guarded(async () => backends.request('admin', { path: '/admin/testimonials' }), logger),
    admin
  );

  r.register(
    'set_testimonials',
    {
      title: 'Save testimonials',
      description:
        'Replace the whole list of testimonials, in display order. Anything not in the list is removed: ' +
        'get_testimonials first and send the full list back with your change.',
      inputSchema: z.object({ testimonials: z.array(testimonial) }),
      annotations: DESTRUCTIVE
    },
    guarded(async ({ testimonials }) =>
      backends.request('admin', { method: 'PUT', path: '/admin/testimonials', body: { testimonials } }), logger),
    admin
  );
}
