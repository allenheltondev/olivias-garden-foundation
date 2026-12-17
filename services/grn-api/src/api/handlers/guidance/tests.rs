use super::*;
use lambda_http::{request::RequestContext, RequestExt};
use serde_json::{json, Value};

fn change(revision: u64, captured: &Value) -> Update {
    serde_json::from_value(json!({"requestId":"982cb73d-433a-4c48-8ea8-3620ad016828","expectedRevision":revision,"confirmed":true,"status":"done","captured":captured})).unwrap()
}

#[tokio::test]
async fn reject_unauthorized_or_invalid_updates_before_storage() {
    let mut context = aws_lambda_events::apigw::ApiGatewayProxyRequestContext::default();
    let path = "first-garden/objectives/choose-spot";
    let mut data = serde_json::to_value(change(0, &json!({}))).unwrap();
    for (user, grower, code) in [
        (false, false, 401),
        (true, false, 403),
        (true, true, 403),
        (true, true, 400),
    ] {
        if user {
            context
                .authorizer
                .fields
                .insert("userId".into(), json!("caller"));
        }
        if grower {
            context
                .authorizer
                .fields
                .insert("userType".into(), json!("grower"));
        }
        data["confirmed"] = json!(code == 400);
        if code == 400 {
            data["userId"] = json!("other");
        }
        let request = lambda_http::http::Request::builder()
            .method("PUT")
            .body(Body::Text(data.to_string()))
            .unwrap()
            .with_request_context(RequestContext::ApiGatewayV1(context.clone()));
        assert_eq!(route(&request, "test", path).await.unwrap().status(), code);
    }
}

#[test]
fn dependencies_validation_and_revision() {
    let plan = Plan::load().unwrap();
    let mut p = plan.initial();
    let mut u = change(0, &json!({}));
    for (id, code) in [("unknown", 404), ("choose-spot", 400), ("choose-bed", 409)] {
        assert_eq!(p.apply(&plan, id, &u, "now").unwrap_err().0, code);
    }
    for status in ["skipped", "n/a"] {
        u.status = status.into();
        u.expected_revision = p.revision;
        assert_eq!(
            p.apply(&plan, "choose-spot", &u, "now").unwrap(),
            Vec::<Value>::new()
        );
        assert!(!p.milestones["spot-chosen"].met);
        assert_eq!(p.apply(&plan, "choose-spot", &u, "now").unwrap_err().0, 409);
    }
}

#[test]
fn only_transitions_emit_facts_and_crop_changes_reopen_planting() {
    let plan = Plan::load().unwrap();
    let mut p = plan.initial();
    let mut facts = vec![];
    for (id, value) in [
        ("choose-spot", json!({"locationType":"Yard"})),
        ("check-sun", json!({"sunHours":"4 to 6 hours"})),
        ("plan-watering", json!({"waterSource":"Hose"})),
        ("choose-bed", json!({"bedType":"Container"})),
        ("check-drainage", json!({"drainage":"drains"})),
        ("prepare-soil", json!({"growingMedium":"Potting mix"})),
        ("choose-crop", json!({"crop":"Tomatoes"})),
        ("choose-method", json!({"startMethod":"indoor-sow"})),
        (
            "check-timing",
            json!({"plantingWindow":{"crop":"Tomatoes","method":"indoor-sow","start":"2027-03-08","end":"2027-03-15"}}),
        ),
        ("plant-crop", json!({"plantingMethod":"transplant"})),
        ("check-moisture", json!({"moisture":"moist"})),
    ] {
        let mut u = change(p.revision, &value);
        facts.extend(p.apply(&plan, id, &u, "now").unwrap());
        u.expected_revision = p.revision;
        assert_eq!(
            p.apply(&plan, id, &u, "later").unwrap(),
            Vec::<Value>::new()
        );
    }
    assert!(p.completed);
    assert_eq!(p.revision, 11);
    assert_eq!(facts.len(), 16);
    assert_eq!(facts[15]["type"], "guidance.plan.completed");
    let u = change(p.revision, &json!({"crop":"Peppers"}));
    assert_eq!(
        p.apply(&plan, "choose-crop", &u, "later").unwrap(),
        Vec::<Value>::new()
    );
    assert!(!p.completed);
    for id in ["check-timing", "plant-crop", "check-moisture"] {
        assert_eq!(p.objectives[id].status, "open");
    }
}

#[tokio::test]
async fn api_key_cannot_confirm_a_valid_grower_answer() {
    let mut context = aws_lambda_events::apigw::ApiGatewayProxyRequestContext::default();
    for (key, value) in [
        ("userId", "caller"),
        ("userType", "grower"),
        ("authMethod", "api_key"),
    ] {
        context.authorizer.fields.insert(key.into(), json!(value));
    }
    let update = change(0, &json!({"locationType":"Yard"}));
    let request = lambda_http::http::Request::builder()
        .method("PUT")
        .body(Body::Text(serde_json::to_string(&update).unwrap()))
        .unwrap()
        .with_request_context(RequestContext::ApiGatewayV1(context));
    let response = route(&request, "test", "first-garden/objectives/choose-spot")
        .await
        .unwrap();
    assert_eq!(response.status(), 403);
    let body: Value = serde_json::from_slice(response.body().as_ref()).unwrap();
    assert_eq!(body["error"], "Grower session required");
}
