use super::plan::{Invalid, Plan, Progress, Update};
use aws_sdk_dynamodb::{
    types::{AttributeValue as Attr, ConditionCheck, Put, TransactWriteItem},
    Client,
};
use lambda_http::Error;
use serde_json::json;
use std::collections::HashMap;
use tokio::sync::OnceCell;

type Item = HashMap<String, Attr>;
static CLIENT: OnceCell<Client> = OnceCell::const_new();

pub(super) struct Store<'a> {
    client: &'static Client,
    table: String,
    pk: String,
    sk: String,
    plan: &'a Plan,
}

fn field<'a>(item: &'a Item, key: &str) -> Result<&'a str, Error> {
    item.get(key)
        .and_then(|v| v.as_s().ok())
        .map(String::as_str)
        .ok_or_else(|| "Invalid guidance record".into())
}
fn key(pk: &str, sk: &str) -> Item {
    HashMap::from([
        ("pk".into(), Attr::S(pk.into())),
        ("sk".into(), Attr::S(sk.into())),
    ])
}
fn transaction(
    table: &str,
    mut state: Item,
    receipt: Item,
    progress: &Progress,
    expected: u64,
) -> Result<Vec<TransactWriteItem>, Error> {
    let predicate = if expected == 0 {
        "attribute_not_exists(pk)"
    } else {
        "revision = :expected"
    };
    let values = (expected != 0)
        .then(|| HashMap::from([(":expected".into(), Attr::N(expected.to_string()))]));
    // A semantic no-op still claims its request ID, but never rewrites progress.
    let write = if progress.revision == expected {
        TransactWriteItem::builder()
            .condition_check(
                ConditionCheck::builder()
                    .table_name(table)
                    .set_key(Some(state))
                    .condition_expression(predicate)
                    .set_expression_attribute_values(values)
                    .build()?,
            )
            .build()
    } else {
        state.insert("revision".into(), Attr::N(progress.revision.to_string()));
        state.insert("progress".into(), Attr::S(serde_json::to_string(progress)?));
        TransactWriteItem::builder()
            .put(
                Put::builder()
                    .table_name(table)
                    .set_item(Some(state))
                    .condition_expression(predicate)
                    .set_expression_attribute_values(values)
                    .build()?,
            )
            .build()
    };
    let claim = Put::builder()
        .table_name(table)
        .set_item(Some(receipt))
        .condition_expression("attribute_not_exists(pk)")
        .build()?;
    Ok(vec![write, TransactWriteItem::builder().put(claim).build()])
}

fn replay(item: &Item, id: &str, update: &Update) -> Result<Result<Progress, Invalid>, Error> {
    if field(item, "objective")? != id
        || serde_json::from_str::<Update>(field(item, "request")?)? != *update
    {
        return Ok(Err((409, "Request ID already used for a different update")));
    }
    Ok(Ok(serde_json::from_str(field(item, "progress")?)?))
}

impl<'a> Store<'a> {
    pub async fn new(plan: &'a Plan, user: &str) -> Result<Self, Error> {
        let table = std::env::var("GUIDANCE_CORE_TABLE")?;
        let client = CLIENT
            .get_or_init(|| async {
                Client::new(
                    &aws_config::defaults(aws_config::BehaviorVersion::latest())
                        .load()
                        .await,
                )
            })
            .await;
        Ok(Self {
            client,
            table,
            pk: format!("USER#{user}"),
            sk: format!("PLAN#{}", plan.id),
            plan,
        })
    }

    async fn read(&self, sk: &str) -> Result<Option<Item>, Error> {
        Ok(self
            .client
            .get_item()
            .table_name(&self.table)
            .set_key(Some(key(&self.pk, sk)))
            .consistent_read(true)
            .send()
            .await?
            .item)
    }

    pub async fn progress(&self) -> Result<Progress, Error> {
        match self.read(&self.sk).await? {
            None => Ok(self.plan.initial()),
            Some(row) => Ok(serde_json::from_str(field(&row, "progress")?)?),
        }
    }

    pub async fn update(
        &self,
        id: &str,
        update: &Update,
        user: &str,
        correlation: &str,
    ) -> Result<Result<Progress, Invalid>, Error> {
        let receipt_sk = format!("{}#REQUEST#{}", self.sk, update.request_id);
        let mut progress = self.progress().await?;
        if let Some(receipt) = self.read(&receipt_sk).await? {
            return replay(&receipt, id, update);
        }
        let now = chrono::Utc::now();
        let at = now.to_rfc3339();
        let events = match progress.apply(self.plan, id, update, &at) {
            Ok(events) => events,
            Err(invalid) => return Ok(Err(invalid)),
        };
        let mut receipt = key(&self.pk, &receipt_sk);
        // Only receipts expire. The current plan snapshot remains until deletion.
        let expiry = now + chrono::Duration::days(30);
        receipt.insert("expiresAt".into(), Attr::N(expiry.timestamp().to_string()));
        receipt.insert("request".into(), Attr::S(serde_json::to_string(update)?));
        receipt.insert("objective".into(), Attr::S(id.into()));
        receipt.insert(
            "progress".into(),
            Attr::S(serde_json::to_string(&progress)?),
        );
        if !events.is_empty() {
            // Only the immutable receipt insert is streamed to the publisher.
            let facts = json!({"userId":user,"planId":progress.plan_id,"revision":progress.revision,
    "requestId":update.request_id,"correlationId":correlation,"occurredAt":at,"events":events});
            receipt.insert("facts".into(), Attr::S(facts.to_string()));
        }
        let items = transaction(
            &self.table,
            key(&self.pk, &self.sk),
            receipt,
            &progress,
            update.expected_revision,
        )?;
        let result = self
            .client
            .transact_write_items()
            .set_transact_items(Some(items))
            .send()
            .await;
        if let Err(error) = result {
            // A racing retry or an ambiguous network result may already have committed.
            if let Some(row) = self.read(&receipt_sk).await? {
                return replay(&row, id, update);
            }
            if error
                .as_service_error()
                .is_some_and(aws_sdk_dynamodb::operation::transact_write_items::TransactWriteItemsError::is_transaction_canceled_exception)
                && self.progress().await?.revision != update.expected_revision
            {
                return Ok(Err((409, "Progress changed. Reload the plan.")));
            }
            return Err(error.into());
        }
        tracing::info!(correlation_id=correlation,plan_id=%progress.plan_id,revision=progress.revision,request_id=%update.request_id,"Guidance request committed");
        Ok(Ok(progress))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    #[test]
    fn retry_returns_original_snapshot_only_for_identical_request() {
        let p = Plan::load().unwrap().initial();
        let update:Update=serde_json::from_value(json!({"requestId":"982cb73d-433a-4c48-8ea8-3620ad016828","expectedRevision":0,"confirmed":true,"status":"skipped"})).unwrap();
        let mut receipt = key("USER#a", "request");
        receipt.insert(
            "request".into(),
            Attr::S(serde_json::to_string(&update).unwrap()),
        );
        receipt.insert("objective".into(), Attr::S("choose-spot".into()));
        receipt.insert(
            "progress".into(),
            Attr::S(serde_json::to_string(&p).unwrap()),
        );
        assert_eq!(
            replay(&receipt, "choose-spot", &update)
                .unwrap()
                .unwrap()
                .revision,
            0
        );
        assert!(matches!(
            replay(&receipt, "check-sun", &update).unwrap(),
            Err((409, _))
        ));
        let items = transaction("core", key("USER#a", "plan"), receipt, &p, 0).unwrap();
        assert!(items[0].condition_check().is_some());
        assert_eq!(
            items[1].put().unwrap().condition_expression(),
            Some("attribute_not_exists(pk)")
        );
    }
}
