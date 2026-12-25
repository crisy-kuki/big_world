import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const HOST = '127.0.0.1'; // Strictly loopback only — never expose proxy to LAN!
const PORT = Number(process.env.PORT || 4173);
const SHOULD_OPEN = process.argv.includes('--open');
const ALLOWED_SUFFIXES = new Set(['/chat/completions', '/models']);

function openInBrowser(url) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleProxy(req, res) {
  try {
    const targetBase = String(req.headers['x-target-base-url'] || '').trim().replace(/\/+$/, '');
    const suffix = (req.url || '').replace(/^\/api\/ai-proxy/, '').split('?')[0] || '/';

    if (!targetBase || (!targetBase.startsWith('http://') && !targetBase.startsWith('https://'))) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '缺少合法的 X-Target-Base-Url 请求头。' }));
      return;
    }

    if (!ALLOWED_SUFFIXES.has(suffix)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '代理仅允许转发 /chat/completions 与 /models。' }));
      return;
    }

    const headers = {};
    if (req.headers['content-type']) headers['Content-Type'] = String(req.headers['content-type']);
    if (req.headers['authorization']) headers['Authorization'] = String(req.headers['authorization']);
    if (req.headers['accept']) headers['Accept'] = String(req.headers['accept']);

    const method = req.method || 'GET';
    const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
    const controller = new AbortController();
    req.on('close', () => controller.abort());

    const upstream = await fetch(`${targetBase}${suffix}`, {
      method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
      signal: controller.signal,
    });

    const outHeaders = {};
    const ct = upstream.headers.get('content-type');
    if (ct) outHeaders['Content-Type'] = ct;
    if (ct && ct.includes('text/event-stream')) {
      outHeaders['Cache-Control'] = 'no-cache';
      outHeaders['Connection'] = 'keep-alive';
    }
    res.writeHead(upstream.status, outHeaders);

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
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: `代理请求失败：${err instanceof Error ? err.message : String(err)}` }));
  }
}

function handleStatic(req, res) {
  const rawPath = (req.url || '/').split('?')[0];
  const relPath = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '');
  const fullPath = path.resolve(DIST_DIR, relPath);

  if (!fullPath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const target = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()
    ? fullPath
    : path.join(DIST_DIR, 'index.html');

  if (!fs.existsSync(target)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('请先执行 npm run build 生成 dist/ 目录。');
    return;
  }

  const ext = path.extname(target);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer((req, res) => {
  if ((req.url || '').startsWith('/api/ai-proxy')) {
    void handleProxy(req, res);
    return;
  }
  handleStatic(req, res);
});

server.on('error', (err) => {
  const url = `http://${HOST}:${PORT}`;
  if (err && err.code === 'EADDRINUSE') {
    console.log(`[big_world_text] 服务已在运行：${url}`);
    if (SHOULD_OPEN) {
      openInBrowser(url);
    }
    process.exit(0);
  }
  console.error('[big_world_text] 启动失败：', err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`[big_world_text] 本地预览与 AI 代理已启动：${url}（仅限本机访问）`);
  console.log('[big_world_text] 关闭此窗口即可停止游戏服务。');
  if (SHOULD_OPEN) {
    openInBrowser(url);
  }
});
