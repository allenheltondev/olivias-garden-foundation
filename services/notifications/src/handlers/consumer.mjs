import { claimDigestDelivery, finishDigestDelivery, putActivityEvent } from '../services/event-store.mjs';
import { renderEvent, isContactEvent } from '../services/renderers.mjs';
import { postSlackDigest, postToSlack } from '../services/slack.mjs';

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
  // EventBridge republishing may assign a new id for the same scheduled window.
  // A budget alert can be published again by a retried run; its id (budget
  // month and threshold) makes the Activity row, and so the Slack post, once.
  const activityId = isSeedDigest
    ? 'okra-seed-digest'
    : budgetAlertId ? `okra-seed-budget-alert#${budgetAlertId}` : eventId;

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
      if (!isSeedDigest) {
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
      // This digest's Activity row exists, but the Slack delivery might still
      // be pending. Its independent record decides whether to send.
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

  if (isSeedDigest) {
    const lease = await claimDigestDelivery(occurredAt);
    if (!lease) return;
    try {
      await postSlackDigest(resolveSlackWebhook(source), rendered.slack);
    } catch (error) {
      await finishDigestDelivery(occurredAt, lease.leaseUntil, lease.atLimit ? 'failed' : 'pending');
      console.error(JSON.stringify({
        level: 'error',
        correlationId,
        windowEnd: occurredAt,
        message: lease.atLimit ? 'Seed digest delivery exhausted retries' : 'Seed digest delivery will retry',
        error: error.message
      }));
      throw error;
    }
    await finishDigestDelivery(occurredAt, lease.leaseUntil, 'sent');
    return;
  }

  if (rendered.slack) {
    await postToSlack(resolveSlackWebhook(source), rendered.slack, { correlationId, source, detailType });
  }
}
