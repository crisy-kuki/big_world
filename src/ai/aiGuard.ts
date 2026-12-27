import type { z } from 'zod';
import type { AiChatMessage, AiConfig } from '@/types/ai';
import { isAiReady } from './aiConfigStore';
import { chatCompletionJson, type ClientRequestOptions } from './openaiClient';

export interface ValidatedJsonTaskOptions<T> {
  config: AiConfig;
  messages: AiChatMessage[];
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  ruleCheck?: (data: T) => string | null;
  fallback: () => T;
  retries?: number;
  requestOpts?: ClientRequestOptions;
}

export interface ValidatedJsonTaskResult<T> {
  data: T;
  usedFallback: boolean;
  attempts: number;
  fallbackReason?: string;
}

/**
 * Extracts the first syntactically valid balanced `{ ... }` JSON object from raw LLM output,
 * ignoring braces inside string literals and surviving prose or multiple JSON objects.
 */
export function extractFirstJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // Fall through to balanced scanner (e.g., two adjacent JSON objects)
    }
  }

  let searchFrom = 0;
  let firstBalanced: string | null = null;
  while (searchFrom < trimmed.length) {
    const start = trimmed.indexOf('{', searchFrom);
    if (start === -1) break;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;

    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }

    if (end !== -1) {
      const slice = trimmed.slice(start, end + 1);
      if (!firstBalanced) firstBalanced = slice;
      try {
        JSON.parse(slice);
        return slice;
      } catch {
        // Try next '{' in case earlier prose contained braces like `{JSON}`
      }
    }
    searchFrom = start + 1;
  }

  return firstBalanced ?? trimmed;
}

export async function runValidatedJsonTask<T>(
  opts: ValidatedJsonTaskOptions<T>,
): Promise<ValidatedJsonTaskResult<T>> {
  if (!isAiReady(opts.config)) {
    return {
      data: opts.fallback(),
      usedFallback: true,
      attempts: 0,
      fallbackReason: 'AI 未启用或配置不完整，已使用离线模板。',
    };
  }

  const maxAttempts = 1 + Math.max(0, opts.retries ?? 1);
  const history: AiChatMessage[] = [...opts.messages];
  let lastError = '未知校验错误';
  let attemptsMade = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsMade = attempt;
    let rawOutput: string | null = null;
    try {
      rawOutput = await chatCompletionJson(opts.config, history, {
        ...opts.requestOpts,
        jsonMode: true,
      });

      const candidateJson = extractFirstJsonObject(rawOutput);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(candidateJson);
      } catch {
        throw new Error(`返回不是合法 JSON：${rawOutput.slice(0, 80)}`);
      }

      const zodRes = opts.schema.safeParse(parsedJson);
      if (!zodRes.success) {
        const first = zodRes.error.issues[0];
        throw new Error(`JSON 字段不符合规范（${first?.path.join('.') || 'root'}）：${first?.message}`);
      }

      if (opts.ruleCheck) {
        const ruleErr = opts.ruleCheck(zodRes.data);
        if (ruleErr) {
          throw new Error(`规则校验未通过：${ruleErr}`);
        }
      }

      return {
        data: zodRes.data,
        usedFallback: false,
        attempts: attemptsMade,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);

      // Do not retry on auth, cancel, not-found, timeout, or transport errors
      if (
        rawOutput === null &&
        /认证失败|已取消|HTTP 401|HTTP 403|HTTP 404|响应超时|Failed to fetch|NetworkError|ECONNREFUSED/i.test(
          lastError,
        )
      ) {
        break;
      }

      if (attempt < maxAttempts) {
        if (rawOutput !== null) {
          history.push({ role: 'assistant', content: rawOutput });
        }
        history.push({
          role: 'user',
          content: `上次输出校验失败（${lastError}）。请严格修正后只返回一个合法 JSON 对象，不要包含多余解释或思考标签。`,
        });
      }
    }
  }

  return {
    data: opts.fallback(),
    usedFallback: true,
    attempts: attemptsMade,
    fallbackReason: `${lastError}（已自动退回离线模板）`,
  };
}
