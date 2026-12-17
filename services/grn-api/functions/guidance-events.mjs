// Only committed receipt INSERTs have facts. A repeated HTTP request never
// inserts a second receipt. Stream delivery is at least once, so downstream
// consumers use the stable detail.eventId to deduplicate delivery retries.
export function entriesFor(record, bus) {
  const facts = record.dynamodb?.NewImage?.facts?.S;
  if (record.eventName !== 'INSERT' || !facts) return [];
  const { events, ...context } = JSON.parse(facts);
  return events.map(({ type, ...fields }) => ({
    Source: 'grn.api',
    EventBusName: bus,
    DetailType: type,
    Detail: JSON.stringify({
      ...context, ...fields,
      eventId: [context.userId, context.planId, context.revision, type, fields.milestoneId].join('/')
    })
  }));
}

let client;
async function publish(Entries) {
  const { EventBridgeClient, PutEventsCommand } = await import('@aws-sdk/client-eventbridge');
  client ??= new EventBridgeClient({});
  return client.send(new PutEventsCommand({ Entries }));
}

export async function deliver(records, bus, send) {
  for (const record of records) {
    const entries = entriesFor(record, bus);
    if (!entries.length) continue;
    const { correlationId } = JSON.parse(entries[0].Detail);
    try {
      const result = await send(entries);
      if (result.FailedEntryCount) throw new Error('EventBridge rejected guidance events');
      console.info(JSON.stringify({ correlationId, message: 'Published guidance events', count: entries.length }));
    } catch (error) {
      console.error(JSON.stringify({ correlationId, message: 'Guidance delivery failed', error: error.name }));
      throw error;
    }
  }
}

export const handler = event => deliver(event.Records, process.env.EVENT_BUS_NAME, publish);
