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
* Entitlements follow from the grower's **tier**, and `users.tier` in the database is its only source of truth
* Entitlements are attached to the user and optionally scoped to an organization

## Tier Source and Propagation

* The Stripe webhook writes `users.tier`. The API authorizer reads it on every request and passes it to handlers as the `tier` context value
* Authorizer results are not cached (`ReauthorizeEvery: 0`), so a tier change applies to the next request without a new sign-in
* Never read tier from Cognito groups, JWT claims or user attributes, not even as a fallback. A missing or unknown tier, or a failed lookup, is `free`

## Tier Labels

Prefer a small, stable set of tier labels plus a flexible list of feature entitlements:
* `free`
* `supporter`
* `pro`

## Implementation Baseline

### Cognito Configuration
* Cognito supplies identity and `admin` group membership. It does not supply tier

### Rust API
* The Rust API must include a single authorization module that evaluates required entitlements per route
* Authorization checks read tier from the authorizer context or `users.tier`, never from JWT claims
* Return 403 Forbidden when entitlements are insufficient

### Node.js Workers
* Workers should treat entitlements as input context when generating derived outputs
* Workers must not grant entitlements
* Workers can read user tier/entitlements from event context or query from core table

## Evolution Path

When payments/subscriptions are introduced:
* A billing system updates `users.tier`
* The rest of the system should not need to change
* Entitlement checks remain the same
* New entitlements can be added without code changes to authorization logic

## Security Boundaries

* API authorizes via Cognito JWT
* Validate JWT signature and expiration
* Check required entitlements before processing requests
* Log authorization failures for security monitoring
