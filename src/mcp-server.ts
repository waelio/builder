#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  createMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
} from './mcp-core';
import { getProviderConfig } from './ai';

export async function startStdioMcpServer(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const config = getProviderConfig();
  console.error(
    `[${MCP_SERVER_NAME}] v${MCP_SERVER_VERSION} running on stdio (${config.provider}: ${config.baseUrl}, model: ${config.defaultModel})`
  );
  console.error(
    `[${MCP_SERVER_NAME}] Tools (${MCP_TOOLS.length}): ${MCP_TOOLS.map((t) => t.name).join(', ')}`
  );
}

if (require.main === module) {
  startStdioMcpServer().catch((error: unknown) => {
    console.error(`[${MCP_SERVER_NAME}] Failed to start MCP server:`, error);
    process.exit(1);
  });
}
