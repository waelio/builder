import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeTool, MCP_TOOLS } from '../../src/mcp-core';
import { createMcpHttpServer } from '../../src/mcp-server-http';

let ollamaStub: http.Server;
let ollamaPort: number;
let mcpHttpServer: http.Server;
let mcpHttpPort: number;
let tmpProjectDir: string;
let chatReply = 'stubbed llm output';

beforeAll(async () => {
  tmpProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waelio-mcp-e2e-'));
  fs.mkdirSync(path.join(tmpProjectDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpProjectDir, 'src', 'index.ts'),
    'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
    'utf8'
  );

  await new Promise<void>((resolve) => {
    ollamaStub = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        if (req.url === '/api/tags') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              models: [{ name: 'qwen3:8b', size: 5_000_000_000 }],
            })
          );
          return;
        }
        if (req.url === '/api/chat') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: { content: chatReply } }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    ollamaStub.listen(0, '127.0.0.1', () => {
      ollamaPort = (ollamaStub.address() as AddressInfo).port;
      resolve();
    });
  });

  vi.stubEnv('LLM_PROVIDER', 'ollama');
  vi.stubEnv('OLLAMA_URL', `http://127.0.0.1:${ollamaPort}`);
  vi.stubEnv('OLLAMA_MODEL', 'qwen3:8b');

  mcpHttpServer = createMcpHttpServer();
  await new Promise<void>((resolve) => {
    mcpHttpServer.listen(0, '127.0.0.1', () => {
      mcpHttpPort = (mcpHttpServer.address() as AddressInfo).port;
      resolve();
    });
  });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  fs.rmSync(tmpProjectDir, { recursive: true, force: true });
  await Promise.all([
    new Promise<void>((resolve, reject) =>
      mcpHttpServer.close((e) => (e ? reject(e) : resolve()))
    ),
    new Promise<void>((resolve, reject) =>
      ollamaStub.close((e) => (e ? reject(e) : resolve()))
    ),
  ]);
});

describe('MCP core tools', () => {
  it('exposes all 13 expected tools', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(names).toContain('local_llm_health');
    expect(names).toContain('list_models');
    expect(names).toContain('search_project');
    expect(names).toContain('read_project');
    expect(names).toContain('run_task');
    expect(names).toContain('generate_code');
    expect(names).toContain('review_code');
    expect(names).toContain('refactor_code');
    expect(names).toContain('explain_code');
    expect(names).toContain('write_tests');
    expect(names).toContain('plan_project');
    expect(names).toContain('ask_ai');
    expect(names).toContain('scaffold_project');
  });

  it('local_llm_health reports healthy Ollama backend', async () => {
    const res = await executeTool('local_llm_health', {});
    expect(res.isError).toBe(false);
    expect(res.content[0].text).toContain('OK (reachable)');
    expect(res.content[0].text).toContain('qwen3:8b (installed)');
  });

  it('search_project finds matches without hitting the LLM', async () => {
    const res = await executeTool('search_project', {
      projectDir: tmpProjectDir,
      query: 'function add',
    });
    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain('src/index.ts:1');
  });

  it('run_task dryRun returns unified diff without modifying files', async () => {
    chatReply = [
      'Updating add function:',
      '```src/index.ts',
      'export function add(a: number, b: number): number {',
      '  return a + b + 0;',
      '}',
      '```',
    ].join('\n');

    const res = await executeTool('run_task', {
      task: 'update add',
      projectDir: tmpProjectDir,
      dryRun: true,
    });

    expect(res.content[0].text).toContain('DRY RUN');
    expect(res.content[0].text).toContain('+  return a + b + 0;');
    const disk = fs.readFileSync(path.join(tmpProjectDir, 'src', 'index.ts'), 'utf8');
    expect(disk).not.toContain('+ 0');
  });

  it('run_task apply mode writes safe files and blocks path traversal', async () => {
    chatReply = [
      'Creating safe file and attempting traversal:',
      '```src/safe.ts',
      'export const safe = true;',
      '```',
      '```../escaped.txt',
      'should never be written',
      '```',
    ].join('\n');

    const res = await executeTool('run_task', {
      task: 'write files',
      projectDir: tmpProjectDir,
      dryRun: false,
    });

    expect(res.content[0].text).toContain('src/safe.ts');
    expect(res.content[0].text).toContain('Blocked unsafe paths (1)');
    expect(fs.existsSync(path.join(tmpProjectDir, 'src', 'safe.ts'))).toBe(true);
    expect(fs.existsSync(path.resolve(tmpProjectDir, '../escaped.txt'))).toBe(false);
  });

  it('returns an MCP error payload for unknown tool names', async () => {
    const res = await executeTool('does_not_exist', {});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('Unknown tool');
  });
});

describe('Streamable HTTP MCP server', () => {
  it('serves /health and /health?check=1', async () => {
    const res = await fetch(`http://127.0.0.1:${mcpHttpPort}/health?check=1`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      tools: number;
      llm: { ok: boolean; provider: string };
    };
    expect(body.status).toBe('ok');
    expect(body.tools).toBe(MCP_TOOLS.length);
    expect(body.llm.ok).toBe(true);
    expect(body.llm.provider).toBe('ollama');
  });

  it('handles JSON-RPC tools/list over POST /mcp', async () => {
    const res = await fetch(`http://127.0.0.1:${mcpHttpPort}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    });

    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).toContain('local_llm_health');
    expect(raw).toContain('search_project');
  });

  it('rejects oversized POST /mcp bodies with 413', async () => {
    const oversized = 'x'.repeat(1_200_000);
    const res = await fetch(`http://127.0.0.1:${mcpHttpPort}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    });
    expect(res.status).toBe(413);
  });
});
