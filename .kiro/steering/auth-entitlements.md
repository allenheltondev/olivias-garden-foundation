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
* Source of truth for a user's tier is the database column `users.tier`; entitlements follow from the tier
* Entitlements are attached to the user and optionally scoped to an organization

## Tier Source and Propagation

* The API authorizer reads `users.tier` on every authorization and passes it to the API in the authorizer context, so a tier change applies to the next request without a new sign-in
* API Gateway must not cache that authorizer's policies (`ReauthorizeEvery: 0`): a cached policy replays the tier it was built with
* Never read tier from Cognito groups, JWT claims, or user attributes. A token keeps the groups it was minted with, so they go stale when a tier changes
* A missing, unknown, or unreadable tier is `free`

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
* Authorization checks read tier from the authorizer context or the entitlements middleware, both backed by `users.tier`
* Return 403 Forbidden when entitlements are insufficient

### Node.js Workers
* Workers should treat entitlements as input context when generating derived outputs
* Workers must not grant entitlements
* Workers can read user tier/entitlements from event context or query from core table

## Evolution Path

When payments/subscriptions are introduced:
* The billing system updates `users.tier`
* The rest of the system should not need to change
* Entitlement checks remain the same
* New entitlements can be added without code changes to authorization logic

## Security Boundaries

* API authorizes via Cognito JWT
* Validate JWT signature and expiration
* Check required entitlements before processing requests
* Log authorization failures for security monitoring
