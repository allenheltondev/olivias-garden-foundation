// The same values as webApiBase / stripePublishableKey in site/routes.ts, kept
// here so donation code (and okra pages) need not import the route table.
export const webApiBase = (import.meta.env.VITE_WEB_API_BASE ?? '/api/web').replace(/\/+$/, '');
export const stripePublishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY?.trim() ?? '';
