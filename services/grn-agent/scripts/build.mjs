/**
 * Bundles the runtime entry point to dist/index.js (ESM) for a NODE_22 arm64
 * CodeZip on AgentCore. Adapted from rsc-core's agent-runtime/build.mjs.
 *
 * Our own code and @readysetcloud/agent are inlined. Third-party packages stay
 * external and ship in a production node_modules beside the bundle
 * (scripts/package-artifact.mjs), so esbuild never resolves optional
 * integrations of the Strands SDK that are not installed.
 */

import { build } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXTERNAL = [
  '@strands-agents/sdk',
  '@modelcontextprotocol/sdk',
  'bedrock-agentcore',
  'fastify',
  '@fastify/*',
  '@aws-sdk/*',
  'zod'
];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await build({
  entryPoints: [join(root, 'src/index.mjs')],
  outfile: join(dist, 'index.js'),
  bundle: true,
  external: EXTERNAL,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false,
  sourcemap: false,
  banner: {
    js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);"
  }
});

console.log('Built dist/index.js');
