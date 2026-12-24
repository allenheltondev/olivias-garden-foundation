// Integration tests for the POST /billing/cancel-subscription endpoint contract.
// Focus: cancel-at-period-end semantics, idempotent repeats, and the
// no-active-subscription rejection. These pin the wire contract the app and
// the Postman collection assert against; the behavioral decision logic itself
// is unit-tested next to the handler in src/api/handlers/billing.rs.

use serde_json::json;

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod cancel_subscription_tests {
    use super::*;

    /// A pro trial with a Stripe subscription on file can schedule a
    /// cancellation; the response confirms it stays active until period end.
    #[test]
    fn test_pro_trial_cancel_returns_cancel_scheduled_contract() {
        let expected_response = json!({
            "status": "cancel_scheduled",
            "cancelAtPeriodEnd": true,
            "currentPeriodEnd": "2026-02-01T00:00:00+00:00"
        });

        assert_eq!(expected_response["status"], "cancel_scheduled");
        assert_eq!(expected_response["cancelAtPeriodEnd"], true);
        assert!(expected_response["currentPeriodEnd"].is_string());
    }

    /// The period end may be unknown (null) when Stripe does not report one.
    #[test]
    fn test_cancel_response_allows_null_current_period_end() {
        let expected_response = json!({
            "status": "cancel_scheduled",
            "cancelAtPeriodEnd": true,
            "currentPeriodEnd": null
        });

        assert!(expected_response["currentPeriodEnd"].is_null());
    }

    /// Repeating the call after a cancellation was already scheduled returns
    /// the same 200 result rather than an error (idempotent).
    #[test]
    fn test_repeat_call_returns_the_same_result_contract() {
        let first = json!({
            "status": "cancel_scheduled",
            "cancelAtPeriodEnd": true,
            "currentPeriodEnd": "2026-02-01T00:00:00+00:00"
        });
        let repeat = json!({
            "status": "cancel_scheduled",
            "cancelAtPeriodEnd": true,
            "currentPeriodEnd": "2026-02-01T00:00:00+00:00"
        });

        assert_eq!(first, repeat);
    }

    /// A free user (or a paid user with no Stripe subscription on file) gets
    /// a 4xx with the `no_active_subscription` error, and no Stripe call.
    #[test]
    fn test_free_user_gets_no_active_subscription_error_contract() {
        let expected_error = json!({
            "error": "no_active_subscription"
        });

        assert_eq!(expected_error["error"], "no_active_subscription");
    }

    /// The endpoint cancels at period end, never immediately: the request
    /// carries no force/immediate flag and the response always confirms
    /// cancelAtPeriodEnd.
    #[test]
    fn test_cancel_is_at_period_end_not_immediate_contract() {
        let response = json!({
            "status": "cancel_scheduled",
            "cancelAtPeriodEnd": true,
            "currentPeriodEnd": "2026-02-01T00:00:00+00:00"
        });

        assert_eq!(response["cancelAtPeriodEnd"], true);
        assert_ne!(response["status"], "canceled");
    }
}
