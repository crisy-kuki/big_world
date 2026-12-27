import { describe, expect, it } from 'vitest';
import { enrichNpcWithAi, generateEncounterGroupWithAi } from '@/ai/worldAndNpcAi';
import { loadAncientEraPack } from '@/data/ancient';
import {
  buildDefaultTraitCardContent,
  buildWorldBlueprintFromSave,
  countDiscoveredGroupsAt,
  deleteGroupCard,
  deleteTraitCard,
  discoverEncounterGroupCard,
  ensureCharacterTraitCards,
  exportWorldBlueprintJson,
  groupMemberClassesForName,
  parseWorldBlueprintJson,
  pickNewGroupMember,
  suggestTraitsForGroupName,
  upsertGroupCard,
  upsertTraitCard,
} from '@/engine/codexEngine';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { CODEX_LIMITS, MAX_DISCOVERED_GROUPS_PER_LOCATION } from '@/engine/constants';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import type { AiConfig } from '@/types/ai';
import type { WorldSave } from '@/types/world';

const aiConfig: AiConfig = {
  enabled: true,
  preset: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test-codex-integrity',
  model: 'deepseek-chat',
  useProxy: false,
  streamEnabled: true,
  autoSceneNarration: true,
  disableThinking: false,
  idleTimeoutMs: 10000,
  temperature: 0.7,
};

function mockFetch(payload: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch;
}

function adultWorld(seed: string, customBackground?: WorldSave['customBackground'], presetId?: string) {
  const pack = loadAncientEraPack();
  let save = createWorld(
    {
      seed,
      eraId: pack.id,
      presetId: presetId ?? pack.presets[0].id,
      chaos: 'peaceful',
      customBackground,
    },
    pack,
  );
  save = spawnNewborn(save, pack);
  save = { ...save, generation: 2 };
  return { pack, save: dispatchGameCommand(save, { type: 'INFANCY_SKIP' }, pack).save };
}

function firstOrdinaryNpc(save: WorldSave) {
  return Object.values(save.characters).find(
    (c) => c.status === 'alive' && !c.isPlayerControlled && !c.isKeyNpc,
  )!;
}

const KEY_NPC = {
  name: '沈断江',
  gender: 'male' as const,
  age: 42,
  socialClass: 'merchant' as const,
  occupation: '盐帮舵主',
  locationHint: 'city' as const,
  groupName: '黑水盐帮',
  appearance: '左手断指，常披玄色油布蓑衣',
  traits: ['嗜酒藏锋', '护短死板'],
  goal: '抢在官府查账前把盐船过境',
  secret: '十年前曾私放过一名朝廷钦犯',
};

describe('player-authored settings are authoritative', () => {
  it('AI enrichment leaves a player-authored key NPC untouched and only adds cards for its existing traits', async () => {
    const { pack, save } = adultWorld('integrity-key-npc', { premise: '盐税骤增。', keyNpcs: [KEY_NPC] });
    const key = Object.values(save.characters).find((c) => c.isKeyNpc)!;
    const groupsBefore = save.groupCards.length;

    const res = await enrichNpcWithAi(save, key.id, pack, aiConfig, {
      fetchImpl: mockFetch({
        appearance: 'AI生成的外貌描写',
        traits: ['圆滑世故', '嗜利如命'],
        goal: 'AI生成的当下目标',
        secret: 'AI生成的隐藏秘密',
        traitCards: [
          { name: '嗜酒藏锋', summary: 'AI为既有性格写的概括', behaviorGuide: 'AI为既有性格写的言行指南' },
          { name: '圆滑世故', summary: '凭空多出来的性格', behaviorGuide: '这条不该落到人物身上' },
        ],
        newGroupCard: {
          name: '凭空新增的势力',
          sharedTraits: ['唯利是图'],
          description: 'AI想给关键人物硬塞一个新群体',
        },
      }),
    });
    expect(res.usedFallback).toBe(false);

    const after = res.save.characters[key.id];
    expect(after.appearance).toBe(KEY_NPC.appearance);
    expect(after.traits).toEqual(KEY_NPC.traits);
    expect(after.goal).toBe(KEY_NPC.goal);
    expect(after.secret).toBe(KEY_NPC.secret);

    const cards = res.save.traitCards.filter((t) => t.characterId === key.id);
    expect(cards.map((t) => t.name)).toEqual(['嗜酒藏锋', '护短死板']);
    expect(cards.find((t) => t.name === '嗜酒藏锋')!.summary).toBe('AI为既有性格写的概括');
    expect(res.save.groupCards).toHaveLength(groupsBefore);
    expect(res.save.characters[key.id].groupIds).toHaveLength(1);
  });

  it('AI enrichment keeps a trait the player wrote for an NPC and drops stale default cards', async () => {
    const { pack, save: s0 } = adultWorld('integrity-kept-trait');
    const npc = firstOrdinaryNpc(s0);
    const withDefaults = ensureCharacterTraitCards(s0, npc.id, 'encounter');
    const keptTrait = npc.traits[0];
    const staleTrait = npc.traits[1] ?? npc.traits[0];
    const edited = upsertTraitCard(withDefaults, {
      id: withDefaults.traitCards.find((t) => t.name === keptTrait && t.characterId === npc.id)!.id,
      name: keptTrait,
      characterId: npc.id,
      summary: '玩家亲手改写的概括',
      behaviorGuide: '玩家亲手改写的言行指南',
      userEdited: true,
      source: 'player',
    }).save;

    const res = await enrichNpcWithAi(edited, npc.id, pack, aiConfig, {
      fetchImpl: mockFetch({
        appearance: 'AI生成的外貌描写',
        traits: ['圆滑世故', '嗜利如命'],
        goal: 'AI生成的当下目标',
        secret: 'AI生成的隐藏秘密',
        traitCards: [
          { name: '圆滑世故', summary: 'AI写的概括', behaviorGuide: 'AI写的言行指南' },
          { name: '嗜利如命', summary: 'AI写的概括', behaviorGuide: 'AI写的言行指南' },
          { name: keptTrait, summary: 'AI想改掉玩家的版本', behaviorGuide: 'AI想改掉玩家的版本' },
        ],
      }),
    });

    const after = res.save.characters[npc.id];
    expect(after.traits.slice(0, 1)).toEqual([keptTrait]);
    expect(after.traits).toContain('圆滑世故');
    if (staleTrait !== keptTrait) {
      expect(after.traits).not.toContain(staleTrait);
    }
    const bound = res.save.traitCards.filter((t) => t.characterId === npc.id);
    expect(bound.map((t) => t.name).sort()).toEqual([...after.traits].sort());
    expect(bound.find((t) => t.name === keptTrait)!.summary).toBe('玩家亲手改写的概括');
  });

  it('an AI "new group" that shares a name with an existing group joins it instead of rewriting it', async () => {
    const { pack, save: s0 } = adultWorld('integrity-group-join');
    const npc = firstOrdinaryNpc(s0);
    const authored = upsertGroupCard(s0, {
      name: '玩家亲手写的帮派',
      sharedTraits: ['重情重义', '永不叛友'],
      description: '玩家亲手写的群体描述',
      attitudeNote: '玩家写的态度',
      userEdited: true,
      source: 'player',
    }).save;
    const defaultGang = authored.groupCards.find((g) => g.name === '漕帮盐行')!;

    const res = await enrichNpcWithAi(authored, npc.id, pack, aiConfig, {
      fetchImpl: mockFetch({
        appearance: 'AI生成的外貌描写',
        traits: ['沉稳'],
        goal: 'AI生成的当下目标',
        secret: 'AI生成的隐藏秘密',
        newGroupCard: {
          name: '玩家亲手写的帮派',
          sharedTraits: ['唯利是图'],
          description: 'AI改写后的群体描述',
          attitudeNote: 'AI改写的态度',
        },
      }),
    });
    const joined = res.save.groupCards.find((g) => g.name === '玩家亲手写的帮派')!;
    expect(joined.sharedTraits).toEqual(['重情重义', '永不叛友']);
    expect(joined.description).toBe('玩家亲手写的群体描述');
    expect(res.save.characters[npc.id].groupIds).toContain(joined.id);

    const again = await enrichNpcWithAi(
      { ...res.save, eventLog: res.save.eventLog.filter((e) => e.type !== 'ai_npc_enriched') },
      npc.id,
      pack,
      aiConfig,
      {
        fetchImpl: mockFetch({
          appearance: 'AI生成的外貌描写',
          traits: ['沉稳'],
          goal: 'AI生成的当下目标',
          secret: 'AI生成的隐藏秘密',
          newGroupCard: { name: '漕帮盐行', sharedTraits: ['唯利是图'], description: 'AI改写后的群体描述' },
        }),
      },
    );
    const stillDefault = again.save.groupCards.find((g) => g.id === defaultGang.id)!;
    expect(stillDefault.sharedTraits).toEqual(defaultGang.sharedTraits);
    expect(again.save.groupCards).toHaveLength(res.save.groupCards.length);
  });

  it('AI cannot overwrite an edited trait card but may refine a default one', () => {
    const { save: s0 } = adultWorld('integrity-trait-kept');
    const npc = firstOrdinaryNpc(s0);
    const withDefaults = ensureCharacterTraitCards(s0, npc.id, 'encounter');
    const [traitA, traitB] = npc.traits;
    const edited = upsertTraitCard(withDefaults, {
      id: withDefaults.traitCards.find((t) => t.name === traitA && t.characterId === npc.id)!.id,
      name: traitA,
      summary: '玩家改写的概括',
      behaviorGuide: '玩家改写的言行指南',
      userEdited: true,
      source: 'player',
    }).save;

    const kept = upsertTraitCard(edited, {
      name: traitA,
      characterId: npc.id,
      summary: 'AI想改掉的概括',
      behaviorGuide: 'AI想改掉的言行指南',
      source: 'ai',
    });
    expect(kept.outcome).toBe('kept');
    expect(kept.save).toBe(edited);

    const refined = upsertTraitCard(kept.save, {
      name: traitB,
      characterId: npc.id,
      summary: 'AI润色过的概括',
      behaviorGuide: 'AI润色过的言行指南',
      source: 'ai',
    });
    expect(refined.outcome).toBe('updated');
    expect(refined.card.summary).toBe('AI润色过的概括');
  });

  it('a player cannot create a second card under an existing name, while system writers merge', () => {
    const { save } = adultWorld('integrity-duplicate');
    expect(() =>
      upsertGroupCard(save, {
        name: '漕帮盐行',
        sharedTraits: ['甲'],
        description: '想悄悄盖掉默认势力',
        userEdited: true,
        source: 'player',
      }),
    ).toThrow(/已有同名群体/);

    const npc = firstOrdinaryNpc(save);
    const withDefaults = ensureCharacterTraitCards(save, npc.id, 'encounter');
    const existing = withDefaults.traitCards.find((t) => t.characterId === npc.id)!;
    expect(() =>
      upsertTraitCard(withDefaults, {
        name: existing.name,
        characterId: npc.id,
        summary: '概括',
        behaviorGuide: '言行指南',
        userEdited: true,
        source: 'player',
      }),
    ).toThrow(/已有同名特质卡/);

    // The encounter templates reuse trait names across places: that must merge, never throw
    const merged = upsertTraitCard(withDefaults, {
      name: existing.name,
      characterId: npc.id,
      summary: '模板给出的概括',
      behaviorGuide: '模板给出的言行指南',
      source: 'encounter',
    });
    expect(merged.outcome).toBe('updated');
    expect(merged.card.summary).toBe('模板给出的概括');
  });
});

describe('cards and characters stay in sync', () => {
  it('deleting a trait card removes the trait from its owner for good', () => {
    const { save: s0 } = adultWorld('integrity-delete-trait');
    const pc = s0.characters[s0.activeCharacterId];
    const pcCard = s0.traitCards.find((t) => t.characterId === pc.id)!;
    let save = deleteTraitCard(s0, pcCard.id);
    expect(save.characters[pc.id].traits).not.toContain(pcCard.name);

    const npc = firstOrdinaryNpc(save);
    save = ensureCharacterTraitCards(save, npc.id, 'encounter');
    const npcCard = save.traitCards.find((t) => t.characterId === npc.id)!;
    save = deleteTraitCard(save, npcCard.id);
    expect(save.characters[npc.id].traits).not.toContain(npcCard.name);

    // Talking again collects cards for the traits a character has; a deleted one must not come back
    save = ensureCharacterTraitCards(save, npc.id, 'encounter');
    save = ensureCharacterTraitCards(save, pc.id, 'encounter');
    expect(save.traitCards.some((t) => t.id === pcCard.id || t.id === npcCard.id)).toBe(false);
    expect(
      save.traitCards.some((t) => t.name === npcCard.name && t.characterId === npc.id),
    ).toBe(false);
  });

  it('deleting a group card clears memberships and the factions list, and a rename follows both', () => {
    const { save } = adultWorld('integrity-delete-group');
    const gang = save.groupCards.find((g) => g.name === '漕帮盐行')!;
    const memberId = Object.values(save.characters).find((c) => c.groupIds?.includes(gang.id))!.id;

    const removed = deleteGroupCard(save, gang.id);
    expect(removed.groupCards.some((g) => g.id === gang.id)).toBe(false);
    expect(removed.characters[memberId].groupIds ?? []).not.toContain(gang.id);
    expect(Object.values(removed.characters).some((c) => c.groupIds?.includes(gang.id))).toBe(false);
    expect(removed.factions).not.toContain('漕帮盐行');

    const clan = save.groupCards.find((g) => g.name === '郡中宗族')!;
    const renamed = upsertGroupCard(save, {
      id: clan.id,
      name: '柳渡宗族',
      sharedTraits: clan.sharedTraits,
      description: clan.description,
      userEdited: true,
      source: 'player',
    }).save;
    expect(renamed.factions).toContain('柳渡宗族');
    expect(renamed.factions).not.toContain('郡中宗族');
  });

  it('the editor can clear a group location and note, and unbind or rebind a trait card', () => {
    const { save } = adultWorld('integrity-editor');
    const gang = save.groupCards.find((g) => g.locationId)!;
    const cleared = upsertGroupCard(save, {
      id: gang.id,
      name: gang.name,
      locationId: null,
      locationName: null,
      sharedTraits: gang.sharedTraits,
      description: gang.description,
      attitudeNote: null,
      userEdited: true,
      source: 'player',
    }).save;
    const clearedCard = cleared.groupCards.find((g) => g.id === gang.id)!;
    expect(clearedCard.locationId).toBeUndefined();
    expect(clearedCard.locationName).toBeUndefined();
    expect(clearedCard.attitudeNote).toBeUndefined();

    const pc = save.characters[save.activeCharacterId];
    const other = firstOrdinaryNpc(save);
    const pcCards = save.traitCards.filter((t) => t.characterId === pc.id);
    const [unboundCard, reboundCard] = pcCards;

    const unbound = upsertTraitCard(save, {
      id: unboundCard.id,
      name: unboundCard.name,
      characterId: null,
      summary: unboundCard.summary,
      behaviorGuide: unboundCard.behaviorGuide,
      userEdited: true,
      source: 'player',
    }).save;
    const generic = unbound.traitCards.find((t) => t.id === unboundCard.id)!;
    expect(generic.characterId).toBeUndefined();
    expect(generic.characterName).toBeUndefined();
    expect(unbound.characters[pc.id].traits).toContain(unboundCard.name);

    const rebound = upsertTraitCard(unbound, {
      id: reboundCard.id,
      name: reboundCard.name,
      characterId: other.id,
      summary: reboundCard.summary,
      behaviorGuide: reboundCard.behaviorGuide,
      userEdited: true,
      source: 'player',
    }).save;
    const moved = rebound.traitCards.find((t) => t.id === reboundCard.id)!;
    expect(moved.characterId).toBe(other.id);
    expect(moved.characterName).toBe(other.name);
    expect(rebound.characters[pc.id].traits).not.toContain(reboundCard.name);
    expect(rebound.characters[other.id].traits).toContain(reboundCard.name);
  });

  it('renaming a world-wide trait renames it for everyone who relies on the definition', () => {
    const { save: s0 } = adultWorld('integrity-generic-rename');
    const [a, b, c] = Object.values(s0.characters).filter((ch) => !ch.isPlayerControlled);
    let save: WorldSave = {
      ...s0,
      characters: {
        ...s0.characters,
        [a.id]: { ...a, traits: ['沉稳'] },
        [b.id]: { ...b, traits: ['沉稳'] },
        [c.id]: { ...c, traits: ['厚道'] },
      },
    };
    const generic = upsertTraitCard(save, {
      name: '沉稳',
      summary: '概括',
      behaviorGuide: '言行指南',
      userEdited: true,
      source: 'player',
    }).save;
    // b carries the same trait through a card of their own, so the shared definition is not theirs
    save = upsertTraitCard(generic, {
      name: '沉稳',
      characterId: b.id,
      characterName: b.name,
      summary: '自有版本',
      behaviorGuide: '自有言行指南',
      userEdited: true,
      source: 'player',
    }).save;
    const shared = save.traitCards.find((t) => t.name === '沉稳' && !t.characterId)!;

    save = upsertTraitCard(save, {
      id: shared.id,
      name: '持重',
      summary: '概括',
      behaviorGuide: '言行指南',
      userEdited: true,
      source: 'player',
    }).save;

    expect(save.characters[a.id].traits).toEqual(['持重']);
    expect(save.characters[b.id].traits).toEqual(['沉稳']);
    expect(save.characters[c.id].traits).toEqual(['厚道']);
  });

  it('enforces the shared length limits wherever a card is written', () => {
    const { save } = adultWorld('integrity-limits');
    const tooLong = (n: number) => '长'.repeat(n + 1);
    expect(() =>
      upsertGroupCard(save, {
        name: tooLong(CODEX_LIMITS.groupName),
        sharedTraits: ['甲'],
        description: '描述',
      }),
    ).toThrow(/群体名称最多/);
    expect(() =>
      upsertGroupCard(save, {
        name: '群体',
        sharedTraits: [tooLong(CODEX_LIMITS.groupTraitLength)],
        description: '描述',
      }),
    ).toThrow(/请精简/);
    expect(() =>
      upsertGroupCard(save, { name: '群体', sharedTraits: ['甲'], description: tooLong(CODEX_LIMITS.groupDescription) }),
    ).toThrow(/群体描述最多/);
    expect(() =>
      upsertGroupCard(save, {
        name: '群体',
        sharedTraits: ['甲'],
        description: '描述',
        attitudeNote: tooLong(CODEX_LIMITS.groupAttitudeNote),
      }),
    ).toThrow(/对外态度最多/);
    expect(() =>
      upsertTraitCard(save, {
        name: tooLong(CODEX_LIMITS.traitName),
        summary: '概括',
        behaviorGuide: '言行指南',
      }),
    ).toThrow(/特质名称最多/);
    expect(() =>
      upsertTraitCard(save, {
        name: '特质',
        summary: tooLong(CODEX_LIMITS.traitSummary),
        behaviorGuide: '言行指南',
      }),
    ).toThrow(/一句概括最多/);
    expect(() =>
      upsertTraitCard(save, {
        name: '特质',
        summary: '概括',
        behaviorGuide: tooLong(CODEX_LIMITS.traitGuide),
      }),
    ).toThrow(/言行指南最多/);
  });
});

describe('setting templates round-trip', () => {
  it('a template exported from a running world always imports and carries the authored trait cards', () => {
    const { pack, save: s0 } = adultWorld('integrity-roundtrip', { premise: '盐税骤增。', keyNpcs: [KEY_NPC] });
    let save = upsertGroupCard(s0, {
      name: '写得很长的群体',
      sharedTraits: ['重情重义'],
      description: '长'.repeat(CODEX_LIMITS.groupDescription),
    }).save;
    for (let i = 1; i <= 15; i++) {
      save = upsertGroupCard(save, { name: `新增群体${i}`, sharedTraits: ['甲'], description: '描述' }).save;
    }
    save = upsertTraitCard(save, {
      name: '自定义通用特质',
      summary: '玩家写的通用概括',
      behaviorGuide: '玩家写的通用言行指南',
      userEdited: true,
      source: 'player',
    }).save;
    const key = Object.values(save.characters).find((c) => c.isKeyNpc)!;
    save = upsertTraitCard(save, {
      id: save.traitCards.find((t) => t.characterId === key.id && t.name === '嗜酒藏锋')!.id,
      name: '嗜酒藏锋',
      characterId: key.id,
      summary: '玩家给关键人物写的概括',
      behaviorGuide: '玩家给关键人物写的言行指南',
      userEdited: true,
      source: 'player',
    }).save;

    const blueprint = buildWorldBlueprintFromSave(save);
    const parsed = parseWorldBlueprintJson(exportWorldBlueprintJson(blueprint));
    expect(parsed.initialGroups).toHaveLength(save.groupCards.length);
    expect(parsed.initialGroups!.find((g) => g.name === '写得很长的群体')!.description).toHaveLength(
      CODEX_LIMITS.groupDescription,
    );
    expect(parsed.traitCards!.map((t) => t.name)).toEqual(['自定义通用特质']);
    expect(parsed.keyNpcs![0].traitCards!.find((t) => t.name === '嗜酒藏锋')!.summary).toBe(
      '玩家给关键人物写的概括',
    );

    // The same snapshot, with content that predates the limits, still imports (shortened instead of rejected)
    const legacy = parseWorldBlueprintJson(
      exportWorldBlueprintJson({
        ...blueprint,
        initialGroups: blueprint.initialGroups!.map((g, i) =>
          i === 0 ? { ...g, description: '旧'.repeat(900) } : g,
        ),
        keyNpcs: blueprint.keyNpcs!.map((k) => ({ ...k, traits: [...k.traits, '多余的第五项', '多余的第六项'] })),
      }),
    );
    expect(legacy.initialGroups![0].description).toHaveLength(CODEX_LIMITS.groupDescription);
    expect(legacy.keyNpcs![0].traits).toHaveLength(4);

    const reborn = createWorld(
      {
        seed: 'integrity-reborn',
        eraId: pack.id,
        presetId: pack.presets[0].id,
        chaos: 'peaceful',
        customBackground: parsed,
      },
      pack,
    );
    expect(reborn.groupCards.map((g) => g.name)).toEqual(save.groupCards.map((g) => g.name));
    expect(reborn.groupCards.find((g) => g.name === '写得很长的群体')!.description).toHaveLength(
      CODEX_LIMITS.groupDescription,
    );
    const rebornGeneric = reborn.traitCards.find((t) => t.name === '自定义通用特质')!;
    expect(rebornGeneric.characterId).toBeUndefined();
    expect(rebornGeneric.userEdited).toBe(true);
    const rebornKey = Object.values(reborn.characters).find((c) => c.isKeyNpc)!;
    expect(
      reborn.traitCards.find((t) => t.characterId === rebornKey.id && t.name === '嗜酒藏锋')!.summary,
    ).toBe('玩家给关键人物写的概括');
  });

  it('rejects a template written by a newer version and keeps the default templates loadable', () => {
    const current = parseWorldBlueprintJson(exportWorldBlueprintJson({ premise: '梗概' }));
    expect(current.premise).toBe('梗概');
    expect(JSON.parse(exportWorldBlueprintJson({ premise: '梗概' })).blueprintVersion).toBe(2);

    expect(() =>
      parseWorldBlueprintJson(JSON.stringify({ blueprintVersion: 99, premise: '来自未来' })),
    ).toThrow(/版本过新/);
  });

  it('sends the long background to the AI up to the documented limit', () => {
    const full = '甲'.repeat(600) + '乙'.repeat(600);
    const { pack, save } = adultWorld('integrity-long-bg', { premise: 'x', longBackground: full });
    expect(buildAiContextSlice(save, pack).longBackgroundExcerpt).toBe(full);

    const oversized = '甲'.repeat(CODEX_LIMITS.longBackground) + '尾';
    const over = adultWorld('integrity-long-bg-2', { premise: 'x', longBackground: oversized });
    const excerpt = buildAiContextSlice(over.save, over.pack).longBackgroundExcerpt!;
    expect(excerpt).toHaveLength(CODEX_LIMITS.longBackground);
    expect(excerpt.endsWith('尾')).toBe(false);
  });
});

describe('groups are made of fitting people', () => {
  it('members of a preset faction work in the occupations the preset lists for it', () => {
    const pack = loadAncientEraPack();
    for (const preset of pack.presets) {
      const members = preset.factionMembers ?? {};
      expect(Object.keys(members)).toHaveLength(preset.factions.length);
      for (const seed of ['fit-a', 'fit-b', 'fit-c']) {
        const save = createWorld(
          { seed: `${preset.id}-${seed}`, eraId: pack.id, presetId: preset.id, chaos: 'unrest' },
          pack,
        );
        for (const [factionName, occupations] of Object.entries(members)) {
          const card = save.groupCards.find((g) => g.name === factionName)!;
          const roster = Object.values(save.characters).filter((c) => c.groupIds?.includes(card.id));
          expect(roster.length).toBeGreaterThan(0);
          for (const member of roster) {
            expect(occupations, `${factionName} 的成员 ${member.occupation}`).toContain(member.occupation);
          }
        }
      }
    }
  });

  it('a group named after a kind of people draws its members from the matching classes', () => {
    const { save } = adultWorld('integrity-named-group', {
      premise: '儒生与盐帮分庭抗礼。',
      initialGroups: [{ name: '青云书院', sharedTraits: ['清高守礼', '咬文嚼字'], locationHint: 'city' }],
    });
    const academy = save.groupCards.find((g) => g.name === '青云书院')!;
    const roster = Object.values(save.characters).filter((c) => c.groupIds?.includes(academy.id));
    expect(roster.length).toBeGreaterThan(0);
    for (const member of roster) {
      expect(['scholar', 'gentry']).toContain(member.socialClass);
    }

    // 结社 is a commune, not an academy: the name heuristic must not latch onto the single character 社
    expect(suggestTraitsForGroupName('北道流民结社')).toEqual(['抱团自保', '重乡谊', '刚直倔强']);
    expect(groupMemberClassesForName('北道流民结社')).toEqual(['peasant', 'artisan', 'destitute']);
    expect(groupMemberClassesForName('无名之辈')).toBeNull();
    // Preset-style names keep the ethos they always had
    expect(suggestTraitsForGroupName('清河州衙')).toEqual(['严苛盘查', '看重权势', '戒备多疑']);
    expect(suggestTraitsForGroupName('青云书院')).toEqual(['讲体面', '爱惜羽毛', '清高自持']);
  });

  it('every trait the generator can hand out has a real guide instead of a placeholder', () => {
    const pack = loadAncientEraPack();
    const names = new Set<string>([
      ...pack.traits,
      ...Object.values(pack.traitsByClass ?? {}).flat(),
      ...[
        '清河州衙',
        '漕帮盐行',
        '青云书院',
        '郡中宗族',
        '南市牙行',
        '黑风寨',
        '义庄乡勇',
        '无名之辈',
      ].flatMap(suggestTraitsForGroupName),
    ]);
    expect(names.size).toBeGreaterThan(40);
    for (const name of names) {
      expect(buildDefaultTraitCardContent(name).summary, `特质「${name}」`).not.toMatch(/独特品性|世间少见/);
    }
  });
});

describe('discovering groups in play', () => {
  it('a discovered group only pulls in a local who belongs to no group yet, never the player or a key NPC', () => {
    const { save: s0 } = adultWorld('integrity-discover', { premise: 'x', keyNpcs: [KEY_NPC] });
    let save = s0;
    let boundCount = 0;
    for (const loc of save.map.locations) {
      const before = save;
      save = discoverEncounterGroupCard(save, loc.id).save;
      const discovered = save.groupCards.find((g) => g.locationId === loc.id && g.source === 'encounter');
      expect(discovered, `${loc.name} 应收录一张游历群体卡`).toBeDefined();
      const bound = Object.values(save.characters).filter(
        (c) => c.groupIds?.includes(discovered!.id) && !c.isPlayerControlled,
      );
      for (const member of bound) {
        boundCount++;
        const was = before.characters[member.id];
        expect(was.isKeyNpc ?? false).toBe(false);
        expect(was.groupIds ?? []).toHaveLength(0);
        expect(was.locationId).toBe(loc.id);
        expect(member.groupIds).toHaveLength(1);
      }
    }
    expect(boundCount).toBeGreaterThan(0);

    // Once every local already belongs somewhere, the trait is recorded as a shared definition and nobody is moved
    const pc = save.characters[save.activeCharacterId];
    const locId = pc.locationId;
    const everyone: WorldSave = {
      ...save,
      groupCards: save.groupCards.filter((g) => !(g.locationId === locId && g.source !== 'world_setup')),
      characters: Object.fromEntries(
        Object.entries(save.characters).map(([id, c]) => [
          id,
          c.locationId === locId && !c.isPlayerControlled ? { ...c, groupIds: ['grp_1'] } : c,
        ]),
      ),
    };
    expect(pickNewGroupMember(everyone, locId)).toBeUndefined();
    const res = discoverEncounterGroupCard(everyone, locId);
    expect(res.traitCard).not.toBeNull();
    expect(res.traitCard!.characterId).toBeUndefined();
  });

  it('"探访" adds at most three groups per location and each time recruits someone new', async () => {
    const { pack, save } = adultWorld('integrity-explore-cap');
    const pc = save.characters[save.activeCharacterId];
    let current = save;
    const made: string[] = [];
    const groupIdsByName = new Map(current.groupCards.map((g) => [g.name, g.id]));
    for (let i = 1; i <= MAX_DISCOVERED_GROUPS_PER_LOCATION + 2; i++) {
      const res = await generateEncounterGroupWithAi(current, pc.locationId, pack, aiConfig, {
        fetchImpl: mockFetch({
          group: {
            name: `茶客帮${i}`,
            sharedTraits: ['爱议论'],
            description: '往来茶客自发结成的小圈子',
            attitudeNote: '可有可无的态度备注',
          },
          personalTrait: { name: `茶瘾${i}`, summary: '一句概括内容', behaviorGuide: '言行指南内容' },
        }),
      });
      expect(current.characters[pc.id].groupIds ?? []).toHaveLength(0);
      if (!res.usedFallback) {
        made.push(`茶客帮${i}`);
        groupIdsByName.set(`茶客帮${i}`, res.save.groupCards[res.save.groupCards.length - 1].id);
      }
      current = res.save;
    }

    expect(made).toHaveLength(MAX_DISCOVERED_GROUPS_PER_LOCATION);
    expect(countDiscoveredGroupsAt(current, pc.locationId)).toBe(MAX_DISCOVERED_GROUPS_PER_LOCATION);
    const newGroupIds = made.map((n) => groupIdsByName.get(n)!);
    const recruited = Object.values(current.characters).filter(
      (c) => c.groupIds?.some((gid) => newGroupIds.includes(gid)),
    );
    expect(recruited).toHaveLength(MAX_DISCOVERED_GROUPS_PER_LOCATION);
    for (const npc of recruited) {
      expect(npc.groupIds).toHaveLength(1);
      expect(npc.traits).toHaveLength(3);
    }
  });
});
