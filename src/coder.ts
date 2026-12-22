#!/usr/bin/env node
// coder.ts — Autonomous local coding agent powered by Ollama or OpenAI-compatible local LLMs
//
// When cloud AI credits run out (or code must stay local), use this to keep coding.
//
// Usage:
//   waelio-coder "Add a health check endpoint to src/index.ts"
//   waelio-coder --task tasks/my-task.md
//   waelio-coder --interactive

import fs from 'node:fs';
import readline from 'node:readline';
import * as ai from './ai';
import type { AnsiColors, OllamaChatMessage, TaskResult } from './types';
import { getErrorMessage } from './utils';
import {
  applyFileBlocks,
  buildContext,
  parseFileBlocks,
  previewFileBlocks,
  scanProject,
} from './workspace';

// ── ANSI Colors ────────────────────────────────────────────────
const c: AnsiColors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  red: '\x1b[31m',
};

function log(color: string, label: string, msg: string): void {
  console.log(`${color}${c.bold}[${label}]${c.reset} ${msg}`);
}

function getProjectRoot(): string {
  return process.env.PROJECT_ROOT ?? process.cwd();
}

// ── Core Agent ─────────────────────────────────────────────────
export async function runTask(
  task: string,
  projectDir: string,
  model?: string
): Promise<TaskResult> {
  const config = ai.getProviderConfig();
  const activeModel = model ?? config.defaultModel;

  log(c.cyan, 'TASK', task);
  log(c.blue, 'MODEL', `${activeModel} (${config.provider} @ ${config.baseUrl})`);
  log(c.blue, 'PROJECT', projectDir);

  log(c.dim, 'SCAN', 'Reading project files...');
  const files = scanProject(projectDir);
  const { context, includedCount } = buildContext(files);
  log(c.dim, 'SCAN', `Found ${files.length} files (${includedCount} included in context)`);

  const systemPrompt = `You are an expert software engineer working on the project below.

RULES:
1. When you need to create or modify files, output the COMPLETE file contents in a fenced code block with the relative file path as the language tag.
   Example: \`\`\`src/utils.ts
   // file contents here
   \`\`\`
2. Always output the FULL file — never use "..." or "// rest of file" shortcuts.
3. Only write relative paths inside the project root. Never use ".." or absolute paths.
4. Explain what you're doing briefly before each file block.
5. If the task is a question, just answer it — no file changes needed.

PROJECT FILES:
${context}`;

  const messages: OllamaChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: task },
  ];

  log(c.yellow, 'AI', 'Thinking (local inference)...');
  const startTime = Date.now();

  let response: string;
  try {
    response = await ai.chat(messages, activeModel, { num_ctx: 8192 });
  } catch (err) {
    log(c.red, 'ERROR', getErrorMessage(err));
    return { success: false, error: getErrorMessage(err) };
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log(c.green, 'AI', `Response received in ${elapsed}s`);

  console.log(`\n${c.magenta}${c.bold}── AI Response ──${c.reset}\n`);
  console.log(response);
  console.log(`\n${c.magenta}${c.bold}── End Response ──${c.reset}\n`);

  const fileBlocks = parseFileBlocks(response);

  if (fileBlocks.length === 0) {
    log(c.dim, 'FILES', 'No file changes detected in response.');
    return { success: true, filesWritten: 0, response };
  }

  const previews = previewFileBlocks(projectDir, fileBlocks);
  log(c.yellow, 'FILES', `${fileBlocks.length} file(s) to write:`);
  for (const preview of previews) {
    if (preview.action === 'unsafe') {
      console.log(`  ${c.red}✗${c.reset} ${preview.path} (${preview.error})`);
    } else if (preview.action === 'unchanged') {
      console.log(`  ${c.dim}=${c.reset} ${preview.path} (unchanged)`);
    } else {
      const label = preview.action === 'create' ? 'create' : 'update';
      console.log(`  ${c.cyan}→${c.reset} ${preview.path} (${label})`);
      if (preview.diff) {
        const diffLines = preview.diff.split('\n').slice(0, 40);
        for (const line of diffLines) {
          if (line.startsWith('+') && !line.startsWith('+++')) {
            console.log(`    ${c.green}${line}${c.reset}`);
          } else if (line.startsWith('-') && !line.startsWith('---')) {
            console.log(`    ${c.red}${line}${c.reset}`);
          } else {
            console.log(`    ${c.dim}${line}${c.reset}`);
          }
        }
      }
    }
  }

  const confirmed = await askUser('\nApply these changes? (y/n) ');
  if (confirmed.toLowerCase() !== 'y' && confirmed.toLowerCase() !== 'yes') {
    log(c.yellow, 'SKIP', 'Changes not applied.');
    return { success: true, filesWritten: 0, response };
  }

  const applied = applyFileBlocks(projectDir, fileBlocks);
  for (const writtenPath of applied.writtenPaths) {
    log(c.green, 'WRITE', writtenPath);
  }
  for (const errMsg of applied.errors) {
    log(c.red, 'ERROR', errMsg);
  }

  log(c.green, 'DONE', `${applied.written} file(s) written.`);
  return { success: true, filesWritten: applied.written, response };
}

// ── User Prompt ────────────────────────────────────────────────
function askUser(prompt: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<string>((resolve) => {
    rl.question(prompt, (answer: string) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

// ── Interactive Mode ───────────────────────────────────────────
export async function interactiveMode(projectDir: string, model?: string): Promise<void> {
  const config = ai.getProviderConfig();
  console.log(`
${c.cyan}${c.bold}╔══════════════════════════════════════════════╗
║         @waelio/coder — Local AI Agent       ║
║  Type a task, get code. No cloud needed.     ║
╚══════════════════════════════════════════════╝${c.reset}

${c.dim}Provider: ${config.provider} (${config.baseUrl})
Model: ${model ?? config.defaultModel}
Project: ${projectDir}
Type "quit" to exit, "models" to list models, "model <name>" to switch.${c.reset}
`);

  let currentModel: string | undefined = model;

  while (true) {
    const task = await askUser(`${c.cyan}task>${c.reset} `);

    if (!task) continue;
    if (task === 'quit' || task === 'exit') break;

    if (task.startsWith('model ')) {
      currentModel = task.slice(6).trim();
      log(c.blue, 'MODEL', `Switched to ${currentModel}`);
      continue;
    }

    if (task === 'models') {
      try {
        const models = await ai.listModelDetails();
        console.log('\nAvailable models:');
        for (const m of models) {
          const active = m.name === (currentModel ?? config.defaultModel) ? ' ← active' : '';
          const sizeGb = m.size !== undefined ? ` (${(m.size / 1e9).toFixed(1)}GB)` : '';
          console.log(`  ${c.cyan}•${c.reset} ${m.name}${sizeGb}${c.green}${active}${c.reset}`);
        }
        console.log();
      } catch (err) {
        log(c.red, 'ERROR', `Can't list models: ${getErrorMessage(err)}`);
      }
      continue;
    }

    await runTask(task, projectDir, currentModel);
    console.log();
  }

  console.log(`${c.dim}Goodbye.${c.reset}`);
}

// ── CLI Entry Point ────────────────────────────────────────────
export async function runCoderCli(args: string[] = process.argv.slice(2)): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
${c.bold}@waelio/coder${c.reset} — Autonomous local coding agent

${c.bold}Usage:${c.reset}
  waelio-coder "your task here"                 Run a single task
  waelio-coder --task path/to/task.md           Read task from file
  waelio-coder --interactive                    Interactive mode
  waelio-coder --interactive --model qwen3:8b

${c.bold}Environment:${c.reset}
  OLLAMA_URL       Ollama endpoint (default: http://127.0.0.1:11434)
  OLLAMA_MODEL     Default model (default: qwen3:8b)
  OPENAI_BASE_URL  OpenAI-compatible local endpoint (LM Studio, llama.cpp, vLLM)
  LLM_PROVIDER     Force "ollama" or "openai" (auto-detected if omitted)
  LLM_MODEL        Default model override for any provider
  PROJECT_ROOT     Project directory (default: current dir)

${c.bold}In interactive mode:${c.reset}
  models           List available local models
  model <name>     Switch to a different model
  quit             Exit
`);
    return 0;
  }

  const modelFlagIdx = args.indexOf('--model');
  const model: string | undefined = modelFlagIdx !== -1 ? args[modelFlagIdx + 1] : undefined;
  const projectDir: string = getProjectRoot();

  if (args.includes('--interactive') || args.includes('-i')) {
    await interactiveMode(projectDir, model);
    return 0;
  }

  const taskFlagIdx = args.indexOf('--task');
  let task: string;

  if (taskFlagIdx !== -1 && args[taskFlagIdx + 1]) {
    const taskFile = args[taskFlagIdx + 1];
    try {
      task = fs.readFileSync(taskFile, 'utf8').trim();
    } catch (err) {
      log(c.red, 'ERROR', `Can't read task file: ${getErrorMessage(err)}`);
      return 1;
    }
  } else {
    task = args
      .filter((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1]?.startsWith('--')))
      .join(' ')
      .trim();
  }

  if (!task) {
    console.log('No task provided. Use --help for usage, or --interactive for chat mode.');
    return 1;
  }

  const result = await runTask(task, projectDir, model);
  return result.success ? 0 : 1;
}

if (require.main === module) {
  runCoderCli()
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      log(c.red, 'FATAL', getErrorMessage(err));
      process.exit(1);
    });
}
