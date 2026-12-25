import { describe, expect, it } from 'vitest';
import { buildBaseSystemPrompt, formatSliceBrief } from '@/ai/prompts';
import { enrichNpcWithAi, generateEncounterGroupWithAi } from '@/ai/worldAndNpcAi';
import { loadAncientEraPack } from '@/data/ancient';
import {
  deleteGroupCard,
  deleteTraitCard,
  exportWorldBlueprintJson,
  parseWorldBlueprintJson,
  updateStoryDirectives,
  upsertGroupCard,
  upsertTraitCard,
} from '@/engine/codexEngine';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { AiConfig } from '@/types/ai';

const mockAiConfig: AiConfig = {
  enabled: true,
  preset: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test-codex',
  model: 'deepseek-chat',
  useProxy: false,
  streamEnabled: true,
  autoSceneNarration: true,
  disableThinking: false,
  idleTimeoutMs: 10000,
  temperature: 0.7,
};

describe('World Bible, Key NPCs, and Editable Group/Trait Cards', () => {
  const pack = loadAncientEraPack();

  it('spawns long background, collective ethos, story directives, key NPCs, and initial cards', () => {
    let save = createWorld(
      {
        seed: 'bible-seed-1',
        eraId: pack.id,
        presetId: pack.presets[0].id,
        chaos: 'unrest',
        customBackground: {
          premise: '连年雪灾封关，盐税骤增三倍。',
          longBackground:
            '宣平十二年冬，北境大雪封道，朝廷军饷告急，特设盐铁转运司加征私盐税。州府与水运帮派明争暗斗，乡间宗族闭门自保。',
          dynastyName: '大宣',
          factions: '黑水盐帮、雪岭书院',
          customs: '入夜闭坊，外客须保人签押',
          collectiveEthos: '民风剽悍重义，对外乡人多疑戒备；官场普遍推诿自保。',
          commonTraits: ['嗜雪坚忍', '排外多疑'],
          toneOverride: '史记列传冷峻写实',
          centralConflict: '州府暗查私盐密账，三年内必与盐帮决裂。',
          narrativeTaboos: '少写无脑打杀，多写利益算计与两难抉择',
          keyNpcs: [
            {
              name: '沈断江',
              gender: 'male',
              age: 42,
              socialClass: 'merchant',
              occupation: '盐帮舵主',
              locationHint: 'city',
              groupName: '黑水盐帮',
              appearance: '左手断指，常披玄色油布蓑衣',
              traits: ['嗜酒藏锋', '护短死板'],
              goal: '抢在官府查账前把盐船过境',
              secret: '十年前曾私放过一名朝廷钦犯',
            },
          ],
          rumors: ['传闻雪岭书院藏着半册盐引旧账。'],
        },
      },
      pack,
    );
    save = spawnNewborn(save, pack);

    // Key NPC spawned as real interactive character with group link and trait cards
    const keyNpc = Object.values(save.characters).find((c) => c.name === '沈断江');
    expect(keyNpc).toBeDefined();
    expect(keyNpc!.isKeyNpc).toBe(true);
    expect(keyNpc!.groupIds?.length).toBeGreaterThan(0);

    // Group cards created for factions including 黑水盐帮
    expect(save.groupCards.some((g) => g.name === '黑水盐帮')).toBe(true);
    // Personal trait cards created for key NPC traits
    expect(save.traitCards.some((t) => t.name === '嗜酒藏锋' && t.characterId === keyNpc!.id)).toBe(true);

    // Common traits weighted into generated NPCs
    const npcTraits = Object.values(save.characters).flatMap((c) => c.traits);
    expect(npcTraits.some((t) => t === '嗜雪坚忍' || t === '排外多疑')).toBe(true);

    // AI context slice & prompt actually include worldSummary, longBackground, directives, group/trait cards, and key NPCs
    save = {
      ...save,
      aiOpeningChronicle: 'DECORATIVE_CHRONICLE_DO_NOT_LEAK',
    };
    const slice = buildAiContextSlice(save, pack);
    const sysPrompt = buildBaseSystemPrompt(slice);
    const brief = formatSliceBrief(slice);

    expect(sysPrompt).toContain('史记列传冷峻写实');
    expect(sysPrompt).toContain('民风剽悍重义');
    expect(sysPrompt).toContain('州府暗查私盐密账');
    expect(sysPrompt).toContain('少写无脑打杀');
    expect(brief).toContain('连年雪灾封关');
    expect(brief).toContain('宣平十二年冬');
    expect(brief).toContain('黑水盐帮');
    expect(brief).toContain('沈断江');
    expect(brief).toContain('嗜酒藏锋');
    expect(JSON.stringify(slice)).not.toContain('DECORATIVE_CHRONICLE_DO_NOT_LEAK');
  });

  it('discovers new group & personal trait cards on travel and allows full CRUD editing', () => {
    let save = createWorld(
      { seed: 'codex-travel-1', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    // Skip to adult (set generation=2 for skip or run 4 infancy rounds)
    save = { ...save, generation: 2 };
    save = dispatchGameCommand(save, { type: 'INFANCY_SKIP' }, pack).save;

    // Entering adulthood generates trait cards for player traits
    const pc = save.characters[save.activeCharacterId];
    expect(save.traitCards.some((t) => t.characterId === pc.id)).toBe(true);

    const beforeGroups = save.groupCards.length;
    const road = save.map.roads.find((r) => r.fromId === pc.locationId || r.toId === pc.locationId)!;
    const destId = road.fromId === pc.locationId ? road.toId : road.fromId;

    save = dispatchGameCommand(save, { type: 'TRAVEL', destLocationId: destId }, pack).save;
    expect(save.groupCards.length).toBe(beforeGroups + 1);
    const discovered = save.groupCards[save.groupCards.length - 1];
    expect(discovered.source).toBe('encounter');

    // Edit group card
    const editedGroupRes = upsertGroupCard(save, {
      id: discovered.id,
      name: `${discovered.name}（已改）`,
      sharedTraits: ['重利轻义', '暗通官府'],
      description: '玩家手动修订后的群体设定描述。',
      userEdited: true,
    });
    save = editedGroupRes.save;
    expect(save.groupCards.find((g) => g.id === discovered.id)?.userEdited).toBe(true);
    expect(save.groupCards.find((g) => g.id === discovered.id)?.sharedTraits).toContain('暗通官府');

    // Edit personal trait card & verify rename syncs onto character.traits
    const pcTraitCard = save.traitCards.find((t) => t.characterId === pc.id)!;
    const editedTraitRes = upsertTraitCard(save, {
      id: pcTraitCard.id,
      name: '冷面热肠',
      characterId: pc.id,
      summary: '嘴硬心软，遇事总默默兜底',
      behaviorGuide: '说话刻薄却总会暗中留下银两或退路。',
      userEdited: true,
    });
    save = editedTraitRes.save;
    expect(save.characters[pc.id].traits).toContain('冷面热肠');

    // Update story directives mid-game
    save = updateStoryDirectives(save, {
      centralConflict: '改朝换代前夜，流民四起。',
      toneOverride: '悲凉苍劲',
    });
    expect(save.storyDirectives?.toneOverride).toBe('悲凉苍劲');

    // Delete cards cleanly
    save = deleteGroupCard(save, discovered.id);
    expect(save.groupCards.some((g) => g.id === discovered.id)).toBe(false);
    save = deleteTraitCard(save, pcTraitCard.id);
    expect(save.traitCards.some((t) => t.id === pcTraitCard.id)).toBe(false);
  });

  it('round-trips world blueprint JSON and migrates legacy saves missing card arrays', () => {
    const json = exportWorldBlueprintJson({
      premise: '海禁大开前的走私港',
      longBackground: '东南三州以海贸为生，朝廷忽颁海禁令……',
      collectiveEthos: '崇商重诺，藐视官法',
      commonTraits: ['敢赌', '讲信'],
      keyNpcs: [
        {
          name: '林阿海',
          gender: 'male',
          age: 38,
          socialClass: 'merchant',
          occupation: '海商船主',
          locationHint: 'town',
          appearance: '肤色黝黑，耳戴铜环',
          traits: ['敢赌'],
          goal: '开辟南洋航路',
          secret: '暗中勾结水师千户',
          groupName: '赤帆船帮',
        },
      ],
    });
    const parsed = parseWorldBlueprintJson(json);
    expect(parsed.longBackground).toContain('海禁令');
    expect(parsed.keyNpcs?.[0]?.name).toBe('林阿海');
    expect(() => parseWorldBlueprintJson('{bad json')).toThrow();

    // Backward compatibility: older save without groupCards/traitCards migrates cleanly
    let save = createWorld(
      { seed: 'legacy-save', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    const stripped = { ...save } as Record<string, unknown>;
    delete stripped.groupCards;
    delete stripped.traitCards;
    const migrated = migrateSave(stripped);
    expect(migrated.groupCards).toEqual([]);
    expect(migrated.traitCards).toEqual([]);
  });

  it('generates AI trait cards and encounter group cards cleanly with mock fetch', async () => {
    let save = createWorld(
      { seed: 'ai-codex-1', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    const npc = Object.values(save.characters).find((c) => !c.isPlayerControlled && c.status === 'alive')!;

    const mockNpcFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  appearance: '眉骨带疤，神色始终淡定。',
                  traits: ['惜字如金', '深藏不露'],
                  goal: '查清当年灭门旧案',
                  secret: '真实身份是前朝驿丞之子',
                  traitCards: [
                    {
                      name: '惜字如金',
                      summary: '非必要不开口，句句直击要害。',
                      behaviorGuide: '交谈极短，若被追问过紧会直接起身离席。',
                    },
                  ],
                  newGroupCard: {
                    name: '旧驿暗线',
                    sharedTraits: ['守口如瓶', '单线联络'],
                    description: '散落各州县的前朝驿卒后人，暗中传递官道密信。',
                    attitudeNote: '只认旧铜符，不信口头承诺。',
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;

    const enriched = await enrichNpcWithAi(save, npc.id, pack, mockAiConfig, { fetchImpl: mockNpcFetch });
    expect(enriched.usedFallback).toBe(false);
    expect(enriched.save.traitCards.some((t) => t.name === '惜字如金' && t.characterId === npc.id)).toBe(true);
    expect(enriched.save.groupCards.some((g) => g.name === '旧驿暗线')).toBe(true);

    const mockGroupFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  group: {
                    name: '白鹭茶社',
                    sharedTraits: ['喜议朝政', '爱惜羽毛'],
                    description: '城中落第举子与游学文人常聚的清谈社团。',
                    attitudeNote: '礼遇读书人，鄙夷铜臭粗夫。',
                  },
                  personalTrait: {
                    name: '清高傲物',
                    summary: '宁可受穷也不肯折腰逢迎。',
                    behaviorGuide: '若以银钱利诱反而适得其反，须以道义与名节相请。',
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;

    const encRes = await generateEncounterGroupWithAi(
      enriched.save,
      npc.locationId,
      pack,
      mockAiConfig,
      { fetchImpl: mockGroupFetch },
    );
    expect(encRes.usedFallback).toBe(false);
    expect(encRes.save.groupCards.some((g) => g.name === '白鹭茶社')).toBe(true);
    expect(encRes.save.traitCards.some((t) => t.name === '清高傲物')).toBe(true);
  });

  it('partitions character traits by group and social class rather than sharing one global trait pool', () => {
    let save = createWorld(
      {
        seed: 'group-partition-seed',
        eraId: pack.id,
        presetId: pack.presets[0].id,
        chaos: 'peaceful',
        customBackground: {
          premise: '儒生与盐帮分庭抗礼。',
          initialGroups: [
            {
              name: '青云书院',
              sharedTraits: ['清高守礼', '咬文嚼字'],
              locationHint: 'city',
            },
            {
              name: '黑水盐帮',
              sharedTraits: ['江湖豪气', '护短狠辣'],
              locationHint: 'town',
            },
          ],
        },
      },
      pack,
    );
    save = spawnNewborn(save, pack);

    const academy = save.groupCards.find((g) => g.name === '青云书院')!;
    const saltGang = save.groupCards.find((g) => g.name === '黑水盐帮')!;
    expect(academy.sharedTraits).toEqual(['清高守礼', '咬文嚼字']);
    expect(saltGang.sharedTraits).toEqual(['江湖豪气', '护短狠辣']);

    // Default factions also get distinct traits rather than identical traits
    const yamen = save.groupCards.find((g) => g.name === '清河州衙');
    const clan = save.groupCards.find((g) => g.name === '郡中宗族');
    if (yamen && clan) {
      expect(yamen.sharedTraits).not.toEqual(clan.sharedTraits);
    }

    // Core NPCs are partitioned into groups and inherit their OWN group's traits
    const academyMembers = Object.values(save.characters).filter((c) => c.groupIds?.includes(academy.id));
    const saltMembers = Object.values(save.characters).filter((c) => c.groupIds?.includes(saltGang.id));
    const unaffiliated = Object.values(save.characters).filter(
      (c) => !c.isPlayerControlled && (!c.groupIds || c.groupIds.length === 0),
    );
    expect(academyMembers.length).toBeGreaterThan(0);
    expect(saltMembers.length).toBeGreaterThan(0);
    expect(unaffiliated.length).toBeGreaterThan(0);

    for (const m of academyMembers) {
      expect(m.traits.some((t) => academy.sharedTraits.includes(t))).toBe(true);
      expect(m.traits.some((t) => saltGang.sharedTraits.includes(t))).toBe(false);
    }
    for (const m of saltMembers) {
      expect(m.traits.some((t) => saltGang.sharedTraits.includes(t))).toBe(true);
      expect(m.traits.some((t) => academy.sharedTraits.includes(t))).toBe(false);
    }

    // AI context brief exposes per-NPC group membership & group differentiation directive
    const slice = buildAiContextSlice(save, pack);
    expect(buildBaseSystemPrompt(slice)).toContain('群体性格区分');
    expect(slice.presentNpcs.some((n) => (n.groupNames?.length ?? 0) > 0)).toBe(true);

    // Blueprint round-trip preserves initialGroups
    const bpJson = exportWorldBlueprintJson({
      premise: '分群测试',
      initialGroups: [{ name: '青云书院', sharedTraits: ['清高守礼'], locationHint: 'city' }],
    });
    const parsedBp = parseWorldBlueprintJson(bpJson);
    expect(parsedBp.initialGroups?.[0]?.name).toBe('青云书院');
    expect(parsedBp.initialGroups?.[0]?.sharedTraits).toEqual(['清高守礼']);
  });
});
