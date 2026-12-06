// The npm callers of the plugin's `npm` config block: npm-publish.yml (one matrix item per
// package) and mcp-registry.yml (one item per package with a `registry`). They call the reusable
// workflows in ci.repo; see AGENTS.md. These files are never in FIXED_OUTPUTS: removing `npm`
// leaves them on disk (a plugin that stops publishing deletes them by hand).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverJsonOf } from './types.ts';
import type { Config, NpmPackage } from './types.ts';

export const NPM_CALLER_PATHS = {
  publish: '.github/workflows/npm-publish.yml',
  registry: '.github/workflows/mcp-registry.yml',
} as const;

// Backticks are written @@TICK@@ and "$" before "{{" @@EXPR@@ (String.raw templates), as in generate.ts.
const NPM_PUBLISH_CALLER = String.raw`# Publishes this plugin's npm packages, staged for the maintainer's 2FA approval. Started by
# release.yml on a vX.Y.Z tag, or by hand (Run workflow on the tag).
# Generated from plugin.config.json by scripts/build.ts; don't edit by hand. The steps live in the
# CI repo named by @@TICK@@ci.repo@@TICK@@ (reusable workflow, called at @@TICK@@ci.ref@@TICK@@); see AGENTS.md.
name: npm-publish
on: workflow_dispatch
permissions: {}
jobs:
  publish:
    strategy:
      fail-fast: false
      matrix:
        include:
@@ITEMS@@    permissions:
      contents: read
      id-token: write   # npm trusted publishing (OIDC)
    uses: @@USES@@
    with:
      package-dir: @@EXPR@@{{ matrix.package-dir }}
      check-script: @@EXPR@@{{ matrix.check-script }}
      use-token: @@EXPR@@{{ vars.USE_TOKEN == '1' }}
`;

const MCP_REGISTRY_CALLER = String.raw`# Keeps the MCP Registry listing in step with npm: lists each newly published version (every few
# hours, or by hand with Run workflow).
# Generated from plugin.config.json by scripts/build.ts; don't edit by hand. The steps live in the
# CI repo named by @@TICK@@ci.repo@@TICK@@ (reusable workflow, called at @@TICK@@ci.ref@@TICK@@); see AGENTS.md.
name: mcp-registry
on:
  schedule:
    - cron: "17 */6 * * *"
  workflow_dispatch:
permissions: {}
jobs:
  registry:
    strategy:
      fail-fast: false
      matrix:
        include:
@@ITEMS@@    permissions:
      contents: read
      id-token: write   # the registry's GitHub OIDC login
    uses: @@USES@@
    with:
      mcp-name: @@EXPR@@{{ matrix.mcp-name }}
      npm-package: @@EXPR@@{{ matrix.npm-package }}
      package-dir: @@EXPR@@{{ matrix.package-dir }}
      server-json: @@EXPR@@{{ matrix.server-json }}
`;

// A YAML scalar: plain when that is safe, else JSON-quoted (valid YAML).
// Values YAML would read as bool, null or a number are quoted too.
const scalar = (s: string) => (/^[A-Za-z0-9_./-][A-Za-z0-9_./:-]*$/.test(s)
  && !/^(true|false|null|~|yes|no|on|off|y|n|[-+.0-9].*)$/i.test(s) ? s : JSON.stringify(s));

// The package.json "name" of one npm entry; pushes an error and returns undefined without one.
export function npmPackageName(root: string, p: NpmPackage, errors: string[]): string | undefined {
  const file = join(root, p.dir, 'package.json');
  let name: unknown;
  try {
    if (existsSync(file)) name = (JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown }).name;
  } catch { /* unreadable JSON counts as no name */ }
  if (typeof name !== 'string' || name === '') {
    errors.push(`npm: ${p.dir}/package.json is missing or has no name`);
    return undefined;
  }
  return name;
}

// Path -> text of the npm callers; empty when `npm` is not configured.
export function npmCallers(root: string, c: Config, errors: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (!c.npm) return out;
  const uses = (n: string) => `${c.ci.repo}/.github/workflows/plugin-${n}.yml@${c.ci.ref}`;
  const fill = (t: string, n: string, items: string) => t.replaceAll('@@TICK@@', '`').replaceAll('@@EXPR@@', '$')
    .replace('@@ITEMS@@', () => items).replace('@@USES@@', () => uses(n));
  const names = new Map<string, number>();
  const publish: string[] = [];
  const registry: string[] = [];
  c.npm.forEach((p, i) => {
    const name = npmPackageName(root, p, errors);
    if (name !== undefined) {
      const first = names.get(name);
      if (first !== undefined) errors.push(`npm: package name "${name}" is used by npm[${first}] and npm[${i}]`);
      else names.set(name, i);
    }
    if (p.checkScript !== undefined && name !== undefined) {
      const scripts = (readJson(join(root, p.dir, 'package.json')) as { scripts?: Record<string, unknown> } | undefined)?.scripts;
      if (typeof scripts?.[p.checkScript] !== 'string') errors.push(`npm[${i}].checkScript "${p.checkScript}" is not a script in ${p.dir}/package.json`);
    }
    publish.push(`          - package-dir: ${scalar(p.dir)}\n${p.checkScript ? `            check-script: ${scalar(p.checkScript)}\n` : ''}`);
    if (p.registry && name !== undefined) {
      registry.push(`          - mcp-name: ${scalar(p.registry)}\n            npm-package: ${scalar(name)}\n`
        + `            package-dir: ${scalar(p.dir)}\n            server-json: ${scalar(serverJsonOf(p))}\n`);
    }
  });
  out.set(NPM_CALLER_PATHS.publish, fill(NPM_PUBLISH_CALLER, 'npm-publish', publish.join('')));
  if (registry.length) out.set(NPM_CALLER_PATHS.registry, fill(MCP_REGISTRY_CALLER, 'mcp-registry', registry.join('')));
  return out;
}

type Json = Record<string, unknown>;

function readJson(file: string): Json | undefined {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Json) : undefined;
  } catch { return undefined; }
}

// Version and hand-written-file problems of the npm entries (run only under --check: release.sh
// builds in write mode before the sync). Messages that a sync fixes end with the command.
export function npmProblems(root: string, c: Config): string[] {
  const out: string[] = [];
  const fix = `: run node scripts/npm.ts sync ${c.version}`;
  for (const p of c.npm ?? []) {
    const pkg = readJson(join(root, p.dir, 'package.json'));
    if (!pkg) continue; // plan() reports a missing package.json
    if (pkg.version !== c.version) out.push(`npm: ${p.dir}/package.json version ${JSON.stringify(pkg.version)} != config version "${c.version}"${fix}`);
    if (!p.registry) continue;
    if (pkg.mcpName !== p.registry) out.push(`npm: ${p.dir}/package.json mcpName ${JSON.stringify(pkg.mcpName)} != registry "${p.registry}"`);
    const sjPath = serverJsonOf(p);
    const sj = readJson(join(root, sjPath));
    if (!sj) { out.push(`npm: ${sjPath} is missing`); continue; }
    if (sj.name !== p.registry) out.push(`npm: ${sjPath} name ${JSON.stringify(sj.name)} != registry "${p.registry}"`);
    if (sj.version !== c.version) out.push(`npm: ${sjPath} version ${JSON.stringify(sj.version)} != config version "${c.version}"${fix}`);
    const pkgs = Array.isArray(sj.packages) ? (sj.packages as Json[]) : [];
    pkgs.forEach((e, i) => {
      if (e?.version !== c.version) out.push(`npm: ${sjPath} packages[${i}].version ${JSON.stringify(e?.version)} != config version "${c.version}"${fix}`);
    });
    if (pkgs[0]?.identifier !== pkg.name) out.push(`npm: ${sjPath} packages[0].identifier ${JSON.stringify(pkgs[0]?.identifier)} != package name ${JSON.stringify(pkg.name)}`);
    const sub = (sj.repository as Json | undefined)?.subfolder;
    if (sub !== p.dir) out.push(`npm: ${sjPath} repository.subfolder ${JSON.stringify(sub)} != ${JSON.stringify(p.dir)}`);
  }
  return out;
}

// Sets every entry's package version (npm version, so the lockfile follows) and, with a registry,
// the version fields of its server file.
export function syncNpmVersions(root: string, c: Config, version: string): void {
  for (const p of c.npm ?? []) {
    execFileSync('npm', ['version', version, '--no-git-tag-version', '--allow-same-version'],
      { cwd: join(root, p.dir), stdio: ['ignore', 'ignore', 'inherit'] });
    if (!p.registry) continue;
    const file = join(root, serverJsonOf(p));
    const sj = readJson(file);
    if (!sj) throw new Error(`${serverJsonOf(p)} is missing or not JSON`);
    sj.version = version;
    if (Array.isArray(sj.packages)) for (const e of sj.packages as Json[]) e.version = version;
    writeFileSync(file, `${JSON.stringify(sj, null, 2)}\n`);
  }
}

// node scripts/npm.ts sync X.Y.Z   (from the repo root; release.sh calls it)
const real = (f: string) => { try { return realpathSync(f); } catch { return f; } };
if (process.argv[1] !== undefined && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const [cmd, version] = process.argv.slice(2);
  if (cmd !== 'sync' || !/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    console.error('usage: node scripts/npm.ts sync X.Y.Z');
    process.exit(2);
  }
  const c = JSON.parse(readFileSync('plugin.config.json', 'utf8')) as Config;
  if (c.npm) syncNpmVersions(process.cwd(), c, version);
}
