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
import {
  createEmptySkills,
  createGeneratedNpc,
  generateNpcName,
  promoteMinorCharacterToAdult,
} from './worldGen';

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
    startLocationId?: string;
  },
): WorldSave {
  let nextSave = save;
  let r = nextSave.rngState;

  const settlements = nextSave.map.locations.filter((l) => l.kind !== 'wilderness');
  let homeLoc = settlements[0] ?? nextSave.map.locations[0];
  if (options?.startLocationId) {
    const pickedLoc = nextSave.map.locations.find((l) => l.id === options.startLocationId);
    if (pickedLoc) {
      homeLoc = pickedLoc;
      if (!pickedLoc.discovered) {
        nextSave = {
          ...nextSave,
          map: {
            ...nextSave.map,
            locations: nextSave.map.locations.map((l) =>
              l.id === pickedLoc.id ? { ...l, discovered: true } : l,
            ),
          },
        };
      }
    }
  } else if (options?.isReincarnation && options.predecessorId) {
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
      ...(siblingNpc ? [{ targetId: siblingNpc.id, type: 'child' as const, affinity: 70 }] : []),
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
      ...(siblingNpc ? [{ targetId: siblingNpc.id, type: 'child' as const, affinity: 75 }] : []),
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
    passingYearsPrompt: undefined,
    pendingWishChoices: undefined,
    activeTroubleCrisis: undefined,
    knownSecretNpcIds: undefined,
    combatState: undefined,
    clocks: [],
    lastResolvedRoll: undefined,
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
    ? state.pendingChoiceOptions?.find((o) => o.id === choiceId)?.label ??
      pack.infancyChoices.flatMap((c) => c.options).find((o) => o.id === choiceId)?.label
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

  // Build 2~3 candidate wishes tailored to infancy flags & predecessor legacy (candidate #0 set as default)
  const flagMatched = pack.wishTemplates.filter((w) => w.triggerFlag && state.flags.includes(w.triggerFlag));
  const predecessorWish =
    save.biographies.length > 0
      ? pack.wishTemplates.find((w) => w.kind === 'relic' || w.kind === 'avenge')
      : undefined;
  const candidatePool = [
    ...flagMatched,
    ...(predecessorWish ? [predecessorWish] : []),
    ...pack.wishTemplates,
  ];
  const uniqueTpls: typeof pack.wishTemplates = [];
  const seenWishIds = new Set<string>();
  for (const tpl of candidatePool) {
    if (seenWishIds.has(tpl.id)) continue;
    seenWishIds.add(tpl.id);
    uniqueTpls.push(tpl);
    if (uniqueTpls.length >= 3) break;
  }
  const candidateWishes: Wish[] = [];
  for (const tpl of uniqueTpls) {
    const wishAlloc = allocateId(nextSave, 'wish');
    nextSave = wishAlloc.save;
    candidateWishes.push({
      id: wishAlloc.id,
      title: tpl.title,
      description: tpl.description,
      kind: tpl.kind,
      targetAmount: tpl.targetAmount,
      completed: false,
    });
  }
  const lastLife = nextSave.biographies.at(-1);
  const previous = lastLife && nextSave.characters[lastLife.characterId]?.wish;
  if (lastLife && previous?.kind === 'find_kin' && !previous.completed && previous.search) {
    // Keep the old identity and leads, but let the new protagonist decline the thread.
    const index = candidateWishes.findIndex(w => w.kind === 'find_kin');
    const [replaced] = candidateWishes.splice(index < 0 ? -1 : index, 1);
    candidateWishes.unshift({
      ...previous,
      id: replaced.id,
      title: `续寻亲人 · ${previous.search.name}`,
      description: `循着${lastLife.name}留下的线索，继续查访${previous.search.name}的下落。`,
    });
  }
  const wish = candidateWishes[0];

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

  // Graduate any non-PC characters (such as older sibling or prior-gen children) who reached adulthood during infancy
  const updatedChars: Record<string, Character> = {
    ...nextSave.characters,
    [pc.id]: adultPc,
  };
  let promoRng = nextSave.rngState;
  for (const ch of Object.values(updatedChars)) {
    if (
      ch.id !== pc.id &&
      ch.status === 'alive' &&
      ch.occupation === '幼童' &&
      nextSave.year - ch.birthYear >= BASELINE.adulthoodAge
    ) {
      const grad = promoteMinorCharacterToAdult(ch, pack, promoRng, nextSave.eventLog);
      updatedChars[ch.id] = grad.character;
      promoRng = grad.rng;
    }
  }

  nextSave = {
    ...nextSave,
    rngState: promoRng,
    phase: 'adult',
    infancyState: undefined,
    pendingWishChoices: candidateWishes.length > 1 ? candidateWishes : undefined,
    characters: updatedChars,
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
  decision: 'accept' | 'reroll' | 'shift_tier' | 'push',
  pack: EraPack,
): { save: WorldSave; roundSummary: InfancyRoundResult } {
  if (save.phase !== 'infancy' || !save.infancyState) {
    throw new Error('当前不在婴儿期。');
  }
  const { save: afterResolve, resolved } = resolvePendingRoll(save, rollId, decision);
  const domain = (resolved.context.domain as WorldDomain) ?? 'weather';
  const state = afterResolve.infancyState!;
  const drawPhase = state.isReincarnation || state.quickEchoUsed ? 'reincarnation' : 'infancy';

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

export function startQuickPredecessorEcho(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'infancy' || !save.infancyState) {
    throw new Error('当前不在婴儿期，无法开启前世回响速览。');
  }
  if (save.generation < 2) {
    throw new Error('仅第二世及以上可开启「1 轮前世回响」速览。');
  }
  if (save.pendingRoll !== null) {
    throw new Error('请先确认当前待决掷骰。');
  }
  const state = save.infancyState;
  if (state.round > 1 || state.quickEchoUsed) {
    throw new Error('幼年期已推进，不可再切换为前世回响速览。');
  }

  const pc = save.characters[save.activeCharacterId];
  const yearsSkipped = Math.max(0, (state.totalRounds - 1) * BASELINE.yearsPerInfancyRound);
  const [wealthShift, nextRng] = nextInt(save.rngState, -1, 1);
  const nextWealth = Math.max(1, Math.min(5, state.familyWealth + wealthShift));
  const nextYear = save.year + yearsSkipped;

  const predChar = state.predecessorId ? save.characters[state.predecessorId] : undefined;
  const latestBio = save.biographies[save.biographies.length - 1];
  const predName = predChar?.name ?? latestBio?.name ?? '前世故人';
  const latestLegend = save.legends[save.legends.length - 1];
  const latestTrace = save.traces[save.traces.length - 1];

  const echoOptions: Array<{ id: string; label: string; domain: WorldDomain }> = [
    {
      id: 'echo_legend',
      label: latestLegend
        ? `听闻乡里传颂「${latestLegend.title}」（前世传说）`
        : `听闻前人【${predName}】的旧闻传说`,
      domain: 'weather',
    },
    {
      id: 'echo_trace',
      label: latestTrace
        ? `随长辈途经【${latestTrace.ownerName}】旧年留痕处`
        : `随长辈踏青寻访前人旧迹`,
      domain: 'wildlife',
    },
    {
      id: 'echo_kin',
      label: `旁听前人【${predName}】故旧亲邻议论世道`,
      domain: 'war',
    },
  ];

  const wealthNote =
    wealthShift > 0
      ? '这些年家计颇有起色'
      : wealthShift < 0
        ? '这些年家境略显吃紧'
        : '这些年家道尚算平稳';
  const summaryLine = `${nextYear}年（${yearsSkipped} 岁）：光阴飞逝，${wealthNote}；前世余韵正悄然触及你的少年时节。`;
  const homeName = save.map.locations.find((l) => l.id === pc?.homeLocationId)?.name ?? '乡里';
  const roundText = `【1 轮前世回响】你在${homeName}转眼长至 ${yearsSkipped} 岁（${wealthNote}）。虽然未再细历幼年诸事，但前人【${predName}】留在世间的传说、故亲与留痕却在此时与你相逢。择一桩前世回响掷骰，便可定下少年气象并直接成年立身。`;

  let nextSave: WorldSave = {
    ...save,
    rngState: nextRng,
    year: nextYear,
    infancyState: {
      ...state,
      round: state.totalRounds,
      familyWealth: nextWealth,
      quickEchoUsed: true,
      highlights: [...state.highlights, summaryLine],
      lastRoundText: roundText,
      pendingChoicePrompt: '择一桩前世回响掷骰，定下少年气象并直接成年：',
      pendingChoiceOptions: echoOptions,
    },
  };

  // Ensure pack is referenced cleanly (kept in signature for consistency with infancy APIs)
  void pack;

  nextSave = appendEventLog(nextSave, {
    type: 'infancy_quick_echo',
    actorId: save.activeCharacterId,
    locationId: pc?.locationId,
    summary: `开启「1 轮前世回响」速览，越过 ${yearsSkipped} 载直入少年定局`,
    payload: { yearsSkipped, predecessorName: predName, wealthShift },
  });
  return appendNarrative(nextSave, 'narration', roundText);
}

export function skipInfancy(
  save: WorldSave,
  pack: EraPack,
  opts?: { allowGen1?: boolean },
): WorldSave {
  if (save.phase !== 'infancy' || !save.infancyState) {
    throw new Error('当前不在婴儿期，无法跳过。');
  }
  if (save.generation < 2 && !opts?.allowGen1) {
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

export function chooseAdultWish(
  save: WorldSave,
  wishId: string,
  customTitle?: string,
  customDescription?: string,
): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || save.phase !== 'adult') {
    throw new Error('当前阶段无法择定此生心愿。');
  }
  if (pc.wish?.completed) throw new Error('此生心愿已达成。');
  const choices = save.pendingWishChoices ?? [];
  const chosen = choices.find((w) => w.id === wishId);
  if (!chosen) {
    throw new Error(`找不到候补心愿：${wishId}`);
  }
  const finalWish: Wish = {
    ...chosen,
    title: customTitle?.trim().slice(0, 24) || chosen.title,
    description: customDescription?.trim().slice(0, 90) || chosen.description,
  };
  let nextSave: WorldSave = {
    ...save,
    pendingWishChoices: undefined,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        wish: finalWish,
        goal: finalWish.title,
      },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'wish_chosen',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `立下此生心愿：【${finalWish.title}】`,
    payload: { wishId: finalWish.id, kind: finalWish.kind },
  });
  return appendNarrative(
    nextSave,
    'event',
    `【立志成行】你定下此生心愿「${finalWish.title}」——${finalWish.description}`,
  );
}
