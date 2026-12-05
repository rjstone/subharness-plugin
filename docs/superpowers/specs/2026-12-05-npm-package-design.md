# subharness-mcp on npm (design)

## Why

Publish the bundled MCP server as the npm package `subharness-mcp`, so the plugin can later start
it with a pinned `npx -y subharness-mcp@<version>` and other tools can use it without the plugin.
A trial in this repo only; the template gets it after it settles (the user, 2026-12-05).

## Decisions (the user, 2026-12-05)

- Name `subharness-mcp` (free on npm, checked 2026-12-05).
- Publishing: npm staged publishing (`npm stage publish`, npm >= 11.15.0, Node >= 22.14.0). Each
  release waits for the maintainer's 2FA approval on npm. A new package first appears as a public
  `0.0.0-stage` placeholder.
- First publish with a staging token: secret `NPM_TOKEN` in the GitHub environment `npm`
  (2-minute wait, tags `v*.*.*` only). Environment variable `USE_TOKEN`: `1` = pass the token to
  npm, `0` = trusted publishing (OIDC; no token may reach npm then).
- Start the publish automatically (approach A): the shared release workflow creates the tag and
  Release with `GITHUB_TOKEN`, whose events start no other workflow, except `workflow_dispatch`. A
  relay workflow runs on the release workflow's completion (`workflow_run`) and, when a
  `vX.Y.Z` tag points at that commit, dispatches the publish workflow on that tag, so the `npm`
  environment's tag rule applies. Rejected: B, a manual dispatch per release; doing it in the
  shared release workflow (template change, later).
- The plugin keeps running its own bundle until a published version is live; switching
  `mcp/servers.json` to `npx` is a later, separate step.

## Design

- `mcp/package.json`: publishable (`private` removed), version equal to `plugin.config.json`'s
  (set by `scripts/release-extra.sh`; `scripts/ci.sh` checks they match), `description`,
  `license: MIT`, `repository` (`git+https://github.com/rjstone/subharness-plugin.git`,
  `directory: mcp`), `homepage`, `engines.node >= 22.18`, `bin` as now, `files: ["dist/server.js"]`;
  runtime dependencies move to `devDependencies` (the bundle contains them).
- `mcp/README.md`: short (what it is, `npx -y subharness-mcp`, link to the repo README).
- `.github/workflows/npm-publish.yml` (subharness's own, not template-shared): `workflow_dispatch`,
  refuses to run unless the ref is a `vX.Y.Z` tag equal to `mcp/package.json`'s version;
  `environment: npm`; `permissions: contents: read, id-token: write`; pinned actions; Node 24 plus
  a pinned npm 11.x >= 11.15; `npm ci`, `bundle --check`, copy the root `LICENSE` into `mcp/`,
  `npm pack --dry-run`, then `npm stage publish --access public` in `mcp/` with
  `NODE_AUTH_TOKEN` only when `vars.USE_TOKEN == '1'`.
- `.github/workflows/npm-relay.yml`: `workflow_run` on `release` completed with success, only for
  the default branch; `permissions: actions: write, contents: read`; no `id-token`, no secrets;
  finds a `vX.Y.Z` tag at `head_sha` and dispatches `npm-publish.yml` on it. Event values reach
  scripts through `env:`.
