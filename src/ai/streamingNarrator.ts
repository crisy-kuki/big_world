import { z } from 'zod';
import type { AiConfig } from '@/types/ai';
import type { EraPack } from '@/types/era';
import type { SceneView } from '@/types/scene';
import type { Biography, LegendEntry, WorldSave } from '@/types/world';
import { ROLL_TIER_LABELS } from '@/engine/constants';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { getDriftedLegendText } from '@/engine/deathAndLegacy';
import { isAiReady } from './aiConfigStore';
import { extractFirstJsonObject } from './aiGuard';
import { chatCompletionStream, type ClientRequestOptions } from './openaiClient';
import { buildBaseSystemPrompt, formatSliceBrief } from './prompts';
import { DelimiterStreamParser, stripCodeFences } from './thinkFilter';

const sceneMetaSchema = z.object({
  heading: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .nullish()
    .transform((v) => v ?? undefined),
  actionLabels: z
    .record(z.unknown())
    .nullish()
    .transform((v) => v ?? undefined),
});

export interface StreamSceneResult {
  heading: string;
  narration: string;
  actionLabels: Record<string, string>;
  usedFallback: boolean;
  metaFallback: boolean;
  fallbackReason?: string;
}

/**
 * Single-call streaming scene narration + optional action label polish.
 * Preserves streamed prose intact even if a small local model omits or breaks <<<META_JSON>>>.
 */
export async function streamSceneNarration(
  save: WorldSave,
  scene: SceneView,
  pack: EraPack,
  config: AiConfig,
  callbacks: {
    onNarrationDelta: (chunk: string) => void;
    onFallback?: (reason: string) => void;
  },
  opts?: ClientRequestOptions & { force?: boolean },
): Promise<StreamSceneResult> {
  const fallbackResult = (reason: string): StreamSceneResult => {
    callbacks.onFallback?.(reason);
    return {
      heading: scene.heading,
      narration: scene.narration,
      actionLabels: {},
      usedFallback: true,
      metaFallback: true,
      fallbackReason: reason,
    };
  };

  if (!isAiReady(config) || (!opts?.force && !config.autoSceneNarration)) {
    return fallbackResult('AI 场景润色未启用');
  }

  const slice = buildAiContextSlice(save, pack);
  const lastRoll = save.lastResolvedRoll;
  const lastRollLine = lastRoll
    ? `刚刚结算的检定：【${lastRoll.label}】结果「${ROLL_TIER_LABELS[lastRoll.tier]}」（${lastRoll.total}/${lastRoll.dc}）。请把这次结果自然融入本幕叙述中。`
    : '本幕无新结算的检定，请描绘当下处境。';

  const polishableActions = scene.actions.slice(0, 6).map((a) => ({ id: a.id, label: a.label }));
  const legalActionIds = new Set(polishableActions.map((a) => a.id));

  const parser = new DelimiterStreamParser(callbacks.onNarrationDelta);
  let streamedChars = 0;

  try {
    await chatCompletionStream(
      config,
      [
        { role: 'system', content: buildBaseSystemPrompt(slice) },
        {
          role: 'user',
          content: [
            formatSliceBrief(slice),
            '',
            `参考场景标题：${scene.heading}`,
            `参考程序底稿：${scene.narration}`,
            lastRollLine,
            `当前可选行动：${JSON.stringify(polishableActions)}`,
            '',
            '请严格按以下两段格式输出（不要输出多余解释）：',
            '<<<NARRATION>>>',
            '用 90~170 字写实古风写出本幕（若有上回检定结果则自然串联），贴合地点、人物与事实。',
            '<<<META_JSON>>>',
            '{"heading":"简短标题","actionLabels":{"仅可填写上面出现过的id":"润色后的简短按钮文案"}}',
          ].join('\n'),
        },
      ],
      (chunk) => {
        streamedChars += chunk.length;
        parser.push(chunk);
      },
      { ...opts, maxTokens: 480 },
    );

    const parsed = parser.finish();

    // If model produced almost no prose, fall back cleanly to template
    if (parsed.narration.length < 12) {
      return fallbackResult('AI 返回正文过短，已退回模板');
    }

    // Parse optional trailing META_JSON; if missing/invalid, KEEP the streamed prose!
    let heading = scene.heading;
    const validatedLabels: Record<string, string> = {};
    let metaFallback = false;

    if (parsed.hasMetaDelimiter && parsed.metaRaw) {
      try {
        const cleaned = stripCodeFences(parsed.metaRaw);
        const jsonObj = JSON.parse(extractFirstJsonObject(cleaned));
        const checked = sceneMetaSchema.safeParse(jsonObj);
        if (checked.success) {
          if (checked.data.heading) heading = checked.data.heading;
          if (checked.data.actionLabels) {
            for (const [k, rawVal] of Object.entries(checked.data.actionLabels)) {
              if (!legalActionIds.has(k) || typeof rawVal !== 'string') continue;
              const trimmed = rawVal.trim();
              if (trimmed.length >= 2 && trimmed.length <= 32) {
                validatedLabels[k] = trimmed;
              }
            }
          }
        } else {
          metaFallback = true;
        }
      } catch {
        metaFallback = true;
      }
    } else {
      metaFallback = true;
    }

    return {
      heading,
      narration: parsed.narration,
      actionLabels: validatedLabels,
      usedFallback: false,
      metaFallback,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (opts?.signal?.aborted) {
      return fallbackResult('已取消等待，保留模板');
    }
    if (streamedChars >= 30) {
      const partial = parser.finish();
      if (partial.narration.length >= 30) {
        callbacks.onFallback?.(`${reason}（已保留已生成正文，按钮沿用模板）`);
        return {
          heading: scene.heading,
          narration: partial.narration,
          actionLabels: {},
          usedFallback: false,
          metaFallback: true,
          fallbackReason: reason,
        };
      }
    }
    return fallbackResult(`${reason}（已退回模板）`);
  }
}

export async function streamPolishBiography(
  bio: Biography,
  save: WorldSave,
  pack: EraPack,
  config: AiConfig,
  onDelta: (chunk: string) => void,
  opts?: ClientRequestOptions,
): Promise<{ text: string; usedFallback: boolean; fallbackReason?: string }> {
  if (!isAiReady(config)) {
    return { text: bio.summary, usedFallback: true, fallbackReason: 'AI 未启用' };
  }
  const slice = buildAiContextSlice(save, pack);
  try {
    const out = await chatCompletionStream(
      config,
      [
        { role: 'system', content: buildBaseSystemPrompt(slice) },
        {
          role: 'user',
          content: [
            `请依据以下真实生平事实，写一篇 130~220 字的史传体白话小传（不可捏造未提及的功业，可自然化用盖棺评语与判词）：`,
            `基本生平：${bio.summary}`,
            ...(bio.epithet ? [`盖棺评语：「${bio.epithet}」`] : []),
            ...(bio.eulogy ? [`判词底稿：${bio.eulogy}`] : []),
            `生平事迹：\n${bio.highlights.join('\n') || '平淡度日'}`,
            '只输出小传正文，不要标题。',
          ].join('\n'),
        },
      ],
      onDelta,
      { ...opts, maxTokens: 420 },
    );
    if (out.trim().length < 20) {
      return { text: bio.summary, usedFallback: true, fallbackReason: '生平润色输出过短' };
    }
    return { text: out.trim(), usedFallback: false };
  } catch (err) {
    return {
      text: bio.summary,
      usedFallback: true,
      fallbackReason: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function streamPolishLegend(
  legend: LegendEntry,
  save: WorldSave,
  pack: EraPack,
  config: AiConfig,
  onDelta: (chunk: string) => void,
  opts?: ClientRequestOptions,
): Promise<{ text: string; usedFallback: boolean; fallbackReason?: string }> {
  const fallbackText = getDriftedLegendText(legend, save.year, pack);
  if (!isAiReady(config)) {
    return { text: fallbackText, usedFallback: true, fallbackReason: 'AI 未启用' };
  }
  const elapsed = Math.max(0, save.year - legend.year);
  const slice = buildAiContextSlice(save, pack);
  try {
    const out = await chatCompletionStream(
      config,
      [
        { role: 'system', content: buildBaseSystemPrompt(slice) },
        {
          role: 'user',
          content: [
            `以下是一条发生在 ${legend.year} 年的旧闻（距今已过 ${elapsed} 年）：`,
            `原始记载：${legend.originalText}`,
            elapsed >= 15
              ? `请以茶棚说书人或老辈人口耳相传的口吻，在 70~130 字内改写出略有走样与感慨的坊间版本${slice.supernatural === 'none' ? '（仍须保持写实无超自然）' : ''}。只输出正文。`
              : '请以当地市井茶余饭后的口吻，在 60~110 字内生动转述此闻。只输出正文。',
          ].join('\n'),
        },
      ],
      onDelta,
      { ...opts, maxTokens: 280 },
    );
    if (out.trim().length < 15) {
      return { text: fallbackText, usedFallback: true, fallbackReason: '传说改写输出过短' };
    }
    return { text: out.trim(), usedFallback: false };
  } catch (err) {
    return {
      text: fallbackText,
      usedFallback: true,
      fallbackReason: err instanceof Error ? err.message : String(err),
    };
  }
}
