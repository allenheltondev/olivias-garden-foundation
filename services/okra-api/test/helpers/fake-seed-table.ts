/**
 * An in-memory stand-in for the seed requests table, enough for the
 * fulfillment settings, waitlist and budget alert code (#455): GetItem,
 * Scan (filtered by status), UpdateItem and TransactWriteItems with the
 * SET / REMOVE / ADD expressions and conditions those modules write.
 */

export function conditionFailed(name = 'ConditionalCheckFailedException') {
  const err = new Error('The conditional request failed');
  err.name = name;
  return err;
}

function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

export function applyUpdateExpression(item: any, expression: string, names: Record<string, string> = {}, values: Record<string, any> = {}) {
  const next = { ...item };
  const name = (token: string) => names[token] ?? token;
  const clauses = expression.split(/\b(?=SET |REMOVE |ADD )/);
  for (const raw of clauses) {
    const clause = raw.trim();
    if (clause.startsWith('SET ')) {
      for (const assignment of splitTopLevel(clause.slice(4))) {
        const [lhs, rhs] = assignment.split('=').map((part) => part.trim());
        const ifNotExists = /^if_not_exists\((#\w+),\s*(:\w+)\)$/.exec(rhs);
        const listAppend = /^list_append\((#\w+),\s*(:\w+)\)$/.exec(rhs);
        if (listAppend) {
          next[name(lhs)] = [...(next[name(listAppend[1])] ?? []), ...structuredClone(values[listAppend[2]])];
        } else if (ifNotExists) {
          const key = name(ifNotExists[1]);
          next[name(lhs)] = next[key] !== undefined ? next[key] : structuredClone(values[ifNotExists[2]]);
        } else {
          next[name(lhs)] = structuredClone(values[rhs]);
        }
      }
    } else if (clause.startsWith('REMOVE ')) {
      for (const token of splitTopLevel(clause.slice(7))) delete next[name(token)];
    } else if (clause.startsWith('ADD ')) {
      for (const pair of splitTopLevel(clause.slice(4))) {
        const [token, value] = pair.split(/\s+/);
        next[name(token)] = (next[name(token)] ?? 0) + values[value];
      }
    }
  }
  return next;
}

function checkCondition(item: any, input: any): boolean {
  const condition: string | undefined = input.ConditionExpression;
  if (!condition) return true;
  const vals = input.ExpressionAttributeValues ?? {};
  if (condition.includes('attribute_not_exists(bulkMailBatchId)') && item?.bulkMailBatchId) return false;
  if (condition === 'attribute_not_exists(requestId)') return item === undefined;
  if (':voidedAt' in vals) return item !== undefined && item.voidedAt === undefined;
  if (':previous' in vals && condition.startsWith('mailSetting')) return JSON.stringify(item.mailSetting) === JSON.stringify(vals[':previous']);
  if (':handled' in vals && ':batch' in vals) return item?.bulkMailBatchId === vals[':batch'] && item.requestStatus === 'handled';
  if (':auditDate' in vals) return Boolean(item?.createdAt && !item.bulkMailBatchId && !(item.addressQuality?.date > vals[':auditDate']));
  if (':s0' in vals) {
    // Bulk mail batch: `#batchStatus IN (:s0, ...)`, plus `#x >= :minN` guards.
    const allowed = Object.keys(vals).filter((k) => /^:s\d+$/.test(k)).map((k) => vals[k]);
    if (!item || !allowed.includes(item.batchStatus)) return false;
    if (':expectVersion' in vals && item.batchVersion !== vals[':expectVersion']) return false;
    const names = input.ExpressionAttributeNames ?? {};
    for (const [, token, min] of condition.matchAll(/(#\w+) >= (:\w+)/g)) {
      if ((item[names[token]] ?? 0) < vals[min]) return false;
    }
    return true;
  }
  if (':openStatus' in vals) {
    // A duplicate flag arriving after the scan invalidates the selection.
    if (condition.includes('attribute_not_exists(duplicateOf)') && item?.duplicateOf) return false;
    if (':previousKeeper' in vals && item?.duplicateOf !== vals[':previousKeeper']) return false;
    // Bulk mail reservation, request side: an open request in no batch.
    const status = item?.requestStatus ?? 'open';
    return Boolean(item?.createdAt) && status === 'open' && item.bulkMailBatchId === undefined;
  }
  if (':closingStatus' in vals) {
    // Bulk mail reservation, batch side: still closing, with room.
    return item?.batchStatus === 'closing' && Array.isArray(item.requestIds) && item.requestIds.length === vals[':members']
      && item.targetCount === vals[':target'];
  }
  if (':untagBatchId' in vals) {
    return item?.bulkMailBatchId === vals[':untagBatchId'] && item.requestStatus !== vals[':handledStatus'];
  }
  if (':fromStatus' in vals) {
    const status = item?.requestStatus ?? 'open';
    const version = item?.statusVersion ?? 0;
    if (':expectedBatch' in vals && item?.bulkMailBatchId !== vals[':expectedBatch']) return false;
    if (condition.includes('attribute_not_exists(#bulkBatch)') && item?.bulkMailBatchId !== undefined) return false;
    return Boolean(item) && status === vals[':fromStatus'] && version === vals[':expectedVersion'];
  }
  if (':expected' in vals) return item?.version === vals[':expected'];
  if (':nowMs' in vals) {
    // Alert claim: free, or a lease that has expired.
    return item?.alertState === undefined || (item.alertState === 'publishing' && item.leaseUntil <= vals[':nowMs']);
  }
  if (':lease' in vals && ':publishing' in vals) {
    return item?.alertState === 'publishing' && item.leaseUntil === vals[':lease'];
  }
  throw new Error(`fake table: unsupported condition ${condition}`);
}

/**
 * DynamoDB rejects a request whose ExpressionAttributeNames or Values hold an
 * entry no expression uses (ValidationException). Do the same here.
 */
export function assertExpressionsUseAll(input: any) {
  const text = ['UpdateExpression', 'ConditionExpression', 'FilterExpression', 'KeyConditionExpression', 'ProjectionExpression']
    .map((k) => input?.[k] ?? '').join(' ');
  for (const key of [...Object.keys(input?.ExpressionAttributeNames ?? {}), ...Object.keys(input?.ExpressionAttributeValues ?? {})]) {
    const escaped = key.replace(/[#:]/g, (c) => `\\${c}`);
    if (!new RegExp(`${escaped}(?![A-Za-z0-9_])`).test(text)) {
      const err = new Error(`Value provided in ExpressionAttribute${key.startsWith('#') ? 'Names' : 'Values'} unused in expressions: keys: {${key}}`);
      err.name = 'ValidationException';
      throw err;
    }
  }
}

export function createFakeSeedTable() {
  const store = new Map<string, any>();
  const log: any[] = [];

  function update(input: any) {
    const key = input.Key.requestId;
    const item = store.get(key);
    if (!checkCondition(item, input)) return { ok: false };
    const next = applyUpdateExpression(item ?? { requestId: key }, input.UpdateExpression, input.ExpressionAttributeNames, input.ExpressionAttributeValues);
    return { ok: true, apply: () => store.set(key, next), next };
  }

  function put(input: any) {
    const key = input.Item.requestId;
    if (!checkCondition(store.get(key), input)) return { ok: false };
    return { ok: true, apply: () => store.set(key, structuredClone(input.Item)) };
  }

  function scan(input: any) {
    const vals = input.ExpressionAttributeValues ?? {};
    if (':prefix' in vals) {
      const items = [...store.values()].filter((item) => String(item.requestId).startsWith(vals[':prefix'])
        && (vals[':status'] === undefined || item.batchStatus === vals[':status']));
      return { Items: structuredClone(items) };
    }
    if (':batchId' in vals) {
      const items = [...store.values()].filter((item) => item.createdAt !== undefined && item.bulkMailBatchId === vals[':batchId']);
      return { Items: structuredClone(items) };
    }
    const wanted = vals[':waitlisted'] ?? vals[':status'];
    const filter = String(input.FilterExpression ?? '');
    const items = [...store.values()].filter((item) => {
      if (filter.includes('createdAt') && item.createdAt === undefined) return false;
      if (wanted === undefined) return true;
      const status = item.requestStatus ?? 'open';
      return status === wanted;
    });
    return { Items: structuredClone(items) };
  }

  async function send(command: any) {
    const type = command._type ?? command.constructor?.name;
    log.push({ type, input: command.input });
    if (type === 'TransactWriteCommand') {
      for (const op of command.input.TransactItems) assertExpressionsUseAll(op.Update ?? op.Put ?? op.ConditionCheck ?? op.Delete);
    } else {
      assertExpressionsUseAll(command.input);
    }
    if (type === 'BatchGetCommand') {
      const [table, spec] = Object.entries(command.input.RequestItems)[0] as [string, any];
      if (spec.Keys.length > 100 || !spec.ConsistentRead) throw new Error('invalid batch read');
      const rows = spec.Keys.map((key: any) => store.get(key.requestId)).filter(Boolean).reverse();
      return { Responses: { [table]: structuredClone(rows) } };
    }
    if (type === 'GetCommand') {
      const item = store.get(command.input.Key.requestId);
      return { Item: item ? structuredClone(item) : undefined };
    }
    if (type === 'ScanCommand') return scan(command.input);
    if (type === 'UpdateCommand') {
      const result = update(command.input);
      if (!result.ok) throw conditionFailed();
      result.apply!();
      return command.input.ReturnValues === 'ALL_NEW' ? { Attributes: structuredClone(result.next) } : {};
    }
    if (type === 'TransactWriteCommand') {
      const ops = command.input.TransactItems.map((op: any) => (op.Update ? update(op.Update) : put(op.Put)));
      if (ops.some((op: any) => !op.ok)) throw conditionFailed('TransactionCanceledException');
      ops.forEach((op: any) => op.apply());
      return {};
    }
    throw new Error(`fake table: unsupported command ${type}`);
  }

  return { store, log, send };
}
