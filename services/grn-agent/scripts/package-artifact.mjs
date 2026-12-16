/**
 * Assembles the AgentCore CodeZip artifact in .artifact/ from the committed
 * root package-lock.json, so the deployed runtime has exactly the dependency
 * graph the tests ran against.
 *
 * The workspace's production dependencies are installed with `npm ci` from the
 * root lockfile for linux-arm64 (the runtime's platform). The monorepo layout is
 * kept, so Node resolves packages the same way it does in the repository:
 *
 *   index.js                         imports the bundle below
 *   package.json                     { "type": "module" }
 *   node_modules/                    hoisted production dependencies
 *   services/grn-agent/package.json
 *   services/grn-agent/node_modules/ the workspace's own versions, where they differ
 *   services/grn-agent/dist/index.js the esbuild bundle (scripts/build.mjs)
 *
 * scripts/deploy.sh zips .artifact/; CI packages it and boots it.
 */

import { execFileSync } from 'node:child_process';
import { copyFile, cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const service = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(service, '../..');
const staging = join(service, '.artifact');
const workspace = relative(repo, service);

execFileSync(process.execPath, [join(service, 'scripts/build.mjs')], { stdio: 'inherit' });

await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });

// npm ci checks the lockfile against every workspace's manifest, so copy
// them all, then install only this workspace's production dependencies.
const rootPkg = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'));
await copyFile(join(repo, 'package.json'), join(staging, 'package.json'));
await copyFile(join(repo, 'package-lock.json'), join(staging, 'package-lock.json'));
for (const pattern of rootPkg.workspaces) {
  const parent = pattern.replace(/\/\*$/, '');
  for (const entry of await readdir(join(repo, parent), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = join(repo, parent, entry.name, 'package.json');
    if (!(await lstat(manifest).catch(() => null))) continue;
    await mkdir(join(staging, parent, entry.name), { recursive: true });
    await copyFile(manifest, join(staging, parent, entry.name, 'package.json'));
  }
}

execFileSync(
  'npm',
  [
    'ci',
    '--workspace',
    workspace,
    '--include-workspace-root=false',
    '--omit=dev',
    '--os=linux',
    '--cpu=arm64',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund'
  ],
  { cwd: staging, stdio: 'inherit' }
);

// Keep only this workspace; drop the other manifests, workspace links and
// npm's .bin links, so the zip holds no symlinks.
for (const pattern of rootPkg.workspaces) {
  const parent = pattern.replace(/\/\*$/, '');
  for (const entry of await readdir(join(staging, parent), { withFileTypes: true })) {
    if (join(parent, entry.name) !== workspace) await rm(join(staging, parent, entry.name), { recursive: true, force: true });
  }
  if ((await readdir(join(staging, parent))).length === 0) await rm(join(staging, parent), { recursive: true });
}
await removeSymlinks(staging);
await rm(join(staging, 'package-lock.json'), { force: true });

await cp(join(service, 'dist'), join(staging, workspace, 'dist'), { recursive: true });
await writeFile(join(staging, 'package.json'), `${JSON.stringify({ name: 'grn-agent-runtime-artifact', private: true, type: 'module' }, null, 2)}\n`);
await writeFile(join(staging, 'index.js'), `import './${workspace}/dist/index.js';\n`);

console.log(`Agent artifact staged at ${staging}`);

/** Removes every symlink under `dir`: workspace links and `.bin` entries. */
async function removeSymlinks(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) await rm(path, { force: true });
    else if (entry.isDirectory()) await removeSymlinks(path);
  }
}
