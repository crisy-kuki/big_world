import { z } from 'zod';
import type { AiConfig } from '@/types/ai';
import type { EraPack } from '@/types/era';
import type { QuestOffer } from '@/types/scene';
import type { LegendEntry, WorldFact, WorldSave } from '@/types/world';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { allocateId, appendEventLog, appendNarrative } from '@/engine/eventLog';
import { isAiReady } from './aiConfigStore';
import { runValidatedJsonTask } from './aiGuard';
import { chatCompletionStream, type ClientRequestOptions } from './openaiClient';
import { buildBaseSystemPrompt, formatSliceBrief } from './prompts';

const worldExpandSchema = z.object({
  extraFactions: z.array(z.string().min(1).max(20)).max(3),
  customsNote: z.string().min(4).max(120),
  rumors: z.array(z.string().min(6).max(100)).min(1).max(2),
});

const npcEnrichSchema = z.object({
  appearance: z.string().min(4).max(60),
  traits: z.array(z.string().min(2).max(8)).min(1).max(3),
  goal: z.string().min(4).max(50),
  secret: z.string().min(4).max(70),
});

const questPolishSchema = z.object({
  offers: z.array(
    z.object({
      archetypeId: z.string().min(1),
      title: z.string().min(2).max(30),
      summary: z.string().min(8).max(140),
      hookText: z.string().min(6).max(100),
    }),
  ),
});

export interface WorldExpandResult {
  save: WorldSave;
  usedFallback: boolean;
  fallbackReason?: string;
}

export async function expandWorldSetupWithAi(
  save: WorldSave,
  pack: EraPack,
  config: AiConfig,
  opts?: {
    onIntroDelta?: (chunk: string) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<WorldExpandResult> {
  if (!isAiReady(config)) {
    return { save, usedFallback: true, fallbackReason: 'AI 未启用' };
  }

  const slice = buildAiContextSlice(save, pack);
  const reqOpts: ClientRequestOptions = { signal: opts?.signal, fetchImpl: opts?.fetchImpl, maxTokens: 420 };

  const res = await runValidatedJsonTask({
    config,
    messages: [
      { role: 'system', content: buildBaseSystemPrompt(slice) },
      {
        role: 'user',
        content: [
          `请根据以下开局世界背景，补充结构化地方细节，只返回 JSON：`,
          `世界名：${save.worldTitle}`,
          `背景摘要：${save.worldSummary}`,
          `已有势力：${save.factions.join('、')}`,
          `已有风俗：${save.customs}`,
          `返回格式：{"extraFactions":["1~2个地方小势力"],"customsNote":"一句补充风貌或禁忌","rumors":["1~2条贴合本地的市井传闻"]}`,
        ].join('\n'),
      },
    ],
    schema: worldExpandSchema,
    fallback: () => ({
      extraFactions: [],
      customsNote: '',
      rumors: [],
    }),
    retries: 1,
    requestOpts: reqOpts,
  });

  let nextSave = save;
  if (!res.usedFallback) {
    const newFactions = Array.from(new Set([...nextSave.factions, ...res.data.extraFactions]));
    const nextCustoms = res.data.customsNote
      ? `${nextSave.customs} ${res.data.customsNote}`
      : nextSave.customs;

    const firstLocId = nextSave.map.locations[0]?.id ?? 'loc_city_1';
    const addedFacts: WorldFact[] = [];
    const addedLegends: LegendEntry[] = [];

    for (const rumor of res.data.rumors) {
      const fAlloc = allocateId(nextSave, 'fact');
      nextSave = fAlloc.save;
      addedFacts.push({
        id: fAlloc.id,
        year: nextSave.year,
        season: nextSave.season,
        locationId: firstLocId,
        involvedNpcIds: [],
        tags: ['rumor', 'ai_world_setup'],
        summary: rumor,
        weight: 2,
      });

      const lAlloc = allocateId(nextSave, 'leg');
      nextSave = lAlloc.save;
      addedLegends.push({
        id: lAlloc.id,
        year: nextSave.year,
        locationId: firstLocId,
        title: '世道传闻',
        originalText: rumor,
        tags: ['rumor'],
      });
    }

    nextSave = {
      ...nextSave,
      factions: newFactions,
      customs: nextCustoms,
      facts: [...nextSave.facts, ...addedFacts],
      legends: [...nextSave.legends, ...addedLegends],
    };

    nextSave = appendEventLog(nextSave, {
      type: 'ai_world_expanded',
      summary: `AI 扩写了地方风俗与 ${res.data.rumors.length} 条开局传闻`,
    });
  }

  // Stream a concise opening chronicle if enabled and callback provided
  if (!res.usedFallback && config.streamEnabled && opts?.onIntroDelta) {
    try {
      const streamedIntro = await chatCompletionStream(
        config,
        [
          { role: 'system', content: buildBaseSystemPrompt(slice) },
          {
            role: 'user',
            content: `请用 100~160 字白话古风，写一段【${nextSave.worldTitle}】的开篇风物志，提及「${nextSave.factions.slice(0, 3).join('、')}」与当下世态。只输出正文，不要标题和标签。`,
          },
        ],
        opts.onIntroDelta,
        { signal: opts.signal, fetchImpl: opts.fetchImpl, maxTokens: 320 },
      );
      if (streamedIntro.trim().length >= 16) {
        // Keep decorative AI chronicle in narrativeLog only; never pollute truth worldSummary
        nextSave = appendNarrative(nextSave, 'narration', `【开篇风物志】${streamedIntro.trim()}`);
      }
    } catch {
      // Streaming intro is purely decorative; ignore failure gracefully
    }
  }

  return {
    save: nextSave,
    usedFallback: res.usedFallback,
    fallbackReason: res.fallbackReason,
  };
}

export interface NpcEnrichedFields {
  appearance: string;
  traits: string[];
  goal: string;
  secret: string;
}

/**
 * Safely merges only the 4 descriptive fields onto the LATEST character snapshot
 * and appends the `ai_npc_enriched` eventLog entry, preventing stale-overwrite
 * of affinity/location/HP changes that happened while the async AI call was in flight.
 */
export function applyNpcEnrichmentToLatestSave(
  latestSave: WorldSave,
  npcId: string,
  fields: NpcEnrichedFields,
): WorldSave {
  const latestNpc = latestSave.characters[npcId];
  if (!latestNpc) return latestSave;
  const alreadyLogged = latestSave.eventLog.some(
    (e) => e.type === 'ai_npc_enriched' && e.actorId === npcId,
  );
  if (alreadyLogged) return latestSave;

  const mergedSave: WorldSave = {
    ...latestSave,
    characters: {
      ...latestSave.characters,
      [npcId]: {
        ...latestNpc,
        appearance: fields.appearance,
        traits: fields.traits,
        goal: fields.goal,
        secret: fields.secret,
      },
    },
  };

  return appendEventLog(mergedSave, {
    type: 'ai_npc_enriched',
    actorId: npcId,
    locationId: latestNpc.locationId,
    summary: `AI 补全了【${latestNpc.name}】的人物外貌与隐秘`,
  });
}

export async function enrichNpcWithAi(
  save: WorldSave,
  npcId: string,
  pack: EraPack,
  config: AiConfig,
  opts?: ClientRequestOptions,
): Promise<{
  save: WorldSave;
  enrichedFields?: NpcEnrichedFields;
  usedFallback: boolean;
  fallbackReason?: string;
}> {
  const npc = save.characters[npcId];
  if (!npc || !isAiReady(config)) {
    return { save, usedFallback: true };
  }

  const slice = buildAiContextSlice(save, pack);
  const res = await runValidatedJsonTask({
    config,
    messages: [
      { role: 'system', content: buildBaseSystemPrompt(slice) },
      {
        role: 'user',
        content: [
          formatSliceBrief(slice),
          '',
          `请为人物「${npc.name}」（${npc.gender === 'male' ? '男' : '女'}，${save.year - npc.birthYear}岁，营生：${npc.occupation}）补全写实人物志，只返回 JSON：`,
          `{"appearance":"一句话外貌描写(<=35字)","traits":["性格1","性格2"],"goal":"当下所图(<=25字)","secret":"藏在心底的一个秘密(<=35字)"}`,
        ].join('\n'),
      },
    ],
    schema: npcEnrichSchema,
    fallback: () => ({
      appearance: npc.appearance,
      traits: npc.traits,
      goal: npc.goal,
      secret: npc.secret,
    }),
    retries: 1,
    requestOpts: { ...opts, maxTokens: 260 },
  });

  if (res.usedFallback) {
    return { save, usedFallback: true, fallbackReason: res.fallbackReason };
  }

  const enrichedFields: NpcEnrichedFields = {
    appearance: res.data.appearance,
    traits: res.data.traits,
    goal: res.data.goal,
    secret: res.data.secret,
  };

  const nextSave = applyNpcEnrichmentToLatestSave(save, npc.id, enrichedFields);
  return { save: nextSave, enrichedFields, usedFallback: false };
}

export async function polishQuestOffersWithAi(
  save: WorldSave,
  offers: QuestOffer[],
  pack: EraPack,
  config: AiConfig,
  opts?: ClientRequestOptions,
): Promise<{ offers: QuestOffer[]; usedFallback: boolean; fallbackReason?: string }> {
  if (offers.length === 0 || !isAiReady(config)) {
    return { offers, usedFallback: true };
  }

  const slice = buildAiContextSlice(save, pack);
  const allowedIds = new Set(offers.map((o) => o.archetypeId));

  const res = await runValidatedJsonTask({
    config,
    messages: [
      { role: 'system', content: buildBaseSystemPrompt(slice) },
      {
        role: 'user',
        content: [
          formatSliceBrief(slice),
          '',
          '请润色以下委托的标题、委托简介与个人钩子，使其贴合当前世界与主角身世，严禁改动 archetypeId、地点或酬银：',
          JSON.stringify(
            offers.map((o) => ({
              archetypeId: o.archetypeId,
              giverName: o.giverName,
              title: o.title,
              summary: o.summary,
              hookText: o.hookText,
            })),
          ),
          '只返回 JSON：{"offers":[{"archetypeId":"...","title":"...","summary":"...","hookText":"..."}]}',
        ].join('\n'),
      },
    ],
    schema: questPolishSchema,
    ruleCheck: (d) => {
      if (d.offers.length !== offers.length) return '委托条数必须与输入一致';
      for (const item of d.offers) {
        if (!allowedIds.has(item.archetypeId)) return `出现未知 archetypeId: ${item.archetypeId}`;
      }
      return null;
    },
    fallback: () => ({
      offers: offers.map((o) => ({
        archetypeId: o.archetypeId,
        title: o.title,
        summary: o.summary,
        hookText: o.hookText,
      })),
    }),
    retries: 1,
    requestOpts: { ...opts, maxTokens: 450 },
  });

  if (res.usedFallback) {
    return { offers, usedFallback: true, fallbackReason: res.fallbackReason };
  }

  const mapById = new Map(res.data.offers.map((item) => [item.archetypeId, item]));
  const merged = offers.map((orig) => {
    const p = mapById.get(orig.archetypeId);
    if (!p) return orig;
    return {
      ...orig,
      title: p.title,
      summary: p.summary,
      hookText: p.hookText,
    };
  });

  return { offers: merged, usedFallback: false };
}
