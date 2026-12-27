import { fileURLToPath, URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';

const ALLOWED_SUFFIXES = ['/chat/completions', '/models'];
const ALLOWED_METHODS: Record<string, string> = {
  '/chat/completions': 'POST',
  '/models': 'GET',
};

function parseTargetBaseUrl(raw: unknown): string | null {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.search || parsed.hash || parsed.username || parsed.password) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function localAiProxyPlugin(): Plugin {
  return {
    name: 'local-ai-proxy',
    configureServer(server) {
      server.middlewares.use('/api/ai-proxy', async (req: IncomingMessage, res: ServerResponse) => {
        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        try {
          const targetBase = parseTargetBaseUrl(req.headers['x-target-base-url']);
          const reqPath = (req.url ?? '/').split('?')[0];

          if (!targetBase) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify({
                error: '缺少合法的 X-Target-Base-Url 请求头（仅支持 http/https，不可含查询串或锚点）。',
              }),
            );
            return;
          }

          if (!ALLOWED_SUFFIXES.includes(reqPath)) {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: `代理仅放行 ${ALLOWED_SUFFIXES.join(' / ')} 路径。` }));
            return;
          }

          const method = (req.method ?? 'GET').toUpperCase();
          if (ALLOWED_METHODS[reqPath] && method !== ALLOWED_METHODS[reqPath]) {
            res.statusCode = 405;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: `路径 ${reqPath} 仅允许 ${ALLOWED_METHODS[reqPath]} 请求。` }));
            return;
          }

          const targetUrl = `${targetBase}${reqPath}`;
          const headers: Record<string, string> = {};
          if (req.headers['content-type']) headers['Content-Type'] = String(req.headers['content-type']);
          if (req.headers['authorization']) headers['Authorization'] = String(req.headers['authorization']);
          if (req.headers['accept']) headers['Accept'] = String(req.headers['accept']);

          const body = method === 'GET' || method === 'HEAD' ? undefined : await readRequestBody(req);

          const controller = new AbortController();
          res.on('close', () => {
            if (!res.writableEnded) controller.abort();
          });

          const upstream = await fetch(targetUrl, {
            method,
            headers,
            body: body ? new Uint8Array(body) : undefined,
            signal: controller.signal,
            redirect: 'error',
          });

          res.statusCode = upstream.status;
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          if (contentType?.includes('text/event-stream')) {
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
          }
          res.flushHeaders();

          if (!upstream.body) {
            res.end();
            return;
          }

          reader = upstream.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (res.writableEnded || res.destroyed) break;
            res.write(Buffer.from(value));
          }
          if (!res.writableEnded) res.end();
        } catch (err) {
          if (res.writableEnded || res.destroyed) return;
          if (res.headersSent) {
            res.end();
            return;
          }
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: `本地 AI 代理转发失败：${err instanceof Error ? err.message : String(err)}`,
            }),
          );
        } finally {
          if (reader) {
            await reader.cancel().catch(() => {});
          }
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [vue(), localAiProxyPlugin()],
  worker: { format: 'es' },
  server: {
    host: '127.0.0.1',
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('node_modules')) {
            if (norm.includes('zod')) return 'vendor-zod';
            if (norm.includes('idb')) return 'vendor-idb';
            if (norm.includes('vue')) return 'vendor-vue';
            return 'vendor';
          }
          // Stream 1: Era Data Packs
          if (norm.includes('/src/data/ancient/')) return 'data-ancient';
          if (norm.includes('/src/data/folklore/')) return 'data-folklore';
          if (norm.includes('/src/data/republic/')) return 'data-republic';
          // Stream 2: Pure Rules Engine
          if (norm.includes('/src/engine/')) return 'stream-engine';
          // Stream 3: Storage & Migrations
          if (norm.includes('/src/storage/')) return 'stream-storage';
          // Stream 4: AI Collaboration & Guardrails
          if (norm.includes('/src/ai/')) return 'stream-ai';
        },
      },
    },
  },
});
