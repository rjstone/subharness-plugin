# subharness-mcp

MCP server of the [subharness plugin](https://github.com/rjstone/subharness-plugin): it runs
subagents on any model [opencode](https://opencode.ai) can reach, mirroring each harness's own
subagent tools. One bundled file, no runtime dependencies.

```
npx -y subharness-mcp
```

Needs Node 22.18 or later and opencode v2 on the `PATH`. It speaks MCP over stdio; add it to a
harness as a stdio server with that command. Tools, keys and settings are in the
[repository README](https://github.com/rjstone/subharness-plugin#readme).
