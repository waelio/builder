import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn('npx', ['tsx', path.resolve(process.cwd(), 'src/cli.ts'), ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), 10_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

let stub: http.Server;
let stubPort: number;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    stub = http.createServer((req, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ name: 'qwen3:8b', size: 5_000_000_000 }],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    stub.listen(0, '127.0.0.1', () => {
      stubPort = (stub.address() as AddressInfo).port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    stub.close((e) => (e ? reject(e) : resolve()))
  );
});

describe('waelio-builder unified CLI', () => {
  it('prints help with --help and exits 0', async () => {
    const res = await runCli(['--help']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('waelio-builder <command>');
    expect(res.stdout).toContain('doctor');
    expect(res.stdout).toContain('mcp-http');
  });

  it('prints package version with --version', async () => {
    const res = await runCli(['--version']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('doctor --json reports healthy backend and ready MCP config', async () => {
    const res = await runCli(['doctor', '--json'], {
      OLLAMA_URL: `http://127.0.0.1:${stubPort}`,
      OLLAMA_MODEL: 'qwen3:8b',
    });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as {
      health: { ok: boolean; modelAvailable: boolean };
      mcpConfig: { mcpServers: Record<string, { args: string[] }> };
    };
    expect(parsed.health.ok).toBe(true);
    expect(parsed.health.modelAvailable).toBe(true);
    expect(parsed.mcpConfig.mcpServers['waelio-builder'].args).toEqual([
      '-y',
      '@waelio/builder',
      'mcp',
    ]);
  });

  it('models --json lists available models', async () => {
    const res = await runCli(['models', '--json'], {
      OLLAMA_URL: `http://127.0.0.1:${stubPort}`,
      OLLAMA_MODEL: 'qwen3:8b',
    });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as {
      models: Array<{ name: string }>;
    };
    expect(parsed.models[0].name).toBe('qwen3:8b');
  });

  it('returns exit code 1 for unknown subcommands', async () => {
    const res = await runCli(['unknown-subcommand']);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('Unknown command');
  });
});
