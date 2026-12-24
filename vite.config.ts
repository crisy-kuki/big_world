import { fileURLToPath, URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';

const ALLOWED_SUFFIXES = ['/chat/completions', '/models'];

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
        try {
          const targetBase = String(req.headers['x-target-base-url'] ?? '').trim().replace(/\/+$/, '');
          const reqPath = (req.url ?? '/').split('?')[0];

          if (!targetBase || (!targetBase.startsWith('http://') && !targetBase.startsWith('https://'))) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: '缺少合法的 X-Target-Base-Url 请求头（仅支持 http/https）。' }));
            return;
          }

          if (!ALLOWED_SUFFIXES.includes(reqPath)) {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: `代理仅放行 ${ALLOWED_SUFFIXES.join(' / ')} 路径。` }));
            return;
          }

          const targetUrl = `${targetBase}${reqPath}`;
          const headers: Record<string, string> = {};
          if (req.headers['content-type']) headers['Content-Type'] = String(req.headers['content-type']);
          if (req.headers['authorization']) headers['Authorization'] = String(req.headers['authorization']);
          if (req.headers['accept']) headers['Accept'] = String(req.headers['accept']);

          const method = req.method ?? 'GET';
          const body = method === 'GET' || method === 'HEAD' ? undefined : await readRequestBody(req);

          const controller = new AbortController();
          req.on('close', () => controller.abort());

          const upstream = await fetch(targetUrl, {
            method,
            headers,
            body: body ? new Uint8Array(body) : undefined,
            signal: controller.signal,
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

          const reader = upstream.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(Buffer.from(value));
          }
          res.end();
        } catch (err) {
          if (res.writableEnded) return;
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: `本地 AI 代理转发失败：${err instanceof Error ? err.message : String(err)}`,
            }),
          );
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [vue(), localAiProxyPlugin()],
  server: {
    host: '127.0.0.1',
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
