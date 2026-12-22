import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as ai from '../../src/ai';

let stubServer: http.Server;
let stubPort: number;
let lastAuthHeader: string | undefined;
let lastModelRequested: string | undefined;
let stubError: string | undefined;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    stubServer = http.createServer((req, res) => {
      lastAuthHeader = req.headers.authorization;
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        if (req.url === '/v1/models' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [
                { id: 'qwen2.5-coder-7b-instruct' },
                { id: 'deepseek-r1-distill-qwen-7b' },
              ],
            })
          );
          return;
        }

        if (req.url === '/v1/chat/completions' && req.method === 'POST') {
          const parsed = JSON.parse(body) as { model?: string };
          lastModelRequested = parsed.model;

          if (stubError) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: stubError } }));
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: { content: 'hello from lm-studio stub' },
                },
              ],
            })
          );
          return;
        }

        res.writeHead(404);
        res.end('not found');
      });
    });

    stubServer.listen(0, '127.0.0.1', () => {
      stubPort = (stubServer.address() as AddressInfo).port;
      resolve();
    });
  });

  vi.stubEnv('OPENAI_BASE_URL', `http://127.0.0.1:${stubPort}/v1`);
  vi.stubEnv('LLM_MODEL', 'qwen2.5-coder-7b-instruct');
  vi.stubEnv('LLM_API_KEY', 'local-secret-key');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve, reject) => {
    stubServer.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('OpenAI-compatible local LLM provider (LM Studio / llama.cpp / vLLM)', () => {
  it('auto-detects openai provider when OPENAI_BASE_URL is set', () => {
    const config = ai.getProviderConfig();
    expect(config.provider).toBe('openai');
    expect(config.baseUrl).toBe(`http://127.0.0.1:${stubPort}/v1`);
    expect(config.defaultModel).toBe('qwen2.5-coder-7b-instruct');
    expect(config.apiKey).toBe('local-secret-key');
  });

  it('lists models from /v1/models and sends Bearer auth header', async () => {
    const models = await ai.listModels();
    expect(models).toEqual([
      'qwen2.5-coder-7b-instruct',
      'deepseek-r1-distill-qwen-7b',
    ]);
    expect(lastAuthHeader).toBe('Bearer local-secret-key');
  });

  it('sends chat completions to /v1/chat/completions', async () => {
    const reply = await ai.chat([{ role: 'user', content: 'Say hi' }]);
    expect(reply).toBe('hello from lm-studio stub');
    expect(lastModelRequested).toBe('qwen2.5-coder-7b-instruct');
    expect(lastAuthHeader).toBe('Bearer local-secret-key');
  });

  it('reports healthy status via checkHealth()', async () => {
    const health = await ai.checkHealth();
    expect(health.ok).toBe(true);
    expect(health.provider).toBe('openai');
    expect(health.modelAvailable).toBe(true);
    expect(health.models).toContain('qwen2.5-coder-7b-instruct');
  });

  it('propagates OpenAI error messages cleanly', async () => {
    stubError = 'context length exceeded';
    await expect(ai.chat([{ role: 'user', content: 'too big' }])).rejects.toThrow(
      /context length exceeded/
    );
    stubError = undefined;
  });
});
