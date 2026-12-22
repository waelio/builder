# @waelio/builder — Operations & Troubleshooting Runbook

## 1. Quick Diagnostics

Run the built-in health check before starting services:

```bash
npx -y @waelio/builder doctor
```

This verifies Node.js (>= 20), tests connectivity to your configured local LLM backend (`OLLAMA_URL` or `OPENAI_BASE_URL`), confirms whether the default model is installed, and prints a ready-to-paste MCP config.

## 2. Starting Services

### Local LLM Backend

```bash
# Option A: Ollama (with GPU acceleration)
OLLAMA_NUM_GPU=1 ollama serve
ollama pull qwen3:8b

# Option B: LM Studio / llama.cpp / vLLM (OpenAI-compatible)
export OPENAI_BASE_URL=http://127.0.0.1:1234/v1
export LLM_MODEL=qwen2.5-coder-7b-instruct
```

### MCP Server

```bash
# Stdio transport (launched automatically by Cursor / Claude Desktop / VS Code)
pnpm mcp

# Persistent Streamable HTTP daemon
WAELIO_MCP_PORT=57842 pnpm mcp:http
curl http://127.0.0.1:57842/health?check=1
```

### HTTP AI & Blueprint Server

```bash
PORT=3000 pnpm dev
```

### Local Coding Agent

```bash
pnpm cli code --interactive
```

## 3. HTTP API Quick Reference

```bash
# List available models
curl http://localhost:3000/ai/models

# Ask a question
curl -X POST http://localhost:3000/ai/ask \
  -H 'Content-Type: application/json' \
  -d '{"question": "How do I structure an Express middleware?"}'

# Generate code
curl -X POST http://localhost:3000/ai/generate \
  -H 'Content-Type: application/json' \
  -d '{"description": "A rate limiter middleware", "language": "typescript"}'

# Review code
curl -X POST http://localhost:3000/ai/review \
  -H 'Content-Type: application/json' \
  -d '{"code": "function add(a,b){return a+b}", "language": "javascript"}'

# Plan a project
curl -X POST http://localhost:3000/ai/plan \
  -H 'Content-Type: application/json' \
  -d '{"description": "REST API with JWT auth and SQLite"}'
```

## 4. Troubleshooting

| Problem | Fix |
| --- | --- |
| `Ollama unreachable` | Start Ollama (`ollama serve`) and verify `curl http://127.0.0.1:11434/api/tags` |
| `model not found` | Pull the configured model (`ollama pull qwen3:8b`) or set `OLLAMA_MODEL` / `LLM_MODEL` |
| Using LM Studio / llama.cpp | Set `OPENAI_BASE_URL=http://127.0.0.1:1234/v1` and `LLM_MODEL=<loaded-model-id>` |
| Port already in use | Check `lsof -i :57842` (or `:3000`) or override with `--port` |
| Slow first response | First inference loads weights into RAM/VRAM; increase `LLM_TIMEOUT_MS` on CPU-only machines |
| `@waelio/agent is not installed` | Install the optional peer dependency (`pnpm add @waelio/agent`) if you need the Agent PWA |

## 5. Verification & Release Checklist

```bash
pnpm typecheck
pnpm test
pnpm build
npm pack --dry-run
```
