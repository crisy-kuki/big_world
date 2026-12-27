import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const HOST = '127.0.0.1'; // Strictly loopback only — never expose proxy to LAN!
const PORT = Number(process.env.PORT || 4173);
const SHOULD_OPEN = process.argv.includes('--open');
// `启动大世书.bat` passes --launcher: bring the local model up first, then let the game use it.
const IS_LAUNCHER = process.argv.includes('--launcher');
const ALLOWED_SUFFIXES = new Set(['/chat/completions', '/models']);
const OLLAMA_VERSION_URL = 'http://127.0.0.1:11434/api/version';

function openInBrowser(url) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

async function isOllamaUp() {
  try {
    return (await fetch(OLLAMA_VERSION_URL, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

function startOllamaApp() {
  const ignore = (child) => {
    child.on('error', () => {});
    child.unref();
    return true;
  };
  if (process.platform === 'win32') {
    const app = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama app.exe');
    if (!process.env.LOCALAPPDATA || !fs.existsSync(app)) return false;
    // Through Explorer, like Ollama's own startup shortcut. Started from inside another program's
    // process tree the tray app did not manage to bring its server up when that was tried.
    return ignore(spawn('explorer.exe', [app], { detached: true, stdio: 'ignore' }));
  }
  if (process.platform === 'darwin') {
    return ignore(spawn('open', ['-a', 'Ollama'], { detached: true, stdio: 'ignore' }));
  }
  return false;
}

// Windows ships npm as npm.cmd, which Node only starts through a shell: give cmd.exe a single command
// line instead of `shell: true` with separate args (deprecated, and those are never escaped).
function runNpm(args) {
  const [command, argv] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`]] : ['npm', args];
  return spawnSync(command, argv, { cwd: ROOT_DIR, stdio: 'inherit' }).status;
}

/**
 * First run of the launcher on a fresh copy: install dependencies and build the page, so that
 * "double-click and play" holds. This lives here and not in the .bat because cmd.exe mis-parses UTF-8
 * batch lines that carry Chinese text (lines get split mid-character), so the .bat stays ASCII-only.
 */
function prepareLauncher() {
  const steps = [
    [!fs.existsSync(path.join(ROOT_DIR, 'node_modules')), '首次运行，正在安装依赖…（只需这一次）', ['install']],
    [!fs.existsSync(path.join(DIST_DIR, 'index.html')), '首次运行，正在构建前端页面…（只需这一次）', ['run', 'build']],
  ];
  for (const [needed, message, args] of steps) {
    if (!needed) continue;
    console.log(`[大世书] ${message}`);
    if (runNpm(args) !== 0) return false;
  }
  return true;
}

/**
 * The launcher wants the local model ready before the game page opens. Starts the Ollama app if it is
 * installed but not running and waits a little for its server. Never fatal: without it the game runs
 * on offline templates and its start page says why.
 */
async function ensureLocalOllama(maxWaitMs = 45000) {
  if (await isOllamaUp()) return true;
  if (!startOllamaApp()) {
    console.log('[big_world_text] 未检测到 Ollama，游戏将以离线模板运行。');
    return false;
  }
  console.log('[big_world_text] 正在启动本地模型服务（Ollama）…');
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (await isOllamaUp()) {
      console.log('[big_world_text] Ollama 已就绪。');
      return true;
    }
  }
  console.log('[big_world_text] Ollama 启动超时，游戏先打开；稍后可在「AI 接口与流式设置」里手动启用。');
  return false;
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

const ALLOWED_METHODS = {
  '/chat/completions': 'POST',
  '/models': 'GET',
};

function parseTargetBaseUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.search || parsed.hash || parsed.username || parsed.password) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

async function handleProxy(req, res) {
  let reader = null;
  try {
    const targetBase = parseTargetBaseUrl(req.headers['x-target-base-url']);
    const suffix = (req.url || '').replace(/^\/api\/ai-proxy/, '').split('?')[0] || '/';

    if (!targetBase) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '缺少合法的 X-Target-Base-Url 请求头（不可包含查询串、锚点或凭据）。' }));
      return;
    }

    if (!ALLOWED_SUFFIXES.has(suffix)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '代理仅允许转发 /chat/completions 与 /models。' }));
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    if (ALLOWED_METHODS[suffix] && method !== ALLOWED_METHODS[suffix]) {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: `路径 ${suffix} 仅允许 ${ALLOWED_METHODS[suffix]} 请求。` }));
      return;
    }

    const headers = {};
    if (req.headers['content-type']) headers['Content-Type'] = String(req.headers['content-type']);
    if (req.headers['authorization']) headers['Authorization'] = String(req.headers['authorization']);
    if (req.headers['accept']) headers['Accept'] = String(req.headers['accept']);

    const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const upstream = await fetch(`${targetBase}${suffix}`, {
      method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
      signal: controller.signal,
      redirect: 'error',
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
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: `代理请求失败：${err instanceof Error ? err.message : String(err)}` }));
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
    }
  }
}

function handleStatic(req, res) {
  const rawPath = (req.url || '/').split('?')[0];
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (decodedPath.includes('\0')) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  const relPath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const fullPath = path.resolve(DIST_DIR, relPath);

  if (fullPath !== DIST_DIR && !fullPath.startsWith(DIST_DIR + path.sep)) {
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

// With the launcher flag the page opens with a marker telling the game it may switch to the local model.
const pageUrl = (url) => (IS_LAUNCHER ? `${url}/?ai=local` : url);

server.on('error', (err) => {
  const url = `http://${HOST}:${PORT}`;
  if (err && err.code === 'EADDRINUSE') {
    console.log(`[big_world_text] 服务已在运行：${url}`);
    if (SHOULD_OPEN) {
      openInBrowser(pageUrl(url));
    }
    process.exit(0);
  }
  console.error('[big_world_text] 启动失败：', err);
  process.exit(1);
});

if (IS_LAUNCHER && !prepareLauncher()) {
  console.error('[big_world_text] 准备工作失败，请查看上方报错。按任意键关闭窗口。');
  process.exit(1);
}

if (IS_LAUNCHER) {
  await ensureLocalOllama();
}

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`[big_world_text] 本地预览与 AI 代理已启动：${url}（仅限本机访问）`);
  console.log('[big_world_text] 关闭此窗口即可停止游戏服务。');
  if (IS_LAUNCHER) {
    console.log('[big_world_text] 装了 Ollama 的话，游戏打开后会自动启用本地模型。');
  }
  if (SHOULD_OPEN) {
    openInBrowser(pageUrl(url));
  }
});
