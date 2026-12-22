# @waelio/builder

[![npm version](https://img.shields.io/npm/v/@waelio/builder.svg)](https://www.npmjs.com/package/@waelio/builder)
[![CI](https://github.com/waelio/builder/actions/workflows/ci.yml/badge.svg)](https://github.com/waelio/builder/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)

**Local-LLM MCP server & CLI coding agent for Ollama, LM Studio, llama.cpp, and vLLM.**

Offload code generation, reviews, refactors, test writing, project search, and autonomous local edits from **Claude Desktop, Cursor, VS Code, or Windsurf** to your own local models — save cloud AI credits, work offline, and keep proprietary code on your machine.

---

## Why `@waelio/builder`?

- **Works with any local LLM server** — native **Ollama** support plus **any OpenAI-compatible server** (LM Studio, `llama-server`, vLLM, Jan, OpenWebUI) with zero extra dependencies.
- **13 MCP tools over stdio or Streamable HTTP** — drop into Claude Desktop, Cursor, VS Code, or run as a shared local HTTP daemon.
- **Safe by default** — `run_task` defaults to `dryRun: true` with **unified diff previews**; applying edits blocks path traversal (`../`), absolute paths, and `.git/` writes.
- **Respects `.gitignore`** — project scanning and search skip lockfiles, build directories, and ignored paths across 35+ file types.
- **Built-in `doctor` command** — checks your local backend in 1 second and prints a ready-to-paste MCP config snippet.

---

## 30-Second Quick Start

### 1. Check your local LLM setup

```bash
npx -y @waelio/builder doctor
```

This checks Node.js, pings Ollama (or your `OPENAI_BASE_URL`), verifies your default model, and prints a ready-to-paste MCP config for your editor.

### 2. Connect to Claude Desktop, Cursor, or Windsurf (stdio MCP)

Add this to your MCP config (`claude_desktop_config.json`, `~/.cursor/mcp.json`, or workspace `.vscode/mcp.json`):

```json
{
  "mcpServers": {
    "waelio-builder": {
      "command": "npx",
      "args": ["-y", "@waelio/builder", "mcp"],
      "env": {
        "OLLAMA_URL": "http://127.0.0.1:11434",
        "OLLAMA_MODEL": "qwen3:8b"
      }
    }
  }
}
```

#### Using LM Studio, llama.cpp, or vLLM instead of Ollama?

Point `OPENAI_BASE_URL` at any OpenAI-compatible `/v1` endpoint:

```json
{
  "mcpServers": {
    "waelio-builder": {
      "command": "npx",
      "args": ["-y", "@waelio/builder", "mcp"],
      "env": {
        "OPENAI_BASE_URL": "http://127.0.0.1:1234/v1",
        "LLM_MODEL": "qwen2.5-coder-7b-instruct"
      }
    }
  }
}
```

### 3. Or run as a persistent Streamable HTTP MCP server

```bash
npx -y @waelio/builder mcp-http --port 57842
```

Then point your MCP client to `http://127.0.0.1:57842/mcp` (health endpoint at `http://127.0.0.1:57842/health` or `/health?check=1`).

---

## MCP Tools (13 Tools)

| Tool | Purpose |
| --- | --- |
| `local_llm_health` | Check backend reachability, latency, provider, and whether the default model is installed |
| `list_models` | List all installed models on Ollama or your OpenAI-compatible server |
| `ask_ai` | Offload any prompt/question to your local model with optional system persona |
| `generate_code` | Generate production code locally with optional surrounding code context |
| `review_code` | Local code review focused on `security`, `performance`, `readability`, or `all` |
| `refactor_code` | Refactor code locally toward explicit goals (DRY, extract pure helpers, etc.) |
| `explain_code` | Plain-English explanation of code, edge cases, and patterns |
| `write_tests` | Generate unit tests locally (`vitest`, `jest`, `pytest`, etc.) |
| `plan_project` | Produce a structured architecture & implementation plan locally |
| `read_project` | Scan a project directory (`.gitignore`-aware) and return its tree + optional contents |
| `search_project` | Fast literal or regex search across a project with `file:line` matches (no LLM call) |
| `run_task` | Autonomous local coding agent: returns unified diffs when `dryRun: true` (default) or safely writes inside `projectDir` when `dryRun: false` |
| `scaffold_project` | Scaffold a blueprint project directory and static ready-site preview |

---

## CLI Usage

```bash
# Diagnostics + copy-paste MCP config
npx -y @waelio/builder doctor
npx -y @waelio/builder doctor --json

# List local models
npx -y @waelio/builder models

# Start MCP server (stdio or Streamable HTTP)
npx -y @waelio/builder mcp
npx -y @waelio/builder mcp-http --port 57842 --host 127.0.0.1

# Autonomous local coding agent (with unified diff preview & confirmation)
npx -y @waelio/builder code "Add input validation to src/routes/users.ts"
npx -y @waelio/builder code --task tasks/refactor.md
npx -y @waelio/builder code --interactive --model qwen3:8b

# Optional HTTP AI & blueprint server
npx -y @waelio/builder serve --port 3000
```

Global install option:

```bash
npm install -g @waelio/builder
waelio-builder doctor
waelio-coder --interactive
```

---

## Supported Local Backends & Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `LLM_PROVIDER` | auto-detected | Force `ollama` or `openai` (auto-selects `openai` when `OPENAI_BASE_URL` is set) |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama API base URL (`http://` or `https://`) |
| `OLLAMA_MODEL` | `qwen3:8b` | Default Ollama model |
| `OPENAI_BASE_URL` | `http://127.0.0.1:1234/v1` | OpenAI-compatible base URL (LM Studio, llama.cpp, vLLM, Jan) |
| `LLM_MODEL` | *(falls back to `OLLAMA_MODEL`)* | Default model for any provider |
| `LLM_API_KEY` | *(optional)* | Bearer token if your local/remote OpenAI-compatible server requires auth |
| `LLM_TIMEOUT_MS` | `600000` | Request timeout in milliseconds (default 10 min for CPU inference) |
| `WAELIO_MCP_PORT` | `57842` | Port for `mcp-http` |
| `WAELIO_MCP_HOST` | `127.0.0.1` | Host interface for `mcp-http` |
| `PORT` | `3000` | Port for `serve` (Express AI + Blueprint API) |
| `PROJECT_ROOT` | `process.cwd()` | Working directory for `waelio-coder` |

---

## Development

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

### Repository Layout

```text
builder/
├── src/
│   ├── ai.ts                 # Unified Ollama + OpenAI-compatible LLM client (native fetch)
│   ├── workspace.ts          # .gitignore-aware scanner, search, path-traversal guard, unified diffs
│   ├── mcp-core.ts           # Shared MCP server & 13 tool definitions/handlers
│   ├── mcp-server.ts         # Stdio MCP transport entry point
│   ├── mcp-server-http.ts    # Streamable HTTP MCP transport + /health endpoint
│   ├── cli.ts                # Unified `waelio-builder` CLI (mcp, mcp-http, doctor, models, code, serve)
│   ├── coder.ts              # Interactive & single-shot local coding agent (`waelio-coder`)
│   ├── index.ts              # Express HTTP AI API & blueprint webhook server
│   ├── project-scaffold.ts   # Blueprint scaffolding helpers
│   ├── agent-server.ts       # Optional @waelio/agent PWA adapter
│   ├── types.ts              # Strict TypeScript interfaces
│   └── utils.ts              # Shared error helpers
├── tests/e2e/                # Vitest E2E suite (offline stub servers, zero network deps)
├── templates/                # Base blueprint project template
├── public/                   # Blueprint generator web UI
└── readysites/               # Optional framework starters (excluded from npm tarball)
```

---

## License

[MIT](LICENSE)
