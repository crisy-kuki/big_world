import type { AiChatMessage, AiConfig, AiConnectionTestResult } from '@/types/ai';
import { stripCodeFences, stripThinkTags, ThinkTagFilter } from './thinkFilter';

export interface ClientRequestOptions {
  signal?: AbortSignal;
  idleTimeoutMs?: number;
  maxStreamChars?: number;
  maxTotalMs?: number;
  jsonMode?: boolean;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_MAX_STREAM_CHARS = 3000;
const DEFAULT_MAX_TOTAL_MS = 180000;

function resolveEndpoint(config: AiConfig, suffix: '/chat/completions' | '/models'): {
  url: string;
  headers: Record<string, string>;
} {
  const baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('未配置 AI 接口地址（Base URL）。');
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  if (config.useProxy) {
    headers['X-Target-Base-Url'] = baseUrl;
    return { url: `/api/ai-proxy${suffix}`, headers };
  }
  return { url: `${baseUrl}${suffix}`, headers };
}

function buildPayload(
  config: AiConfig,
  messages: AiChatMessage[],
  opts: { stream: boolean; jsonMode?: boolean; maxTokens?: number },
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: config.temperature,
    stream: opts.stream,
  };
  if (opts.maxTokens) {
    payload.max_tokens = opts.maxTokens;
  }
  if (opts.jsonMode) {
    payload.response_format = { type: 'json_object' };
  }
  // Pass Ollama/Qwen3 no-think hint only on local_qwen or localhost Ollama endpoints
  if (config.disableThinking && (config.preset === 'local_qwen' || config.baseUrl.includes('11434'))) {
    payload.think = false;
  }
  return payload;
}

/**
 * Sends a chat/completions POST and automatically degrades once on HTTP 400
 * by stripping optional backend-specific fields (`think`, `response_format`)
 * so LM Studio, vLLM, llama.cpp, and older Ollama work seamlessly out of the box.
 */
async function postChatWithCompatRetry(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Response> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  if (res.status === 400 && ('think' in payload || 'response_format' in payload)) {
    const compatPayload = { ...payload };
    delete compatPayload.think;
    delete compatPayload.response_format;
    return fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(compatPayload),
      signal,
    });
  }

  return res;
}

function formatHttpError(status: number, bodyText: string): Error {
  if (status === 401 || status === 403) {
    return new Error(`AI 认证失败（HTTP ${status}）：请检查 API Key 是否有效。`);
  }
  if (status === 404) {
    return new Error(`AI 接口或模型不存在（HTTP 404）：请检查接口地址与模型名。`);
  }
  if (status === 429) {
    return new Error('AI 请求过于频繁或额度不足（HTTP 429）。');
  }
  const brief = bodyText.slice(0, 140).trim();
  return new Error(`AI 服务返回错误（HTTP ${status}）${brief ? `：${brief}` : ''}`);
}

function combineSignals(external?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onAbort = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) {
      controller.abort(external.reason);
    } else {
      external.addEventListener('abort', onAbort, { once: true });
    }
  }
  return {
    controller,
    cleanup: () => external?.removeEventListener('abort', onAbort),
  };
}

export async function chatCompletionJson(
  config: AiConfig,
  messages: AiChatMessage[],
  opts: ClientRequestOptions = {},
): Promise<string> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.idleTimeoutMs ?? config.idleTimeoutMs;
  const { url, headers } = resolveEndpoint(config, '/chat/completions');
  const { controller, cleanup } = combineSignals(opts.signal);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const payload = buildPayload(config, messages, {
      stream: false,
      jsonMode: opts.jsonMode ?? true,
      maxTokens: opts.maxTokens,
    });
    const res = await postChatWithCompatRetry(fetchFn, url, headers, payload, controller.signal);

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw formatHttpError(res.status, errText);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content;
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      throw new Error('AI 返回内容为空。');
    }
    return stripCodeFences(stripThinkTags(rawContent));
  } catch (err) {
    if (timedOut) {
      throw new Error(`AI 响应超时（超过 ${Math.round(timeoutMs / 1000)} 秒）。`);
    }
    if (controller.signal.aborted) {
      throw new Error('AI 请求已取消。');
    }
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    clearTimeout(timer);
    cleanup();
  }
}

export async function chatCompletionStream(
  config: AiConfig,
  messages: AiChatMessage[],
  onDelta: (chunk: string) => void,
  opts: ClientRequestOptions = {},
): Promise<string> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const idleTimeoutMs = opts.idleTimeoutMs ?? config.idleTimeoutMs;
  const maxStreamChars = opts.maxStreamChars ?? DEFAULT_MAX_STREAM_CHARS;
  const maxTotalMs = opts.maxTotalMs ?? DEFAULT_MAX_TOTAL_MS;

  const { url, headers } = resolveEndpoint(config, '/chat/completions');
  headers.Accept = 'text/event-stream';
  const { controller, cleanup } = combineSignals(opts.signal);

  let idleTimedOut = false;
  let totalTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      controller.abort();
    }, idleTimeoutMs);
  };

  const totalTimer = setTimeout(() => {
    totalTimedOut = true;
    controller.abort();
  }, maxTotalMs);

  resetIdleTimer();

  const thinkFilter = new ThinkTagFilter();
  let fullCleanText = '';

  const emitClean = (rawPiece: string) => {
    const clean = thinkFilter.push(rawPiece);
    if (!clean) return;
    const remaining = maxStreamChars - fullCleanText.length;
    if (remaining <= 0) {
      controller.abort();
      return;
    }
    const clipped = clean.length > remaining ? clean.slice(0, remaining) : clean;
    fullCleanText += clipped;
    onDelta(clipped);
  };

  try {
    const payload = buildPayload(config, messages, {
      stream: true,
      jsonMode: false,
      maxTokens: opts.maxTokens,
    });
    const res = await postChatWithCompatRetry(fetchFn, url, headers, payload, controller.signal);

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw formatHttpError(res.status, errText);
    }

    // Fallback if server ignored stream:true and returned plain JSON
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = stripThinkTags(data.choices?.[0]?.message?.content ?? '');
      if (text) {
        fullCleanText = text.slice(0, maxStreamChars);
        onDelta(fullCleanText);
      }
      return fullCleanText;
    }

    if (!res.body) {
      throw new Error('AI 流式响应体为空。');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let sawDone = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetIdleTimer();
      lineBuffer += decoder.decode(value, { stream: true });

      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          sawDone = true;
          break;
        }
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{
              delta?: { content?: string | null; reasoning_content?: string | null };
            }>;
          };
          // Explicitly ignore delta.reasoning_content!
          const piece = parsed.choices?.[0]?.delta?.content;
          if (typeof piece === 'string' && piece.length > 0) {
            emitClean(piece);
          }
        } catch {
          // Ignore malformed SSE control frames
        }
      }
      if (sawDone) break;
    }

    // Flush UTF-8 decoder & think tag filter
    lineBuffer += decoder.decode();
    if (lineBuffer.trim().startsWith('data:')) {
      const payload = lineBuffer.trim().slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string | null } }>;
          };
          const piece = parsed.choices?.[0]?.delta?.content;
          if (typeof piece === 'string' && piece.length > 0) emitClean(piece);
        } catch {
          // ignore
        }
      }
    }

    const tail = thinkFilter.flush();
    if (tail) {
      fullCleanText += tail;
      onDelta(tail);
    }

    return fullCleanText;
  } catch (err) {
    if (idleTimedOut) {
      throw new Error(`AI 流式响应空闲超时（超过 ${Math.round(idleTimeoutMs / 1000)} 秒无新字输出）。`);
    }
    if (totalTimedOut) {
      throw new Error('AI 流式响应超过最大时长上限。');
    }
    if (opts.signal?.aborted) {
      throw new Error('AI 流式请求已取消。');
    }
    // If clipped at maxStreamChars, return accumulated text cleanly
    if (fullCleanText.length >= maxStreamChars) {
      return fullCleanText;
    }
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(totalTimer);
    cleanup();
  }
}

export async function fetchAvailableModels(
  config: AiConfig,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<string[]> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const { url, headers } = resolveEndpoint(config, '/models');
  const { controller, cleanup } = combineSignals(opts.signal);
  const timer = setTimeout(() => controller.abort(), Math.min(10000, config.idleTimeoutMs));

  try {
    const res = await fetchFn(url, { method: 'GET', headers, signal: controller.signal });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw formatHttpError(res.status, txt);
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    return (data.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  } finally {
    clearTimeout(timer);
    cleanup();
  }
}

export async function testAiConnection(
  config: AiConfig,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<AiConnectionTestResult> {
  const start = Date.now();
  try {
    const reply = await chatCompletionJson(
      config,
      [
        { role: 'system', content: '你是一个连通性测试助手，请返回 JSON：{"ok":true,"reply":"已连通"}' },
        { role: 'user', content: '请回复已连通' },
      ],
      { fetchImpl: opts.fetchImpl, jsonMode: false, maxTokens: 32 },
    );
    return {
      ok: true,
      latencyMs: Date.now() - start,
      reply: reply.slice(0, 60),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
