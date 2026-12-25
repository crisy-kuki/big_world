import type {
  AttributeKey,
  Attributes,
  BackgroundCard,
  Character,
  Gender,
  Item,
  SkillKey,
  SocialClass,
  Wish,
} from '@/types/character';
import type { EraPack } from '@/types/era';
import type { ResolvedRoll, WorldDomain, WorldSave } from '@/types/world';
import {
  BASELINE,
  computeMaxHp,
  DOMAIN_LABELS,
  SOCIAL_CLASS_LABELS,
  STARTING_MONEY_BY_CLASS,
} from './constants';
import { resolvePendingRoll, startSkillCheck } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { nextInt, pickOne, pickWeighted } from './prng';
import { applyWorldEventEffects, drawWorldEvent } from './worldDice';
import { createEmptySkills, createGeneratedNpc, generateNpcName } from './worldGen';

export interface InfancyRoundResult {
  round: number;
  domain: WorldDomain;
  resolved: ResolvedRoll;
  eventTitle: string;
  eventText: string;
  sideShiftText?: string;
  becameAdult: boolean;
}

const DOMAIN_ATTR: Record<WorldDomain, AttributeKey> = {
  weather: 'mind',
  war: 'charm',
  wildlife: 'agility',
  health: 'physique',
};

const WEALTH_BY_CLASS: Record<SocialClass, number> = {
  destitute: 1,
  peasant: 2,
  artisan: 3,
  scholar: 3,
  merchant: 4,
  gentry: 5,
};

export function spawnNewborn(
  save: WorldSave,
  pack: EraPack,
  options?: {
    isReincarnation?: boolean;
    predecessorId?: string;
    carriedFatePoints?: number;
  },
): WorldSave {
  let nextSave = save;
  let r = nextSave.rngState;

  const settlements = nextSave.map.locations.filter((l) => l.kind !== 'wilderness');
  let homeLoc = settlements[0];
  if (options?.isReincarnation && options.predecessorId) {
    const pred = nextSave.characters[options.predecessorId];
    const [sameTownRoll, r1] = nextInt(r, 0, 1);
    r = r1;
    if (pred && sameTownRoll === 0) {
      homeLoc = settlements.find((l) => l.id === pred.homeLocationId) ?? settlements[0];
    } else {
      [homeLoc, r] = pickOne(r, settlements);
    }
  } else {
    [homeLoc, r] = pickOne(r, settlements);
  }

  let socialClass: SocialClass;
  [socialClass, r] = pickWeighted<SocialClass>(r, [
    { item: 'destitute', weight: 18 },
    { item: 'peasant', weight: 38 },
    { item: 'artisan', weight: 22 },
    { item: 'scholar', weight: 12 },
    { item: 'merchant', weight: 10 },
  ]);

  let surname: string;
  [surname, r] = pickOne(r, pack.surnames);
  let genderRoll: number;
  [genderRoll, r] = nextInt(r, 0, 1);
  const gender: Gender = genderRoll === 0 ? 'male' : 'female';
  const named = generateNpcName(pack, gender, r, surname);
  r = named.rng;

  // Create parents & optional sibling as real full NPCs
  nextSave = { ...nextSave, rngState: r };
  const fatherAlloc = allocateId(nextSave, 'npc');
  nextSave = fatherAlloc.save;
  const fatherCreated = createGeneratedNpc(fatherAlloc.id, pack, nextSave.year, homeLoc.id, nextSave.rngState, {
    surname,
    gender: 'male',
    age: 26,
    socialClass,
    depth: 'full',
  });
  nextSave = { ...nextSave, rngState: fatherCreated.rng };

  const motherAlloc = allocateId(nextSave, 'npc');
  nextSave = motherAlloc.save;
  const motherCreated = createGeneratedNpc(motherAlloc.id, pack, nextSave.year, homeLoc.id, nextSave.rngState, {
    gender: 'female',
    age: 24,
    socialClass,
    depth: 'full',
  });
  nextSave = { ...nextSave, rngState: motherCreated.rng };

  const [hasSiblingRoll, rSib] = nextInt(nextSave.rngState, 0, 1);
  nextSave = { ...nextSave, rngState: rSib };
  let siblingNpc: Character | undefined;
  if (hasSiblingRoll === 1) {
    const sibAlloc = allocateId(nextSave, 'npc');
    nextSave = sibAlloc.save;
    const sibCreated = createGeneratedNpc(sibAlloc.id, pack, nextSave.year, homeLoc.id, nextSave.rngState, {
      surname,
      age: 3,
      socialClass,
      depth: 'full',
    });
    siblingNpc = sibCreated.npc;
    nextSave = { ...nextSave, rngState: sibCreated.rng };
  }

  const pcAlloc = allocateId(nextSave, 'pc');
  nextSave = pcAlloc.save;
  const pcId = pcAlloc.id;

  // Roll mild starting attributes (-1..+2)
  r = nextSave.rngState;
  let physique: number;
  let agility: number;
  let mind: number;
  let charm: number;
  [physique, r] = nextInt(r, 0, 2);
  [agility, r] = nextInt(r, 0, 2);
  [mind, r] = nextInt(r, 0, 2);
  [charm, r] = nextInt(r, 0, 2);
  if (socialClass === 'scholar') mind = Math.min(3, mind + 1);
  if (socialClass === 'merchant') charm = Math.min(3, charm + 1);
  if (socialClass === 'peasant') physique = Math.min(3, physique + 1);

  const attributes: Attributes = { physique, agility, mind, charm };
  const maxHp = computeMaxHp(physique, []);

  let appearance: string;
  let trait1: string;
  let trait2: string;
  [appearance, r] = pickOne(r, pack.appearances);
  const classTraits =
    pack.traitsByClass?.[socialClass] && pack.traitsByClass[socialClass].length > 0
      ? pack.traitsByClass[socialClass]
      : pack.traits;
  [trait1, r] = pickOne(r, classTraits);
  const secondClassPool = classTraits.filter((t) => t !== trait1);
  [trait2, r] = pickOne(r, secondClassPool.length > 0 ? secondClassPool : classTraits);

  const generation = nextSave.generation + 1;
  const fatePoints = Math.min(
    BASELINE.maxFatePoints,
    options?.carriedFatePoints !== undefined
      ? Math.min(BASELINE.reincarnateFateCap, options.carriedFatePoints)
      : BASELINE.startingFatePoints,
  );

  const father: Character = {
    ...fatherCreated.npc,
    family: {
      ...fatherCreated.npc.family,
      spouseId: motherCreated.npc.id,
      childIds: siblingNpc ? [siblingNpc.id, pcId] : [pcId],
    },
    relationships: [
      { targetId: motherCreated.npc.id, type: 'spouse', affinity: 70 },
      { targetId: pcId, type: 'child', affinity: 75 },
    ],
  };

  const mother: Character = {
    ...motherCreated.npc,
    family: {
      ...motherCreated.npc.family,
      spouseId: father.id,
      childIds: siblingNpc ? [siblingNpc.id, pcId] : [pcId],
    },
    relationships: [
      { targetId: father.id, type: 'spouse', affinity: 70 },
      { targetId: pcId, type: 'child', affinity: 80 },
    ],
  };

  const pcRelationships: Character['relationships'] = [
    { targetId: father.id, type: 'parent', affinity: 75 },
    { targetId: mother.id, type: 'parent', affinity: 80 },
  ];

  const updatedChars: Record<string, Character> = {
    ...nextSave.characters,
    [father.id]: father,
    [mother.id]: mother,
  };

  // Clear previous player control flag
  for (const id of Object.keys(updatedChars)) {
    if (updatedChars[id].isPlayerControlled) {
      updatedChars[id] = { ...updatedChars[id], isPlayerControlled: false };
    }
  }

  if (siblingNpc) {
    const sibling: Character = {
      ...siblingNpc,
      family: {
        parentIds: [father.id, mother.id],
        siblingIds: [pcId],
        childIds: [],
      },
      relationships: [
        { targetId: pcId, type: 'sibling', affinity: 65 },
        { targetId: father.id, type: 'parent', affinity: 70 },
        { targetId: mother.id, type: 'parent', affinity: 70 },
      ],
    };
    updatedChars[sibling.id] = sibling;
    pcRelationships.push({ targetId: sibling.id, type: 'sibling', affinity: 65 });
  }

  const newborn: Character = {
    id: pcId,
    name: named.name,
    gender,
    birthYear: nextSave.year,
    appearance,
    family: {
      parentIds: [father.id, mother.id],
      siblingIds: siblingNpc ? [siblingNpc.id] : [],
      childIds: [],
    },
    socialClass,
    homeLocationId: homeLoc.id,
    locationId: homeLoc.id,
    occupation: '幼童',
    attributes,
    skills: createEmptySkills(),
    skillProgress: {},
    hp: maxHp,
    maxHp,
    conditions: [],
    traits: trait1 === trait2 ? [trait1] : [trait1, trait2],
    goal: '平安长大',
    secret: '尚无城府',
    relationships: pcRelationships,
    inventory: [],
    money: 0,
    reputation: 0,
    fatePoints,
    status: 'alive',
    depth: 'full',
    isPlayerControlled: true,
    generation,
  };

  updatedChars[pcId] = newborn;

  const updatedMap = {
    ...nextSave.map,
    locations: nextSave.map.locations.map((loc) =>
      loc.id === homeLoc.id ? { ...loc, discovered: true } : loc,
    ),
  };

  const introText = `${nextSave.year}年，你降生于${homeLoc.name}一户${SOCIAL_CLASS_LABELS[socialClass]}人家，取名「${newborn.name}」。父${father.name}（${father.occupation}），母${mother.name}（${mother.occupation}）${siblingNpc ? `，家中尚有一位兄姊${siblingNpc.name}` : ''}。`;

  nextSave = {
    ...nextSave,
    rngState: r,
    generation,
    phase: 'infancy',
    pendingRoll: null,
    activeCharacterId: pcId,
    map: updatedMap,
    characters: updatedChars,
    infancyState: {
      round: 1,
      totalRounds: BASELINE.infancyRounds,
      familyWealth: WEALTH_BY_CLASS[socialClass],
      flags: [],
      highlights: [`${nextSave.year}年：生于${homeLoc.name}${SOCIAL_CLASS_LABELS[socialClass]}人家`],
      isReincarnation: Boolean(options?.isReincarnation),
      predecessorId: options?.predecessorId,
      lastRoundText: introText,
    },
    deathSettlementState: undefined,
    aftermathState: undefined,
    passingYearsState: undefined,
    combatState: undefined,
  };

  nextSave = appendEventLog(nextSave, {
    type: 'character_born',
    actorId: pcId,
    locationId: homeLoc.id,
    summary: `第 ${generation} 世【${newborn.name}】生于${homeLoc.name}（${SOCIAL_CLASS_LABELS[socialClass]}）`,
    payload: { generation, socialClass, isReincarnation: Boolean(options?.isReincarnation) },
  });
  nextSave = appendNarrative(nextSave, 'narration', introText);
  return nextSave;
}

export function chooseInfancyDomain(
  save: WorldSave,
  domain: WorldDomain,
  pack: EraPack,
  choiceId?: string,
): WorldSave {
  if (save.phase !== 'infancy' || !save.infancyState) {
    throw new Error('当前不在婴儿期，无法进行婴儿期掷骰。');
  }
  if (save.pendingRoll !== null) {
    throw new Error('已有待确认的掷骰，请先处理。');
  }

  const state = save.infancyState;
  const flags = state.flags;
  let extraMod = state.familyWealth - 2; // wealth 1 -> -1, wealth 4 -> +2
  if (domain === 'health' && flags.includes('famine')) extraMod -= 2;
  if ((domain === 'war' || domain === 'weather') && flags.includes('war_conscription')) extraMod -= 1;
  if (save.chaos === 'chaotic') extraMod -= 1;

  const choiceNote = choiceId
    ? pack.infancyChoices
        .flatMap((c) => c.options)
        .find((o) => o.id === choiceId)?.label
    : undefined;

  return startSkillCheck(save, {
    purpose: 'infancy',
    label: `第 ${state.round} 轮 · ${DOMAIN_LABELS[domain]}${choiceNote ? `（${choiceNote}）` : ''}`,
    actorId: save.activeCharacterId,
    attribute: DOMAIN_ATTR[domain],
    difficulty: 'normal',
    extraModifier: extraMod,
    context: { domain, choiceId, round: state.round },
    preview: {
      crit_success: '大吉之兆：家道或体魄受益，早年顺遂。',
      success: '平顺度过：风波未及，渐长见识。',
      failure: '颇经波折：家境吃紧或留下隐患。',
      crit_failure: '大厄临头：环境剧变，留下旧伤或长远牵连（幼年不致死）。',
    },
  });
}

function finalizeAdulthood(save: WorldSave, pack: EraPack): WorldSave {
  const state = save.infancyState!;
  const pc = save.characters[save.activeCharacterId];
  let r = save.rngState;
  let nextSave = save;

  // Starting occupation from social class
  let occupation: string;
  [occupation, r] = pickOne(r, pack.occupationsByClass[pc.socialClass]);

  // Starter skills (2~3 ranks)
  const skills = { ...pc.skills };
  const classSkills: Record<SocialClass, SkillKey[]> = {
    destitute: ['survival', 'stealth', 'perception'],
    peasant: ['survival', 'combat', 'craft'],
    artisan: ['craft', 'trade', 'perception'],
    scholar: ['lore', 'persuasion', 'medicine'],
    merchant: ['trade', 'persuasion', 'perception'],
    gentry: ['lore', 'persuasion', 'intimidate'],
  };
  for (const sk of classSkills[pc.socialClass].slice(0, 2)) {
    skills[sk] = Math.min(BASELINE.skillMax, skills[sk] + 1);
  }
  let bonusSkill: SkillKey;
  [bonusSkill, r] = pickOne(r, classSkills[pc.socialClass]);
  skills[bonusSkill] = Math.min(BASELINE.skillMax, Math.max(1, skills[bonusSkill]));

  // Heirloom item
  let heirloomTemplate: Omit<Item, 'id'>;
  [heirloomTemplate, r] = pickOne(r, pack.heirlooms);
  nextSave = { ...nextSave, rngState: r };
  const itemAlloc = allocateId(nextSave, 'item');
  nextSave = itemAlloc.save;
  const heirloom: Item = {
    id: itemAlloc.id,
    ...heirloomTemplate,
    originCharacterId: pc.id,
  };

  // Starting money scaled by class & final familyWealth
  const baseMoney = STARTING_MONEY_BY_CLASS[pc.socialClass];
  const money = Math.max(15, baseMoney + (state.familyWealth - 2) * 20);

  // Pick a Wish driven by infancy flags first
  const flagWish = pack.wishTemplates.find((w) => w.triggerFlag && state.flags.includes(w.triggerFlag));
  let wishTpl = flagWish;
  if (!wishTpl) {
    [wishTpl, r] = pickOne(nextSave.rngState, pack.wishTemplates);
    nextSave = { ...nextSave, rngState: r };
  }
  const wishAlloc = allocateId(nextSave, 'wish');
  nextSave = wishAlloc.save;
  const wish: Wish = {
    id: wishAlloc.id,
    title: wishTpl.title,
    description: wishTpl.description,
    kind: wishTpl.kind,
    targetAmount: wishTpl.targetAmount,
    targetNpcId: pc.family.parentIds[0],
    completed: false,
  };

  const closeNpcIds = [...pc.family.parentIds, ...pc.family.siblingIds].filter(
    (id) => nextSave.characters[id]?.status === 'alive',
  );
  const homeName = nextSave.map.locations.find((l) => l.id === pc.homeLocationId)?.name ?? '故乡';
  const maxHp = computeMaxHp(pc.attributes.physique, pc.conditions);

  const backgroundCard: BackgroundCard = {
    title: `${homeName}${SOCIAL_CLASS_LABELS[pc.socialClass]}出身`,
    originSummary: `生于${pc.birthYear}年${homeName}${SOCIAL_CLASS_LABELS[pc.socialClass]}之家，如今已满 ${BASELINE.adulthoodAge} 岁，以「${occupation}」营生。`,
    childhoodHighlights: state.highlights,
    closeNpcIds,
    starterNote:
      pc.conditions.length > 0
        ? `携旧物「${heirloom.name}」，身带「${pc.conditions[0].name}」踏入世间。`
        : `携旧物「${heirloom.name}」，筋骨康健，初入世间。`,
  };

  const adultPc: Character = {
    ...pc,
    occupation,
    skills,
    maxHp,
    hp: maxHp,
    money: pc.money + money,
    inventory: [...pc.inventory, heirloom],
    wish,
    goal: wish.title,
    backgroundCard,
  };

  nextSave = {
    ...nextSave,
    phase: 'adult',
    infancyState: undefined,
    characters: {
      ...nextSave.characters,
      [pc.id]: adultPc,
    },
  };

  const adultMsg = `【成年立身】光阴似箭，${adultPc.name}已满 ${BASELINE.adulthoodAge} 岁。身世：${backgroundCard.title}；心愿：「${wish.title}」。你可以查看地图与告示，或与乡邻亲友攀谈以开启行迹。`;
  nextSave = appendEventLog(nextSave, {
    type: 'came_of_age',
    actorId: adultPc.id,
    locationId: adultPc.locationId,
    summary: `【${adultPc.name}】成年（${occupation}），心愿：${wish.title}`,
  });
  nextSave = appendNarrative(nextSave, 'narration', adultMsg);

  return nextSave;
}

export function commitInfancyRoll(
  save: WorldSave,
  rollId: string,
  decision: 'accept' | 'reroll' | 'shift_tier',
  pack: EraPack,
): { save: WorldSave; roundSummary: InfancyRoundResult } {
  if (save.phase !== 'infancy' || !save.infancyState) {
    throw new Error('当前不在婴儿期。');
  }
  const { save: afterResolve, resolved } = resolvePendingRoll(save, rollId, decision);
  const domain = (resolved.context.domain as WorldDomain) ?? 'weather';
  const state = afterResolve.infancyState!;
  const drawPhase = state.isReincarnation ? 'reincarnation' : 'infancy';

  const drawn = drawWorldEvent(afterResolve, domain, resolved.tier, drawPhase, pack, state.flags);
  let nextSave = applyWorldEventEffects(drawn.save, drawn.event, afterResolve.activeCharacterId, 'infancy');

  // 25% chance an unpicked domain causes a small ambient ripple
  let sideShiftText: string | undefined;
  const [rippleRoll, r1] = nextInt(nextSave.rngState, 1, 4);
  nextSave = { ...nextSave, rngState: r1 };
  if (rippleRoll === 1) {
    const others = (['weather', 'war', 'wildlife', 'health'] as WorldDomain[]).filter((d) => d !== domain);
    const [otherDomain, r2] = pickOne(nextSave.rngState, others);
    nextSave = { ...nextSave, rngState: r2 };
    sideShiftText = `与此同时，未曾顾及的「${DOMAIN_LABELS[otherDomain]}」亦暗生微澜，乡间议论纷纷。`;
    nextSave = appendNarrative(nextSave, 'system', sideShiftText);
  }

  // Advance 4 years per infancy round
  const advancedYear = nextSave.year + BASELINE.yearsPerInfancyRound;
  nextSave = {
    ...nextSave,
    year: advancedYear,
  };

  const currentRound = state.round;
  const becameAdult = currentRound >= state.totalRounds;

  if (becameAdult) {
    nextSave = finalizeAdulthood(nextSave, pack);
  } else {
    const nextRound = currentRound + 1;
    const choicePrompt = pack.infancyChoices.find((c) => c.round === nextRound);
    nextSave = {
      ...nextSave,
      infancyState: {
        ...nextSave.infancyState!,
        round: nextRound,
        lastRoundText: `${drawn.event.text}${sideShiftText ? `\n${sideShiftText}` : ''}`,
        pendingChoicePrompt: choicePrompt?.prompt,
        pendingChoiceOptions: choicePrompt?.options,
      },
    };
  }

  return {
    save: nextSave,
    roundSummary: {
      round: currentRound,
      domain,
      resolved,
      eventTitle: drawn.event.title,
      eventText: drawn.event.text,
      sideShiftText,
      becameAdult,
    },
  };
}

export function skipInfancy(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'infancy' || !save.infancyState) {
    throw new Error('当前不在婴儿期，无法跳过。');
  }
  if (save.generation < 2) {
    throw new Error('第一世不可跳过婴儿期，从第二世起才可跳过。');
  }
  if (save.pendingRoll !== null) {
    throw new Error('请先确认当前待决掷骰再跳过。');
  }

  let nextSave = save;
  const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];

  while (nextSave.phase === 'infancy' && nextSave.infancyState) {
    const [domain, nextRng] = pickOne(nextSave.rngState, domains);
    nextSave = { ...nextSave, rngState: nextRng };
    nextSave = chooseInfancyDomain(nextSave, domain, pack);
    const rollId = nextSave.pendingRoll!.rollId;
    nextSave = commitInfancyRoll(nextSave, rollId, 'accept', pack).save;
  }

  return appendEventLog(nextSave, {
    type: 'infancy_skipped',
    actorId: nextSave.activeCharacterId,
    summary: '跳过婴儿期并自动结算身世卡。',
  });
}
