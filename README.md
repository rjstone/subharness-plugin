# subharness

Run Claude Code subagents on opencode models. subharness is a Claude Code plugin whose Node MCP
server starts subagent sessions on any model that opencode can reach, so a task can go to a
cheaper or different model while Claude stays the orchestrator.

## Install (Claude Code)

```
/plugin marketplace add rjstone/subharness-plugin
/plugin install subharness@subharness
```

## Requirements

- Node 22.18 or later
- opencode v2 installed and configured with the providers and models you want to use

## Status

Version 0.1.0 is the scaffold: the MCP server starts and lists no tools yet.

## Credits

Code and ideas adapted from
[aashahin/claude-opencode-delegate](https://github.com/aashahin/claude-opencode-delegate) (MIT)
and [PacAnimal/opencode-subagent-for-claude](https://github.com/PacAnimal/opencode-subagent-for-claude)
(MIT). Tool shape informed by
[sebstaq/opencode-subagent-mcp](https://github.com/sebstaq/opencode-subagent-mcp).

## Licence

MIT. See [LICENSE](LICENSE).
