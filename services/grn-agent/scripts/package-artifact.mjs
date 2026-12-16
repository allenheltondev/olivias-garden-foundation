/**
 * Assembles the AgentCore CodeZip artifact in .artifact/: the bundle
 * (index.js), a package.json and a production node_modules for linux-arm64.
 * scripts/deploy.sh zips it and uploads it under a commit-versioned key.
 *
 * Adapted from rsc-core's scripts/package-agent.mjs. The runtime dependencies
 * are this service's own, minus @readysetcloud/agent, which the bundle
 * inlines. The exact pins (Strands, bedrock-agentcore) come from package.json
 * so the artifact matches what the tests ran against.
 */

import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const staging = join(root, '.artifact');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

const INLINED = new Set(['@readysetcloud/agent']);
const dependencies = Object.fromEntries(Object.entries(pkg.dependencies).filter(([name]) => !INLINED.has(name)));
// @readysetcloud/agent's root also loads these AWS clients at module scope
// (session and task events, decisions). The bundle inlines the package, so
// they must ship as dependencies or the runtime fails on boot.
const agentPkg = JSON.parse(await readFile(join(root, 'node_modules/@readysetcloud/agent/package.json'), 'utf8').catch(() => readFile(join(root, '../../node_modules/@readysetcloud/agent/package.json'), 'utf8')));
for (const [name, range] of Object.entries(agentPkg.dependencies)) {
  if (!(name in dependencies)) dependencies[name] = range;
}

execFileSync(process.execPath, [join(root, 'scripts/build.mjs')], { stdio: 'inherit' });

await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });
await copyFile(join(root, 'dist/index.js'), join(staging, 'index.js'));
await writeFile(
  join(staging, 'package.json'),
  `${JSON.stringify({ name: 'grn-agent-runtime-artifact', private: true, version: pkg.version, type: 'module', dependencies }, null, 2)}\n`
);

execFileSync('npm', ['install', '--omit=dev', '--os=linux', '--cpu=arm64', '--no-audit', '--no-fund', '--no-package-lock'], {
  cwd: staging,
  stdio: 'inherit'
});

console.log(`Agent artifact staged at ${staging}`);
