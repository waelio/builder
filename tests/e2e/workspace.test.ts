import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyFileBlocks,
  buildContext,
  createUnifiedDiff,
  parseFileBlocks,
  previewFileBlocks,
  safeResolvePath,
  scanProject,
  searchProject,
} from '../../src/workspace';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waelio-workspace-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('safeResolvePath()', () => {
  it('resolves valid relative paths inside project root', () => {
    const resolved = safeResolvePath(tmpDir, 'src/utils/math.ts');
    expect(resolved).toBe(path.join(tmpDir, 'src', 'utils', 'math.ts'));
  });

  it('rejects parent directory traversal (..)', () => {
    expect(() => safeResolvePath(tmpDir, '../escape.ts')).toThrow(/escapes project root/i);
    expect(() => safeResolvePath(tmpDir, 'src/../../escape.ts')).toThrow(/escapes project root/i);
  });

  it('rejects absolute paths', () => {
    expect(() => safeResolvePath(tmpDir, '/etc/passwd')).toThrow(/absolute path/i);
    expect(() => safeResolvePath(tmpDir, 'C:\\Windows\\System32\\cmd.exe')).toThrow(
      /absolute path/i
    );
  });

  it('rejects writes into .git', () => {
    expect(() => safeResolvePath(tmpDir, '.git/config')).toThrow(/\.git is protected/i);
    expect(() => safeResolvePath(tmpDir, 'sub/.git/hooks/pre-commit')).toThrow(
      /\.git is protected/i
    );
  });

  it('rejects empty paths and null bytes', () => {
    expect(() => safeResolvePath(tmpDir, '   ')).toThrow(/empty/i);
    expect(() => safeResolvePath(tmpDir, 'src/a\0b.ts')).toThrow(/null byte/i);
  });
});

describe('parseFileBlocks()', () => {
  it('parses file path directly in fence tag', () => {
    const response = 'Here:\n```src/hello.ts\nexport const a = 1;\n```';
    const blocks = parseFileBlocks(response);
    expect(blocks).toEqual([{ path: 'src/hello.ts', content: 'export const a = 1;\n' }]);
  });

  it('parses language:path and attribute fence syntax', () => {
    const response = [
      '```ts:src/one.ts',
      'export const one = 1;',
      '```',
      '```python path="app/two.py"',
      'two = 2',
      '```',
    ].join('\n');
    const blocks = parseFileBlocks(response);
    expect(blocks.map((b) => b.path)).toEqual(['src/one.ts', 'app/two.py']);
  });

  it('parses first-line file comment inside language fence', () => {
    const response = ['```ts', '// file: src/commented.ts', 'export const ok = true;', '```'].join(
      '\n'
    );
    const blocks = parseFileBlocks(response);
    expect(blocks).toEqual([
      { path: 'src/commented.ts', content: 'export const ok = true;\n' },
    ]);
  });

  it('parses preceding prose path hint and deduplicates repeated paths', () => {
    const response = [
      'Update file: `src/dup.ts`',
      '```ts',
      'export const v = 1;',
      '```',
      '```src/dup.ts',
      'export const v = 2;',
      '```',
    ].join('\n');
    const blocks = parseFileBlocks(response);
    expect(blocks).toEqual([{ path: 'src/dup.ts', content: 'export const v = 2;\n' }]);
  });
});

describe('createUnifiedDiff()', () => {
  it('creates a new-file diff when oldContent is null', () => {
    const diff = createUnifiedDiff('src/new.ts', null, 'export const x = 1;\n');
    expect(diff).toContain('--- /dev/null');
    expect(diff).toContain('+++ b/src/new.ts');
    expect(diff).toContain('+export const x = 1;');
  });

  it('creates a minimal diff with removed and added lines', () => {
    const oldContent = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';
    const newContent = 'const a = 1;\nconst b = 42;\nconst c = 3;\n';
    const diff = createUnifiedDiff('src/edit.ts', oldContent, newContent);
    expect(diff).toContain('--- a/src/edit.ts');
    expect(diff).toContain('+++ b/src/edit.ts');
    expect(diff).toContain('-const b = 2;');
    expect(diff).toContain('+const b = 42;');
  });

  it('returns empty string when content is identical', () => {
    expect(createUnifiedDiff('a.ts', 'same\n', 'same\n')).toBe('');
  });
});

describe('scanProject(), buildContext(), and searchProject()', () => {
  it('scans multi-language files while respecting .gitignore and skipping lockfiles', () => {
    fs.writeFileSync(path.join(tmpDir, '.gitignore'), 'ignored-dir/\nsecret.json\n', 'utf8');
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'ignored-dir'), { recursive: true });

    fs.writeFileSync(path.join(tmpDir, 'src', 'app.ts'), 'export const greet = "hi";\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'src', 'main.py'), 'def greet():\n    return "hi"\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'Dockerfile'), 'FROM node:22-alpine\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'secret.json'), '{"token":"secret"}\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'ignored-dir', 'skip.ts'), 'export const x = 1;\n', 'utf8');

    const files = scanProject(tmpDir);
    const paths = files.map((f) => f.path);

    expect(paths).toContain('src/app.ts');
    expect(paths).toContain('src/main.py');
    expect(paths).toContain('Dockerfile');
    expect(paths).not.toContain('pnpm-lock.yaml');
    expect(paths).not.toContain('secret.json');
    expect(paths).not.toContain('ignored-dir/skip.ts');

    const ctx = buildContext(files, 120);
    expect(ctx.includedCount).toBeLessThan(files.length);
    expect(ctx.truncatedCount).toBeGreaterThan(0);
    expect(ctx.context).toContain('omitted due to');
  });

  it('searches literal and regex patterns across project files', () => {
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'server.ts'),
      'const port = 3000;\nfunction handleHealth() { return "ok"; }\n',
      'utf8'
    );

    const literalMatches = searchProject(tmpDir, 'handleHealth');
    expect(literalMatches).toEqual([
      {
        file: 'src/server.ts',
        line: 2,
        text: 'function handleHealth() { return "ok"; }',
      },
    ]);

    const regexMatches = searchProject(tmpDir, 'port\\s*=\\s*\\d+', { isRegex: true });
    expect(regexMatches).toHaveLength(1);
    expect(regexMatches[0].line).toBe(1);
  });
});

describe('previewFileBlocks() and applyFileBlocks()', () => {
  it('previews safe edits and blocks traversal attempts without writing outside root', () => {
    const existing = path.join(tmpDir, 'src', 'index.ts');
    fs.mkdirSync(path.dirname(existing), { recursive: true });
    fs.writeFileSync(existing, 'export const v = 1;\n', 'utf8');

    const blocks = [
      { path: 'src/index.ts', content: 'export const v = 2;\n' },
      { path: 'src/added.ts', content: 'export const added = true;\n' },
      { path: '../outside-pwn.txt', content: 'malicious\n' },
    ];

    const previews = previewFileBlocks(tmpDir, blocks);
    expect(previews.map((p) => p.action)).toEqual(['update', 'create', 'unsafe']);
    expect(previews[0].diff).toContain('+export const v = 2;');

    const result = applyFileBlocks(tmpDir, blocks);
    expect(result.written).toBe(2);
    expect(result.updatedPaths).toEqual(['src/index.ts']);
    expect(result.createdPaths).toEqual(['src/added.ts']);
    expect(result.blockedPaths).toEqual(['../outside-pwn.txt']);

    expect(fs.readFileSync(existing, 'utf8')).toBe('export const v = 2;\n');
    expect(fs.existsSync(path.resolve(tmpDir, '../outside-pwn.txt'))).toBe(false);
  });
});
