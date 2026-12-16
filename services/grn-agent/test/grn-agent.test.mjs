import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agentBuilder } from '../src/agent.mjs';
import { MAX_REQUEST_LENGTH, createConnection, parseClientMessage } from '../src/connection.mjs';
import { correlatedFetch, currentCorrelationId, turnCorrelationId, withTurn } from '../src/correlation.mjs';
import { bearerToken, jwtClaims, verifiedUserId } from '../src/identity.mjs';
import { assertAllowedServers, buildMcpClients, parseAllowedHosts } from '../src/mcp.mjs';
import { GUIDED_PLANS, guidedSessionOptions } from '../src/plans.mjs';
import { SessionRefused, openGuidedSession, sessionStore } from '../src/sessions.mjs';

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
function fakeTable() {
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
  const ddb = {
    async send(command) {
      if (command instanceof GetCommand) return { Item: items.get(id(command.input.Key)) };
      const { Item, ExpressionAttributeValues: values } = command.input;
      const existing = items.get(id(Item));
      if (existing && !(existing.userId === values[':userId'] && existing.planId === values[':planId'])) throw conditionFailure();
      items.set(id(Item), Item);
      return {};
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
  const store = sessionStore({ ddb, commands: { GetCommand, PutCommand }, createSession, getSessionConfig, tableName: 'chat', now: () => 1_700_000_000_000 });
  return { store, items };
}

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
    const { config, plan } = await openGuidedSession({ store, sessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    assert.equal(plan.id, 'first-garden');
    assert.equal(config.userId, GROWER);
    assert.equal(config.modelId, 'test-model');
    assert.deepEqual(config.mcpServers, { grn: { url: MCP_URL, forwardConnectionToken: true } });
    const planRow = items.get(`SESSION#${SESSION}|GUIDED_PLAN`);
    assert.equal(planRow.userId, GROWER);
    assert.equal(planRow.expiresAt, 1_700_000_000 + 30 * 24 * 60 * 60);
  });

  it('resumes the grower\'s own session, and starting it again is idempotent', async () => {
    const { store } = fakeTable();
    await openGuidedSession({ store, sessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    const resumed = await openGuidedSession({ store, sessionId: SESSION, userId: GROWER, env: ENV });
    assert.equal(resumed.plan.id, 'first-garden');
    const again = await openGuidedSession({ store, sessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    assert.equal(again.config.userId, GROWER);
  });

  it('refuses another grower\'s session, whether resuming or starting it', async () => {
    const { store } = fakeTable();
    await openGuidedSession({ store, sessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    for (const planId of [undefined, 'first-garden']) {
      await assert.rejects(
        openGuidedSession({ store, sessionId: SESSION, userId: OTHER, planId, env: ENV }),
        (error) => error instanceof SessionRefused && error.code === 'forbidden'
      );
    }
  });

  it('refuses a session whose plan row names someone else, even when the config matches', async () => {
    const { store, items } = fakeTable();
    await openGuidedSession({ store, sessionId: SESSION, userId: GROWER, planId: 'first-garden', env: ENV });
    items.get(`SESSION#${SESSION}|GUIDED_PLAN`).userId = OTHER;
    await assert.rejects(openGuidedSession({ store, sessionId: SESSION, userId: GROWER, env: ENV }), { code: 'forbidden' });
  });

  it('refuses unknown plans, missing sessions, bad ids and unauthenticated callers', async () => {
    const { store } = fakeTable();
    await assert.rejects(openGuidedSession({ store, sessionId: SESSION, userId: GROWER, planId: 'next-season', env: ENV }), { code: 'unknown_plan' });
    await assert.rejects(openGuidedSession({ store, sessionId: SESSION, userId: GROWER, env: ENV }), { code: 'not_found' });
    await assert.rejects(openGuidedSession({ store, sessionId: 'SESSION#x', userId: GROWER, planId: 'first-garden', env: ENV }), { code: 'invalid_session' });
    await assert.rejects(openGuidedSession({ store, sessionId: SESSION, userId: undefined, planId: 'first-garden', env: ENV }), { code: 'unauthenticated' });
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
      memoryManagerFor: (userId, sessionId) => (memory.push([userId, sessionId]), 'memory')
    });
    const config = guidedSessionOptions({ sessionId: SESSION, userId: GROWER, plan: GUIDED_PLANS['first-garden'], env: ENV });
    const { mcpClients } = await build({ sessionId: SESSION, userId: GROWER, config, connectionToken: 'grower-token', connectionCorrelationId: 'conn-1' });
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
  function harness({ userId = GROWER, openSession, handleUserMessage } = {}) {
    const sent = [];
    const calls = { open: [], build: [], turns: [], closed: [] };
    const { store } = fakeTable();
    const connection = createConnection({
      userId,
      send: (message) => sent.push(message),
      log: quiet,
      deps: {
        openSession:
          openSession ??
          ((args) => {
            calls.open.push(args);
            return openGuidedSession({ store, ...args, env: ENV });
          }),
        buildAgent: async (args) => {
          calls.build.push(args);
          return { agent: { id: args.sessionId }, mcpClients: [`mcp-${args.sessionId}`] };
        },
        handleUserMessage:
          handleUserMessage ??
          (async (agent, options) => {
            calls.turns.push({ agent, options, correlationId: currentCorrelationId() });
            options.send({ type: 'complete', session_id: options.sessionId });
          }),
        closeMcpClients: async (clients) => calls.closed.push(...clients)
      }
    });
    return { connection, sent, calls, store };
  }

  it('starts a plan, runs the turn with the verified grower and the turn correlation id, then reuses the agent', async () => {
    const { connection, sent, calls } = harness();
    await connection.onMessage(JSON.stringify({ request: 'Let\'s start', session_id: SESSION, plan_id: 'first-garden', correlation_id: 'turn-0001' }));
    await connection.onMessage(JSON.stringify({ request: 'Yard', session_id: SESSION, reply: { label: 'Yard', value: 'yard' } }));
    assert.equal(calls.build.length, 1);
    assert.equal(calls.turns.length, 2);
    assert.equal(calls.turns[0].options.userId, GROWER);
    assert.equal(calls.turns[0].options.correlationId, 'turn-0001');
    assert.equal(calls.turns[0].correlationId, 'turn-0001');
    assert.deepEqual(calls.turns[1].options.reply, { label: 'Yard', value: 'yard', action: undefined });
    assert.deepEqual(sent.map((m) => m.type), ['complete', 'complete']);
  });

  it('never builds an agent for another grower\'s session', async () => {
    const owner = harness();
    await owner.connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, plan_id: 'first-garden' }));

    const sent = [];
    const built = [];
    const intruder = createConnection({
      userId: OTHER,
      send: (message) => sent.push(message),
      log: quiet,
      deps: {
        openSession: (args) => openGuidedSession({ store: owner.store, ...args, env: ENV }),
        buildAgent: async (args) => (built.push(args), { agent: {}, mcpClients: [] }),
        handleUserMessage: async () => assert.fail('no turn may run'),
        closeMcpClients: async () => {}
      }
    });
    await intruder.onMessage(JSON.stringify({ request: 'show me', session_id: SESSION, correlation_id: 'turn-evil' }));
    assert.equal(built.length, 0);
    assert.equal(sent[0].type, 'error');
    assert.equal(sent[0].error, 'forbidden');
    assert.equal(sent[0].correlation_id, 'turn-evil');
  });

  it('closes the previous session\'s MCP clients when the grower switches sessions, and on close', async () => {
    const { connection, calls } = harness();
    await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, plan_id: 'first-garden' }));
    await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION_2, plan_id: 'first-garden' }));
    assert.deepEqual(calls.closed, [`mcp-${SESSION}`]);
    await connection.onClose();
    assert.deepEqual(calls.closed, [`mcp-${SESSION}`, `mcp-${SESSION_2}`]);
  });

  it('refuses a different plan on an open session', async () => {
    const { connection, sent } = harness();
    await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, plan_id: 'first-garden' }));
    await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, plan_id: 'next-season' }));
    assert.equal(sent.at(-1).error, 'plan_mismatch');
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
    const first = connection.onMessage(JSON.stringify({ request: 'first', session_id: SESSION, plan_id: 'first-garden' }));
    const second = connection.onMessage(JSON.stringify({ request: 'second', session_id: SESSION }));
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([first, second]);
    assert.deepEqual(order, ['start first', 'end first', 'start second', 'end second']);
  });

  it('hides internal errors behind a code and the turn correlation id', async () => {
    const { connection, sent } = harness({
      handleUserMessage: async () => {
        throw new Error('arn:aws:bedrock:secret detail');
      }
    });
    await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, plan_id: 'first-garden', correlation_id: 'turn-0002' }));
    assert.deepEqual(sent, [{ type: 'error', error: 'internal_error', message: 'Something went wrong. Please try again.', correlation_id: 'turn-0002' }]);
  });

  it('answers a malformed message without opening a session', async () => {
    const { connection, sent, calls } = harness();
    await connection.onMessage('not json');
    assert.equal(sent[0].error, 'invalid_json');
    assert.equal(calls.open.length, 0);
  });
});
