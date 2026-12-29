---
inclusion: fileMatch
fileMatchPattern: "{**/auth/**,**/authorization/**,**/cognito/**,**/*auth*.{rs,mjs,ts}}"
---

# Authentication and Entitlements Model

## Design Philosophy

Design the system to support member tiers from day one, even if pro features are defined later.

## Entitlements Approach

* Treat access control as **entitlements**, not hard-coded feature flags
* The backend should be able to answer: "Does this principal have entitlement X in context Y?"
* The authenticated principal says who is asking; the `users.tier` column is the single source of truth for their tier
* Entitlements are attached to the user and optionally scoped to an organization

## Tier Resolution and Propagation

* The API authorizer reads `users.tier` on every request and passes it to handlers as the context `tier`; `middleware/entitlements` reads the same column
* Never take **tier** from Cognito groups, JWT claims or user attributes
* A tier change applies to the next request without a new login, so authorizer results are not cached (`ReauthorizeEvery: 0`)
* An unknown or missing tier is `free`

## Tier Labels

Prefer a small, stable set of tier labels plus a flexible list of feature entitlements:
* `free`
* `supporter`
* `pro`

## Implementation Baseline

### Cognito Configuration
* Cognito identifies the user and carries the `admin` group; it does not decide tier

### Rust API
* The Rust API must include a single authorization module that evaluates required entitlements per route
* Authorization checks read tier from the authorizer context or `middleware/entitlements`
* Return 403 Forbidden when entitlements are insufficient

### Node.js Workers
* Workers should treat entitlements as input context when generating derived outputs
* Workers must not grant entitlements
* Workers can read user tier/entitlements from event context or query from core table

## Evolution Path

As payments/subscriptions evolve:
* The billing webhook updates `users.tier`
* The rest of the system should not need to change
* Entitlement checks remain the same
* New entitlements can be added without code changes to authorization logic

## Security Boundaries

* API authorizes via Cognito JWT
* Validate JWT signature and expiration
* Check required entitlements before processing requests
* Log authorization failures for security monitoring
