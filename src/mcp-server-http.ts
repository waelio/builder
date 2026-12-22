#!/usr/bin/env node
/**
 * @waelio/builder MCP — Streamable HTTP transport
 *
 * Exposes the shared MCP server over HTTP at http://<host>:<port>/mcp
 * and a health endpoint at http://<host>:<port>/health.
 */

import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { checkHealth, getProviderConfig } from './ai';
import {
  createMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
} from './mcp-core';

const MAX_BODY_BYTES = 1_048_576; // 1 MiB

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeds 1 MiB limit');
    this.name = 'PayloadTooLargeError';
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks: Buffer[] = [];
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        aborted = true;
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(undefined);
      }
    });

    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

export function createMcpHttpServer(): http.Server {
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (reqUrl.pathname === '/health' && req.method === 'GET') {
      const config = getProviderConfig();
      const liveCheck = reqUrl.searchParams.get('check') === '1';
      const payload: Record<string, unknown> = {
        status: 'ok',
        server: MCP_SERVER_NAME,
        version: MCP_SERVER_VERSION,
        provider: config.provider,
        endpoint: config.baseUrl,
        defaultModel: config.defaultModel,
        tools: MCP_TOOLS.length,
      };
      if (liveCheck) {
        payload.llm = await checkHealth();
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    }

    if (reqUrl.pathname === '/mcp') {
      let body: unknown;
      if (req.method === 'POST') {
        try {
          body = await readJsonBody(req);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
            return;
          }
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid request stream' }));
          return;
        }
      }

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless per-request isolation
      });

      const mcpServer = createMcpServer();
      transport.onclose = () => {
        mcpServer.close().catch(() => {});
      };

      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found. MCP endpoint is at /mcp (health check at /health)');
  });
}

export interface StartHttpMcpOptions {
  port?: number;
  host?: string;
}

export async function startHttpMcpServer(
  options: StartHttpMcpOptions = {}
): Promise<http.Server> {
  const port = options.port ?? Number(process.env.WAELIO_MCP_PORT ?? 57842);
  const host = options.host ?? process.env.WAELIO_MCP_HOST ?? '127.0.0.1';
  const httpServer = createMcpHttpServer();

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  const config = getProviderConfig();
  console.error(
    `[${MCP_SERVER_NAME}] HTTP v${MCP_SERVER_VERSION} listening on http://${host}:${port}/mcp`
  );
  console.error(`[${MCP_SERVER_NAME}] Health check: http://${host}:${port}/health`);
  console.error(
    `[${MCP_SERVER_NAME}] Backend: ${config.provider} (${config.baseUrl}, model: ${config.defaultModel})`
  );
  console.error(
    `[${MCP_SERVER_NAME}] Tools (${MCP_TOOLS.length}): ${MCP_TOOLS.map((t) => t.name).join(', ')}`
  );

  const shutdown = (): void => {
    console.error(`[${MCP_SERVER_NAME}] Shutting down...`);
    httpServer.close(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  return httpServer;
}

if (require.main === module) {
  startHttpMcpServer().catch((error: unknown) => {
    console.error(`[${MCP_SERVER_NAME}] Failed to start HTTP server:`, error);
    process.exit(1);
  });
}
