import { z } from 'zod';
import type {
  CustomWorldInput,
  GroupCard,
  InitialGroupInput,
  KeyNpcInput,
  PersonalTraitCard,
  StoryDirectives,
  WorldSave,
} from '@/types/world';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { pickOne } from './prng';

const TRAIT_GUIDE_TEMPLATES: Record<string, { summary: string; behaviorGuide: string }> = {
  沉稳: {
    summary: '遇事不慌，先观全局再落子。',
    behaviorGuide: '言语克制有条理，不轻信流言，面对威逼往往先盘算利害再还手。',
  },
  狡黠: {
    summary: '脑筋活络，擅长借势与留后手。',
    behaviorGuide: '说话常留三分余地，遇险善用巧计脱身，对明显吃亏的买卖极度警惕。',
  },
  豪爽: {
    summary: '重义轻财，待人热络直接。',
    behaviorGuide: '言语痛快，肯为认准的朋友出头，但容易因轻信或面子惹上麻烦。',
  },
  多疑: {
    summary: '戒心极重，凡事先往坏处想。',
    behaviorGuide: '初见时话少试探，绝不轻易交底；一旦察觉异常便会提前防备或反制。',
  },
  仁厚: {
    summary: '心软顾念乡邻，不忍见人落难。',
    behaviorGuide: '待人温和有礼，容易对弱者施以援手，底线是绝不伤及无辜。',
  },
  倔强: {
    summary: '认死理、不肯轻易低头。',
    behaviorGuide: '一旦下定决心便难被劝退，吃软不吃硬，遭人轻视或羞辱会记在心底。',
  },
  圆滑: {
    summary: '八面玲珑，深谙人情世故。',
    behaviorGuide: '见人说人话，擅长打圆场与周旋，极少把话说死，讲究各方不得罪。',
  },
  冷峻: {
    summary: '寡言少笑，行事果决狠辣。',
    behaviorGuide: '惜字如金，厌恶废话与虚情假意，办事只看结果，难套近乎。',
  },
  嗜利: {
    summary: '眼里见钱眼开，凡事算账。',
    behaviorGuide: '开口先问筹码与回报，给足银钱什么都能商量，无利之事绝不沾手。',
  },
  机警: {
    summary: '耳目灵敏，对风吹草动格外敏锐。',
    behaviorGuide: '进屋先看退路，谈话注意神色细节，很难被偷袭或设局蒙骗。',
  },
  护短: {
    summary: '极度偏袒自家人与旧交。',
    behaviorGuide: '对外人公事公办，对亲近之人则百般回护，触及其亲友即是死结。',
  },
  隐忍: {
    summary: '能吞常人难忍之辱，静待时机。',
    behaviorGuide: '表面顺从低眉，内心早将账记清，时机未到绝不翻脸，出手必求稳妥。',
  },
};

export function buildDefaultTraitCardContent(
  traitName: string,
  characterName?: string,
): { summary: string; behaviorGuide: string } {
  const preset = TRAIT_GUIDE_TEMPLATES[traitName.trim()];
  if (preset) return preset;
  return {
    summary: characterName
      ? `${characterName}身上显露的独特品性「${traitName}」。`
      : `世间少见的个人特质「${traitName}」。`,
    behaviorGuide: `言行举止常受「${traitName}」牵引，在面临利益取舍与危急关头尤为明显。`,
  };
}

export function suggestTraitsForGroupName(factionName: string): string[] {
  if (/[衙官卫军营兵捕]/.test(factionName)) {
    return ['严苛盘查', '看重权势', '戒备多疑'];
  }
  if (/[帮会漕盐船舵]/.test(factionName)) {
    return ['抱团护短', '重江湖规矩', '精明逐利'];
  }
  if (/[书院儒文社学]/.test(factionName)) {
    return ['讲体面', '爱惜羽毛', '清高自持'];
  }
  if (/[宗族乡绅老会]/.test(factionName)) {
    return ['重门第', '宗亲互保', '排外守旧'];
  }
  if (/[商行号马铺]/.test(factionName)) {
    return ['精明逐利', '讲究契约', '圆滑世故'];
  }
  if (/[寨寇匪盗]/.test(factionName)) {
    return ['桀骜狠辣', '多疑防备', '唯利是图'];
  }
  if (/[义庄乡勇民遗]/.test(factionName)) {
    return ['抱团自保', '重乡谊', '刚直倔强'];
  }
  return ['务实抱团', '守旧规', '外松内紧'];
}

export function buildDefaultFactionGroupCard(
  id: string,
  factionName: string,
  year: number,
  customs: string,
  _legacyCommonTraits: string[] = [],
  locationId?: string,
  locationName?: string,
): GroupCard {
  // Each group gets its own distinct trait profile instead of sharing one flat global trait list
  const baseTraits = suggestTraitsForGroupName(factionName);

  return {
    id,
    name: factionName,
    locationId,
    locationName,
    sharedTraits: baseTraits,
    description: `活跃于此地的「${factionName}」，行事受当地风气（${customs.slice(0, 48)}）影响颇深，内部自有规矩与消息渠道。`,
    attitudeNote: '初来乍到者须先摸清其忌讳，方可打交道。',
    discoveredYear: year,
    source: 'world_setup',
  };
}

interface EncounterGroupTemplate {
  locationKinds: Array<'city' | 'town' | 'village' | 'wilderness'>;
  name: string;
  sharedTraits: string[];
  description: string;
  attitudeNote: string;
  personalTraitName: string;
  personalTraitSummary: string;
  personalTraitGuide: string;
}

const ENCOUNTER_GROUP_TEMPLATES: EncounterGroupTemplate[] = [
  {
    locationKinds: ['town', 'city'],
    name: '渡口脚夫帮',
    sharedTraits: ['抱团护短', '消息灵通', '认钱不认人'],
    description: '盘踞在码头与城门的苦力行会，平日替商旅搬货引路，暗地掌握着城内外最快的风声。',
    attitudeNote: '出手阔绰或同乡引荐则极好说话，若敢克扣脚钱便会处处使绊子。',
    personalTraitName: '江湖耳目',
    personalTraitSummary: '熟稔三教九流暗语与近道消息。',
    personalTraitGuide: '说话夹带行话，总能从路人神色与货箱封泥里看出端倪，但绝不白白泄露消息。',
  },
  {
    locationKinds: ['wilderness'],
    name: '深山老猎户',
    sharedTraits: ['沉默寡言', '忌讳山规', '重承诺'],
    description: '世代靠山吃山的散居猎户与采药人，熟悉林间瘴气兽道，极反感官差与外来盗匪惊扰山林。',
    attitudeNote: '守山规、懂礼数者可得指引借宿；若滥杀生灵或带兵进山则立刻翻脸。',
    personalTraitName: '山野直觉',
    personalTraitSummary: '对天象、兽踪与埋伏有近乎本能的警觉。',
    personalTraitGuide: '话少且直来直去，厌恶城里人的弯弯绕，判断人品只看举手投足是否踏实。',
  },
  {
    locationKinds: ['village', 'town'],
    name: '乡里宗族老会',
    sharedTraits: ['排外守旧', '极重脸面', '宗亲互保'],
    description: '由数姓族老把持的乡间议事圈子，田水婚丧皆需族中点头，对不守乡约的外来客极为警惕。',
    attitudeNote: '凡事讲辈分与体面，宁可暗中吃亏也不愿闹上公堂失了宗族颜面。',
    personalTraitName: '宗法执念',
    personalTraitSummary: '把祖宗规矩与族中体面看得比性命更重。',
    personalTraitGuide: '动辄引经据典或搬出先人旧例，谈条件时给足台阶比讲道理管用得多。',
  },
  {
    locationKinds: ['wilderness', 'town'],
    name: '北道流民结社',
    sharedTraits: ['抱团求生', '戒备官府', '易激易散'],
    description: '因灾荒或兵役背井离乡的流民自发聚成的小伙计，彼此照应换粮宿营，对官差和豪强充满敌意。',
    attitudeNote: '一碗热粥就能换来真心报信，但若露出轻蔑或官威则立刻四散防备。',
    personalTraitName: '乱世求生欲',
    personalTraitSummary: '经历过饥寒流离，对危机嗅觉极敏锐。',
    personalTraitGuide: '极度珍惜随身口粮与退路，遇到明显不对劲的局势宁可先跑也不硬撑。',
  },
  {
    locationKinds: ['city'],
    name: '南市牙行商帮',
    sharedTraits: ['精明逐利', '讲究契约', '人脉盘根'],
    description: '掌控城中粮盐布匹买卖的中人与掌柜群体，表面笑脸迎人，实则彼此互通声气、垄断行价。',
    attitudeNote: '信守契约者可借力周转，若敢赖账或坏了行规，全城商号都会关门谢客。',
    personalTraitName: '算盘精明',
    personalTraitSummary: '一切交情与恩怨都能折算成筹码。',
    personalTraitGuide: '说话客气周全却步步紧逼底价，最看重信用背书与可见的实在利益。',
  },
];

export interface GroupCardUpsertInput {
  id?: string;
  name: string;
  locationId?: string;
  locationName?: string;
  sharedTraits: string[];
  description: string;
  attitudeNote?: string;
  source?: GroupCard['source'];
  userEdited?: boolean;
}

export function upsertGroupCard(
  save: WorldSave,
  input: GroupCardUpsertInput,
): { save: WorldSave; card: GroupCard } {
  const existingCards = save.groupCards ?? [];
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('群体名称不能为空。');
  }

  const cleanedTraits = Array.from(
    new Set(input.sharedTraits.map((t) => t.trim()).filter(Boolean)),
  ).slice(0, 6);

  const loc = input.locationId
    ? save.map.locations.find((l) => l.id === input.locationId)
    : undefined;

  const existingIdx = input.id
    ? existingCards.findIndex((g) => g.id === input.id)
    : existingCards.findIndex((g) => g.name === trimmedName);

  let nextSave = save;
  let card: GroupCard;

  if (existingIdx !== -1) {
    const prev = existingCards[existingIdx];
    card = {
      ...prev,
      name: trimmedName,
      locationId: input.locationId ?? prev.locationId,
      locationName: input.locationName ?? loc?.name ?? prev.locationName,
      sharedTraits: cleanedTraits.length > 0 ? cleanedTraits : prev.sharedTraits,
      description: input.description.trim() || prev.description,
      attitudeNote: input.attitudeNote?.trim() ?? prev.attitudeNote,
      source: input.source ?? prev.source,
      userEdited: input.userEdited ?? prev.userEdited,
    };
    const nextCards = [...existingCards];
    nextCards[existingIdx] = card;
    nextSave = { ...nextSave, groupCards: nextCards };
    nextSave = appendEventLog(nextSave, {
      type: 'group_card_updated',
      locationId: card.locationId,
      summary: `更新群体特征卡【${card.name}】（特征：${card.sharedTraits.join('、')}）`,
    });
  } else {
    const alloc = allocateId(nextSave, 'grp');
    nextSave = alloc.save;
    card = {
      id: alloc.id,
      name: trimmedName,
      locationId: input.locationId,
      locationName: input.locationName ?? loc?.name,
      sharedTraits: cleanedTraits.length > 0 ? cleanedTraits : ['自成一派'],
      description: input.description.trim() || `活跃于此地的群体「${trimmedName}」。`,
      attitudeNote: input.attitudeNote?.trim(),
      discoveredYear: nextSave.year,
      source: input.source ?? 'player',
      userEdited: input.userEdited ?? (input.source === 'player'),
    };
    const nextFactions = nextSave.factions.includes(trimmedName)
      ? nextSave.factions
      : [...nextSave.factions, trimmedName];
    nextSave = {
      ...nextSave,
      factions: nextFactions,
      groupCards: [...existingCards, card],
    };
    nextSave = appendEventLog(nextSave, {
      type: 'group_card_discovered',
      locationId: card.locationId,
      summary: `收录群体特征卡【${card.name}】（特征：${card.sharedTraits.join('、')}）`,
    });
  }

  return { save: nextSave, card };
}

export function deleteGroupCard(save: WorldSave, cardId: string): WorldSave {
  const existing = (save.groupCards ?? []).find((g) => g.id === cardId);
  if (!existing) return save;

  const nextSave: WorldSave = {
    ...save,
    groupCards: (save.groupCards ?? []).filter((g) => g.id !== cardId),
  };
  return appendEventLog(nextSave, {
    type: 'group_card_deleted',
    summary: `移除群体特征卡【${existing.name}】`,
  });
}

export interface TraitCardUpsertInput {
  id?: string;
  name: string;
  characterId?: string;
  characterName?: string;
  summary: string;
  behaviorGuide: string;
  source?: PersonalTraitCard['source'];
  userEdited?: boolean;
}

export function upsertTraitCard(
  save: WorldSave,
  input: TraitCardUpsertInput,
): { save: WorldSave; card: PersonalTraitCard } {
  const existingCards = save.traitCards ?? [];
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('个人特质名称不能为空。');
  }

  const targetChar = input.characterId ? save.characters[input.characterId] : undefined;
  const resolvedCharName = input.characterName ?? targetChar?.name;

  const existingIdx = input.id
    ? existingCards.findIndex((t) => t.id === input.id)
    : existingCards.findIndex(
        (t) => t.name === trimmedName && (t.characterId ?? '') === (input.characterId ?? ''),
      );

  let nextSave = save;
  let card: PersonalTraitCard;

  if (existingIdx !== -1) {
    const prev = existingCards[existingIdx];
    card = {
      ...prev,
      name: trimmedName,
      characterId: input.characterId ?? prev.characterId,
      characterName: resolvedCharName ?? prev.characterName,
      summary: input.summary.trim() || prev.summary,
      behaviorGuide: input.behaviorGuide.trim() || prev.behaviorGuide,
      source: input.source ?? prev.source,
      userEdited: input.userEdited ?? prev.userEdited,
    };
    const nextCards = [...existingCards];
    nextCards[existingIdx] = card;
    nextSave = { ...nextSave, traitCards: nextCards };

    // If trait was renamed and bound to a character, update character.traits too
    if (targetChar && prev.name !== trimmedName) {
      const nextTraits = targetChar.traits.map((t) => (t === prev.name ? trimmedName : t));
      if (!nextTraits.includes(trimmedName)) nextTraits.push(trimmedName);
      nextSave = {
        ...nextSave,
        characters: {
          ...nextSave.characters,
          [targetChar.id]: { ...targetChar, traits: nextTraits.slice(0, 5) },
        },
      };
    }

    nextSave = appendEventLog(nextSave, {
      type: 'trait_card_updated',
      actorId: card.characterId,
      summary: `更新个人特质卡【${card.name}】${card.characterName ? `（${card.characterName}）` : ''}`,
    });
  } else {
    const alloc = allocateId(nextSave, 'trt');
    nextSave = alloc.save;
    const defaults = buildDefaultTraitCardContent(trimmedName, resolvedCharName);
    card = {
      id: alloc.id,
      name: trimmedName,
      characterId: input.characterId,
      characterName: resolvedCharName,
      summary: input.summary.trim() || defaults.summary,
      behaviorGuide: input.behaviorGuide.trim() || defaults.behaviorGuide,
      discoveredYear: nextSave.year,
      source: input.source ?? 'player',
      userEdited: input.userEdited ?? (input.source === 'player'),
    };
    nextSave = {
      ...nextSave,
      traitCards: [...existingCards, card],
    };

    // Sync onto character.traits if bound to a specific character
    if (targetChar && !targetChar.traits.includes(trimmedName)) {
      nextSave = {
        ...nextSave,
        characters: {
          ...nextSave.characters,
          [targetChar.id]: {
            ...targetChar,
            traits: [...targetChar.traits, trimmedName].slice(0, 5),
          },
        },
      };
    }

    nextSave = appendEventLog(nextSave, {
      type: 'trait_card_discovered',
      actorId: card.characterId,
      summary: `收录个人特质卡【${card.name}】${card.characterName ? `（${card.characterName}）` : ''}`,
    });
  }

  return { save: nextSave, card };
}

export function deleteTraitCard(save: WorldSave, cardId: string): WorldSave {
  const existing = (save.traitCards ?? []).find((t) => t.id === cardId);
  if (!existing) return save;

  const nextSave: WorldSave = {
    ...save,
    traitCards: (save.traitCards ?? []).filter((t) => t.id !== cardId),
  };
  return appendEventLog(nextSave, {
    type: 'trait_card_deleted',
    actorId: existing.characterId,
    summary: `移除个人特质卡【${existing.name}】`,
  });
}

export function updateStoryDirectives(
  save: WorldSave,
  patch: Partial<StoryDirectives>,
): WorldSave {
  const prev: StoryDirectives = save.storyDirectives ?? {
    longBackground: '',
    collectiveEthos: '',
    commonTraits: [],
  };
  const nextDirectives: StoryDirectives = {
    ...prev,
    ...patch,
    commonTraits: patch.commonTraits
      ? Array.from(new Set(patch.commonTraits.map((t) => t.trim()).filter(Boolean))).slice(0, 8)
      : prev.commonTraits,
  };
  const nextSave: WorldSave = {
    ...save,
    storyDirectives: nextDirectives,
  };
  return appendEventLog(nextSave, {
    type: 'story_directives_updated',
    summary: '更新世界背景与故事走向设定',
  });
}

export function ensureCharacterTraitCards(
  save: WorldSave,
  characterId: string,
  source: PersonalTraitCard['source'] = 'encounter',
): WorldSave {
  const char = save.characters[characterId];
  if (!char) return save;

  let nextSave = save;
  for (const traitName of char.traits) {
    const exists = (nextSave.traitCards ?? []).some(
      (t) => t.name === traitName && (t.characterId === char.id || !t.characterId),
    );
    if (!exists) {
      const defaults = buildDefaultTraitCardContent(traitName, char.name);
      nextSave = upsertTraitCard(nextSave, {
        name: traitName,
        characterId: char.id,
        characterName: char.name,
        summary: defaults.summary,
        behaviorGuide: defaults.behaviorGuide,
        source,
      }).save;
    }
  }
  return nextSave;
}

/**
 * Deterministically discovers a new regional/wilderness group card + local personal trait card
 * when arriving at a location that does not yet have an encounter group card.
 */
export function discoverEncounterGroupCard(
  save: WorldSave,
  locationId: string,
): { save: WorldSave; groupCard: GroupCard | null; traitCard: PersonalTraitCard | null } {
  const loc = save.map.locations.find((l) => l.id === locationId);
  if (!loc) return { save, groupCard: null, traitCard: null };

  const existingGroups = save.groupCards ?? [];
  const alreadyHasEncounterHere = existingGroups.some(
    (g) => g.locationId === locationId && g.source !== 'world_setup',
  );
  if (alreadyHasEncounterHere) {
    return { save, groupCard: null, traitCard: null };
  }

  const existingNames = new Set(existingGroups.map((g) => g.name));
  const candidates = ENCOUNTER_GROUP_TEMPLATES.filter(
    (tpl) => tpl.locationKinds.includes(loc.kind) && !existingNames.has(tpl.name),
  );
  if (candidates.length === 0) {
    return { save, groupCard: null, traitCard: null };
  }

  const [chosen, nextRng] = pickOne(save.rngState, candidates);
  let nextSave: WorldSave = { ...save, rngState: nextRng };

  const groupRes = upsertGroupCard(nextSave, {
    name: `${loc.name}${chosen.name}`,
    locationId: loc.id,
    locationName: loc.name,
    sharedTraits: chosen.sharedTraits,
    description: chosen.description,
    attitudeNote: chosen.attitudeNote,
    source: 'encounter',
  });
  nextSave = groupRes.save;

  // Bind a local alive NPC to this newly discovered group & grant a matching personal trait card
  const localNpc = Object.values(nextSave.characters).find(
    (c) => c.status === 'alive' && !c.isPlayerControlled && c.locationId === loc.id,
  );
  let traitCard: PersonalTraitCard | null = null;
  if (localNpc) {
    const nextGroupIds = Array.from(new Set([...(localNpc.groupIds ?? []), groupRes.card.id]));
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [localNpc.id]: {
          ...localNpc,
          groupIds: nextGroupIds,
        },
      },
    };
    const traitRes = upsertTraitCard(nextSave, {
      name: chosen.personalTraitName,
      characterId: localNpc.id,
      characterName: localNpc.name,
      summary: chosen.personalTraitSummary,
      behaviorGuide: chosen.personalTraitGuide,
      source: 'encounter',
    });
    nextSave = traitRes.save;
    traitCard = traitRes.card;
  } else {
    const traitRes = upsertTraitCard(nextSave, {
      name: chosen.personalTraitName,
      summary: chosen.personalTraitSummary,
      behaviorGuide: chosen.personalTraitGuide,
      source: 'encounter',
    });
    nextSave = traitRes.save;
    traitCard = traitRes.card;
  }

  nextSave = appendNarrative(
    nextSave,
    'event',
    `【发现新群体与特质卡片】你在${loc.name}结识了新群体「${groupRes.card.name}」（共同特征：${groupRes.card.sharedTraits.join('、')}），并收录个人特质「${traitCard.name}」。可在顶部「世界书 / 卡片」查看或修改。`,
  );

  return { save: nextSave, groupCard: groupRes.card, traitCard };
}

const keyNpcBlueprintSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(20),
  gender: z.enum(['male', 'female']),
  age: z.number().int().min(14).max(90),
  socialClass: z.enum(['destitute', 'peasant', 'artisan', 'scholar', 'merchant', 'gentry']),
  occupation: z.string().min(1).max(20),
  locationHint: z.enum(['city', 'town', 'village']),
  appearance: z.string().max(80).default('面目清癯，衣衫整洁'),
  traits: z.array(z.string().min(1).max(16)).max(4).default(['沉稳']),
  goal: z.string().max(80).default('在此世立足图存'),
  secret: z.string().max(100).default('藏着一桩不愿提及的旧事'),
  groupName: z.string().max(24).optional(),
});

const initialGroupBlueprintSchema = z.object({
  name: z.string().min(1).max(24),
  sharedTraits: z.array(z.string().min(1).max(16)).min(1).max(6),
  description: z.string().max(240).optional(),
  attitudeNote: z.string().max(120).optional(),
  locationHint: z.enum(['city', 'town', 'village', 'all']).optional(),
});

const worldBlueprintSchema = z.object({
  blueprintVersion: z.number().int().default(1),
  premise: z.string().default(''),
  longBackground: z.string().optional(),
  dynastyName: z.string().optional(),
  factions: z.string().optional(),
  customs: z.string().optional(),
  collectiveEthos: z.string().optional(),
  initialGroups: z.array(initialGroupBlueprintSchema).max(12).optional(),
  commonTraits: z.array(z.string()).optional(),
  toneOverride: z.string().optional(),
  centralConflict: z.string().optional(),
  narrativeTaboos: z.string().optional(),
  keyNpcs: z.array(keyNpcBlueprintSchema).max(6).optional(),
  rumors: z.array(z.string()).max(4).optional(),
});

export function exportWorldBlueprintJson(input: CustomWorldInput): string {
  return JSON.stringify(
    {
      blueprintVersion: 1,
      ...input,
    },
    null,
    2,
  );
}

export function parseWorldBlueprintJson(jsonText: string): CustomWorldInput {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('设定模板不是有效的 JSON 文件。');
  }
  const parsed = worldBlueprintSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`设定模板校验失败（${issue?.path.join('.') || '根节点'}）：${issue?.message}`);
  }
  const d = parsed.data;
  return {
    premise: d.premise,
    longBackground: d.longBackground,
    dynastyName: d.dynastyName,
    factions: d.factions,
    customs: d.customs,
    collectiveEthos: d.collectiveEthos,
    initialGroups: d.initialGroups as InitialGroupInput[] | undefined,
    commonTraits: d.commonTraits,
    toneOverride: d.toneOverride,
    centralConflict: d.centralConflict,
    narrativeTaboos: d.narrativeTaboos,
    keyNpcs: d.keyNpcs as KeyNpcInput[] | undefined,
    rumors: d.rumors,
  };
}
