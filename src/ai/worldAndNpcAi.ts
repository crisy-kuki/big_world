import { z } from 'zod';
import type { AiConfig } from '@/types/ai';
import type { EraPack } from '@/types/era';
import type { QuestOffer } from '@/types/scene';
import type { LegendEntry, WorldFact, WorldSave } from '@/types/world';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import {
  discoverEncounterGroupCard,
  suggestTraitsForGroupName,
  upsertGroupCard,
  upsertTraitCard,
} from '@/engine/codexEngine';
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

const traitCardPayloadSchema = z.object({
  name: z.string().min(2).max(12),
  summary: z.string().min(4).max(60),
  behaviorGuide: z.string().min(6).max(120),
});

const groupCardPayloadSchema = z.object({
  name: z.string().min(2).max(20),
  sharedTraits: z.array(z.string().min(2).max(10)).min(1).max(4),
  description: z.string().min(8).max(140),
  attitudeNote: z.string().max(80).optional(),
});

const npcEnrichSchema = z.object({
  appearance: z.string().min(4).max(60),
  traits: z.array(z.string().min(2).max(12)).min(1).max(3),
  goal: z.string().min(4).max(50),
  secret: z.string().min(4).max(70),
  traitCards: z.array(traitCardPayloadSchema).max(3).optional(),
  newGroupCard: groupCardPayloadSchema.optional(),
});

const encounterGroupAiSchema = z.object({
  group: groupCardPayloadSchema,
  personalTrait: traitCardPayloadSchema,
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

    for (const extraFac of res.data.extraFactions) {
      nextSave = upsertGroupCard(nextSave, {
        name: extraFac,
        locationId: firstLocId,
        sharedTraits: suggestTraitsForGroupName(extraFac),
        description: `开局活跃于此地的地方势力「${extraFac}」，${res.data.customsNote || '颇具影响'}。`,
        source: 'ai',
      }).save;
    }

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
        // Keep decorative AI chronicle in narrativeLog + display field only; never pollute truth worldSummary
        nextSave = {
          ...nextSave,
          aiOpeningChronicle: streamedIntro.trim(),
        };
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
  traitCards?: Array<{ name: string; summary: string; behaviorGuide: string }>;
  newGroupCard?: {
    name: string;
    sharedTraits: string[];
    description: string;
    attitudeNote?: string;
  };
}

/**
 * Safely merges only the descriptive fields + generated trait/group cards onto the LATEST
 * character snapshot and appends the `ai_npc_enriched` eventLog entry, preventing stale-overwrite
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

  let nextSave = latestSave;
  let nextGroupIds = latestNpc.groupIds ? [...latestNpc.groupIds] : [];

  if (fields.newGroupCard) {
    const grpRes = upsertGroupCard(nextSave, {
      name: fields.newGroupCard.name,
      locationId: latestNpc.locationId,
      sharedTraits: fields.newGroupCard.sharedTraits,
      description: fields.newGroupCard.description,
      attitudeNote: fields.newGroupCard.attitudeNote,
      source: 'ai',
    });
    nextSave = grpRes.save;
    if (!nextGroupIds.includes(grpRes.card.id)) {
      nextGroupIds.push(grpRes.card.id);
    }
  }

  nextSave = {
    ...nextSave,
    characters: {
      ...nextSave.characters,
      [npcId]: {
        ...nextSave.characters[npcId],
        appearance: fields.appearance,
        traits: fields.traits,
        goal: fields.goal,
        secret: fields.secret,
        groupIds: nextGroupIds.length > 0 ? nextGroupIds : latestNpc.groupIds,
      },
    },
  };

  for (const tc of fields.traitCards ?? []) {
    nextSave = upsertTraitCard(nextSave, {
      name: tc.name,
      characterId: npcId,
      characterName: latestNpc.name,
      summary: tc.summary,
      behaviorGuide: tc.behaviorGuide,
      source: 'ai',
    }).save;
  }

  return appendEventLog(nextSave, {
    type: 'ai_npc_enriched',
    actorId: npcId,
    locationId: latestNpc.locationId,
    summary: `AI 补全了【${latestNpc.name}】的人物外貌、特质卡片与隐秘`,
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

  const npcGroups = (npc.groupIds ?? [])
    .map((gid) => (save.groupCards ?? []).find((g) => g.id === gid))
    .filter((g): g is NonNullable<typeof g> => Boolean(g));
  const groupHint =
    npcGroups.length > 0
      ? `该人物隶属群体：${npcGroups.map((g) => `「${g.name}」（共同特征：${g.sharedTraits.join('、')}）`).join('；')}，其性格应体现该群体底色并带个人差异。`
      : '该人物暂无所属帮派或官署，其性格应贴合其阶层与营生。';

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
          `请为人物「${npc.name}」（${npc.gender === 'male' ? '男' : '女'}，${save.year - npc.birthYear}岁，营生：${npc.occupation}）补全写实人物志，并为他生成对应的个人特质描述卡（若他归属某个新特色群体可附带 newGroupCard），只返回 JSON：`,
          groupHint,
          `{"appearance":"一句话外貌描写(<=35字)","traits":["性格1","性格2"],"goal":"当下所图(<=25字)","secret":"藏在心底的一个秘密(<=35字)","traitCards":[{"name":"特质名","summary":"一句概括","behaviorGuide":"说话方式与行事底线"}]}`,
        ].join('\n'),
      },
    ],
    schema: npcEnrichSchema,
    fallback: (): z.infer<typeof npcEnrichSchema> => ({
      appearance: npc.appearance,
      traits: npc.traits,
      goal: npc.goal,
      secret: npc.secret,
      traitCards: undefined,
      newGroupCard: undefined,
    }),
    retries: 1,
    requestOpts: { ...opts, maxTokens: 380 },
  });

  if (res.usedFallback) {
    return { save, usedFallback: true, fallbackReason: res.fallbackReason };
  }

  const enrichedFields: NpcEnrichedFields = {
    appearance: res.data.appearance,
    traits: res.data.traits,
    goal: res.data.goal,
    secret: res.data.secret,
    traitCards: res.data.traitCards,
    newGroupCard: res.data.newGroupCard,
  };

  const nextSave = applyNpcEnrichmentToLatestSave(save, npc.id, enrichedFields);
  return { save: nextSave, enrichedFields, usedFallback: false };
}

export async function generateEncounterGroupWithAi(
  save: WorldSave,
  locationId: string,
  pack: EraPack,
  config: AiConfig,
  opts?: ClientRequestOptions,
): Promise<{ save: WorldSave; usedFallback: boolean; fallbackReason?: string }> {
  const loc = save.map.locations.find((l) => l.id === locationId);
  if (!loc) return { save, usedFallback: true };

  if (!isAiReady(config)) {
    const res = discoverEncounterGroupCard(save, locationId);
    return { save: res.save, usedFallback: true, fallbackReason: 'AI 未启用，已用本地模板生成新群体卡片' };
  }

  const slice = buildAiContextSlice(save, pack);
  const existingNames = new Set((save.groupCards ?? []).map((g) => g.name));

  const res = await runValidatedJsonTask({
    config,
    messages: [
      { role: 'system', content: buildBaseSystemPrompt(slice) },
      {
        role: 'user',
        content: [
          formatSliceBrief(slice),
          '',
          `玩家正在「${loc.name}」（${loc.description}）游历，请构思一个此前尚未收录的当地新群体及其群体特征卡，以及该群体中常见的 1 项特色个人特质卡（切勿与已有群体重名：${Array.from(existingNames).join('、') || '无'}），只返回 JSON：`,
          '{"group":{"name":"新群体名","sharedTraits":["共同特征1","共同特征2"],"description":"习俗、规矩与处事风格","attitudeNote":"对外来者的态度"},"personalTrait":{"name":"特色个人特质名","summary":"一句话概括","behaviorGuide":"说话语气、行事偏好与底线"}}',
        ].join('\n'),
      },
    ],
    schema: encounterGroupAiSchema,
    ruleCheck: (d) => (existingNames.has(d.group.name.trim()) ? '群体名称与已有群体重复，请换一个新群体' : null),
    fallback: () => ({
      group: {
        name: `${loc.name}行脚客帮`,
        sharedTraits: ['抱团护短', '消息灵通'],
        description: `常年往来于${loc.name}一带的行商与脚夫小圈子，对外人颇有戒心但重诺。`,
        attitudeNote: '讲信用、出手大方则易于结交。',
      },
      personalTrait: {
        name: '行脚老练',
        summary: '常年在外奔波养成的识人眼力。',
        behaviorGuide: '落脚先看门窗与茶水，说话留三分余地，轻易不露财。',
      },
    }),
    retries: 1,
    requestOpts: { ...opts, maxTokens: 380 },
  });

  if (res.usedFallback) {
    const tplRes = discoverEncounterGroupCard(save, locationId);
    return { save: tplRes.save, usedFallback: true, fallbackReason: res.fallbackReason };
  }

  const grpRes = upsertGroupCard(save, {
    name: res.data.group.name,
    locationId: loc.id,
    locationName: loc.name,
    sharedTraits: res.data.group.sharedTraits,
    description: res.data.group.description,
    attitudeNote: res.data.group.attitudeNote,
    source: 'ai',
  });
  let nextSave = grpRes.save;

  const localNpc = Object.values(nextSave.characters).find(
    (c) => c.status === 'alive' && !c.isPlayerControlled && c.locationId === loc.id,
  );
  if (localNpc) {
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [localNpc.id]: {
          ...localNpc,
          groupIds: Array.from(new Set([...(localNpc.groupIds ?? []), grpRes.card.id])),
        },
      },
    };
  }

  const traitRes = upsertTraitCard(nextSave, {
    name: res.data.personalTrait.name,
    characterId: localNpc?.id,
    characterName: localNpc?.name,
    summary: res.data.personalTrait.summary,
    behaviorGuide: res.data.personalTrait.behaviorGuide,
    source: 'ai',
  });
  nextSave = traitRes.save;

  nextSave = appendNarrative(
    nextSave,
    'event',
    `【发现新群体与特质卡片】在${loc.name}结识了「${grpRes.card.name}」（共同特征：${grpRes.card.sharedTraits.join('、')}），并收录个人特质「${traitRes.card.name}」。可在顶部「世界书 / 卡片」查看或修改。`,
  );

  return { save: nextSave, usedFallback: false };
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
