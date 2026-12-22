#!/usr/bin/env node
/**
 * Unified CLI for @waelio/builder
 *
 * Subcommands:
 *   waelio-builder mcp         Start MCP server over stdio (Claude Desktop, Cursor, VS Code)
 *   waelio-builder mcp-http    Start MCP server over Streamable HTTP
 *   waelio-builder doctor      Verify local LLM connection and print client MCP configs
 *   waelio-builder models      List models available on Ollama / OpenAI-compatible server
 *   waelio-builder code        Run the interactive / single-shot local coding agent
 *   waelio-builder serve       Start the Express HTTP AI + Blueprint server
 */

import * as ai from './ai';
import { runCoderCli } from './coder';
import { MCP_SERVER_VERSION } from './mcp-core';
import { startStdioMcpServer } from './mcp-server';
import { startHttpMcpServer } from './mcp-server-http';
import { getErrorMessage } from './utils';

function printHelp(): void {
  console.log(`
@waelio/builder v${MCP_SERVER_VERSION} — Local-LLM MCP Server & Coding CLI

Usage:
  waelio-builder <command> [options]

Commands:
  mcp                       Start MCP server over stdio (default for IDE/AI clients)
  mcp-http [--port 57842]   Start MCP server over Streamable HTTP (--host 127.0.0.1)
  doctor [--json]           Check local LLM connectivity and print ready-to-paste MCP configs
  models [--json]           List models available on your local LLM server
  code [task] [flags]       Run the local coding agent (--interactive, --task, --model)
  serve [--port 3000]       Start the HTTP AI & blueprint server

Options:
  -h, --help                Show this help message
  -v, --version             Show version

Backends (auto-detected):
  Ollama (default):         OLLAMA_URL=http://127.0.0.1:11434  OLLAMA_MODEL=qwen3:8b
  OpenAI-compatible:        OPENAI_BASE_URL=http://127.0.0.1:1234/v1  LLM_MODEL=<model>
                            (works with LM Studio, llama.cpp, vLLM, Jan)

Examples:
  npx -y @waelio/builder doctor
  npx -y @waelio/builder mcp
  npx -y @waelio/builder code --interactive
`);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

async function runDoctor(args: string[]): Promise<number> {
  const asJson = args.includes('--json');
  const health = await ai.checkHealth();
  const nodeVersion = process.version;
  const mcpSnippet = {
    mcpServers: {
      'waelio-builder': {
        command: 'npx',
        args: ['-y', '@waelio/builder', 'mcp'],
        env:
          health.provider === 'openai'
            ? {
                OPENAI_BASE_URL: health.baseUrl,
                LLM_MODEL: health.defaultModel,
              }
            : {
                OLLAMA_URL: health.baseUrl,
                OLLAMA_MODEL: health.defaultModel,
              },
      },
    },
  };

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          version: MCP_SERVER_VERSION,
          node: nodeVersion,
          health,
          mcpConfig: mcpSnippet,
        },
        null,
        2
      )
    );
    return health.ok ? 0 : 1;
  }

  console.log(`\n@waelio/builder doctor (v${MCP_SERVER_VERSION})\n`);
  console.log(`  Node.js:        ${nodeVersion}`);
  console.log(`  Provider:       ${health.provider}`);
  console.log(`  Endpoint:       ${health.baseUrl}`);
  console.log(`  Connection:     ${health.ok ? `OK (${health.latencyMs}ms)` : 'UNREACHABLE'}`);
  console.log(
    `  Default model:  ${health.defaultModel} (${health.modelAvailable ? 'installed' : 'not found'})`
  );

  if (health.ok) {
    if (health.models.length > 0) {
      console.log(`  Models (${health.models.length}):     ${health.models.join(', ')}`);
    } else {
      console.log('  Models:         none installed yet');
    }

    if (!health.modelAvailable && health.provider === 'ollama') {
      console.log(`\n  Hint: Pull the default model with:`);
      console.log(`    ollama pull ${health.defaultModel}`);
    }
  } else {
    console.log(`\n  Error: ${health.error}`);
  }

  console.log('\nReady-to-paste MCP client config (Claude Desktop / Cursor / Windsurf):');
  console.log(JSON.stringify(mcpSnippet, null, 2));
  console.log();

  return health.ok ? 0 : 1;
}

async function runModels(args: string[]): Promise<number> {
  const asJson = args.includes('--json');
  const config = ai.getProviderConfig();

  try {
    const details = await ai.listModelDetails();
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            provider: config.provider,
            endpoint: config.baseUrl,
            defaultModel: config.defaultModel,
            models: details,
          },
          null,
          2
        )
      );
      return 0;
    }

    console.log(
      `\nAvailable ${config.provider} models at ${config.baseUrl} (${details.length}):\n`
    );
    if (details.length === 0) {
      console.log('  (no models installed)');
    } else {
      for (const model of details) {
        const marker = model.name === config.defaultModel ? ' (default)' : '';
        const sizeStr =
          model.size !== undefined ? ` — ${(model.size / 1e9).toFixed(1)} GB` : '';
        console.log(`  • ${model.name}${sizeStr}${marker}`);
      }
    }
    console.log();
    return 0;
  } catch (err) {
    const message = getErrorMessage(err);
    if (asJson) {
      console.log(JSON.stringify({ error: message, provider: config.provider }, null, 2));
    } else {
      console.error(`Error: ${message}`);
    }
    return 1;
  }
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...rest] = argv;

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return 0;
  }

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(MCP_SERVER_VERSION);
    return 0;
  }

  if (command === 'mcp') {
    await startStdioMcpServer();
    return 0;
  }

  if (command === 'mcp-http') {
    const portArg = getFlagValue(rest, '--port');
    const hostArg = getFlagValue(rest, '--host');
    const port = portArg ? Number(portArg) : undefined;
    if (portArg && (!Number.isFinite(port) || (port ?? 0) <= 0)) {
      console.error(`Invalid --port value: ${portArg}`);
      return 1;
    }
    await startHttpMcpServer({ port, host: hostArg });
    return 0;
  }

  if (command === 'doctor') {
    return runDoctor(rest);
  }

  if (command === 'models') {
    return runModels(rest);
  }

  if (command === 'code' || command === 'coder') {
    return runCoderCli(rest);
  }

  if (command === 'serve') {
    const portArg = getFlagValue(rest, '--port');
    if (portArg) {
      process.env.PORT = portArg;
    }
    const { startBuilderServer } = await import('./index');
    startBuilderServer();
    return 0;
  }

  console.error(`Unknown command: "${command}". Run "waelio-builder --help" for usage.`);
  return 1;
}

if (require.main === module) {
  runCli()
    .then((code) => {
      // Keep event loop alive for long-running server commands
      const cmd = process.argv[2];
      if (cmd !== 'mcp' && cmd !== 'mcp-http' && cmd !== 'serve') {
        process.exit(code);
      }
    })
    .catch((err: unknown) => {
      console.error(`Fatal error: ${getErrorMessage(err)}`);
      process.exit(1);
    });
}
