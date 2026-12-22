import fs from 'node:fs';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import * as ai from './ai';
import { buildBlueprintReadySites } from './project-scaffold';
import { getErrorMessage } from './utils';
import {
  applyFileBlocks,
  buildContext,
  parseFileBlocks,
  previewFileBlocks,
  scanProject,
  searchProject,
} from './workspace';

export const MCP_SERVER_NAME = 'waelio-builder-mcp';
export const MCP_SERVER_VERSION = '1.0.1';

export const MCP_TOOLS: Tool[] = [
  {
    name: 'local_llm_health',
    description:
      'Check connectivity to the configured local LLM backend (Ollama, LM Studio, llama.cpp, or any OpenAI-compatible server), reporting provider, URL, latency, default model availability, and installed models.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'list_models',
    description:
      'List all models currently available on the configured local LLM backend (Ollama or OpenAI-compatible server).',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'ask_ai',
    description:
      'Offload a general question or prompt to the local LLM (saves cloud credits and keeps sensitive data local) with an optional system context/persona.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'The question or prompt to send to the local LLM',
        },
        context: {
          type: 'string',
          description: 'Optional system context or persona to inject',
        },
        model: {
          type: 'string',
          description: 'Optional model override (defaults to configured LLM_MODEL / OLLAMA_MODEL)',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'generate_code',
    description:
      'Generate clean, production-ready code locally using Ollama or an OpenAI-compatible local LLM.',
    inputSchema: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'Detailed description of the code to generate',
        },
        language: {
          type: 'string',
          description: 'Programming language (e.g., typescript, python, go). Defaults to typescript.',
        },
        model: {
          type: 'string',
          description: 'Optional local model override',
        },
        context: {
          type: 'string',
          description: 'Optional surrounding code to inject as context',
        },
      },
      required: ['description'],
    },
  },
  {
    name: 'review_code',
    description:
      'Review code locally and suggest actionable improvements without sending code to cloud APIs.',
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'The code to review',
        },
        language: {
          type: 'string',
          description: 'Programming language of the code. Defaults to typescript.',
        },
        model: {
          type: 'string',
          description: 'Optional local model override',
        },
        focus: {
          type: 'string',
          enum: ['security', 'performance', 'readability', 'all'],
          description: 'Review focus area. Defaults to "all".',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'refactor_code',
    description:
      'Refactor code locally toward specific goals (e.g., "extract pure helper", "apply DRY", "reduce nesting").',
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'The code to refactor',
        },
        goals: {
          type: 'string',
          description: 'Refactoring goals to achieve',
        },
        language: {
          type: 'string',
          description: 'Programming language of the code. Defaults to typescript.',
        },
        model: {
          type: 'string',
          description: 'Optional local model override',
        },
      },
      required: ['code', 'goals'],
    },
  },
  {
    name: 'explain_code',
    description:
      'Explain what a block of code does in plain English locally, covering behavior, edge cases, and patterns.',
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'The code to explain',
        },
        language: {
          type: 'string',
          description: 'Programming language of the code. Defaults to typescript.',
        },
        model: {
          type: 'string',
          description: 'Optional local model override',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'write_tests',
    description:
      'Generate comprehensive unit tests (happy path, edge cases, error conditions) locally using the configured LLM.',
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'The code to write tests for',
        },
        language: {
          type: 'string',
          description: 'Programming language of the code. Defaults to typescript.',
        },
        framework: {
          type: 'string',
          description: 'Test framework (e.g., vitest, jest, pytest, go test). Defaults to vitest.',
        },
        model: {
          type: 'string',
          description: 'Optional local model override',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'plan_project',
    description:
      'Generate a structured project plan (file structure, dependencies, implementation steps) locally.',
    inputSchema: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'High-level description of the project',
        },
        model: {
          type: 'string',
          description: 'Optional local model override',
        },
      },
      required: ['description'],
    },
  },
  {
    name: 'read_project',
    description:
      'Scan a project directory (respecting .gitignore) and return its file tree with optional file contents.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir: {
          type: 'string',
          description: 'Absolute path to the project directory to scan',
        },
        includeContent: {
          type: 'boolean',
          description:
            'When true, include file contents in the response (up to 80k chars total). Defaults to false.',
        },
      },
      required: ['projectDir'],
    },
  },
  {
    name: 'search_project',
    description:
      'Search across project files for a literal string or regular expression and return matching file paths and line numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir: {
          type: 'string',
          description: 'Absolute path to the project directory to search',
        },
        query: {
          type: 'string',
          description: 'Search text or regex pattern',
        },
        isRegex: {
          type: 'boolean',
          description: 'Treat query as a regular expression. Defaults to false.',
        },
        caseSensitive: {
          type: 'boolean',
          description: 'Perform case-sensitive matching. Defaults to false.',
        },
        maxMatches: {
          type: 'number',
          description: 'Maximum number of matches to return (defaults to 50).',
        },
      },
      required: ['projectDir', 'query'],
    },
  },
  {
    name: 'run_task',
    description:
      'Run the local coding agent on a project directory. Scans project files, asks the local LLM to complete the task, and either returns unified diffs (dryRun=true, default) or safely applies changes inside the project root (dryRun=false).',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'The coding task to perform (e.g., "Add a /health endpoint to src/index.ts")',
        },
        projectDir: {
          type: 'string',
          description: 'Absolute path to the project directory to work in',
        },
        model: {
          type: 'string',
          description: 'Optional local model override',
        },
        dryRun: {
          type: 'boolean',
          description:
            'When true (default), return unified diffs without writing to disk. When false, safely apply changes within projectDir.',
        },
      },
      required: ['task', 'projectDir'],
    },
  },
  {
    name: 'scaffold_project',
    description:
      'Scaffolds new projects from a blueprint template, builds ready-sites, and returns created project paths plus hosted URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        projectNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of project names to scaffold',
        },
      },
      required: ['projectNames'],
    },
  },
];

export interface ToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export async function executeTool(
  name: string,
  args: Record<string, unknown> | undefined
): Promise<ToolCallResult> {
  const safeArgs = args ?? {};

  try {
    if (name === 'local_llm_health') {
      const health = await ai.checkHealth();
      const lines = [
        `Status: ${health.ok ? 'OK (reachable)' : 'UNREACHABLE'}`,
        `Provider: ${health.provider}`,
        `Endpoint: ${health.baseUrl}`,
        `Default model: ${health.defaultModel} (${health.modelAvailable ? 'installed' : 'not found'})`,
        `Latency: ${health.latencyMs}ms`,
      ];
      if (health.models.length > 0) {
        lines.push(`Available models (${health.models.length}): ${health.models.join(', ')}`);
      }
      if (health.error) {
        lines.push(`Error: ${health.error}`);
      }
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        isError: !health.ok,
      };
    }

    if (name === 'list_models') {
      const config = ai.getProviderConfig();
      const models = await ai.listModels();
      const lines = models.map((m) => (m === config.defaultModel ? `${m} (default)` : m));
      return {
        content: [
          {
            type: 'text',
            text: `Available ${config.provider} models at ${config.baseUrl} (${models.length}):\n${lines.map((l) => `  • ${l}`).join('\n')}`,
          },
        ],
      };
    }

    if (name === 'ask_ai') {
      const { question, context, model } = safeArgs as {
        question: string;
        context?: string;
        model?: string;
      };
      const answer = await ai.ask(question, context, model);
      return { content: [{ type: 'text', text: answer }] };
    }

    if (name === 'generate_code') {
      const { description, language, model, context } = safeArgs as {
        description: string;
        language?: string;
        model?: string;
        context?: string;
      };
      const code = await ai.generateCode(description, language, model, context);
      return { content: [{ type: 'text', text: code }] };
    }

    if (name === 'review_code') {
      const { code, language, model, focus } = safeArgs as {
        code: string;
        language?: string;
        model?: string;
        focus?: 'security' | 'performance' | 'readability' | 'all';
      };
      const review = await ai.reviewCode(code, language, model, focus);
      return { content: [{ type: 'text', text: review }] };
    }

    if (name === 'refactor_code') {
      const { code, goals, language, model } = safeArgs as {
        code: string;
        goals: string;
        language?: string;
        model?: string;
      };
      const refactored = await ai.refactorCode(code, goals, language, model);
      return { content: [{ type: 'text', text: refactored }] };
    }

    if (name === 'explain_code') {
      const { code, language, model } = safeArgs as {
        code: string;
        language?: string;
        model?: string;
      };
      const explanation = await ai.explainCode(code, language, model);
      return { content: [{ type: 'text', text: explanation }] };
    }

    if (name === 'write_tests') {
      const { code, language, framework, model } = safeArgs as {
        code: string;
        language?: string;
        framework?: string;
        model?: string;
      };
      const tests = await ai.writeTests(code, language, framework, model);
      return { content: [{ type: 'text', text: tests }] };
    }

    if (name === 'plan_project') {
      const { description, model } = safeArgs as { description: string; model?: string };
      const plan = await ai.planProject(description, model);
      return { content: [{ type: 'text', text: plan }] };
    }

    if (name === 'read_project') {
      const { projectDir, includeContent = false } = safeArgs as {
        projectDir: string;
        includeContent?: boolean;
      };

      if (!fs.existsSync(projectDir)) {
        throw new Error(`Project directory does not exist: ${projectDir}`);
      }

      const files = scanProject(projectDir);
      const fileList = files.map((f) => {
        const sizeBytes = Buffer.byteLength(f.content, 'utf8');
        return `  ${f.path} (${(sizeBytes / 1024).toFixed(1)}KB)`;
      });

      let output = `Project: ${projectDir}\nFiles scanned: ${files.length}\n\n${fileList.join('\n')}`;

      if (includeContent) {
        const { context } = buildContext(files);
        output += `\n\n── File Contents ──\n\n${context}`;
      }

      return { content: [{ type: 'text', text: output }] };
    }

    if (name === 'search_project') {
      const { projectDir, query, isRegex, caseSensitive, maxMatches } = safeArgs as {
        projectDir: string;
        query: string;
        isRegex?: boolean;
        caseSensitive?: boolean;
        maxMatches?: number;
      };

      if (!fs.existsSync(projectDir)) {
        throw new Error(`Project directory does not exist: ${projectDir}`);
      }

      const matches = searchProject(projectDir, query, {
        isRegex,
        caseSensitive,
        maxMatches,
      });

      if (matches.length === 0) {
        return {
          content: [{ type: 'text', text: `No matches found for "${query}" in ${projectDir}.` }],
        };
      }

      const lines = matches.map((m) => `${m.file}:${m.line}: ${m.text}`);
      return {
        content: [
          {
            type: 'text',
            text: `Found ${matches.length} match(es) for "${query}":\n\n${lines.join('\n')}`,
          },
        ],
      };
    }

    if (name === 'run_task') {
      const { task, projectDir, model, dryRun = true } = safeArgs as {
        task: string;
        projectDir: string;
        model?: string;
        dryRun?: boolean;
      };

      if (!fs.existsSync(projectDir)) {
        throw new Error(`Project directory does not exist: ${projectDir}`);
      }

      const files = scanProject(projectDir);
      const { context, includedCount } = buildContext(files);

      const systemPrompt = `You are an expert software engineer working on the project below.

RULES:
1. When you need to create or modify files, output the COMPLETE file contents in a fenced code block with the relative file path as the language tag.
   Example: \`\`\`src/utils.ts
   // file contents here
   \`\`\`
2. Always output the FULL file — never use "..." or "// rest of file" shortcuts.
3. Only write relative paths inside the project root. Never use ".." or absolute paths.
4. Briefly explain what you are doing before each file block.
5. If the task is a question, just answer it — no file changes needed.

PROJECT FILES (${includedCount} of ${files.length} files included):
${context}`;

      const response = await ai.ask(task, systemPrompt, model);
      const fileBlocks = parseFileBlocks(response);

      if (dryRun) {
        if (fileBlocks.length === 0) {
          return {
            content: [{ type: 'text', text: `${response}\n\nNo file changes detected.` }],
          };
        }

        const previews = previewFileBlocks(projectDir, fileBlocks);
        const sections = previews.map((preview) => {
          if (preview.action === 'unsafe') {
            return `  ✗ [BLOCKED] ${preview.path}: ${preview.error}`;
          }
          if (preview.action === 'unchanged') {
            return `  = [UNCHANGED] ${preview.path}`;
          }
          const badge = preview.action === 'create' ? 'CREATE' : 'UPDATE';
          return `  → [${badge}] ${preview.path}\n\`\`\`diff\n${preview.diff}\n\`\`\``;
        });

        const previewBlock = `\n\n── Proposed Changes (${fileBlocks.length} file(s)) — DRY RUN, nothing written ──\n\n${sections.join('\n\n')}`;
        return { content: [{ type: 'text', text: response + previewBlock }] };
      }

      const applyResult = applyFileBlocks(projectDir, fileBlocks);
      const summary = [
        response,
        '\n\n── Applied Changes ──',
        `Files written (${applyResult.written}):${
          applyResult.writtenPaths.length > 0
            ? applyResult.writtenPaths.map((p) => `\n  ✓ ${p}`).join('')
            : ' none'
        }`,
        applyResult.blockedPaths.length > 0
          ? `Blocked unsafe paths (${applyResult.blockedPaths.length}):\n${applyResult.blockedPaths.map((p) => `  ✗ ${p}`).join('\n')}`
          : '',
        applyResult.errors.length > 0
          ? `Errors:\n${applyResult.errors.map((e) => `  ✗ ${e}`).join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      return { content: [{ type: 'text', text: summary }] };
    }

    if (name === 'scaffold_project') {
      const { projectNames } = safeArgs as { projectNames: string[] };
      const repoRoot = process.env.WAELIO_BUILDER_ROOT || path.resolve(__dirname, '../../');
      const projectsDir = path.join(repoRoot, 'projects');
      const readySitesDir = path.join(repoRoot, 'readysites', 'ready-sites');
      const baseUrl = process.env.WAELIO_BUILDER_URL || 'http://localhost:3000';
      const result = buildBlueprintReadySites(
        { projectsDir, readySitesDir, baseUrl },
        projectNames
      );

      const details = result.projects.map((projectPath, index) => {
        let fileList: string[] = [];
        try {
          fileList = fs.readdirSync(projectPath);
        } catch {
          // ignore
        }
        const site = result.sites[index];
        return `${projectPath}\n  Files: ${fileList.join(', ')}\n  Ready-site: ${site.url}`;
      });

      return {
        content: [
          {
            type: 'text',
            text: `Successfully scaffolded ${result.projects.length} project(s):\n\n${details.join('\n\n')}`,
          },
        ],
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error executing tool "${name}": ${getErrorMessage(error)}`,
        },
      ],
      isError: true,
    };
  }
}

export function createMcpServer(): Server {
  const server = new Server(
    {
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const result = await executeTool(name, args as Record<string, unknown> | undefined);
    return result as unknown as Record<string, unknown>;
  });

  return server;
}
