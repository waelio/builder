import fs from 'node:fs';
import path from 'node:path';
import type {
  ApplyResult,
  FileBlock,
  FilePreview,
  ProjectFile,
  SearchMatch,
} from './types';
import { getErrorMessage } from './utils';

// ── Constants ─────────────────────────────────────────────────

export const INCLUDE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.json', '.md', '.mdx', '.html', '.css', '.scss', '.sass', '.less',
  '.vue', '.svelte', '.astro',
  '.py', '.go', '.rs', '.java', '.kt', '.swift', '.rb', '.php',
  '.c', '.cpp', '.h', '.hpp', '.cs',
  '.sql', '.graphql', '.gql', '.prisma',
  '.yaml', '.yml', '.toml', '.ini', '.sh', '.bash', '.zsh', '.tf',
]);

export const INCLUDE_FILENAMES: ReadonlySet<string> = new Set([
  'Dockerfile',
  'Makefile',
  'Procfile',
  '.env.example',
]);

export const EXCLUDE_DIRS: ReadonlySet<string> = new Set([
  'node_modules', '.git', 'dist', 'build', 'out',
  '.nuxt', '.next', '.output', '.svelte-kit', '.turbo',
  'coverage', '.cache', '.venv', 'venv', '__pycache__',
  'target', 'vendor', '.idea', '.vscode',
  'projects', 'readysites', 'templates',
]);

export const SKIP_FILENAMES: ReadonlySet<string> = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lockb',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
]);

export const DEFAULT_MAX_FILE_SIZE = 50_000; // bytes
export const DEFAULT_MAX_CONTEXT_CHARS = 80_000; // chars
export const DEFAULT_MAX_FILES = 300;

const LANGUAGE_LABELS: ReadonlySet<string> = new Set([
  'typescript', 'ts', 'javascript', 'js', 'json', 'html', 'css', 'scss',
  'bash', 'sh', 'zsh', 'yaml', 'yml', 'toml', 'markdown', 'md', 'text',
  'txt', 'diff', 'sql', 'python', 'py', 'vue', 'svelte', 'tsx', 'jsx',
  'go', 'rust', 'rs', 'java', 'kotlin', 'swift', 'ruby', 'rb', 'php',
  'c', 'cpp', 'csharp', 'cs', 'graphql', 'dockerfile',
]);

// ── Gitignore Matching ────────────────────────────────────────

interface GitignoreRule {
  regex: RegExp;
  dirOnly: boolean;
  negated: boolean;
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '___DOUBLE_STAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/___DOUBLE_STAR___/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function loadGitignoreRules(rootDir: string): GitignoreRule[] {
  const gitignorePath = path.join(rootDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) return [];

  let raw: string;
  try {
    raw = fs.readFileSync(gitignorePath, 'utf8');
  } catch {
    return [];
  }

  const rules: GitignoreRule[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    let pattern = trimmed;
    let negated = false;
    if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1);
    }

    const dirOnly = pattern.endsWith('/');
    if (dirOnly) {
      pattern = pattern.slice(0, -1);
    }

    const anchored = pattern.startsWith('/');
    if (anchored) {
      pattern = pattern.slice(1);
    }

    if (!pattern) continue;

    const fullPattern = anchored || pattern.includes('/') ? pattern : `**/${pattern}`;
    rules.push({
      regex: globToRegex(fullPattern),
      dirOnly,
      negated,
    });
  }

  return rules;
}

function isGitignored(relPath: string, isDir: boolean, rules: GitignoreRule[]): boolean {
  if (rules.length === 0) return false;
  const normalized = relPath.split(path.sep).join('/');
  let ignored = false;

  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    const matched =
      rule.regex.test(normalized) ||
      rule.regex.test(`/${normalized}`) ||
      (isDir && rule.regex.test(`${normalized}/`));
    if (matched) {
      ignored = !rule.negated;
    }
  }

  return ignored;
}

// ── Path Safety ───────────────────────────────────────────────

/**
 * Safely resolve a relative path inside `projectDir`.
 * Prevents directory traversal (`../`), absolute paths, null bytes,
 * and writes into `.git/`.
 */
export function safeResolvePath(projectDir: string, relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed) {
    throw new Error('Unsafe file path rejected: path is empty');
  }
  if (trimmed.includes('\0')) {
    throw new Error(`Unsafe file path rejected (null byte): ${trimmed}`);
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    throw new Error(`Unsafe file path rejected (absolute path): ${trimmed}`);
  }

  const root = path.resolve(projectDir);
  const resolved = path.resolve(root, trimmed);
  const rel = path.relative(root, resolved);

  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe file path rejected (escapes project root): ${trimmed}`);
  }

  const segments = rel.split(path.sep);
  if (segments.includes('.git')) {
    throw new Error(`Unsafe file path rejected (.git is protected): ${trimmed}`);
  }

  return resolved;
}

// ── Project Scanning & Context ────────────────────────────────

export interface ScanProjectOptions {
  maxFileSize?: number;
  maxFiles?: number;
  respectGitignore?: boolean;
}

export function scanProject(
  dir: string,
  options: ScanProjectOptions = {}
): ProjectFile[] {
  const maxFileSize = options.maxFileSize ?? DEFAULT_MAX_FILE_SIZE;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const respectGitignore = options.respectGitignore ?? true;
  const rootDir = path.resolve(dir);
  const gitignoreRules = respectGitignore ? loadGitignoreRules(rootDir) : [];

  const files: ProjectFile[] = [];

  function walk(currentDir: string): void {
    if (files.length >= maxFiles) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (files.length >= maxFiles) break;

      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');

      if (entry.isDirectory()) {
        if (EXCLUDE_DIRS.has(entry.name)) continue;
        if (isGitignored(relPath, true, gitignoreRules)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        if (SKIP_FILENAMES.has(entry.name)) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!INCLUDE_EXTENSIONS.has(ext) && !INCLUDE_FILENAMES.has(entry.name)) {
          continue;
        }
        if (isGitignored(relPath, false, gitignoreRules)) continue;

        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= maxFileSize) {
            files.push({
              path: relPath,
              content: fs.readFileSync(fullPath, 'utf8'),
            });
          }
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  walk(rootDir);
  return files;
}

export interface ContextBuildResult {
  context: string;
  includedCount: number;
  truncatedCount: number;
}

export function buildContext(
  files: ProjectFile[],
  maxChars: number = DEFAULT_MAX_CONTEXT_CHARS
): ContextBuildResult {
  let context = '';
  let includedCount = 0;

  for (const file of files) {
    const block = `--- ${file.path} ---\n${file.content}\n\n`;
    if (context.length + block.length > maxChars) {
      break;
    }
    context += block;
    includedCount++;
  }

  const truncatedCount = files.length - includedCount;
  if (truncatedCount > 0) {
    context += `[Note: ${truncatedCount} additional file(s) omitted due to ${maxChars.toLocaleString()} char context limit.]\n`;
  }

  return { context, includedCount, truncatedCount };
}

export function buildContextString(
  files: ProjectFile[],
  maxChars: number = DEFAULT_MAX_CONTEXT_CHARS
): string {
  return buildContext(files, maxChars).context;
}

// ── Project Search ────────────────────────────────────────────

export interface SearchProjectOptions {
  isRegex?: boolean;
  caseSensitive?: boolean;
  maxMatches?: number;
}

export function searchProject(
  projectDir: string,
  query: string,
  options: SearchProjectOptions = {}
): SearchMatch[] {
  const isRegex = options.isRegex ?? false;
  const caseSensitive = options.caseSensitive ?? false;
  const maxMatches = options.maxMatches ?? 50;

  const files = scanProject(projectDir);
  const matches: SearchMatch[] = [];

  const pattern = isRegex
    ? new RegExp(query, caseSensitive ? '' : 'i')
    : null;
  const needle = caseSensitive ? query : query.toLowerCase();

  for (const file of files) {
    if (matches.length >= maxMatches) break;

    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (matches.length >= maxMatches) break;

      const line = lines[i];
      const matched = pattern
        ? pattern.test(line)
        : (caseSensitive ? line : line.toLowerCase()).includes(needle);

      if (matched) {
        matches.push({
          file: file.path,
          line: i + 1,
          text: line.trimEnd().slice(0, 200),
        });
      }
    }
  }

  return matches;
}

// ── LLM Response File-Block Parser ────────────────────────────

function extractPathFromFenceInfo(info: string): string | null {
  const trimmed = info.trim();
  if (!trimmed) return null;

  // Handle `ts:src/foo.ts` or `typescript:src/foo.ts`
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0 && !trimmed.includes(' ')) {
    const prefix = trimmed.slice(0, colonIdx).toLowerCase();
    const rest = trimmed.slice(colonIdx + 1).trim();
    if (LANGUAGE_LABELS.has(prefix) && rest.includes('.')) {
      return rest;
    }
  }

  // Handle `ts title="src/foo.ts"` or `ts path=src/foo.ts`
  const attrMatch = trimmed.match(/(?:file|path|title)=["']?([^\s"']+)["']?/i);
  if (attrMatch?.[1]) {
    return attrMatch[1];
  }

  const firstToken = trimmed.split(/\s+/)[0] ?? '';
  if (!LANGUAGE_LABELS.has(firstToken.toLowerCase()) && firstToken.includes('.')) {
    return firstToken;
  }

  return null;
}

function extractPathFromFirstComment(content: string): { filePath: string; cleanedContent: string } | null {
  const lines = content.split('\n');
  const firstLine = (lines[0] ?? '').trim();
  const commentMatch = firstLine.match(
    /^(?:\/\/|#|\/\*|<!--)\s*(?:file|filepath|path)\s*:\s*([^\s*]+?)(?:\s*(?:\*\/|-->))?$/i
  );
  if (commentMatch?.[1] && commentMatch[1].includes('.')) {
    return {
      filePath: commentMatch[1],
      cleanedContent: lines.slice(1).join('\n'),
    };
  }
  return null;
}

export function parseFileBlocks(response: string): FileBlock[] {
  const byPath = new Map<string, FileBlock>();
  const regex = /```([^\n]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(response)) !== null) {
    const fenceInfo = (match[1] ?? '').trim();
    let content = match[2] ?? '';

    let filePath = extractPathFromFenceInfo(fenceInfo);

    if (!filePath) {
      const fromComment = extractPathFromFirstComment(content);
      if (fromComment) {
        filePath = fromComment.filePath;
        content = fromComment.cleanedContent;
      }
    }

    if (!filePath) {
      const before = response.slice(Math.max(0, match.index - 240), match.index);
      const pathMatch = before.match(
        /(?:create|write|update|modify|edit|file)[:\s]+[`"']?([^\s`"']+\.\w+)[`"']?\s*$/i
      );
      if (pathMatch?.[1]) {
        filePath = pathMatch[1];
      }
    }

    if (filePath && !filePath.startsWith('//')) {
      const cleanedPath = filePath.replace(/^\.\//, '');
      byPath.set(cleanedPath, {
        path: cleanedPath,
        content: content.trimEnd() + '\n',
      });
    }
  }

  return Array.from(byPath.values());
}

// ── Unified Diff Generator ────────────────────────────────────

interface DiffOp {
  type: 'equal' | 'remove' | 'add';
  line: string;
}

const MAX_LCS_CELLS = 250_000;

function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const m = oldLines.length;
  const n = newLines.length;

  // Fallback for very large files to avoid O(m*n) memory spikes
  if (m * n > MAX_LCS_CELLS) {
    return [
      ...oldLines.map((line): DiffOp => ({ type: 'remove', line })),
      ...newLines.map((line): DiffOp => ({ type: 'add', line })),
    ];
  }

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: 'equal', line: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'remove', line: oldLines[i] });
      i++;
    } else {
      ops.push({ type: 'add', line: newLines[j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: 'remove', line: oldLines[i++] });
  }
  while (j < n) {
    ops.push({ type: 'add', line: newLines[j++] });
  }
  return ops;
}

export function createUnifiedDiff(
  filePath: string,
  oldContent: string | null,
  newContent: string,
  contextLines: number = 3
): string {
  if (oldContent === newContent) {
    return '';
  }

  const normalizedNew = newContent.replace(/\r\n/g, '\n');
  const newLines = normalizedNew.endsWith('\n')
    ? normalizedNew.slice(0, -1).split('\n')
    : normalizedNew.split('\n');

  if (oldContent === null) {
    const header = [
      `--- /dev/null`,
      `+++ b/${filePath}`,
      `@@ -0,0 +1,${newLines.length} @@`,
    ];
    return [...header, ...newLines.map((l) => `+${l}`)].join('\n');
  }

  const normalizedOld = oldContent.replace(/\r\n/g, '\n');
  const oldLines = normalizedOld.endsWith('\n')
    ? normalizedOld.slice(0, -1).split('\n')
    : normalizedOld.split('\n');

  const ops = computeLineOps(oldLines, newLines);
  const changedIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type !== 'equal') {
      changedIndices.push(idx);
    }
  }

  if (changedIndices.length === 0) {
    return '';
  }

  // Group changed indices into hunks with surrounding context
  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = end;
    } else {
      ranges.push({ start, end });
    }
  }

  const output: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];

  for (const range of ranges) {
    let oldLineNum = 1;
    let newLineNum = 1;
    for (let k = 0; k < range.start; k++) {
      if (ops[k].type !== 'add') oldLineNum++;
      if (ops[k].type !== 'remove') newLineNum++;
    }

    let oldCount = 0;
    let newCount = 0;
    const hunkLines: string[] = [];
    for (let k = range.start; k <= range.end; k++) {
      const op = ops[k];
      if (op.type === 'equal') {
        oldCount++;
        newCount++;
        hunkLines.push(` ${op.line}`);
      } else if (op.type === 'remove') {
        oldCount++;
        hunkLines.push(`-${op.line}`);
      } else {
        newCount++;
        hunkLines.push(`+${op.line}`);
      }
    }

    output.push(`@@ -${oldLineNum},${oldCount} +${newLineNum},${newCount} @@`);
    output.push(...hunkLines);
  }

  return output.join('\n');
}

// ── Preview & Safe Apply ──────────────────────────────────────

export function previewFileBlocks(
  projectDir: string,
  blocks: FileBlock[]
): FilePreview[] {
  return blocks.map((block) => {
    let fullPath: string;
    try {
      fullPath = safeResolvePath(projectDir, block.path);
    } catch (err) {
      return {
        path: block.path,
        action: 'unsafe',
        diff: '',
        error: getErrorMessage(err),
      };
    }

    const exists = fs.existsSync(fullPath);
    const oldContent = exists ? fs.readFileSync(fullPath, 'utf8') : null;
    if (oldContent === block.content) {
      return {
        path: block.path,
        action: 'unchanged',
        diff: '',
      };
    }

    return {
      path: block.path,
      action: exists ? 'update' : 'create',
      diff: createUnifiedDiff(block.path, oldContent, block.content),
    };
  });
}

export function applyFileBlocks(
  projectDir: string,
  blocks: FileBlock[]
): ApplyResult {
  const writtenPaths: string[] = [];
  const createdPaths: string[] = [];
  const updatedPaths: string[] = [];
  const blockedPaths: string[] = [];
  const errors: string[] = [];

  for (const block of blocks) {
    let fullPath: string;
    try {
      fullPath = safeResolvePath(projectDir, block.path);
    } catch (err) {
      blockedPaths.push(block.path);
      errors.push(`${block.path}: ${getErrorMessage(err)}`);
      continue;
    }

    try {
      const existed = fs.existsSync(fullPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, block.content, 'utf8');
      writtenPaths.push(block.path);
      if (existed) {
        updatedPaths.push(block.path);
      } else {
        createdPaths.push(block.path);
      }
    } catch (err) {
      errors.push(`${block.path}: ${getErrorMessage(err)}`);
    }
  }

  return {
    written: writtenPaths.length,
    writtenPaths,
    createdPaths,
    updatedPaths,
    blockedPaths,
    errors,
  };
}
