import type { z } from 'zod';
import type { AiChatMessage, AiConfig } from '@/types/ai';
import { isAiReady } from './aiConfigStore';
import { chatCompletionJson, type ClientRequestOptions } from './openaiClient';

export interface ValidatedJsonTaskOptions<T> {
  config: AiConfig;
  messages: AiChatMessage[];
  schema: z.ZodType<T>;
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

function extractFirstJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed;
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return trimmed.slice(start, end + 1);
  }
  return trimmed;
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

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const raw = await chatCompletionJson(opts.config, history, {
        ...opts.requestOpts,
        jsonMode: true,
      });

      const candidateJson = extractFirstJsonObject(raw);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(candidateJson);
      } catch {
        throw new Error(`返回不是合法 JSON：${raw.slice(0, 80)}`);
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
        attempts: attempt,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);

      // Do not retry on auth/network/cancel errors
      if (/认证失败|已取消|HTTP 401|HTTP 403/.test(lastError)) {
        break;
      }

      if (attempt < maxAttempts) {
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
    attempts: maxAttempts,
    fallbackReason: `${lastError}（已自动退回离线模板）`,
  };
}
