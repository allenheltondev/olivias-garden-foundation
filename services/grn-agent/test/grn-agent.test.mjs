import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agentBuilder } from '../src/agent.mjs';
import { CHAT_ENTITLEMENT_KEY, checkChatEntitlement } from '../src/chat-entitlement.mjs';
import { MAX_REQUEST_LENGTH, createConnection, parseClientMessage } from '../src/connection.mjs';
import { correlatedFetch, currentCorrelationId, turnCorrelationId, withTurn } from '../src/correlation.mjs';
import { bearerToken, jwtClaims, verifiedUserId } from '../src/identity.mjs';
import { assertAllowedServers, buildMcpClients, parseAllowedHosts } from '../src/mcp.mjs';
import { GUIDED_PLANS, guidedSessionOptions } from '../src/plans.mjs';
import { LeaseLost, fencedSnapshotStorage, isLeaseLost } from '../src/fenced-storage.mjs';
import { SessionRefused, TURN_LEASE_MS, openGuidedSession, sessionStore, storageSessionId } from '../src/sessions.mjs';

const GROWER = 'grower-sub-1';
const OTHER = 'grower-sub-2';
const SESSION = '0b5c1c38-0d47-4d55-9d3b-2f7d0c3e9a11';
const SESSION_2 = '7f0e3f2c-6a1d-4f9c-8a4b-1d2e3f4a5b6c';
const MCP_URL = 'https://api.example.org/grn-mcp';
const ENV = { GRN_MCP_URL: MCP_URL, GUIDE_MODEL_ID: 'test-model' };
const quiet = { info() {}, warn() {}, error() {} };

function jwt(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part(claims)}.signature`;
}

function conditionFailure() {
  const error = new Error('The conditional request failed');
  error.name = 'ConditionalCheckFailedException';
  return error;
}

/** An in-memory chat table that applies the same conditions DynamoDB would. */
function fakeTable({ clock = { now: 1_700_000_000_000 } } = {}) {
  const items = new Map();
  const id = (key) => `${key.pk}|${key.sk}`;
  class GetCommand {
    constructor(input) {
      this.input = input;
    }
  }
  class PutCommand {
    constructor(input) {
      this.input = input;
    }
  }
  class UpdateCommand {
    constructor(input) {
      this.input = input;
    }
  }
  class QueryCommand {
    constructor(input) {
      this.input = input;
    }
  }
  class TransactWriteCommand {
    constructor(input) {
      this.input = input;
    }
  }
  const reads = [];
  const ddb = {
    async send(command) {
      if (command instanceof GetCommand) {
        reads.push(command.input);
        // DynamoDB returns copies, never live references.
        return { Item: structuredClone(items.get(id(command.input.Key))) };
      }
      if (command instanceof QueryCommand) {
        reads.push(command.input);
        const { ':pk': pk, ':prefix': prefix } = command.input.ExpressionAttributeValues;
        return { Items: structuredClone([...items.values()].filter((item) => item.pk === pk && item.sk.startsWith(prefix))) };
      }
      if (command instanceof TransactWriteCommand) {
        const [{ ConditionCheck: check }, ...puts] = command.input.TransactItems;
        const lease = items.get(id(check.Key));
        const v = check.ExpressionAttributeValues;
        if (!lease || lease.holder !== v[':holder'] || lease.epoch !== v[':epoch']) {
          const error = new Error('Transaction cancelled');
          error.name = 'TransactionCanceledException';
          error.CancellationReasons = [{ Code: 'ConditionalCheckFailed' }, ...puts.map(() => ({ Code: 'None' }))];
          throw error;
        }
        for (const { Put } of puts) items.set(id(Put.Item), structuredClone(Put.Item));
        return {};
      }
      if (command instanceof PutCommand) {
        const { Item, ExpressionAttributeValues: values } = command.input;
        const existing = items.get(id(Item));
        if (existing && !(existing.userId === values[':userId'] && existing.planId === values[':planId'])) throw conditionFailure();
        items.set(id(Item), Item);
        return {};
      }
      // The three turn-lease updates in sessions.mjs.
      const { Key, UpdateExpression: update, ExpressionAttributeValues: v } = command.input;
      const existing = items.get(id(Key));
      let next;
      if (update.startsWith('SET entity')) {
        if (existing && !(existing.leaseExpiresAt < v[':now'] || existing.holder === v[':holder'])) throw conditionFailure();
        next = { ...Key, ...existing, entity: v[':entity'], userId: v[':userId'], holder: v[':holder'], leaseExpiresAt: v[':leaseExpiresAt'], expiresAt: v[':expiresAt'], epoch: (existing?.epoch ?? 0) + v[':one'] };
      } else {
        if (!existing || existing.holder !== v[':holder'] || existing.epoch !== v[':epoch']) throw conditionFailure();
        if (update.includes('REMOVE holder')) {
          next = { ...existing, leaseExpiresAt: v[':zero'] };
          delete next.holder;
        } else {
          next = { ...existing, leaseExpiresAt: v[':leaseExpiresAt'] };
        }
      }
      items.set(id(Key), next);
      return { Attributes: next };
    }
  };
  const createSession = async (options) => {
    const key = { pk: `SESSION#${options.sessionId}`, sk: 'CONFIG' };
    if (items.has(id(key))) throw conditionFailure();
    const { tableName: _tableName, ...config } = options;
    items.set(id(key), { ...key, ...config, createdAt: 1 });
    return { ...config, createdAt: 1 };
  };
  const getSessionConfig = async (sessionId) => {
    const item = items.get(id({ pk: `SESSION#${sessionId}`, sk: 'CONFIG' }));
    if (!item) return null;
    const { pk: _pk, sk: _sk, ...config } = item;
    return config;
  };
  const store = sessionStore({
    ddb,
    commands: { GetCommand, PutCommand, UpdateCommand },
    createSession,
    getSessionConfig,
    tableName: 'chat',
    now: () => clock.now
  });
  const storageFor = (fence) =>
    fencedSnapshotStorage({ ddb, commands: { GetCommand, QueryCommand, TransactWriteCommand }, tableName: 'chat', now: () => clock.now }, fence);
  return { store, items, clock, storageFor, reads };
}

const storageKey = (userId, sk) => `SESSION#${storageSessionId(userId, SESSION)}|${sk}`;

describe('identity', () => {
  it('reads the verified grower from the forwarded access token', () => {
    const headers = { Authorization: `Bearer ${jwt({ sub: GROWER, token_use: 'access' })}` };
    assert.equal(verifiedUserId(headers), GROWER);
    assert.equal(jwtClaims(bearerToken(headers)).token_use, 'access');
  });

  it('has no grower without a bearer token, and ignores a custom user-id header', () => {
    assert.equal(verifiedUserId({}), undefined);
    assert.equal(verifiedUserId({ 'x-amzn-bedrock-agentcore-runtime-custom-user-id': GROWER }), undefined);
    assert.equal(verifiedUserId({ authorization: 'Bearer not-a-jwt' }), undefined);
  });
});

describe('the MCP allowlist', () => {
  it('parses MCP_ALLOWED_HOSTS and treats an empty value as none', () => {
    assert.deepEqual(parseAllowedHosts(' API.example.org , other.example.org ,'), ['api.example.org', 'other.example.org']);
    assert.deepEqual(parseAllowedHosts(''), []);
    assert.deepEqual(parseAllowedHosts(undefined), []);
  });

  it('fails closed: an empty allowlist refuses grn-mcp', () => {
    assert.throws(() => assertAllowedServers({ grn: { url: MCP_URL } }, []), /not allowed/);
  });

  it('refuses other hosts, plain http and stdio servers', () => {
    const allowed = ['api.example.org'];
    assert.throws(() => assertAllowedServers({ evil: { url: 'https://evil.example.com/mcp' } }, allowed), /not allowed/);
    assert.throws(() => assertAllowedServers({ grn: { url: 'http://api.example.org/grn-mcp' } }, allowed), /https/);
    assert.throws(() => assertAllowedServers({ local: { command: 'node' } }, allowed), /https/);
  });

  it('forwards the grower token only to the allowlisted grn-mcp host', () => {
    const built = [];
    class Transport {
      constructor(url, options) {
        this.url = url;
        this.options = options;
      }
    }
    class McpClient {
      constructor(args) {
        built.push(args);
      }
    }
    const clients = buildMcpClients(
      { grn: { url: MCP_URL, forwardConnectionToken: true } },
      { connectionToken: 'grower-token', allowedHosts: ['api.example.org'], connectionCorrelationId: 'conn-1', deps: { Transport, McpClient } }
    );
    assert.equal(clients.length, 1);
    assert.equal(built[0].transport.url.href, MCP_URL);
    assert.equal(built[0].transport.options.requestInit.headers.Authorization, 'Bearer grower-token');

    assert.throws(
      () =>
        buildMcpClients(
          { grn: { url: 'https://evil.example.com/mcp', forwardConnectionToken: true } },
          { connectionToken: 'grower-token', allowedHosts: ['api.example.org'], deps: { Transport, McpClient } }
        ),
      /not allowed/
    );
    assert.equal(built.length, 1);
  });
});

describe('correlation ids', () => {
  it('keeps a well-formed client id and replaces anything else', () => {
    assert.equal(turnCorrelationId('abc12345-turn'), 'abc12345-turn');
    assert.match(turnCorrelationId('bad id\n'), /^[0-9a-f-]{36}$/);
    assert.match(turnCorrelationId(undefined), /^[0-9a-f-]{36}$/);
  });

  it('stamps the current turn on every MCP request, and the connection id outside a turn', async () => {
    const seen = [];
    const fetcher = correlatedFetch('conn-1', async (_url, init) => {
      seen.push(new Headers(init.headers).get('x-correlation-id'));
      return new Response('{}');
    });
    await fetcher('https://api.example.org/grn-mcp', { headers: { accept: 'application/json' } });
    await withTurn('turn-0001', async () => {
      await Promise.resolve();
      assert.equal(currentCorrelationId(), 'turn-0001');
      await fetcher('https://api.example.org/grn-mcp', {});
    });
    assert.deepEqual(seen, ['conn-1', 'turn-0001']);
  });
});

describe('guided sessions', () => {
  it('only offers known plans', () => {
    assert.deepEqual(Object.keys(GUIDED_PLANS), ['first-garden']);
  });

  it('starts a first-garden session owned by the verified grower, with grn-mcp as its only tool server', async () => {
    const { store, items } = fakeTable();
    const { config, plan } = await openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    assert.equal(plan.id, 'first-garden');
    assert.equal(config.userId, GROWER);
    assert.equal(config.modelId, 'test-model');
    assert.deepEqual(config.mcpServers, { grn: { url: MCP_URL, forwardConnectionToken: true } });
    const planRow = items.get(storageKey(GROWER, 'GUIDED_PLAN'));
    assert.equal(planRow.userId, GROWER);
    assert.equal(planRow.expiresAt, 1_700_000_000 + 30 * 24 * 60 * 60);
  });

  it('resumes the grower\'s own session, and starting it again is idempotent', async () => {
    const { store } = fakeTable();
    await openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    const resumed = await openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, env: ENV });
    assert.equal(resumed.plan.id, 'first-garden');
    const again = await openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    assert.equal(again.config.userId, GROWER);
  });

  it('gives another grower presenting the same id their own conversation, never the owner\'s', async () => {
    const { store } = fakeTable();
    await openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    await assert.rejects(openGuidedSession({ store, clientSessionId: SESSION, userId: OTHER, env: ENV }), { code: 'not_found' });
    const theirs = await openGuidedSession({ store, clientSessionId: SESSION, userId: OTHER, planId: 'first-garden', env: ENV });
    assert.equal(theirs.config.userId, OTHER);
    assert.notEqual(theirs.storageSessionId, storageSessionId(GROWER, SESSION));
  });

  it('refuses a stored config whose owner is not the verified grower', async () => {
    const { store, items } = fakeTable();
    await openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    items.get(storageKey(GROWER, 'CONFIG')).userId = OTHER;
    for (const planId of [undefined, 'first-garden']) {
      await assert.rejects(
        openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId, env: ENV }),
        (error) => error instanceof SessionRefused && error.code === 'forbidden'
      );
    }
  });

  it('refuses a session whose plan row names someone else, even when the config matches', async () => {
    const { store, items } = fakeTable();
    await openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    items.get(storageKey(GROWER, 'GUIDED_PLAN')).userId = OTHER;
    await assert.rejects(openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, env: ENV }), { code: 'forbidden' });
  });

  it('refuses unknown plans, missing sessions, bad ids and unauthenticated callers', async () => {
    const { store } = fakeTable();
    await assert.rejects(openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, planId: 'next-season', env: ENV }), { code: 'unknown_plan' });
    await assert.rejects(openGuidedSession({ store, clientSessionId: SESSION, userId: GROWER, env: ENV }), { code: 'not_found' });
    await assert.rejects(openGuidedSession({ store, clientSessionId: 'SESSION#x', userId: GROWER, planId: 'first-garden', env: ENV }), { code: 'invalid_session' });
    await assert.rejects(openGuidedSession({ store, clientSessionId: SESSION, userId: undefined, planId: 'first-garden', env: ENV }), { code: 'unauthenticated' });
  });

  it('needs the grn-mcp url', () => {
    assert.throws(() => guidedSessionOptions({ sessionId: SESSION, userId: GROWER, plan: GUIDED_PLANS['first-garden'], env: {} }), /GRN_MCP_URL/);
  });
});

describe('building a session agent', () => {
  it('attaches grn-mcp as the grower and scopes memory to the verified grower', async () => {
    const assistants = [];
    const memory = [];
    class Transport {
      constructor(url, options) {
        this.options = options;
      }
    }
    class McpClient {
      constructor(args) {
        this.args = args;
      }
    }
    const build = agentBuilder({
      createAssistant: (options) => (assistants.push(options), { options }),
      McpClient,
      Transport,
      allowedHosts: ['api.example.org'],
      tableName: 'chat',
      memoryManagerFor: (userId, sessionId) => (memory.push([userId, sessionId]), 'memory'),
      storageFor: (fence) => ({ fencedFor: fence })
    });
    const config = guidedSessionOptions({ sessionId: SESSION, userId: GROWER, plan: GUIDED_PLANS['first-garden'], env: ENV });
    const fence = { sessionId: SESSION, holder: null, epoch: null };
    await assert.rejects(build({ sessionId: SESSION, userId: GROWER, config }), /turn fence/);
    const { mcpClients } = await build({ sessionId: SESSION, userId: GROWER, config, fence, connectionToken: 'grower-token', connectionCorrelationId: 'conn-1' });
    assert.equal(assistants[0].storage.fencedFor, fence);
    assert.equal(mcpClients.length, 1);
    assert.equal(mcpClients[0].args.transport.options.requestInit.headers.Authorization, 'Bearer grower-token');
    assert.equal(assistants[0].tableName, 'chat');
    assert.equal(assistants[0].modelId, 'test-model');
    assert.equal(assistants[0].memoryManager, 'memory');
    assert.deepEqual(memory, [[GROWER, SESSION]]);
  });
});

describe('client messages', () => {
  it('accepts the protocol fields and the optional plan, correlation and reply', () => {
    const { message } = parseClientMessage(
      JSON.stringify({ request: 'Yard', session_id: SESSION, plan_id: 'first-garden', correlation_id: 'abc12345', reply: { label: 'Yard', value: 'yard', action: 'propose' } })
    );
    assert.deepEqual(message, { request: 'Yard', sessionId: SESSION, planId: 'first-garden', correlationId: 'abc12345', reply: { label: 'Yard', value: 'yard', action: 'propose' } });
  });

  it('rejects malformed messages with a stable code', () => {
    assert.equal(parseClientMessage('{').error, 'invalid_json');
    assert.equal(parseClientMessage('[]').error, 'invalid_message');
    assert.equal(parseClientMessage(JSON.stringify({ session_id: SESSION })).error, 'invalid_message');
    assert.equal(parseClientMessage(JSON.stringify({ request: 'hi' })).error, 'invalid_message');
    assert.equal(parseClientMessage(JSON.stringify({ request: 'x'.repeat(MAX_REQUEST_LENGTH + 1), session_id: SESSION })).error, 'invalid_message');
    assert.equal(parseClientMessage(JSON.stringify({ request: 'hi', session_id: SESSION, reply: { value: 'x' } })).error, 'invalid_message');
  });
});

describe('a grower connection', () => {
  let holders = 0;

  /** A connection over a real session store; `table` may be shared to model two sockets. */
  function harness({ userId = GROWER, table = fakeTable(), handleUserMessage } = {}) {
    const sent = [];
    const calls = { open: [], build: [], turns: [], closed: [] };
    const { store } = table;
    const connection = createConnection({
      userId,
      send: (message) => sent.push(message),
      log: quiet,
      deps: {
        openSession: (args) => {
          calls.open.push(args);
          return openGuidedSession({ store, ...args, userId, env: ENV });
        },
        buildAgent: async (args) => {
          calls.build.push(args);
          return { agent: { id: args.sessionId, build: calls.build.length }, mcpClients: [`mcp-${args.sessionId}`] };
        },
        handleUserMessage:
          handleUserMessage ??
          (async (agent, options) => {
            calls.turns.push({ agent, options, correlationId: currentCorrelationId() });
            options.send({ type: 'complete', session_id: options.sessionId });
          }),
        closeMcpClients: async (clients) => calls.closed.push(...clients),
        acquireTurn: (...args) => store.acquireTurn(...args),
        renewTurn: (...args) => store.renewTurn(...args),
        releaseTurn: (...args) => store.releaseTurn(...args),
        newHolderId: () => `holder-${++holders}`
      }
    });
    return { connection, sent, calls, table };
  }

  const message = (fields) => JSON.stringify({ request: 'hi', session_id: SESSION, ...fields });

  it('starts a plan, runs the turn with the verified grower and the turn correlation id, then reuses the agent', async () => {
    const { connection, sent, calls } = harness();
    await connection.onMessage(message({ request: 'Let\'s start', plan_id: 'first-garden', correlation_id: 'turn-0001' }));
    await connection.onMessage(message({ request: 'Yard', reply: { label: 'Yard', value: 'yard' } }));
    assert.equal(calls.build.length, 1);
    assert.equal(calls.turns.length, 2);
    assert.equal(calls.turns[0].options.userId, GROWER);
    assert.equal(calls.turns[0].options.sessionId, storageSessionId(GROWER, SESSION));
    assert.equal(calls.turns[0].options.correlationId, 'turn-0001');
    assert.equal(calls.turns[0].correlationId, 'turn-0001');
    assert.deepEqual(calls.turns[1].options.reply, { label: 'Yard', value: 'yard', action: undefined });
    // The browser only ever sees its own session id.
    assert.deepEqual(sent, [
      { type: 'complete', session_id: SESSION },
      { type: 'complete', session_id: SESSION }
    ]);
  });

  it('never builds an agent for another grower\'s session', async () => {
    const owner = harness();
    await owner.connection.onMessage(message({ plan_id: 'first-garden' }));

    const sent = [];
    const built = [];
    const intruder = createConnection({
      userId: OTHER,
      send: (out) => sent.push(out),
      log: quiet,
      deps: {
        // Even a store that ignored the owner binding must still refuse.
        openSession: (args) => openGuidedSession({ store: owner.table.store, ...args, clientSessionId: SESSION, userId: GROWER, env: ENV }).then(() => {
          throw new SessionRefused('forbidden', 'This conversation belongs to someone else.');
        }),
        buildAgent: async (args) => (built.push(args), { agent: {}, mcpClients: [] }),
        handleUserMessage: async () => assert.fail('no turn may run'),
        closeMcpClients: async () => {},
        acquireTurn: async () => assert.fail('no lease for a refused session'),
        renewTurn: async () => true,
        releaseTurn: async () => 0,
        newHolderId: () => 'x'
      }
    });
    await intruder.onMessage(message({ request: 'show me', correlation_id: 'turn-evil' }));
    assert.equal(built.length, 0);
    assert.equal(sent[0].error, 'forbidden');
    assert.equal(sent[0].correlation_id, 'turn-evil');
  });

  it('closes the previous session\'s MCP clients when the grower switches sessions, and on close', async () => {
    const { connection, calls } = harness();
    await connection.onMessage(message({ plan_id: 'first-garden' }));
    await connection.onMessage(message({ session_id: SESSION_2, plan_id: 'first-garden' }));
    const first = `mcp-${storageSessionId(GROWER, SESSION)}`;
    const second = `mcp-${storageSessionId(GROWER, SESSION_2)}`;
    assert.deepEqual(calls.closed, [first]);
    await connection.onClose();
    assert.deepEqual(calls.closed, [first, second]);
  });

  it('refuses a different plan on an open session', async () => {
    const { connection, sent } = harness();
    await connection.onMessage(message({ plan_id: 'first-garden' }));
    await connection.onMessage(message({ plan_id: 'next-season' }));
    assert.equal(sent.at(-1).error, 'unknown_plan');
  });

  it('runs turns one at a time in arrival order', async () => {
    const order = [];
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const { connection } = harness({
      handleUserMessage: async (_agent, options) => {
        order.push(`start ${options.request}`);
        if (options.request === 'first') await gate;
        order.push(`end ${options.request}`);
      }
    });
    const first = connection.onMessage(message({ request: 'first', plan_id: 'first-garden' }));
    const second = connection.onMessage(message({ request: 'second' }));
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([first, second]);
    assert.deepEqual(order, ['start first', 'end first', 'start second', 'end second']);
  });

  it('hides internal errors behind a code and the turn correlation id, and frees the lease', async () => {
    const table = fakeTable();
    const { connection, sent } = harness({
      table,
      handleUserMessage: async () => {
        throw new Error('arn:aws:bedrock:secret detail');
      }
    });
    await connection.onMessage(message({ plan_id: 'first-garden', correlation_id: 'turn-0002' }));
    assert.deepEqual(sent, [{ type: 'error', error: 'internal_error', message: 'Something went wrong. Please try again.', correlation_id: 'turn-0002' }]);
    assert.equal(table.items.get(storageKey(GROWER, 'TURN_LEASE')).leaseExpiresAt, 0);
  });

  it('answers a malformed message without opening a session', async () => {
    const { connection, sent, calls } = harness();
    await connection.onMessage('not json');
    assert.equal(sent[0].error, 'invalid_json');
    assert.equal(calls.open.length, 0);
  });
});

describe('two connections to one conversation', () => {
  it('lets only one turn run at a time: a second socket, or a reconnect mid-turn, is told the session is busy', async () => {
    const table = fakeTable();
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const { connection: tabA } = connectionOn(table, {
      handleUserMessage: async (_agent, options) => {
        if (options.request === 'slow') await gate;
        options.send({ type: 'complete', session_id: options.sessionId });
      }
    });
    const tabB = connectionOn(table);
    const running = tabA.onMessage(JSON.stringify({ request: 'slow', session_id: SESSION, plan_id: 'first-garden' }));
    await new Promise((resolve) => setImmediate(resolve));
    await tabB.connection.onMessage(JSON.stringify({ request: 'from the other tab', session_id: SESSION }));
    assert.equal(tabB.sent[0].error, 'session_busy');
    assert.equal(tabB.calls.build.length, 0);
    release();
    await running;
    // Once the first turn ends, the other socket can take its turn.
    await tabB.connection.onMessage(JSON.stringify({ request: 'now', session_id: SESSION }));
    assert.deepEqual(tabB.sent.at(-1), { type: 'complete', session_id: SESSION });
  });

  it('reloads history when another socket ran a turn since this one last did', async () => {
    const table = fakeTable();
    const tabA = connectionOn(table);
    const tabB = connectionOn(table);
    await tabA.connection.onMessage(JSON.stringify({ request: 'one', session_id: SESSION, plan_id: 'first-garden' }));
    await tabB.connection.onMessage(JSON.stringify({ request: 'two', session_id: SESSION }));
    await tabA.connection.onMessage(JSON.stringify({ request: 'three', session_id: SESSION }));
    await tabA.connection.onMessage(JSON.stringify({ request: 'four', session_id: SESSION }));
    // A: built for turn one, rebuilt for turn three (B's turn two moved the
    // epoch on), reused for turn four.
    assert.equal(tabA.calls.build.length, 2);
    assert.equal(tabB.calls.build.length, 1);
    assert.equal(table.items.get(storageKey(GROWER, 'TURN_LEASE')).epoch, 4);
  });

  it('lets a new socket take over a lease whose holder stopped renewing it', async () => {
    const table = fakeTable();
    const holder = 'crashed-runtime';
    await openGuidedSession({ store: table.store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    await table.store.acquireTurn(storageSessionId(GROWER, SESSION), GROWER, holder);
    const tab = connectionOn(table);
    await tab.connection.onMessage(JSON.stringify({ request: 'hello?', session_id: SESSION }));
    assert.equal(tab.sent[0].error, 'session_busy');
    table.clock.now += TURN_LEASE_MS + 1;
    await tab.connection.onMessage(JSON.stringify({ request: 'hello?', session_id: SESSION }));
    assert.deepEqual(tab.sent.at(-1), { type: 'complete', session_id: SESSION });
    assert.equal(await table.store.releaseTurn(storageSessionId(GROWER, SESSION), holder, 1), false);
  });
});

describe('a reused session id', () => {
  it('never reaches another grower\'s history, even after the ownership rows expire and snapshots survive', async () => {
    const table = fakeTable();
    await openGuidedSession({ store: table.store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    // The package keeps snapshots alive with fresh TTLs on every write.
    const ownerSnapshot = storageKey(GROWER, 'LATEST#agent#default');
    table.items.set(ownerSnapshot, { history: 'the first grower\'s conversation' });
    // CONFIG and GUIDED_PLAN expire and are removed.
    table.items.delete(storageKey(GROWER, 'CONFIG'));
    table.items.delete(storageKey(GROWER, 'GUIDED_PLAN'));

    const claimed = await openGuidedSession({ store: table.store, clientSessionId: SESSION, userId: OTHER, planId: 'first-garden', env: ENV });
    assert.notEqual(claimed.storageSessionId, storageSessionId(GROWER, SESSION));
    assert.equal(claimed.config.userId, OTHER);
    const partition = `SESSION#${claimed.storageSessionId}|`;
    const visible = [...table.items.keys()].filter((key) => key.startsWith(partition));
    assert.ok(visible.every((key) => !key.endsWith('LATEST#agent#default')));
    assert.ok(table.items.has(ownerSnapshot));
  });

  it('is stable per grower and different between growers', () => {
    assert.equal(storageSessionId(GROWER, SESSION), storageSessionId(GROWER, SESSION.toUpperCase()));
    assert.notEqual(storageSessionId(GROWER, SESSION), storageSessionId(OTHER, SESSION));
    assert.match(storageSessionId(GROWER, SESSION), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });
});

let connections = 0;
function connectionOn(table, { userId = GROWER, handleUserMessage } = {}) {
  const sent = [];
  const calls = { build: [] };
  const id = ++connections;
  const { store } = table;
  const connection = createConnection({
    userId,
    send: (out) => sent.push(out),
    log: quiet,
    deps: {
      openSession: (args) => openGuidedSession({ store, ...args, userId, env: ENV }),
      buildAgent: async (args) => (calls.build.push(args), { agent: {}, mcpClients: [] }),
      handleUserMessage: handleUserMessage ?? (async (_agent, options) => options.send({ type: 'complete', session_id: options.sessionId })),
      closeMcpClients: async () => {},
      acquireTurn: (...args) => store.acquireTurn(...args),
      renewTurn: (...args) => store.renewTurn(...args),
      releaseTurn: (...args) => store.releaseTurn(...args),
      newHolderId: () => `conn-${id}:${Math.random()}`
    }
  });
  return { connection, sent, calls };
}

describe('fenced snapshot storage', () => {
  const location = (sessionId) => ({ sessionId, scope: 'agent', scopeId: 'default' });

  async function leased(table, holder = 'turn-1') {
    await openGuidedSession({ store: table.store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    const sessionId = storageSessionId(GROWER, SESSION);
    const epoch = await table.store.acquireTurn(sessionId, GROWER, holder);
    return { sessionId, epoch, fence: { sessionId, holder, epoch } };
  }

  it('writes the package\'s keys and shapes while this turn holds the lease, and reads strongly consistently', async () => {
    const table = fakeTable();
    const { sessionId, fence } = await leased(table);
    const storage = table.storageFor(fence);
    await storage.saveSnapshot({ location: location(sessionId), snapshotId: 'latest', isLatest: true, snapshot: { messages: ['hi'] } });
    await storage.saveManifest({ location: location(sessionId), manifest: { schemaVersion: '1.0' } });
    assert.deepEqual(table.items.get(`SESSION#${sessionId}|LATEST#agent#default`).snapshotId, 'latest');
    assert.equal(table.items.get(`SESSION#${sessionId}|SNAPSHOT#agent#default#latest`).entity, 'Snapshot');
    assert.equal(table.items.get(`SESSION#${sessionId}|MANIFEST#agent#default`).entity, 'SnapshotManifest');
    assert.deepEqual(await storage.loadSnapshot({ location: location(sessionId) }), { messages: ['hi'] });
    assert.deepEqual(await storage.listSnapshotIds({ location: location(sessionId) }), ['latest']);
    assert.equal((await storage.loadManifest({ location: location(sessionId) })).schemaVersion, '1.0');
    assert.ok(table.reads.filter((r) => r.TableName === 'chat' && !r.Key?.sk?.match(/CONFIG|GUIDED_PLAN/)).every((r) => r.ConsistentRead === true));
  });

  it('refuses every write outside a turn, after release, and from a superseded holder or epoch', async () => {
    const table = fakeTable();
    const { sessionId, epoch, fence } = await leased(table);
    const write = (f) => table.storageFor(f).saveSnapshot({ location: location(sessionId), snapshotId: 'latest', isLatest: true, snapshot: {} });
    await assert.rejects(write({ sessionId, holder: null, epoch }), LeaseLost);
    await assert.rejects(write({ ...fence, sessionId: storageSessionId(OTHER, SESSION) }), LeaseLost);
    await assert.rejects(write({ ...fence, epoch: epoch - 1 }), LeaseLost);
    assert.equal(await table.store.releaseTurn(sessionId, 'turn-1', epoch), true);
    await assert.rejects(write(fence), LeaseLost);
    await assert.rejects(table.storageFor(fence).saveManifest({ location: location(sessionId), manifest: {} }), LeaseLost);
    await assert.rejects(table.storageFor(fence).deleteSession({ sessionId }), /not supported/);
    assert.ok(isLeaseLost(new Error('wrapped', { cause: new LeaseLost() })));
  });
});

describe('a turn that outlives its lease', () => {
  /**
   * An agent that behaves like the package's for persistence: it loads the
   * latest snapshot when first used, keeps history in memory, and saves the
   * whole history after the turn.
   */
  function connectionWithHistory(table, gates = {}) {
    const sent = [];
    const builds = [];
    let n = 0;
    const id = ++connections;
    const { store } = table;
    const connection = createConnection({
      userId: GROWER,
      send: (out) => sent.push(out),
      log: quiet,
      deps: {
        openSession: (args) => openGuidedSession({ store, ...args, userId: GROWER, env: ENV }),
        buildAgent: async ({ sessionId, fence }) => {
          builds.push(sessionId);
          return { agent: { sessionId, storage: table.storageFor(fence), history: null }, mcpClients: [] };
        },
        handleUserMessage: async (agent, options) => {
          const at = { sessionId: agent.sessionId, scope: 'agent', scopeId: 'default' };
          agent.history ??= (await agent.storage.loadSnapshot({ location: at }))?.messages ?? [];
          agent.history.push(options.request);
          await gates[options.request];
          await agent.storage.saveSnapshot({ location: at, snapshotId: 'latest', isLatest: true, snapshot: { messages: [...agent.history] } });
          options.send({ type: 'complete', session_id: options.sessionId });
        },
        closeMcpClients: async () => {},
        acquireTurn: (...args) => store.acquireTurn(...args),
        renewTurn: (...args) => store.renewTurn(...args),
        releaseTurn: (...args) => store.releaseTurn(...args),
        newHolderId: () => `conn-${id}:${++n}`
      }
    });
    return { connection, sent, builds };
  }

  const latest = (table) => table.items.get(`SESSION#${storageSessionId(GROWER, SESSION)}|SNAPSHOT#agent#default#latest`)?.snapshot.messages;

  it('cannot overwrite the history of the socket that took over, and that socket and the stale one both reload', async () => {
    const table = fakeTable();
    let resume;
    const stall = new Promise((resolve) => (resume = resolve));
    const tabA = connectionWithHistory(table, { 'a-stalled': stall });
    const tabB = connectionWithHistory(table);

    await tabA.connection.onMessage(JSON.stringify({ request: 'a1', session_id: SESSION, plan_id: 'first-garden' }));
    await tabB.connection.onMessage(JSON.stringify({ request: 'b1', session_id: SESSION }));
    assert.deepEqual(latest(table), ['a1', 'b1']);

    // A's next turn reloads (B ran in between), then stalls past its lease.
    const stalled = tabA.connection.onMessage(JSON.stringify({ request: 'a-stalled', session_id: SESSION }));
    await new Promise((resolve) => setImmediate(resolve));
    table.clock.now += TURN_LEASE_MS + 1;

    // B takes over the expired lease. Its cached agent predates A's turn, so
    // it reloads before answering, and its write commits.
    await tabB.connection.onMessage(JSON.stringify({ request: 'b2', session_id: SESSION }));
    assert.deepEqual(tabB.sent.at(-1), { type: 'complete', session_id: SESSION });
    assert.equal(tabB.builds.length, 2);
    assert.deepEqual(latest(table), ['a1', 'b1', 'b2']);

    // A resumes and tries to persist after B's turn: refused, history intact.
    resume();
    await stalled;
    assert.equal(tabA.sent.at(-1).error, 'turn_superseded');
    assert.deepEqual(latest(table), ['a1', 'b1', 'b2']);

    // A's next turn reloads what B committed.
    await tabA.connection.onMessage(JSON.stringify({ request: 'a3', session_id: SESSION }));
    assert.deepEqual(latest(table), ['a1', 'b1', 'b2', 'a3']);
    assert.equal(tabA.builds.length, 3);
  });
});

describe('the chat entitlement gate (#503)', () => {
  const ENTITLEMENTS_URL = 'https://api.example.org/grn/me/entitlements';

  function entitlementsResponse(body, status = 200) {
    return {
      status,
      json: async () => {
        if (body instanceof Error) throw body;
        return body;
      }
    };
  }

  it('allows a grower whose entitlements include ai.assistant.chat', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return entitlementsResponse({ tier: 'pro', entitlementsVersion: 'v1', entitlements: ['core.discovery', CHAT_ENTITLEMENT_KEY], policy: {} });
    };
    const result = await checkChatEntitlement({ fetchImpl, entitlementsUrl: ENTITLEMENTS_URL, token: 'grower-token', correlationId: 'turn-1' });
    assert.equal(result.allowed, true);
    assert.equal(result.tier, 'pro');
    assert.ok(result.entitlements.includes(CHAT_ENTITLEMENT_KEY));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, ENTITLEMENTS_URL);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer grower-token');
    // The token never appears in the result.
    assert.ok(!JSON.stringify(result).includes('grower-token'));
  });

  it('locks a grower whose tier lacks the key, with the feature_locked shape', async () => {
    for (const tier of ['free', 'supporter']) {
      const fetchImpl = async () => entitlementsResponse({ tier, entitlementsVersion: 'v1', entitlements: ['core.discovery'], policy: {} });
      const result = await checkChatEntitlement({ fetchImpl, entitlementsUrl: ENTITLEMENTS_URL, token: 'grower-token', correlationId: 'turn-2' });
      assert.equal(result.allowed, false);
      assert.deepEqual(result.error, {
        type: 'error',
        error: 'feature_locked',
        entitlement_key: CHAT_ENTITLEMENT_KEY,
        required_tier: 'pro',
        upgrade_hint_key: 'upgrade.pro',
        retryable: false,
        correlation_id: 'turn-2'
      });
    }
  });

  it('omits correlation_id when none is provided', async () => {
    const fetchImpl = async () => entitlementsResponse({ tier: 'free', entitlementsVersion: 'v1', entitlements: [], policy: {} });
    const result = await checkChatEntitlement({ fetchImpl, entitlementsUrl: ENTITLEMENTS_URL, token: 'grower-token' });
    assert.equal(result.allowed, false);
    assert.equal(result.error.error, 'feature_locked');
    assert.ok(!('correlation_id' in result.error));
  });

  it('fails closed, retryable, when the lookup itself fails', async () => {
    const cases = [
      ['network throw', async () => { throw new Error('socket hang up'); }],
      ['non-2xx', async () => entitlementsResponse({}, 500)],
      ['non-2xx 403', async () => entitlementsResponse({}, 403)],
      ['malformed JSON', async () => entitlementsResponse(new Error('Unexpected token'))],
      ['missing entitlements', async () => entitlementsResponse({ tier: 'pro', policy: {} })],
      ['non-array entitlements', async () => entitlementsResponse({ tier: 'pro', entitlements: 'ai.assistant.chat' })],
      ['null body', async () => entitlementsResponse(null)]
    ];
    for (const [name, fetchImpl] of cases) {
      const result = await checkChatEntitlement({ fetchImpl, entitlementsUrl: ENTITLEMENTS_URL, token: 'grower-token', correlationId: 'turn-3' });
      assert.equal(result.allowed, false, name);
      assert.equal(result.error.error, 'entitlement_lookup_failed', name);
      assert.equal(result.error.retryable, true, name);
      assert.equal(result.error.entitlement_key, CHAT_ENTITLEMENT_KEY, name);
      assert.equal(result.error.required_tier, 'pro', name);
      assert.equal(result.error.upgrade_hint_key, 'upgrade.pro', name);
      assert.equal(result.error.correlation_id, 'turn-3', name);
    }
  });

  it('refuses without calling fetch when the token or URL is missing', async () => {
    let called = 0;
    const fetchImpl = async () => { called += 1; return entitlementsResponse({ tier: 'pro', entitlements: [CHAT_ENTITLEMENT_KEY] }); };
    for (const args of [
      { fetchImpl, entitlementsUrl: ENTITLEMENTS_URL, token: undefined },
      { fetchImpl, entitlementsUrl: ENTITLEMENTS_URL, token: '' },
      { fetchImpl, entitlementsUrl: undefined, token: 'grower-token' },
      { fetchImpl, entitlementsUrl: '', token: 'grower-token' }
    ]) {
      const result = await checkChatEntitlement(args);
      assert.equal(result.allowed, false);
      assert.equal(result.error.error, 'entitlement_lookup_failed');
      assert.equal(result.error.retryable, true);
    }
    assert.equal(called, 0);
  });

  it('a refused turn never opens a session, builds an agent or calls a model', async () => {
    const table = fakeTable();
    const sent = [];
    const calls = { open: 0, build: 0, turns: 0 };
    const connection = createConnection({
      userId: GROWER,
      send: (out) => sent.push(out),
      log: quiet,
      deps: {
        checkEntitlement: async () => ({
          allowed: false,
          error: {
            type: 'error',
            error: 'feature_locked',
            entitlement_key: CHAT_ENTITLEMENT_KEY,
            required_tier: 'pro',
            upgrade_hint_key: 'upgrade.pro',
            retryable: false,
            correlation_id: 'turn-lock'
          }
        }),
        openSession: async () => { calls.open += 1; return openGuidedSession({ store: table.store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV }); },
        buildAgent: async () => { calls.build += 1; return { agent: {}, mcpClients: [] }; },
        handleUserMessage: async () => { calls.turns += 1; },
        closeMcpClients: async () => {},
        acquireTurn: async () => 1,
        renewTurn: async () => true,
        releaseTurn: async () => true,
        newHolderId: () => 'holder-lock'
      }
    });
    await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, plan_id: 'first-garden', correlation_id: 'turn-lock' }));
    assert.equal(calls.open, 0);
    assert.equal(calls.build, 0);
    assert.equal(calls.turns, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'error');
    assert.equal(sent[0].error, 'feature_locked');
    assert.equal(sent[0].entitlement_key, CHAT_ENTITLEMENT_KEY);
    assert.equal(sent[0].required_tier, 'pro');
    assert.equal(sent[0].upgrade_hint_key, 'upgrade.pro');
    assert.equal(sent[0].correlation_id, 'turn-lock');
  });

  it('a lookup failure refuses the turn with the retryable error, start and resume alike', async () => {
    const table = fakeTable();
    // Start a session first so a resume is possible.
    await openGuidedSession({ store: table.store, clientSessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    const sent = [];
    const calls = { open: 0, build: 0, turns: 0 };
    const connection = createConnection({
      userId: GROWER,
      send: (out) => sent.push(out),
      log: quiet,
      deps: {
        checkEntitlement: async () => ({
          allowed: false,
          error: {
            type: 'error',
            error: 'entitlement_lookup_failed',
            entitlement_key: CHAT_ENTITLEMENT_KEY,
            required_tier: 'pro',
            upgrade_hint_key: 'upgrade.pro',
            retryable: true
          }
        }),
        openSession: async () => { calls.open += 1; return openGuidedSession({ store: table.store, clientSessionId: SESSION, userId: GROWER, env: ENV }); },
        buildAgent: async () => { calls.build += 1; return { agent: {}, mcpClients: [] }; },
        handleUserMessage: async () => { calls.turns += 1; },
        closeMcpClients: async () => {},
        acquireTurn: async () => 1,
        renewTurn: async () => true,
        releaseTurn: async () => true,
        newHolderId: () => 'holder-lookup'
      }
    });
    // Resume (no plan_id) and start (plan_id) are both gated.
    await connection.onMessage(JSON.stringify({ request: 'resume', session_id: SESSION, correlation_id: 'turn-r1' }));
    await connection.onMessage(JSON.stringify({ request: 'start', session_id: SESSION, plan_id: 'first-garden', correlation_id: 'turn-r2' }));
    assert.equal(calls.open, 0);
    assert.equal(calls.build, 0);
    assert.equal(calls.turns, 0);
    assert.equal(sent.length, 2);
    assert.ok(sent.every((m) => m.error === 'entitlement_lookup_failed' && m.retryable === true));
  });

  it('an allowed grower runs turns normally', async () => {
    const table = fakeTable();
    const sent = [];
    const calls = { open: 0, build: 0, turns: 0 };
    const connection = createConnection({
      userId: GROWER,
      send: (out) => sent.push(out),
      log: quiet,
      deps: {
        checkEntitlement: async () => ({ allowed: true, tier: 'pro', entitlements: [CHAT_ENTITLEMENT_KEY] }),
        openSession: async (args) => { calls.open += 1; return openGuidedSession({ store: table.store, ...args, userId: GROWER, env: ENV }); },
        buildAgent: async () => { calls.build += 1; return { agent: {}, mcpClients: [] }; },
        handleUserMessage: async (_agent, options) => { calls.turns += 1; options.send({ type: 'complete', session_id: options.sessionId }); },
        closeMcpClients: async () => {},
        acquireTurn: (...args) => table.store.acquireTurn(...args),
        renewTurn: (...args) => table.store.renewTurn(...args),
        releaseTurn: (...args) => table.store.releaseTurn(...args),
        newHolderId: () => 'holder-ok'
      }
    });
    await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, plan_id: 'first-garden' }));
    assert.equal(calls.open, 1);
    assert.equal(calls.build, 1);
    assert.equal(calls.turns, 1);
    assert.deepEqual(sent, [{ type: 'complete', session_id: SESSION }]);
  });
});
