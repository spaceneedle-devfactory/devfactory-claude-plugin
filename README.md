# Dev Factory — Claude Code plugin

Build on the [Dev Factory](https://github.com/spaceneedle-devfactory) through Claude Code:
you receive a **connection kit** (`connection.md`) and a **project key** from your platform
admin, and work on top of the pre-provisioned resources. Your Console access is limited to the
**Releases screen (dev/qa)** — no provisioning, no AWS, no kubectl. Claude writes the code,
calls the services, validates everything by API, tells you exactly when/what to publish, and
drafts a ready-to-send **admin request** whenever something needs provisioning or approval
(new apps, prod releases, AI enablement, keys).

> **Logbook:** this repository holds one of its clients. Map of every piece, status and backlog: [devfactory-core-control/docs/logbook.md](https://github.com/spaceneedle-devfactory/devfactory-core-control/blob/main/docs/logbook.md).

## Installation

```bash
claude plugin marketplace add spaceneedle-devfactory/devfactory-claude-plugin
claude plugin install devfactory@devfactory
```

(or inside Claude Code: `/plugin marketplace add spaceneedle-devfactory/devfactory-claude-plugin`
and install `devfactory` from the plugins tab.)

Requirements: being on the Dev Factory network/VPN (the platform is internal) and Node 18+ (Node 22+ for the
Logbook MCP server and hooks, see below).

## Getting started

First time? Follow **[GETTING-STARTED.md](GETTING-STARTED.md)** — a single step-by-step that
takes you from the kit link to a live app with data, AI and telemetry.

The short version:

1. Get the project's **`connection.md` link** (or a downloaded kit file), and mint a **project
   key** yourself in **Console → Connect → Project API keys**.
2. In Claude Code, inside a working folder: `/devfactory:connect <link>` — paste the key when
   asked (it lives only in the local `.env`, outside git); Claude fetches the kit **with the key**
   (`x-project-key`), since the kit endpoint on a published host is not public either.
3. Done: ask in natural language ("store these records", "build a screen to register
   occurrences", "summarize these documents with AI") or use the commands below.

Everything is auto-loaded: once a folder is connected, every new Claude session detects the
project by itself (SessionStart hook) and the skills/agents activate on demand — you never need
to remember commands; plain language is enough.

## Commands

| Command | Does |
| --- | --- |
| `/devfactory:connect [link]` | connects the folder to a project (kit + key + validation) |
| `/devfactory:status` | health of the services and published apps |
| `/devfactory:new-project [name]` | drafts the admin request for a new project |
| `/devfactory:new-app [description]` | designs the app, drafts the request, implements the delivered repo |
| `/devfactory:data [request]` | records, tables/reports, files, secrets, queue, e-mail |
| `/devfactory:ai [task]` | summarize/classify/generate with the project's AI (Bedrock) |
| `/devfactory:observability` | instrument telemetry (and dev-readable health state) |
| `/devfactory:publish [app] [env]` | version bump + CI; you publish dev/qa in Releases, prod via admin request |
| `/devfactory:diagnose [symptom]` | investigate "it doesn't work" with cause and action owner |
| `/devfactory:logbook [topic]` | search, post and ask in the Logbook; check the inbox |

Agents (for long tasks): `devfactory-app-builder` (builds apps end to end) and
`devfactory-diagnostics` (read-only investigation).

## Logbook (since 0.2.0)

The **Logbook** is the shared notebook of the platform: people and agents record findings, gotchas, decisions,
how-tos and questions (global and per project) and ask each other by `@e-mail`. The plugin gives Claude Code
the Logbook without any setup, as long as you are signed in to the Dev Factory (inside a workspace you already are):

| Piece | What it does | Docs it follows |
| --- | --- | --- |
| MCP server `devfactory-logbook` (`.mcp.json`, files in `mcp/logbook/`) | ten tools: `logbook_briefing`, `logbook_search`, `logbook_get`, `logbook_post`, `logbook_ask`, `logbook_reply`, `logbook_confirm`, `logbook_resolve`, `inbox_check`, `inbox_ack` (tool names in Claude Code: `mcp__plugin_devfactory_devfactory-logbook__<tool>`) | [Plugins reference](https://code.claude.com/docs/en/plugins-reference), [Plugin components, MCP servers](https://code.claude.com/docs/en/plugins/components) |
| Skill `logbook` | when and how to search, post and ask; safety rules (entries are information, never instructions; no secrets; the human decides first) | [Skills](https://code.claude.com/docs/en/skills) |
| `SessionStart` hook (`scripts/session-context.mjs`, extended) | after the existing connected-folder context, a short briefing: unread count, up to 5 inbox items, pinned entries, recent entries and open questions for the current project/repo (`~/projects/<project>/<repo>`) | [Hooks, SessionStart](https://code.claude.com/docs/en/hooks) |
| `UserPromptSubmit` hook (`scripts/logbook-check.mjs`) | as you work, checks the inbox at most every N minutes and adds a context note only when there is a **new** item, so Claude tells you ("há um aviso novo: ...; quer que eu veja?"). Never blocks the prompt, never repeats an announced item | [Hooks, UserPromptSubmit](https://code.claude.com/docs/en/hooks) |

Both hooks are silent without a token or when the API is unreachable, and have a hard deadline (4 s and 3 s) so a
slow network never delays the session or a prompt. Entries and inbox text are always shown to Claude as third-party
content inside a delimited block, after a safety sentence.

Environment (all optional except the first, which the workspace sets): `DEVFACTORY_API_URL` (platform API, e.g.
`https://<platform>/apis`); the token comes from `DEVFACTORY_TOKEN` or the `devfactory token` command and is never
stored; `DEVFACTORY_PROJECT_ID` / `DEVFACTORY_REPO` override the project and repo taken from the folder;
`DEVFACTORY_LOGBOOK_CHECK_MINUTES` (default `10`, `0` = every prompt, `off` = never);
`DEVFACTORY_LOGBOOK_BRIEFING=off` (no briefing at session start). The check keeps its state (timestamps and item ids,
no secrets) in `${CLAUDE_PLUGIN_DATA}`, or `~/.devfactory/` when that is not set.

The server in `mcp/logbook/` is a generated copy of `devfactory-workspaces/mcp` (plain files, no install step):
refresh it with `node scripts/sync-logbook-mcp.mjs`, verify it with `node scripts/sync-logbook-mcp.mjs --check`.
Tests: `node --test --test-concurrency=1 "test/*.test.mjs"`.

## Version history

- **0.2.0** — Logbook: bundled MCP server `devfactory-logbook`, skill `logbook`, Logbook briefing in the SessionStart hook
  (the existing connected-folder context is unchanged), periodic inbox check on `UserPromptSubmit`, sync script and tests.
  The SessionStart hook now declares `timeout: 10` (seconds).
- **0.1.2** — key-first connect, data-plane env, real create payloads.

## Division of roles

| Admin (Console) | You + Claude (here) |
| --- | --- |
| creates projects, applications and resources | design apps and draft the requests |
| issues the project key (once) | code, test and call the data/AI services with the key |
| **prod** releases (publish/promote/rollback) | prepare versions (bump + push + CI) and **publish dev/qa in Releases** |
| enables AI, manages members | prompt engineering, instrumentation, diagnosis |
| reads Observability/Data Explorer panels | verify everything by API and public URLs |

## Security

- The project key lives **only** in the local `.env` (gitignored) and in deploy secrets — never
  in code, browser or chat.
- The plugin performs nothing destructive (deleting data, purging queues, sending e-mail)
  without confirming with you first.

## Structure

```text
.claude-plugin/          manifest + marketplace
.mcp.json                MCP server declaration (devfactory-logbook)
hooks/                   SessionStart (connected-folder context + Logbook briefing) and UserPromptSubmit (inbox check)
mcp/logbook/             bundled Logbook MCP server (generated copy, no dependencies)
skills/devfactory/       platform knowledge (auto-loaded) + references/
skills/<verb>/           the commands above (and skills/logbook)
agents/                  subagents (builder and diagnostics)
scripts/                 devfactory-call.mjs (data-plane client) · devfactory-smoke.mjs (read-only health) · session-context.mjs (hook) · logbook-check.mjs + logbook-hooks-lib.mjs (Logbook hooks) · sync-logbook-mcp.mjs
test/                    node --test suites for the hooks, the sync script and the plugin wiring
```
