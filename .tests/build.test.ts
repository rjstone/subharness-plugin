// Generator tests: each builds a throwaway plugin folder in the temp directory (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diff, merge, plan, write } from '../scripts/generate.ts';
import { spawnSync } from 'node:child_process';
import { npmProblems, syncNpmVersions } from '../scripts/npm.ts';
import { parseFrontmatter } from '../scripts/frontmatter.ts';
import { HARNESSES, nameProblem, repoNameOf } from '../scripts/types.ts';

const NAME = 'demo-plugin';

function config(over: Record<string, unknown> = {}) {
  return {
    name: NAME, displayName: 'Demo', version: '1.2.3', description: 'A demo plugin.',
    shortDescription: 'Demo', author: { name: 'someone' }, license: 'MIT', keywords: ['demo'],
    icon: 'assets/icon.png', category: 'Developer Tools',
    harnesses: Object.fromEntries(HARNESSES.map((h) => [h, true])),
    ci: { repo: 'rjstone/plugin-marketplace', ref: 'main', templateRepo: 'rjstone/harness-plugin-template', notifyMarketplace: true },
    ...over,
  };
}

function put(root: string, path: string, content: string) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

// A plugin folder named NAME (Gemini wants the folder to match), with one skill and an icon.
function fixture(cfg: Record<string, unknown> = config()): string {
  const root = join(mkdtempSync(join(tmpdir(), 'hpt-')), NAME);
  mkdirSync(root);
  put(root, 'plugin.config.json', JSON.stringify(cfg));
  put(root, 'assets/icon.png', 'png');
  put(root, 'skills/hello/SKILL.md', '---\nname: hello\ndescription: Use when testing.\nmetadata:\n  version: "0.1.0"\n---\nBody\n');
  put(root, '.opencode/plugins/demo-plugin.js', 'export default {};\n');
  return root;
}

const read = (root: string, p: string) => JSON.parse(readFileSync(join(root, p), 'utf8'));

test('writes every enabled manifest, then --check is clean', () => {
  const root = fixture();
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.warnings, []);
  write(root, p);
  for (const f of ['plugin.json', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json',
    '.cursor-plugin/plugin.json', '.antigravity-plugin/plugin.json', 'gemini-extension.json',
    'skills/index.json', '.kimi-plugin/plugin.json', '.muse-plugin/plugin.json', 'package.json']) {
    assert.ok(existsSync(join(root, f)), f);
  }
  assert.deepEqual(diff(root, plan(root)), { stale: [], missing: [], leftover: [] });
  const ap = read(root, 'plugin.json');
  assert.equal(ap.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.deepEqual(ap.extensions['com.openai'].hooks, {});
  assert.equal(read(root, '.claude-plugin/plugin.json').version, '1.2.3');
  assert.equal(read(root, '.claude-plugin/marketplace.json').plugins[0].source, './');
  assert.deepEqual(read(root, 'skills/index.json'), { skills: [{ name: 'hello', version: '0.1.0', files: ['SKILL.md'] }] });
  const pkg = read(root, 'package.json');
  // opencode documents an `exports` map, not `main`.
  assert.deepEqual(pkg.exports, { '.': './.opencode/plugins/demo-plugin.js' });
  assert.equal('main' in pkg, false);
  assert.ok(pkg.keywords.includes('pi-package'));
  assert.deepEqual(pkg.pi, { skills: ['./skills'] });
});

test('Cursor and Kimi manifests carry the fields their docs and official examples use', () => {
  const root = fixture(config({ author: { name: 'someone', email: 'a@b.c', url: 'https://b.c' } }));
  put(root, '.opencode/plugins/demo-plugin.js', 'export default {};');
  write(root, plan(root));
  const cursor = read(root, '.cursor-plugin/plugin.json');
  // Cursor's official plugin-template sets displayName, though its reference page does not list it.
  assert.equal(cursor.displayName, 'Demo');
  assert.equal(cursor.logo, 'assets/icon.png');
  assert.deepEqual(cursor.author, { name: 'someone', email: 'a@b.c' });
  const kimi = read(root, '.kimi-plugin/plugin.json');
  assert.equal('capabilities' in kimi.interface, false);
  assert.equal(kimi.skills, './skills/');
});

test('copies the icon into .claude-plugin/ and leaves the icon key out of the Claude manifest', () => {
  const root = fixture();
  write(root, plan(root));
  assert.equal(readFileSync(join(root, '.claude-plugin/icon.png'), 'utf8'), 'png');
  assert.equal('icon' in read(root, '.claude-plugin/plugin.json'), false);
  put(root, 'assets/icon.png', 'new');
  assert.deepEqual(diff(root, plan(root)).stale, ['.claude-plugin/icon.png']);
  write(root, plan(root));
  assert.equal(readFileSync(join(root, '.claude-plugin/icon.png'), 'utf8'), 'new');
  put(root, 'plugin.config.json', JSON.stringify(config({ harnesses: { ...config().harnesses, claude: false } })));
  write(root, plan(root));
  assert.equal(existsSync(join(root, '.claude-plugin/icon.png')), false);
});

test('the opencode catalog leaves out Python caches, so running tests cannot make it stale', () => {
  const root = fixture();
  put(root, 'skills/hello/scripts/x.py', 'pass\n');
  write(root, plan(root));
  put(root, 'skills/hello/scripts/__pycache__/x.cpython-312.pyc', 'c');
  put(root, 'skills/hello/scripts/y.pyc', 'c');
  assert.deepEqual(read(root, 'skills/index.json').skills[0].files, ['SKILL.md', 'scripts/x.py']);
  assert.deepEqual(diff(root, plan(root)).stale, []);
});

test('check reports a hand edit as stale', () => {
  const root = fixture();
  write(root, plan(root));
  put(root, 'gemini-extension.json', '{}\n');
  assert.deepEqual(diff(root, plan(root)).stale, ['gemini-extension.json']);
});

test('turning a harness off removes its files', () => {
  const root = fixture();
  write(root, plan(root));
  const off = config();
  (off.harnesses as Record<string, boolean>).cursor = false;
  put(root, 'plugin.config.json', JSON.stringify(off));
  const p = plan(root);
  assert.deepEqual(diff(root, p).leftover, ['.cursor-plugin/plugin.json']);
  write(root, p);
  assert.ok(!existsSync(join(root, '.cursor-plugin/plugin.json')));
});

test('MCP servers get each harness variable spelling', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    local: { type: 'stdio', command: 'node', args: ['{root}/mcp/server.js'], env: { DATA: '{data}' } },
    remote: { type: 'http', url: 'https://example.com/mcp' },
  } }));
  // Gemini has no data variable: its copy leaves the DATA entry out (tested below).
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const ap = read(root, 'mcp.json');
  assert.equal(ap.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.deepEqual(ap.mcpServers.local, { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/mcp/server.js'], env: { DATA: '${PLUGIN_DATA}' } });
  assert.deepEqual(ap.mcpServers.remote, { type: 'streamable-http', url: 'https://example.com/mcp' });
  const cl = read(root, '.mcp.json');
  assert.deepEqual(cl.mcpServers.local.args, ['${CLAUDE_PLUGIN_ROOT}/mcp/server.js']);
  assert.equal(cl.mcpServers.remote.type, 'http');
  // Cursor gets its servers inline, with its own root variable and no {data} entry.
  assert.deepEqual(read(root, '.cursor-plugin/plugin.json').mcpServers, {
    local: { command: 'node', args: ['${CURSOR_PLUGIN_ROOT}/mcp/server.js'] },
    remote: { url: 'https://example.com/mcp' },
  });
  assert.deepEqual(read(root, 'mcp_config.json').mcpServers.local.args, ['${PLUGIN_ROOT}/mcp/server.js']);
});

test('{data} with Gemini on is an error, and so is a path in command', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    a: { type: 'stdio', command: 'node', args: ['{data}/x'] },
    b: { type: 'stdio', command: '{root}/bin/server' },
  } }));
  const errors = plan(root).errors.join('\n');
  assert.match(errors, /a \(gemini\).*\{data\}/);
  assert.match(errors, /a \(cursor\).*\{data\}/);
  assert.match(errors, /server b: command must be one bare token/);
});

test('Gemini leaves out env entries that use {data}, and keeps the rest', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['{root}/s.js'], env: { STATE: '{data}/state', MODE: 'x', ONLY: '{data}' } },
    t: { type: 'stdio', command: 'node', args: ['{root}/t.js'], env: { STATE: '{data}' } },
  } }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const g = read(root, 'gemini-extension.json');
  assert.deepEqual(g.mcpServers.s.env, { MODE: 'x' });
  assert.equal(g.mcpServers.t.env, undefined);
  assert.deepEqual(read(root, '.mcp.json').mcpServers.s.env, { STATE: '${CLAUDE_PLUGIN_DATA}/state', MODE: 'x', ONLY: '${CLAUDE_PLUGIN_DATA}' });
});

test('{client} becomes the client type in single-harness files and is left out elsewhere', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['{root}/s.js'], env: { SUBHARNESS_CLIENT_TYPE: '{client}', K: 'v' } },
  } }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  assert.deepEqual(read(root, 'gemini-extension.json').mcpServers.s.env, { SUBHARNESS_CLIENT_TYPE: 'gemini', K: 'v' });
  assert.deepEqual(read(root, 'mcp_config.json').mcpServers.s.env, { SUBHARNESS_CLIENT_TYPE: 'antigravity', K: 'v' });
  assert.deepEqual(read(root, '.mcp.json').mcpServers.s.env, { K: 'v' });
  assert.deepEqual(read(root, 'mcp.json').mcpServers.s.env, { K: 'v' });
});

test('{client} outside env is an error for outputs without a client type', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['--client-type', '{client}'] },
  } }));
  assert.match(plan(root).errors.join('\n'), /\(claude\).*\{client\}/);
});

test('targets are merged into one output only and never copied elsewhere', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: {
      type: 'stdio', command: 'node', args: ['{root}/s.js'],
      targets: { antigravity: { timeoutSeconds: 600, tools: { agent: { eager: true } } }, gemini: { timeout: 600000 } },
    },
  } }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const a = read(root, 'mcp_config.json').mcpServers.s;
  assert.equal(a.timeoutSeconds, 600);
  assert.equal(a.tools.agent.eager, true);
  assert.equal(read(root, 'gemini-extension.json').mcpServers.s.timeout, 600000);
  for (const f of ['.mcp.json', 'mcp.json']) {
    const s = read(root, f).mcpServers.s;
    for (const k of ['timeoutSeconds', 'timeout', 'tools', 'targets']) assert.equal(s[k], undefined, `${f} ${k}`);
  }
  assert.equal(a.targets, undefined);
});

test('targets naming an unknown output is an error', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['x'], targets: { bogus: {} } },
  } }));
  assert.match(plan(root).errors.join('\n'), /targets/);
});

test('Cursor gets inline servers with ${CURSOR_PLUGIN_ROOT}, cwd and headers', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['{root}/s.js'], cwd: '{root}/mcp', env: { MODE: 'x' } },
    r: { type: 'http', url: 'https://example.com/mcp', headers: { A: 'b' } },
  } }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const m = read(root, '.cursor-plugin/plugin.json').mcpServers;
  assert.deepEqual(m.s, { command: 'node', args: ['${CURSOR_PLUGIN_ROOT}/s.js'], env: { MODE: 'x' }, cwd: '${CURSOR_PLUGIN_ROOT}/mcp' });
  assert.deepEqual(m.r, { url: 'https://example.com/mcp', headers: { A: 'b' } });
  assert.equal(m.s.type, undefined);
});

test('Cursor leaves out env entries that use {data} or {client}, and keeps the rest', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['{root}/s.js'], env: { STATE: '{data}/state', C: '{client}', MODE: 'x' } },
    t: { type: 'stdio', command: 'node', args: ['{root}/t.js'], env: { STATE: '{data}' } },
  } }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const m = read(root, '.cursor-plugin/plugin.json').mcpServers;
  assert.deepEqual(m.s.env, { MODE: 'x' });
  assert.equal(m.t.env, undefined);
});

test('targets.cursor merges into the Cursor servers only', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['{root}/s.js'], targets: { cursor: { timeout: 5, env: { X: '{root}' } } } },
  } }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const c = read(root, '.cursor-plugin/plugin.json').mcpServers.s;
  assert.equal(c.timeout, 5);
  assert.deepEqual(c.env, { X: '${CURSOR_PLUGIN_ROOT}' });
  for (const f of ['.mcp.json', 'mcp.json', 'gemini-extension.json']) {
    const s = read(root, f).mcpServers.s;
    assert.equal(s.timeout, undefined, f);
  }
});

test('.mcp.json is written only when claude is on', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: { s: { type: 'stdio', command: 'node', args: ['{root}/s.js'] } } }));
  const off = config();
  (off.harnesses as Record<string, boolean>).claude = false;
  put(root, 'plugin.config.json', JSON.stringify(off));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  assert.ok(!existsSync(join(root, '.mcp.json')));
  assert.deepEqual(read(root, '.cursor-plugin/plugin.json').mcpServers.s.args, ['${CURSOR_PLUGIN_ROOT}/s.js']);
  // and with claude on, it is there again
  put(root, 'plugin.config.json', JSON.stringify(config()));
  const q = plan(root);
  write(root, q);
  assert.ok(existsSync(join(root, '.mcp.json')));
});

test('Gemini gets ${extensionPath} and a context file when GEMINI.md exists', () => {
  const root = fixture();
  put(root, 'GEMINI.md', '# Context\n');
  put(root, 'mcp/servers.json', JSON.stringify({ servers: { s: { type: 'stdio', command: 'node', args: ['{root}/s.js'] } } }));
  write(root, plan(root));
  const g = read(root, 'gemini-extension.json');
  assert.equal(g.contextFileName, 'GEMINI.md');
  assert.deepEqual(g.mcpServers.s.args, ['${extensionPath}/s.js']);
});

test('agents become Copilot .agent.md files with name and description only', () => {
  const root = fixture();
  put(root, 'agents/reviewer.md', '---\nname: reviewer\ndescription: Reviews code.\nmodel: sonnet\n---\n\nYou review code.\n');
  write(root, plan(root));
  const out = readFileSync(join(root, 'com.github.copilot/agents/reviewer.agent.md'), 'utf8');
  assert.equal(out, '---\nname: "reviewer"\ndescription: "Reviews code."\n---\n\nYou review code.\n');
  put(root, 'agents/reviewer.md', 'no frontmatter');
  assert.match(plan(root).errors.join(), /agents\/reviewer.md/);
});

test('Cursor manifest points at hooks-cursor.json when it exists', () => {
  const root = fixture();
  put(root, 'hooks/hooks-cursor.json', '{"version":1,"hooks":{}}\n');
  write(root, plan(root));
  assert.equal(read(root, '.cursor-plugin/plugin.json').hooks, './hooks/hooks-cursor.json');
});

test('Pi extensions are listed from .pi/extensions', () => {
  const root = fixture();
  put(root, '.pi/extensions/demo.ts', 'export default function () {}\n');
  write(root, plan(root));
  assert.deepEqual(read(root, 'package.json').pi.extensions, ['./.pi/extensions/demo.ts']);
});

test('config problems are reported, and nothing is generated', () => {
  const root = fixture(config({ name: 'Bad_Name', version: '1', displayName: 'x'.repeat(31) }));
  const p = plan(root);
  assert.equal(p.files.size, 0);
  const all = p.errors.join('\n');
  assert.match(all, /name must be lowercase/);
  assert.match(all, /version must be semver/);
  assert.match(all, /displayName must be at most 30/);
});

test('skill problems are reported', () => {
  const root = fixture();
  put(root, 'skills/other/SKILL.md', '---\nname: wrong\ndescription: Use when.\n---\n');
  put(root, 'skills/empty/.keep', '');
  put(root, 'skills/hello/sub/SKILL.md', '---\nname: sub\ndescription: x\n---\n');
  const all = plan(root).errors.join('\n');
  assert.match(all, /skills\/other\/SKILL.md: name must equal the folder name/);
  assert.match(all, /skills\/other\/SKILL.md: metadata.version is required/);
  assert.match(all, /skills\/empty\/ has no SKILL.md/);
  assert.match(all, /skills\/hello\/ has a nested SKILL.md/);
});

test('opencode on without its entry file is an error', () => {
  const root = fixture();
  const cfg = config();
  put(root, 'plugin.config.json', JSON.stringify(cfg));
  writeFileSync(join(root, '.opencode/plugins/demo-plugin.js'), '');
  assert.deepEqual(plan(root).errors, []);
  put(root, 'plugin.config.json', JSON.stringify(config({ name: 'other-name' })));
  assert.match(plan(root).errors.join(), /\.opencode\/plugins\/other-name\.js does not exist/);
});

test('per-harness blocks merge into one manifest only', () => {
  const root = fixture(config({ claude: { userConfig: { k: { type: 'string', title: 'K', description: 'k' } } }, codex: { interface: { capabilities: ['Read'] } } }));
  write(root, plan(root));
  assert.ok(read(root, '.claude-plugin/plugin.json').userConfig.k);
  assert.equal(read(root, '.cursor-plugin/plugin.json').userConfig, undefined);
  const openai = read(root, 'plugin.json').extensions['com.openai'];
  assert.deepEqual(openai.interface.capabilities, ['Read']);
  assert.equal(openai.interface.displayName, 'Demo');
});

test('name rule and helpers', () => {
  assert.equal(nameProblem('good-name-2'), undefined);
  for (const bad of ['claude', 'claude-x', 'anthropic-x', 'a.b', 'a--b', '-a', 'A', 'x'.repeat(65)]) {
    assert.ok(nameProblem(bad), bad);
  }
  assert.deepEqual(merge({ a: { b: 1, c: [1] } }, { a: { c: [2] } }), { a: { b: 1, c: [2] } });
  const fm = parseFrontmatter('---\nname: x\ndescription: >-\n  one\n  two\nmetadata:\n  version: "1.0.0"\n---\nbody');
  assert.deepEqual(fm?.data, { name: 'x', description: 'one two', metadata: { version: '1.0.0' } });
  assert.equal(fm?.body, 'body');
});

test('repoNameOf reads the last path segment of the repository URL', () => {
  assert.equal(repoNameOf('https://github.com/o/x-plugin'), 'x-plugin');
  assert.equal(repoNameOf('https://github.com/o/x-plugin.git'), 'x-plugin');
  assert.equal(repoNameOf('https://github.com/o/x-plugin/'), 'x-plugin');
  assert.equal(repoNameOf('https://github.com/'), undefined);
  assert.equal(repoNameOf(undefined), undefined);
});

test('a repo named <name>-plugin: every manifest says <name>, Gemini says the repo name', () => {
  const root = fixture(config({ name: 'demo', repository: 'https://github.com/someone/demo-plugin' }));
  put(root, '.opencode/plugins/demo.js', 'export default {};\n');
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.warnings, []);
  write(root, p);
  for (const f of ['plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json',
    '.antigravity-plugin/plugin.json', '.kimi-plugin/plugin.json', '.muse-plugin/plugin.json', 'package.json']) {
    assert.equal(read(root, f).name, 'demo', f);
  }
  const m = read(root, '.claude-plugin/marketplace.json');
  assert.equal(m.name, 'demo');
  assert.equal(m.plugins[0].name, 'demo');
  assert.equal(read(root, 'gemini-extension.json').name, 'demo-plugin');
});

test('a repo named <name>-plugin with any other name is an error', () => {
  const root = fixture(config({ repository: 'https://github.com/someone/demo-plugin' }));
  assert.match(plan(root).errors.join('\n'),
    /name must be "demo": the repository is "demo-plugin", and a plugin is named after its repository without "-plugin"/);
});

test('other repository names put no rule on the name, and Gemini uses the name', () => {
  const root = fixture(config({ repository: 'https://github.com/someone/demo-tools' }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  assert.equal(read(root, 'gemini-extension.json').name, 'demo-plugin');
});

test('the folder a checkout sits in does not matter', () => {
  const root = fixture();
  const moved = `${root}-worktree`;
  renameSync(root, moved);
  const p = plan(moved);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.warnings, []);
  write(moved, p);
  assert.deepEqual(diff(moved, plan(moved)), { stale: [], missing: [], leftover: [] });
});

test('an icon that is a generated path is a config error and the file is left alone', () => {
  const root = fixture(config({ icon: '.claude-plugin/icon.png' }));
  put(root, '.claude-plugin/icon.png', 'mine');
  const result = plan(root);
  assert.ok(result.errors.some((e) => e.includes(
    'icon must not be a generated file (.claude-plugin/icon.png): keep the source icon elsewhere, such as assets/icon.png')));
  assert.equal(readFileSync(join(root, '.claude-plugin/icon.png'), 'utf8'), 'mine');
});

test('cliff.toml is generated: commit link from repository, merge commits skipped', () => {
  const root = fixture(config({ name: 'demo', repository: 'https://github.com/someone/demo-plugin.git' }));
  put(root, '.opencode/plugins/demo.js', 'export default {};\n');
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const toml = readFileSync(join(root, 'cliff.toml'), 'utf8');
  assert.match(toml, /^# Generated from plugin\.config\.json by scripts\/build\.ts; don't edit by hand\./);
  assert.ok(toml.includes('](https://github.com/someone/demo-plugin/commit/{{ commit.id }})'));
  assert.ok(toml.includes('{ message = "^Merge (pull request|branch)", skip = true },'));
  assert.ok(toml.includes(String.raw`tag_pattern = "v[0-9]+\\.[0-9]+\\.[0-9]+$"`));
  assert.ok(toml.includes(String.raw`{ message = "^chore\\(release\\)", skip = true },`));
  assert.ok(toml.includes('{{ commit.message | split(pat="\\n") | first | upper_first | trim }} \\\n'));
  assert.deepEqual(diff(root, plan(root)), { stale: [], missing: [], leftover: [] });
});

test('cliff.toml without a repository prints the commit id as plain text', () => {
  const root = fixture();
  write(root, plan(root));
  const toml = readFileSync(join(root, 'cliff.toml'), 'utf8');
  assert.ok(!toml.includes('/commit/'));
  assert.ok(toml.includes('{{ commit.id | truncate(length=7, end="") }}'));
});

test('a hand-edited cliff.toml is stale', () => {
  const root = fixture();
  write(root, plan(root));
  writeFileSync(join(root, 'cliff.toml'), readFileSync(join(root, 'cliff.toml'), 'utf8') + '# edit\n');
  assert.ok(diff(root, plan(root)).stale.includes('cliff.toml'));
});

test('changelog.commitPreprocessors go into cliff.toml before the commit parsers', () => {
  const pre = [{ pattern: '^Merge pull request #10 from x/y', replace: 'feat(skills): add y (#10)' }];
  const root = fixture(config({ changelog: { commitPreprocessors: pre } }));
  put(root, '.opencode/plugins/demo-plugin.js', 'export default {};');
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  const toml = readFileSync(join(root, 'cliff.toml'), 'utf8');
  const line = '  { pattern = "^Merge pull request #10 from x/y", replace = "feat(skills): add y (#10)" },';
  assert.ok(toml.includes(`commit_preprocessors = [\n${line}\n]\ncommit_parsers = [`), toml);
  const bad = plan(fixture(config({ changelog: { commitPreprocessors: [{ pattern: 1 }] } })));
  assert.ok(bad.errors.some((e) => /changelog\.commitPreprocessors/.test(e)), bad.errors.join('\n'));
});

test('Muse gets only .muse-plugin/plugin.json; an old .muse-plugin/marketplace.json is a leftover', () => {
  const root = fixture();
  put(root, '.opencode/plugins/demo-plugin.js', 'export default {};');
  put(root, '.muse-plugin/marketplace.json', '{}');
  const p = plan(root);
  assert.equal(p.files.has('.muse-plugin/marketplace.json'), false);
  assert.deepEqual(diff(root, p).leftover, ['.muse-plugin/marketplace.json']);
  write(root, p);
  assert.equal(existsSync(join(root, '.muse-plugin/marketplace.json')), false);
  assert.equal(read(root, '.muse-plugin/plugin.json').name, read(root, 'plugin.json').name);
});

const CALLERS = ['check', 'release', 'notify-marketplace'];
const ci = (over: Record<string, unknown>) => ({ repo: 'alice/market', ref: 'main', ...over });

test('callers follow ci.repo and ci.ref', () => {
  const root = fixture(config({ ci: ci({ ref: 'v2/x', notifyMarketplace: true }) }));
  write(root, plan(root));
  for (const n of CALLERS) {
    const t = readFileSync(join(root, `.github/workflows/${n}.yml`), 'utf8');
    assert.match(t, new RegExp(`^ +uses: alice/market/\\.github/workflows/plugin-${n}\\.yml@v2/x$`, 'm'));
    assert.ok(!t.includes('plugin-ci'));
  }
});

test('template-repo follows ci.templateRepo, and is absent when unset', () => {
  const root = fixture(config({ ci: ci({ templateRepo: 'alice/tpl' }) }));
  write(root, plan(root));
  assert.match(readFileSync(join(root, '.github/workflows/check.yml'), 'utf8'), /^ +template-repo: alice\/tpl/m);
  const root2 = fixture(config({ ci: ci({}) }));
  write(root2, plan(root2));
  const t2 = readFileSync(join(root2, '.github/workflows/check.yml'), 'utf8');
  assert.ok(!t2.includes('template-repo'));
  assert.ok(!/^\s*with:\s*$/m.test(t2), 'no bare `with:` (it would be YAML null)');
  assert.ok(t2.endsWith('@main\n'));
});

function checkYml(c: Record<string, unknown>) {
  const root = fixture(config({ ci: c }));
  write(root, plan(root));
  return readFileSync(join(root, '.github/workflows/check.yml'), 'utf8');
}

test('ci.fetchDepth alone gives a with: block holding only fetch-depth', () => {
  const t = checkYml(ci({ fetchDepth: 0 }));
  assert.match(t, /^    with:\n      fetch-depth: 0   # history for checks that compare against the base\n/m);
  assert.ok(!t.includes('template-repo'));
});

test('ci.fetchDepth and ci.templateRepo share one with: block', () => {
  const t = checkYml(ci({ fetchDepth: 0, templateRepo: 'alice/tpl' }));
  assert.equal(t.match(/^\s*with:/gm)?.length, 1);
  assert.match(t, /^    with:\n      fetch-depth: 0 .*\n      template-repo: alice\/tpl .*\n/m);
});

test('neither fetchDepth nor templateRepo gives no with:', () => {
  assert.ok(!/with:/.test(checkYml(ci({}))));
});

test('ci.pluginTests true alone gives a with: block holding only plugin-tests', () => {
  const t = checkYml(ci({ pluginTests: true }));
  assert.match(t, /^    with:\n      plugin-tests: true   # claude plugin test\n/m);
  assert.equal(t.match(/^\s*with:/gm)?.length, 1);
});

test('ci.pluginTests and ci.templateRepo share one with: block', () => {
  const t = checkYml(ci({ pluginTests: true, templateRepo: 'alice/tpl' }));
  assert.equal(t.match(/^\s*with:/gm)?.length, 1);
  assert.match(t, /^      plugin-tests: true   # claude plugin test\n/m);
  assert.match(t, /^      template-repo: alice\/tpl .*\n/m);
});

test('ci.pluginTests false or unset changes nothing', () => {
  for (const extra of [{}, { templateRepo: 'alice/tpl' }, { fetchDepth: 0 }]) {
    const base = checkYml(ci(extra));
    assert.equal(checkYml(ci({ ...extra, pluginTests: false })), base);
    assert.ok(!base.includes('plugin-tests'));
  }
});

test('ci.pluginTests must be a boolean', () => {
  const p = plan(fixture(config({ ci: ci({ pluginTests: 'true' }) })));
  assert.equal(p.files.size, 0);
  assert.match(p.errors.join('\n'), /ci\.pluginTests/);
});

test('the notify caller does not hard-code the marketplace repo in its comments', () => {
  const root = fixture(config({ ci: ci({ notifyMarketplace: true }) }));
  write(root, plan(root));
  const head = readFileSync(join(root, '.github/workflows/notify-marketplace.yml'), 'utf8').split('\n')[0];
  assert.ok(!head.includes('rjstone/plugin-marketplace'));
});

test('the notify caller is written only when asked, and an existing one survives', () => {
  const root = fixture(config({ ci: ci({ notifyMarketplace: false }) }));
  const p = plan(root);
  assert.ok(p.files.has('.github/workflows/check.yml'));
  assert.ok(!p.files.has('.github/workflows/notify-marketplace.yml'));
  put(root, '.github/workflows/notify-marketplace.yml', 'hand kept\n');
  write(root, p);
  assert.equal(readFileSync(join(root, '.github/workflows/notify-marketplace.yml'), 'utf8'), 'hand kept\n');
  assert.deepEqual(diff(root, plan(root)).leftover, []);
});

test('bad ci values are rejected', () => {
  const bad: Record<string, unknown>[] = [
    ci({ repo: 'nope' }), ci({ repo: 'a/b/c' }), ci({ repo: 'a b/c' }), ci({ repo: '' }),
    ci({ ref: '' }), ci({ ref: 'a b' }), ci({ ref: 'x;y' }), ci({ templateRepo: 'nope' }),
    ci({ notifyMarketplace: 'yes' }),
    ci({ fetchDepth: -1 }), ci({ fetchDepth: 1.5 }), ci({ fetchDepth: '0' }), 'str' as unknown as Record<string, unknown>,
  ];
  for (const b of bad) {
    const p = plan(fixture(config({ ci: b })));
    assert.equal(p.files.size, 0, JSON.stringify(b));
    assert.match(p.errors.join('\n'), /ci/, JSON.stringify(b));
  }
});

test('ci is required', () => {
  const c = config() as Record<string, unknown>;
  delete c.ci;
  const p = plan(fixture(c));
  assert.equal(p.files.size, 0);
  assert.match(p.errors.join('\n'), /ci is required/);
});

test('turning claude off removes a stale .mcp.json', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: { s: { type: 'stdio', command: 'node', args: ['x'] } } }));
  write(root, plan(root));
  assert.ok(existsSync(join(root, '.mcp.json')));
  const off = config();
  (off.harnesses as Record<string, boolean>).claude = false;
  put(root, 'plugin.config.json', JSON.stringify(off));
  const p = plan(root);
  assert.ok(diff(root, p).leftover.includes('.mcp.json'));
  write(root, p);
  assert.ok(!existsSync(join(root, '.mcp.json')));
});

test('{data} in args or cwd is an error with cursor on and gemini off', () => {
  const root = fixture();
  const off = config();
  (off.harnesses as Record<string, boolean>).gemini = false;
  put(root, 'plugin.config.json', JSON.stringify(off));
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    a: { type: 'stdio', command: 'node', args: ['{data}/x'] },
    b: { type: 'stdio', command: 'node', cwd: '{data}' },
  } }));
  const errors = plan(root).errors.join('\n');
  assert.match(errors, /a \(cursor\).*\{data\}/);
  assert.match(errors, /b \(cursor\).*\{data\}/);
  assert.doesNotMatch(errors, /\(gemini\)/);
});

test('targets.cursor extras with {data} or {client} are an error', () => {
  const root = fixture();
  put(root, 'mcp/servers.json', JSON.stringify({ servers: {
    s: { type: 'stdio', command: 'node', args: ['x'], targets: { cursor: { env: { A: '{data}' }, note: '{client}' } } },
  } }));
  const errors = plan(root).errors.join('\n');
  assert.match(errors, /targets\.cursor.*\{data\}/);
  assert.match(errors, /targets\.cursor.*\{client\}/);
});

// npm config block: validation (the generated files come in later tasks).
function npmErrors(npm: unknown): string[] {
  const root = fixture(config({ npm }));
  if (Array.isArray(npm)) {
    for (const e of npm) {
      if (typeof e?.dir === 'string' && !e.dir.startsWith('/') && !e.dir.includes('..') && e.dir !== '.') {
        const scripts = typeof e.checkScript === 'string' && e.checkScript !== '' ? { [e.checkScript]: 'true' } : {};
        put(root, `${e.dir}/package.json`, JSON.stringify({ name: `pkg-${e.dir.replaceAll('/', '-')}`, scripts }));
      }
    }
  }
  return plan(root).errors
    .map((e) => e.replace(/^plugin\.config\.json: /, '')).filter((e) => e.startsWith('npm'));
}

test('npm must be a non-empty array', () => {
  assert.deepEqual(npmErrors([]), ['npm must be a non-empty array']);
  assert.deepEqual(npmErrors({ dir: 'mcp' }), ['npm must be a non-empty array']);
});

test('npm[].dir is required, relative, without ".." and not "."', () => {
  assert.deepEqual(npmErrors([{}]), ['npm[0].dir must be a relative folder without ".."']);
  assert.deepEqual(npmErrors([{ dir: '/abs' }]), ['npm[0].dir must be a relative folder without ".."']);
  assert.deepEqual(npmErrors([{ dir: '../x' }]), ['npm[0].dir must be a relative folder without ".."']);
  assert.deepEqual(npmErrors([{ dir: '.' }]), ['npm[0].dir "." (the root-package role) is not supported yet']);
});

test('npm[].registry must look like io.github.<owner>/<name>', () => {
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'nonsense' }]),
    ['npm[0].registry must look like io.github.<owner>/<name>']);
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'io.github.me/demo' }]), []);
});

test('npm[].checkScript must be a non-empty string', () => {
  assert.deepEqual(npmErrors([{ dir: 'mcp', checkScript: '' }]), ['npm[0].checkScript must be a non-empty string']);
  assert.deepEqual(npmErrors([{ dir: 'mcp', checkScript: 'bundle:check' }]), []);
});

test('npm[].registry must be under io.github.<owner>/', () => {
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'example.com/demo' }]), ['npm[0].registry must look like io.github.<owner>/<name>']);
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'o/n' }]), ['npm[0].registry must look like io.github.<owner>/<name>']);
});

test('npm[].serverJson only with registry, as a relative .json path', () => {
  assert.deepEqual(npmErrors([{ dir: 'mcp', serverJson: 'a.json' }]), ['npm[0].serverJson needs registry']);
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'io.github.o/n', serverJson: '/a.json' }]),
    ['npm[0].serverJson must be a relative .json path without ".."']);
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'io.github.o/n', serverJson: '../a.json' }]),
    ['npm[0].serverJson must be a relative .json path without ".."']);
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'io.github.o/n', serverJson: 'a.txt' }]),
    ['npm[0].serverJson must be a relative .json path without ".."']);
});

test('npm repeated dir, registry or server file (after the default) is an error', () => {
  assert.deepEqual(npmErrors([{ dir: 'mcp' }, { dir: 'mcp' }]), ['npm[1].dir "mcp" repeats npm[0]']);
  assert.deepEqual(npmErrors([{ dir: 'a', registry: 'io.github.o/n' }, { dir: 'b', registry: 'io.github.o/n', serverJson: 'b.json' }]),
    ['npm[1].registry "io.github.o/n" repeats npm[0]']);
  assert.deepEqual(npmErrors([{ dir: 'a', registry: 'io.github.o/a' }, { dir: 'b', registry: 'io.github.o/b' }]),
    ['npm[1] server file "server.json" repeats npm[0]']);
});

test('a valid two-entry npm array passes', () => {
  assert.deepEqual(npmErrors([{ dir: 'mcp', registry: 'io.github.me/demo' },
    { dir: 'tools/x', registry: 'io.github.me/x', serverJson: 'x.server.json', checkScript: 'verify' }]), []);
});

// npm callers (npm-publish.yml, mcp-registry.yml) and release.yml's npm-publish input.
const WF = '.github/workflows';
function npmFixture(npm: unknown, pkgs: Record<string, unknown> = { mcp: { name: 'demo-mcp' } }) {
  const root = fixture(config({ npm }));
  for (const [d, j] of Object.entries(pkgs)) put(root, `${d}/package.json`, JSON.stringify(j));
  return root;
}

const NPM_PUBLISH_EXPECTED = `# Publishes this plugin's npm packages, staged for the maintainer's 2FA approval. Started by
# release.yml on a vX.Y.Z tag, or by hand (Run workflow on the tag).
# Generated from plugin.config.json by scripts/build.ts; don't edit by hand. The steps live in the
# CI repo named by \`ci.repo\` (reusable workflow, called at \`ci.ref\`); see AGENTS.md.
name: npm-publish
on: workflow_dispatch
permissions: {}
jobs:
  publish:
    strategy:
      fail-fast: false
      matrix:
        include:
          - package-dir: mcp
            check-script: bundle:check
    permissions:
      contents: read
      id-token: write   # npm trusted publishing (OIDC)
    uses: rjstone/plugin-marketplace/.github/workflows/plugin-npm-publish.yml@main
    with:
      package-dir: \${{ matrix.package-dir }}
      check-script: \${{ matrix.check-script }}
      use-token: \${{ vars.USE_TOKEN == '1' }}
`;

test('no npm block writes no npm callers and release.yml has no npm-publish line', () => {
  const root = fixture();
  write(root, plan(root));
  assert.equal(existsSync(join(root, `${WF}/npm-publish.yml`)), false);
  assert.equal(existsSync(join(root, `${WF}/mcp-registry.yml`)), false);
  assert.ok(!readFileSync(join(root, `${WF}/release.yml`), 'utf8').includes('npm-publish'));
});

test('one entry writes npm-publish.yml as pinned', () => {
  const root = npmFixture([{ dir: 'mcp', checkScript: 'bundle:check' }], { mcp: { name: 'demo-mcp', scripts: { 'bundle:check': 'x' } } });
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  assert.equal(p.files.get(`${WF}/npm-publish.yml`), NPM_PUBLISH_EXPECTED);
  assert.equal(p.files.has(`${WF}/mcp-registry.yml`), false);
});

test('check-script lines appear only for entries that set one', () => {
  const root = npmFixture([{ dir: 'mcp' }, { dir: 'b', checkScript: 'x' }], { mcp: { name: 'a' }, b: { name: 'b', scripts: { x: 'y' } } });
  const t = plan(root).files.get(`${WF}/npm-publish.yml`) as string;
  assert.match(t, /- package-dir: mcp\n          - package-dir: b\n            check-script: x\n/);
  assert.equal(t.match(/check-script: x/g)?.length, 1);
});

test('checkScript must name an npm script in the package.json', () => {
  const root = npmFixture([{ dir: 'mcp', checkScript: 'node x.mjs --check' }], { mcp: { name: 'a', scripts: { build: 'y' } } });
  assert.deepEqual(plan(root).errors, ['npm[0].checkScript "node x.mjs --check" is not a script in mcp/package.json']);
  const none = npmFixture([{ dir: 'mcp', checkScript: 'x' }]);
  assert.deepEqual(plan(none).errors, ['npm[0].checkScript "x" is not a script in mcp/package.json']);
});

test('YAML-ambiguous scalars are quoted in the callers', () => {
  const root = npmFixture([{ dir: 'mcp', checkScript: 'true' }, { dir: 'b', checkScript: 'null' }, { dir: 'c', checkScript: '1.10' }],
    { mcp: { name: 'a', scripts: { true: 'x' } }, b: { name: 'b', scripts: { null: 'x' } }, c: { name: 'c', scripts: { '1.10': 'x' } } });
  const t = plan(root).files.get(`${WF}/npm-publish.yml`) as string;
  assert.match(t, /check-script: "true"\n/);
  assert.match(t, /check-script: "null"\n/);
  assert.match(t, /check-script: "1\.10"\n/);
});

test('registry entries write mcp-registry.yml with one item each, others none', () => {
  const root = npmFixture([
    { dir: 'mcp', registry: 'io.github.me/demo' },
    { dir: 'b', registry: 'io.github.me/b', serverJson: 'b.server.json' },
    { dir: 'c' },
  ], { mcp: { name: 'demo-mcp' }, b: { name: '@me/b' }, c: { name: 'c' } });
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  const t = p.files.get(`${WF}/mcp-registry.yml`) as string;
  assert.match(t, /^name: mcp-registry\non:\n  schedule:\n    - cron: "17 \*\/6 \* \* \*"\n  workflow_dispatch:\npermissions: \{\}\n/m);
  assert.match(t, /^    uses: rjstone\/plugin-marketplace\/\.github\/workflows\/plugin-mcp-registry\.yml@main$/m);
  assert.match(t, /- mcp-name: io\.github\.me\/demo\n            npm-package: demo-mcp\n            package-dir: mcp\n            server-json: server\.json\n/);
  assert.match(t, /- mcp-name: io\.github\.me\/b\n            npm-package: "@me\/b"\n            package-dir: b\n            server-json: b\.server\.json\n/);
  assert.equal(t.match(/mcp-name:/g)?.length, 2 + 1 /* with: line */);
  assert.ok(!t.includes('package-dir: c'));
  assert.ok(!t.includes('secrets'));
  assert.ok((p.files.get(`${WF}/npm-publish.yml`) as string).includes('package-dir: c'));
});

test('release.yml passes npm-publish: true when npm is set', () => {
  const root = npmFixture([{ dir: 'mcp' }]);
  const t = plan(root).files.get(`${WF}/release.yml`) as string;
  assert.match(t, /^      client-id: .*\n      npm-publish: true\n    secrets:\n/m);
});

test('missing <dir>/package.json is an error naming it', () => {
  const root = fixture(config({ npm: [{ dir: 'mcp' }] }));
  assert.deepEqual(plan(root).errors, ['npm: mcp/package.json is missing or has no name']);
  put(root, 'mcp/package.json', '{"version":"1"}');
  assert.deepEqual(plan(root).errors, ['npm: mcp/package.json is missing or has no name']);
});

test('two dirs with the same package name is an error', () => {
  const root = npmFixture([{ dir: 'a' }, { dir: 'b' }], { a: { name: 'same' }, b: { name: 'same' } });
  assert.deepEqual(plan(root).errors, ['npm: package name "same" is used by npm[0] and npm[1]']);
});

test('removing npm leaves existing callers on disk and --check reports no leftover', () => {
  const root = npmFixture([{ dir: 'mcp', registry: 'io.github.me/demo' }]);
  write(root, plan(root));
  assert.ok(existsSync(join(root, `${WF}/npm-publish.yml`)));
  put(root, 'plugin.config.json', JSON.stringify(config()));
  const p = plan(root);
  assert.deepEqual(diff(root, p).leftover, []);
  write(root, p);
  assert.ok(existsSync(join(root, `${WF}/npm-publish.yml`)));
  assert.ok(existsSync(join(root, `${WF}/mcp-registry.yml`)));
});

test('no npm-relay.yml is ever written', () => {
  const root = npmFixture([{ dir: 'mcp', registry: 'io.github.me/demo' }]);
  write(root, plan(root));
  assert.equal(existsSync(join(root, `${WF}/npm-relay.yml`)), false);
});

// npm version checks (--check only) and the release version sync.
const REG = 'io.github.me/demo';
const SJ = (over: Record<string, unknown> = {}) => ({
  name: REG, version: '1.2.3', repository: { url: 'https://github.com/me/demo-plugin', source: 'github', subfolder: 'mcp' },
  packages: [{ registryType: 'npm', identifier: 'demo-mcp', version: '1.2.3' }], ...over,
});
function syncFixture(pkg: Record<string, unknown> = {}, sj: unknown = SJ()): string {
  const root = npmFixture([{ dir: 'mcp', registry: REG }], { mcp: { name: 'demo-mcp', version: '1.2.3', mcpName: REG, ...pkg } });
  if (sj !== null) put(root, 'server.json', JSON.stringify(sj));
  return root;
}
const FIX = ': run node scripts/npm.ts sync 1.2.3';

test('npmProblems is empty when everything matches, and without an npm block', () => {
  assert.deepEqual(npmProblems(syncFixture(), config({ npm: [{ dir: 'mcp', registry: REG }] }) as never), []);
  assert.deepEqual(npmProblems(fixture(), config() as never), []);
});

const problems = (root: string) => npmProblems(root, read(root, 'plugin.config.json'));

test('npmProblems: package version differs', () => {
  assert.deepEqual(problems(syncFixture({ version: '1.0.0' })),
    [`npm: mcp/package.json version "1.0.0" != config version "1.2.3"${FIX}`]);
});

test('npmProblems: mcpName differs', () => {
  assert.deepEqual(problems(syncFixture({ mcpName: 'io.github.me/other' })),
    [`npm: mcp/package.json mcpName "io.github.me/other" != registry "${REG}"`]);
});

test('npmProblems: serverJson file is missing', () => {
  assert.deepEqual(problems(syncFixture({}, null)), ['npm: server.json is missing']);
});

test('npmProblems: server.json name differs', () => {
  assert.deepEqual(problems(syncFixture({}, SJ({ name: 'io.github.me/x' }))),
    [`npm: server.json name "io.github.me/x" != registry "${REG}"`]);
});

test('npmProblems: any server.json version differs', () => {
  const sj = SJ({ version: '1.0.0', packages: [{ identifier: 'demo-mcp', version: '1.1.0' }, { identifier: 'z', version: '0.0.1' }] });
  assert.deepEqual(problems(syncFixture({}, sj)), [
    `npm: server.json version "1.0.0" != config version "1.2.3"${FIX}`,
    `npm: server.json packages[0].version "1.1.0" != config version "1.2.3"${FIX}`,
    `npm: server.json packages[1].version "0.0.1" != config version "1.2.3"${FIX}`,
  ]);
});

test('npmProblems: packages[0].identifier differs', () => {
  assert.deepEqual(problems(syncFixture({}, SJ({ packages: [{ identifier: 'other', version: '1.2.3' }] }))),
    ['npm: server.json packages[0].identifier "other" != package name "demo-mcp"']);
});

test('npmProblems: repository.subfolder differs', () => {
  assert.deepEqual(problems(syncFixture({}, SJ({ repository: { subfolder: 'x' } }))),
    ['npm: server.json repository.subfolder "x" != "mcp"']);
});

test('npmProblems: entry without registry only checks the package version', () => {
  const root = npmFixture([{ dir: 'mcp' }], { mcp: { name: 'demo-mcp', version: '0.0.1' } });
  assert.deepEqual(problems(root), [`npm: mcp/package.json version "0.0.1" != config version "1.2.3"${FIX}`]);
});

test('syncNpmVersions sets the package version (and lockfile) and every server.json version', () => {
  const root = syncFixture({ version: '1.0.0' }, SJ({ version: '1.0.0', packages: [{ identifier: 'demo-mcp', version: '1.0.0' }] }));
  put(root, 'mcp/package-lock.json', JSON.stringify({ name: 'demo-mcp', version: '1.0.0', lockfileVersion: 3,
    requires: true, packages: { '': { name: 'demo-mcp', version: '1.0.0' } } }));
  syncNpmVersions(root, read(root, 'plugin.config.json'), '1.2.3');
  assert.equal(read(root, 'mcp/package.json').version, '1.2.3');
  assert.equal(read(root, 'mcp/package-lock.json').version, '1.2.3');
  assert.equal(read(root, 'mcp/package-lock.json').packages[''].version, '1.2.3');
  assert.equal(read(root, 'server.json').version, '1.2.3');
  assert.equal(read(root, 'server.json').packages[0].version, '1.2.3');
  assert.deepEqual(problems(root), []);
});

test('write mode does not fail on a version mismatch', () => {
  const root = syncFixture({ version: '0.0.1' }, SJ({ version: '0.0.1' }));
  const p = plan(root);
  assert.deepEqual(p.errors, []);
  write(root, p);
  assert.equal(problems(root).length, 2);
});

test('npm.ts sync: bad version exits 2, no npm block exits 0', () => {
  const run = (root: string, v: string) => spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/npm.ts'), 'sync', v], { cwd: root, encoding: 'utf8' });
  assert.equal(run(fixture(), 'nope').status, 2);
  assert.equal(run(fixture(), '1.2.3').status, 0);
  const root = syncFixture({ version: '1.0.0' });
  assert.equal(run(root, '1.2.3').status, 0);
  assert.equal(read(root, 'mcp/package.json').version, '1.2.3');
});

test('build.ts --check exits 1 and prints an npmProblems message', () => {
  const root = syncFixture({}, null);
  write(root, plan(root));
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/build.ts'), '--check', '--root', root], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /npm: server\.json is missing/);
});

test('npm.ts runs its CLI when started through a symlink', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npmlink-'));
  const link = join(dir, 'npm.ts');
  symlinkSync(join(import.meta.dirname, '../scripts/npm.ts'), link);
  assert.equal(spawnSync(process.execPath, [link, 'sync', 'nope'], { cwd: dir, encoding: 'utf8' }).status, 2);
});
