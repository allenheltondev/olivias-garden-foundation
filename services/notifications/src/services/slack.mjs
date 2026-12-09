export async function postToSlack(webhookUrl, payload, { correlationId, source, detailType } = {}) {
  if (!webhookUrl?.trim()) {
    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      source,
      detailType,
      message: 'Slack webhook not configured; skipping notification'
    }));
    return;
  }

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      console.error(JSON.stringify({
        level: 'error',
        correlationId,
        source,
        detailType,
        status: response.status,
        message: 'Slack webhook returned non-success'
      }));
      return;
    }
    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      source,
      detailType,
      message: 'Delivered Slack notification'
    }));
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      correlationId,
      source,
      detailType,
      message: 'Slack webhook request failed',
      error: error instanceof Error ? error.message : String(error)
    }));
  }
}


// Unlike ordinary activity alerts, a tracked post (the seed digest, a budget
// alert) has a durable delivery record. Propagate failures so Lambda's bounded
// asynchronous retries can resume it.
export async function postSlackTracked(webhookUrl, payload) {
  if (!webhookUrl?.trim()) throw new Error('Slack webhook is not configured');

  let response;
  try {
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000)
    });
  } catch {
    // The webhook may have accepted the payload before the response was lost.
    // Retry within the attempt limit; Slack does not supply an idempotency key.
    throw new Error('Slack delivery outcome unknown');
  }
  if (!response.ok) throw new Error(`Slack webhook returned HTTP ${response.status}`);
}
