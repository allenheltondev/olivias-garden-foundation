import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../scripts/deploy.sh', import.meta.url));

// Exercise the actual shell entry point against a fresh runtime stack, without
// AWS credentials or network calls. Every unexpected AWS command fails.
function runDeploy(t, environment, apiUrl) {
  const root = mkdtempSync(join(tmpdir(), 'grn-agent-deploy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'services/grn-agent/.artifact'), { recursive: true });
  const samArgs = join(root, 'sam-args');
  const awsCalls = join(root, 'aws-calls');
  function mock(name, lines) {
    writeFileSync(join(bin, name), ['#!/usr/bin/env bash', 'set -euo pipefail', ...lines, ''].join('\n'), { mode: 0o755 });
  }
  mock('aws', [
    'printf "%s\\n" "$*" >> "$AWS_CALLS"',
    'case "$1 $2" in',
    '  "cloudformation describe-stacks")',
    '    stack="$4"; query="$8"',
    '    case "$stack:$query" in',
    '      "$GRN_MCP_STACK_NAME:"*McpServerUrl*) echo "https://mcp.example.test/mcp" ;;',
    '      "$GRN_STACK_NAME:"*"OutputKey==\'ApiUrl\'"*) echo "$TEST_API_URL" ;;',
    '      "$GRN_STACK_NAME:"*GuidanceDerivedTableName*) echo derived-test ;;',
    '      "$GRN_AGENT_STACK_NAME:"*StackStatus*) exit 1 ;;',
    '      "$GRN_AGENT_STACK_NAME:"*AgentRuntimeArn*) exit 1 ;;',
    '      "$GRN_AGENT_STACK_NAME:"*AgentWebSocketUrl*) echo "wss://agent.example.test/ws" ;;',
    '      *) echo "Unexpected stack/query: $stack $query" >&2; exit 2 ;;',
    '    esac ;;',
    '  "sts get-caller-identity") echo 123456789012 ;;',
    '  "s3api head-bucket"|"s3 cp") exit 0 ;;',
    '  *) echo "Unexpected aws: $*" >&2; exit 2 ;;',
    'esac',
  ]);
  mock('npm', ['exit 0']);
  mock('zip', ['exit 0']);
  mock('sam', ['printf "%s\\n" "$@" > "$SAM_ARGS"']);
  const result = spawnSync('bash', [script], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      ENVIRONMENT: environment,
      GRN_STACK_NAME: `grn-${environment}`,
      GRN_MCP_STACK_NAME: `mcp-${environment}`,
      GRN_AGENT_STACK_NAME: `agent-${environment}`,
      AWS_REGION: 'us-east-1',
      GITHUB_SHA: 'test-revision',
      TEST_API_URL: apiUrl,
      SAM_ARGS: samArgs,
      AWS_CALLS: awsCalls,
    },
  });
  return { result, samArgs, awsCalls };
}

for (const [environment, apiUrl] of [
  ['prod', 'https://api.example.test/grn'],
  ['staging', 'https://example.execute-api.us-east-1.amazonaws.com/api'],
]) {
  test(`deploy passes the ${environment} GRN ApiUrl to a fresh runtime stack`, { skip: process.platform === 'win32' }, (t) => {
    const { result, samArgs, awsCalls } = runDeploy(t, environment, apiUrl);
    assert.equal(result.status, 0, result.stderr);
    const calls = readFileSync(awsCalls, 'utf8');
    assert.match(calls, new RegExp(`describe-stacks --stack-name grn-${environment} .*OutputKey=='ApiUrl'`));
    const args = readFileSync(samArgs, 'utf8').trim().split('\n');
    const overrides = args.slice(args.indexOf('--parameter-overrides') + 1);
    assert.deepEqual(overrides.filter((arg) => arg.startsWith('GrnApiUrl=')), [`GrnApiUrl=${apiUrl}`]);
    assert.ok(overrides.includes('GrnMcpUrl=https://mcp.example.test/mcp'));
    assert.ok(overrides.includes('GuidanceDerivedTableName=derived-test'));
  });
}

test('deploy aborts before packaging or SAM when the GRN ApiUrl output is absent', { skip: process.platform === 'win32' }, (t) => {
  const { result, samArgs, awsCalls } = runDeploy(t, 'prod', 'None');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Stack grn-prod has no ApiUrl output/);
  assert.equal(existsSync(samArgs), false);
  assert.doesNotMatch(readFileSync(awsCalls, 'utf8'), /sts get-caller-identity|s3 cp/);
});
