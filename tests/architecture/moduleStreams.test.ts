import { describe, expect, it } from 'vitest';

type StreamName = 'types' | 'data' | 'engine' | 'storage' | 'ai' | 'ui';

const ALLOWED_STREAM_IMPORTS: Record<StreamName, ReadonlySet<StreamName>> = {
  types: new Set(['types']),
  data: new Set(['types', 'data']),
  engine: new Set(['types', 'engine']),
  storage: new Set(['types', 'engine', 'storage']),
  ai: new Set(['types', 'engine', 'ai']),
  ui: new Set(['types', 'data', 'engine', 'storage', 'ai', 'ui']),
};

const ALL_SRC_RAW = import.meta.glob<string>('/src/**/*.{ts,vue}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

function getStreamOfPath(filePath: string): StreamName | null {
  const norm = filePath.replace(/\\/g, '/').replace(/^\/?src\//, '');
  const seg = norm.split('/')[0] as StreamName;
  return seg in ALLOWED_STREAM_IMPORTS ? seg : null;
}

function normalizePosixPath(parts: string[]): string {
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

function extractImportSpecifiers(code: string): string[] {
  const specs: string[] = [];
  const staticRe = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = staticRe.exec(code)) !== null) {
    specs.push(m[1]);
  }
  while ((m = dynamicRe.exec(code)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

function resolveTargetStream(fromFile: string, specifier: string): StreamName | null {
  if (specifier.startsWith('@/')) {
    const seg = specifier.slice(2).split('/')[0] as StreamName;
    return seg in ALLOWED_STREAM_IMPORTS ? seg : null;
  }
  if (specifier.startsWith('.')) {
    const fromNorm = fromFile.replace(/\\/g, '/').replace(/^\/?src\//, '');
    const baseDir = fromNorm.split('/').slice(0, -1);
    const resolved = normalizePosixPath([...baseDir, ...specifier.split('/')]);
    const seg = resolved.split('/')[0] as StreamName;
    return seg in ALLOWED_STREAM_IMPORTS ? seg : null;
  }
  return null;
}

describe('Architecture Module Stream Governance', () => {
  it('enforces strict unidirectional stream dependency boundaries across all src/ files', () => {
    const violations: string[] = [];

    for (const [filePath, content] of Object.entries(ALL_SRC_RAW)) {
      const stream = getStreamOfPath(filePath);
      if (!stream) continue;
      const allowed = ALLOWED_STREAM_IMPORTS[stream];
      const specs = extractImportSpecifiers(content);
      for (const spec of specs) {
        const target = resolveTargetStream(filePath, spec);
        if (target && !allowed.has(target)) {
          violations.push(`${filePath} (${stream}) -> "${spec}" (${target})`);
        }
      }
    }

    expect(Object.keys(ALL_SRC_RAW).length).toBeGreaterThan(40);
    expect(violations).toEqual([]);
  });

  it('keeps the core rules engine stream pure (no DOM, fetch, localStorage, or indexedDB globals)', () => {
    const forbiddenGlobals = /\b(window|document|localStorage|sessionStorage|indexedDB|fetch)\b/;
    const violations: string[] = [];

    for (const [filePath, content] of Object.entries(ALL_SRC_RAW)) {
      if (getStreamOfPath(filePath) !== 'engine') continue;
      const stripped = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      const match = stripped.match(forbiddenGlobals);
      if (match) {
        violations.push(`${filePath} references forbidden browser/network global "${match[1]}"`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('provides unified barrel entrypoints for every non-UI stream', () => {
    const requiredBarrels = [
      '/src/types/index.ts',
      '/src/data/index.ts',
      '/src/engine/index.ts',
      '/src/storage/index.ts',
      '/src/ai/index.ts',
    ];
    for (const barrel of requiredBarrels) {
      expect(ALL_SRC_RAW[barrel]).toBeDefined();
    }
  });
});
