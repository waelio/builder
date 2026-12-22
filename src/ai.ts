import type {
  HealthCheckResult,
  LlmProvider,
  LlmProviderConfig,
  ModelInfo,
  OllamaChatMessage,
  OllamaChatResponse,
  OllamaOptions,
  OllamaTagsResponse,
  OpenAiChatResponse,
  OpenAiModelsResponse,
} from './types';
import { getErrorMessage } from './utils';

/**
 * Local LLM client supporting:
 *   1. Ollama (default, native /api/chat and /api/tags)
 *   2. Any OpenAI-compatible local server (LM Studio, llama.cpp, vLLM, Jan)
 *      via LLM_PROVIDER=openai or OPENAI_BASE_URL
 *
 * Uses Node 20+ native fetch so both HTTP and HTTPS endpoints work cleanly.
 */

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_OPENAI_URL = 'http://127.0.0.1:1234/v1';
const DEFAULT_MODEL = 'qwen3:8b';
const DEFAULT_TIMEOUT_MS = 600_000; // 10 min for CPU inference

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Resolve the active provider configuration from environment variables.
 * Evaluated dynamically so tests and runtime overrides take effect immediately.
 */
export function getProviderConfig(): LlmProviderConfig {
  const explicitProvider = process.env.LLM_PROVIDER?.trim().toLowerCase();
  const hasOpenAiUrl = Boolean(process.env.OPENAI_BASE_URL?.trim());

  let provider: LlmProvider;
  if (explicitProvider === 'openai') {
    provider = 'openai';
  } else if (explicitProvider === 'ollama') {
    provider = 'ollama';
  } else {
    provider = hasOpenAiUrl ? 'openai' : 'ollama';
  }

  const rawBaseUrl =
    provider === 'openai'
      ? process.env.OPENAI_BASE_URL ?? process.env.LLM_BASE_URL ?? DEFAULT_OPENAI_URL
      : process.env.OLLAMA_URL ?? process.env.LLM_BASE_URL ?? DEFAULT_OLLAMA_URL;

  const defaultModel =
    process.env.LLM_MODEL?.trim() ||
    (provider === 'openai' ? process.env.OPENAI_MODEL?.trim() : undefined) ||
    process.env.OLLAMA_MODEL?.trim() ||
    DEFAULT_MODEL;

  const apiKey =
    process.env.LLM_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || undefined;

  const parsedTimeout = Number(process.env.LLM_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : DEFAULT_TIMEOUT_MS;

  return {
    provider,
    baseUrl: stripTrailingSlashes(rawBaseUrl.trim()),
    defaultModel,
    apiKey,
    timeoutMs,
  };
}

function buildHeaders(config: LlmProviderConfig, includeJson: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  if (config.apiKey) {
    headers['Authorization'] = `Bearer ${config.apiKey}`;
  }
  return headers;
}

function formatConnectionError(config: LlmProviderConfig, err: unknown): Error {
  if (err instanceof Error && err.name === 'TimeoutError') {
    return new Error(
      `Local LLM request timed out after ${Math.round(config.timeoutMs / 1000)}s (${config.baseUrl})`
    );
  }
  const message = getErrorMessage(err);
  const hint =
    config.provider === 'ollama'
      ? 'Make sure Ollama is running (`ollama serve`) or set OPENAI_BASE_URL for LM Studio / llama.cpp.'
      : 'Make sure your OpenAI-compatible local server is running and OPENAI_BASE_URL is reachable.';
  return new Error(
    `${config.provider === 'ollama' ? 'Ollama' : 'Local LLM'} unreachable at ${config.baseUrl}: ${message}. ${hint}`
  );
}

/**
 * Send a chat completion request to the configured local LLM backend.
 */
export async function chat(
  messages: OllamaChatMessage[],
  model?: string,
  options?: OllamaOptions
): Promise<string> {
  const config = getProviderConfig();
  const resolvedModel = model?.trim() || config.defaultModel;

  if (config.provider === 'openai') {
    const endpoint = `${config.baseUrl}/chat/completions`;
    const body: Record<string, unknown> = {
      model: resolvedModel,
      messages,
      stream: false,
    };
    if (options?.temperature !== undefined) {
      body.temperature = options.temperature;
    }

    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: buildHeaders(config, true),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (err) {
      throw formatConnectionError(config, err);
    }

    const rawText = await res.text();
    let parsed: OpenAiChatResponse;
    try {
      parsed = JSON.parse(rawText) as OpenAiChatResponse;
    } catch {
      throw new Error(
        `Failed to parse LLM response (HTTP ${res.status}): ${rawText.slice(0, 200)}`
      );
    }

    if (parsed.error) {
      const errMsg =
        typeof parsed.error === 'string'
          ? parsed.error
          : parsed.error.message ?? JSON.stringify(parsed.error);
      throw new Error(`LLM error: ${errMsg}`);
    }

    if (!res.ok) {
      throw new Error(`LLM HTTP ${res.status}: ${rawText.slice(0, 200)}`);
    }

    return parsed.choices?.[0]?.message?.content ?? '';
  }

  // Native Ollama /api/chat
  const endpoint = `${config.baseUrl}/api/chat`;
  const payload: Record<string, unknown> = {
    model: resolvedModel,
    messages,
    stream: false,
  };
  if (options) {
    payload.options = options;
  }

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: buildHeaders(config, true),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (err) {
    throw formatConnectionError(config, err);
  }

  const rawText = await res.text();
  let parsed: OllamaChatResponse;
  try {
    parsed = JSON.parse(rawText) as OllamaChatResponse;
  } catch {
    throw new Error(`Failed to parse Ollama response: ${rawText.slice(0, 200)}`);
  }

  if (parsed.error) {
    throw new Error(`Ollama error: ${parsed.error}`);
  }

  if (!res.ok) {
    throw new Error(`Ollama HTTP ${res.status}: ${rawText.slice(0, 200)}`);
  }

  return parsed.message?.content ?? '';
}

/**
 * Fetch detailed model metadata directly from the configured backend.
 * Throws if the backend is unreachable or returns an invalid response.
 */
export async function listModelDetails(timeoutMs: number = 10_000): Promise<ModelInfo[]> {
  const config = getProviderConfig();

  if (config.provider === 'openai') {
    const endpoint = `${config.baseUrl}/models`;
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'GET',
        headers: buildHeaders(config, false),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw formatConnectionError(config, err);
    }

    if (!res.ok) {
      throw new Error(`LLM /models returned HTTP ${res.status}`);
    }

    const parsed = (await res.json()) as OpenAiModelsResponse;
    return (parsed.data ?? [])
      .map((item) => ({ name: item.id ?? 'unknown' }))
      .filter((item) => item.name !== 'unknown');
  }

  const endpoint = `${config.baseUrl}/api/tags`;
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'GET',
      headers: buildHeaders(config, false),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw formatConnectionError(config, err);
  }

  if (!res.ok) {
    throw new Error(`Ollama /api/tags returned HTTP ${res.status}`);
  }

  const parsed = (await res.json()) as OllamaTagsResponse;
  return (parsed.models ?? []).map((m) => ({
    name: m.name || m.model || 'unknown',
    size: m.size,
  }));
}

/**
 * List available model names. Falls back to the configured default model
 * when the backend is unreachable so UI callers stay resilient.
 */
export async function listModels(): Promise<string[]> {
  const config = getProviderConfig();
  try {
    const details = await listModelDetails();
    return details.map((m) => m.name);
  } catch {
    return [config.defaultModel];
  }
}

/**
 * Check backend reachability, latency, and whether the default model is installed.
 */
export async function checkHealth(timeoutMs: number = 5_000): Promise<HealthCheckResult> {
  const config = getProviderConfig();
  const startedAt = Date.now();
  try {
    const details = await listModelDetails(timeoutMs);
    const models = details.map((m) => m.name);
    const modelAvailable =
      models.includes(config.defaultModel) ||
      models.some((m) => m.startsWith(`${config.defaultModel}:`));
    return {
      ok: true,
      provider: config.provider,
      baseUrl: config.baseUrl,
      defaultModel: config.defaultModel,
      models,
      modelAvailable,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      provider: config.provider,
      baseUrl: config.baseUrl,
      defaultModel: config.defaultModel,
      models: [],
      modelAvailable: false,
      latencyMs: Date.now() - startedAt,
      error: getErrorMessage(err),
    };
  }
}

/**
 * Generate code for a project based on a description.
 */
export async function generateCode(
  description: string,
  language: string = 'typescript',
  model?: string,
  context?: string
): Promise<string> {
  const systemContent = [
    `You are a senior software engineer. Generate clean, production-ready ${language} code.`,
    'Return ONLY code — no explanations, no markdown fences. Follow best practices.',
    context ? `\nExisting code context for reference:\n${context}` : '',
  ]
    .join('\n')
    .trim();

  return chat(
    [
      { role: 'system', content: systemContent },
      { role: 'user', content: description },
    ],
    model
  );
}

/**
 * Review code and suggest improvements.
 */
export async function reviewCode(
  code: string,
  language: string = 'typescript',
  model?: string,
  focus: 'security' | 'performance' | 'readability' | 'all' = 'all'
): Promise<string> {
  const focusInstruction =
    focus === 'all'
      ? 'Analyze for bugs, security issues, performance, and readability improvements.'
      : focus === 'security'
        ? 'Focus ONLY on security vulnerabilities, injection risks, authentication issues, and data exposure.'
        : focus === 'performance'
          ? 'Focus ONLY on performance bottlenecks, inefficient loops, memory leaks, and optimization opportunities.'
          : 'Focus ONLY on readability: naming, structure, comments, complexity, and maintainability.';

  return chat(
    [
      {
        role: 'system',
        content: `You are a code reviewer. ${focusInstruction} Be concise and actionable. Use numbered bullet points. Language: ${language}.`,
      },
      { role: 'user', content: code },
    ],
    model
  );
}

/**
 * Generate a project plan from a high-level description.
 */
export async function planProject(description: string, model?: string): Promise<string> {
  return chat(
    [
      {
        role: 'system',
        content:
          'You are a technical architect. Given a project description, output a structured plan with: 1) File structure, 2) Key dependencies, 3) Implementation steps. Be practical and specific.',
      },
      { role: 'user', content: description },
    ],
    model
  );
}

/**
 * Ask a general question to the AI.
 */
export async function ask(
  question: string,
  context?: string,
  model?: string
): Promise<string> {
  const messages: OllamaChatMessage[] = [];

  if (context) {
    messages.push({
      role: 'system',
      content: context,
    });
  }

  messages.push({ role: 'user', content: question });

  return chat(messages, model);
}

/**
 * Refactor code toward specific goals.
 */
export async function refactorCode(
  code: string,
  goals: string,
  language: string = 'typescript',
  model?: string
): Promise<string> {
  return chat(
    [
      {
        role: 'system',
        content: [
          `You are an expert ${language} engineer specializing in clean code and refactoring.`,
          'Refactor the provided code according to the given goals.',
          'Return ONLY the refactored code — no explanations, no markdown fences.',
          'Preserve all existing functionality unless the goal explicitly changes it.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `Refactoring goals: ${goals}\n\nCode to refactor:\n${code}`,
      },
    ],
    model
  );
}

/**
 * Explain what a block of code does in plain English.
 */
export async function explainCode(
  code: string,
  language: string = 'typescript',
  model?: string
): Promise<string> {
  return chat(
    [
      {
        role: 'system',
        content: [
          `You are a senior ${language} engineer and technical writer.`,
          'Explain the provided code clearly and concisely for a developer audience.',
          'Cover: what it does, how it works, any edge cases or gotchas, and notable patterns used.',
          'Use plain English with short paragraphs. No code blocks unless illustrating a point.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `Explain this ${language} code:\n\n${code}`,
      },
    ],
    model
  );
}

/**
 * Generate unit tests for a given code snippet.
 */
export async function writeTests(
  code: string,
  language: string = 'typescript',
  framework: string = 'vitest',
  model?: string
): Promise<string> {
  return chat(
    [
      {
        role: 'system',
        content: [
          `You are a senior ${language} engineer who writes thorough unit tests using ${framework}.`,
          'Generate comprehensive tests for the provided code.',
          'Cover: happy path, edge cases, error conditions, and boundary values.',
          `Return ONLY the test file content in ${language} — no explanations, no markdown fences.`,
          'Import the code under test using relative paths (e.g. ../src/module).',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `Write ${framework} unit tests for this ${language} code:\n\n${code}`,
      },
    ],
    model
  );
}
