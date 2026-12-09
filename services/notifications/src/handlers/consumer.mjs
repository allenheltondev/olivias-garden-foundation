import { claimDelivery, finishDelivery, putActivityEvent } from '../services/event-store.mjs';
import { renderEvent, isContactEvent } from '../services/renderers.mjs';
import { postSlackTracked, postToSlack } from '../services/slack.mjs';

function resolveCorrelationId(event) {
  return event?.detail?.correlationId ?? event?.id ?? 'unknown';
}

function resolveOccurredAt(event) {
  if (typeof event?.detail?.occurredAt === 'string' && event.detail.occurredAt) {
    return event.detail.occurredAt;
  }
  if (typeof event?.time === 'string' && event.time) {
    return event.time;
  }
  return new Date().toISOString();
}

function resolveSlackWebhook(source) {
  if (isContactEvent(source)) {
    const contact = process.env.CONTACT_SLACK_WEBHOOK_URL?.trim();
    if (contact) return contact;
  }
  return process.env.SLACK_WEBHOOK_URL;
}

export async function handler(event) {
  const source = event?.source;
  const detailType = event?.['detail-type'];
  const detail = event?.detail ?? {};
  const correlationId = resolveCorrelationId(event);
  const eventId = event?.id;

  if (!source || !detailType || !eventId) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      message: 'Discarding event missing source/detail-type/id',
      source,
      detailType,
      hasId: Boolean(eventId)
    }));
    return;
  }

  const rendered = renderEvent(source, detailType, detail);
  if (!rendered) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      source,
      detailType,
      message: 'No renderer registered for event; skipping'
    }));
    return;
  }

  const isSeedDigest = source === 'okra.seed-requests' && detailType === 'seed-request.digest';
  const budgetAlertId = source === 'okra.seed-requests' && detailType === 'seed-budget.threshold-crossed'
    && typeof detail.alertId === 'string' && /^\d{4}-\d{2}#\d{3}$/.test(detail.alertId)
    ? detail.alertId
    : null;
  const occurredAt = isSeedDigest ? detail.windowEnd : resolveOccurredAt(event);
  // EventBridge republishing may assign a new id for the same scheduled window,
  // and a retried budget alert run may publish the same alert again. Both keep
  // one Activity row under a stable id, and a delivery record of their own
  // decides whether Slack still needs the post.
  const activityId = isSeedDigest
    ? 'okra-seed-digest'
    : budgetAlertId ? `okra-seed-budget-alert#${budgetAlertId}` : eventId;
  const deliveryId = isSeedDigest
    ? `okra-seed-digest#${occurredAt}`
    : budgetAlertId ? `okra-seed-budget-alert#${budgetAlertId}` : null;

  try {
    await putActivityEvent({
      eventId: activityId,
      source,
      detailType,
      occurredAt,
      summary: rendered.summary,
      data: detail
    });
  } catch (error) {
    if (error?.name === 'ConditionalCheckFailedException') {
      if (!deliveryId) {
        console.info(JSON.stringify({
          level: 'info',
          correlationId,
          eventId,
          source,
          detailType,
          message: 'Activity event already persisted; skipping Slack to avoid duplicate'
        }));
        return;
      }
      // The Activity row exists, but the Slack delivery might still be
      // pending. Its independent record decides whether to send.
    } else {
      console.error(JSON.stringify({
        level: 'error',
        correlationId,
        eventId,
        source,
        detailType,
        message: 'Failed to persist activity event',
        error: error instanceof Error ? error.message : String(error)
      }));
      throw error;
    }
  }

  if (deliveryId) {
    // At least once within DELIVERY_MAX_ATTEMPTS, not exactly once: Slack
    // webhooks take no idempotency key, so a post whose response was lost is
    // retried and may appear twice.
    const lease = await claimDelivery(deliveryId, occurredAt);
    if (!lease) return;
    try {
      await postSlackTracked(resolveSlackWebhook(source), rendered.slack);
    } catch (error) {
      await finishDelivery(deliveryId, lease.leaseUntil, lease.atLimit ? 'failed' : 'pending');
      console.error(JSON.stringify({
        level: 'error',
        correlationId,
        source,
        detailType,
        deliveryId,
        message: lease.atLimit ? 'Slack delivery exhausted retries' : 'Slack delivery will retry',
        error: error.message
      }));
      throw error;
    }
    await finishDelivery(deliveryId, lease.leaseUntil, 'sent');
    console.info(JSON.stringify({ level: 'info', correlationId, source, detailType, deliveryId, message: 'Delivered Slack notification' }));
    return;
  }

  if (rendered.slack) {
    await postToSlack(resolveSlackWebhook(source), rendered.slack, { correlationId, source, detailType });
  }
}
