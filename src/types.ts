// ── LLM / Ollama API ──────────────────────────────────────────

export type LlmProvider = 'ollama' | 'openai';

export interface LlmProviderConfig {
  provider: LlmProvider;
  baseUrl: string;
  defaultModel: string;
  apiKey?: string;
  timeoutMs: number;
}

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaChatResponse {
  message?: { content: string };
  error?: string;
}

export interface OpenAiChatResponse {
  choices?: Array<{
    message?: { content?: string | null };
  }>;
  error?: { message?: string } | string;
}

export interface OpenAiModelsResponse {
  data?: Array<{ id?: string }>;
}

export interface OllamaModel {
  name: string;
  model?: string;
  size?: number;
}

export interface OllamaTagsResponse {
  models?: OllamaModel[];
}

export interface ModelInfo {
  name: string;
  size?: number;
}

export interface HealthCheckResult {
  ok: boolean;
  provider: LlmProvider;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  modelAvailable: boolean;
  latencyMs: number;
  error?: string;
}

// ── Agent Server ──────────────────────────────────────────────

export interface AgentMessagePart {
  text?: string;
}

export interface AgentNewMessage {
  parts?: AgentMessagePart[];
}

export interface AgentRunPayload {
  new_message?: AgentNewMessage;
  model?: string;
}

export interface AgentSseEvent {
  content: { parts: Array<{ text: string }> };
  finishReason: 'STOP' | 'ERROR';
}

export interface ModelsResponse {
  models: string[];
  default: string;
}

export interface SessionResponse {
  id: string;
}

// ── Workspace & Coder ─────────────────────────────────────────

export interface ProjectFile {
  path: string;
  content: string;
}

export interface FileBlock {
  path: string;
  content: string;
}

export interface FilePreview {
  path: string;
  action: 'create' | 'update' | 'unchanged' | 'unsafe';
  diff: string;
  error?: string;
}

export interface ApplyResult {
  written: number;
  writtenPaths: string[];
  createdPaths: string[];
  updatedPaths: string[];
  blockedPaths: string[];
  errors: string[];
}

export interface SearchMatch {
  file: string;
  line: number;
  text: string;
}

export interface TaskResult {
  success: boolean;
  filesWritten?: number;
  response?: string;
  error?: string;
}

export interface AnsiColors {
  reset: string;
  bold: string;
  dim: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  red: string;
}

export interface OllamaOptions {
  num_ctx?: number;
  temperature?: number;
}

export interface OllamaChatRequest {
  model: string;
  messages: OllamaChatMessage[];
  stream: boolean;
  options?: OllamaOptions;
}

// ── MCP Run Task ──────────────────────────────────────────────

export interface RunTaskOptions {
  /** The coding task description */
  task: string;
  /** Absolute or relative project directory to operate on */
  projectDir: string;
  /** Model override */
  model?: string;
  /**
   * When true (default), return the plan + unified diffs without
   * writing anything to disk. When false, auto-apply the changes safely.
   */
  dryRun?: boolean;
}

export interface ProjectScanResult {
  projectDir: string;
  fileCount: number;
  files: Array<{ path: string; sizeBytes: number }>;
  /** Truncated combined content for AI context */
  context: string;
}
