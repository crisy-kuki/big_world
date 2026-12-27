import type { Attributes, Character, Gender, Skills, SocialClass } from '@/types/character';
import type { EraPack, PresetBackground, WorldCreationConfig } from '@/types/era';
import type {
  Building,
  GroupCard,
  LocationNode,
  PersonalTraitCard,
  RoadEdge,
  RngState,
  StoryDirectives,
  WorldFact,
  WorldMap,
  WorldSave,
} from '@/types/world';
import {
  buildDefaultFactionGroupCard,
  buildDefaultTraitCardContent,
  groupMemberClassesForName,
} from './codexEngine';
import {
  BASELINE,
  CODEX_LIMITS,
  computeMaxHp,
  CURRENT_SCHEMA_VERSION,
  SOCIAL_CLASS_POWER,
  STARTING_MONEY_BY_CLASS,
} from './constants';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { createRng, nextInt, pickOne, pickWeighted } from './prng';

export function createEmptySkills(): Skills {
  return {
    combat: 0,
    stealth: 0,
    perception: 0,
    persuasion: 0,
    medicine: 0,
    survival: 0,
    lore: 0,
    craft: 0,
    trade: 0,
    intimidate: 0,
  };
}

function buildSettlementBuildings(locId: string, kind: LocationNode['kind']): Building[] {
  if (kind === 'city') {
    return [
      { id: `${locId}_yamen`, name: '州衙公堂', kind: 'yamen', x: 40, y: 36, w: 86, h: 52 },
      { id: `${locId}_market`, name: '东西市集', kind: 'market', x: 150, y: 40, w: 92, h: 52 },
      { id: `${locId}_inn`, name: '悦来客栈', kind: 'inn', x: 266, y: 40, w: 84, h: 52 },
      { id: `${locId}_clinic`, name: '回春医馆', kind: 'clinic', x: 54, y: 124, w: 84, h: 50 },
      { id: `${locId}_notice`, name: '悬赏告示牌', kind: 'notice', x: 174, y: 132, w: 72, h: 42 },
      { id: `${locId}_shrine`, name: '城隍旧庙', kind: 'shrine', x: 274, y: 124, w: 80, h: 50 },
    ];
  }
  if (kind === 'town') {
    return [
      { id: `${locId}_market`, name: '镇口集市', kind: 'market', x: 48, y: 44, w: 88, h: 50 },
      { id: `${locId}_inn`, name: '镇南客栈', kind: 'inn', x: 168, y: 44, w: 84, h: 50 },
      { id: `${locId}_clinic`, name: '草药铺', kind: 'clinic', x: 278, y: 48, w: 76, h: 46 },
      { id: `${locId}_notice`, name: '官府布告栏', kind: 'notice', x: 120, y: 130, w: 82, h: 44 },
    ];
  }
  if (kind === 'village') {
    return [
      { id: `${locId}_home`, name: '村中祠堂', kind: 'home', x: 64, y: 56, w: 86, h: 52 },
      { id: `${locId}_notice`, name: '村口老槐树', kind: 'notice', x: 196, y: 64, w: 84, h: 48 },
      { id: `${locId}_shrine`, name: '土地小庙', kind: 'shrine', x: 132, y: 142, w: 78, h: 46 },
    ];
  }
  return [
    { id: `${locId}_camp`, name: '荒野歇脚亭', kind: 'camp', x: 140, y: 86, w: 90, h: 52 },
  ];
}

function generateWorldMap(
  regionName: string,
  pack: EraPack,
  rng: RngState,
  desiredCount = 9,
): { map: WorldMap; rng: RngState } {
  let r = rng;
  const pickFrom = (arr: string[], index: number): string => arr[index % arr.length];

  const cityName = pickFrom(pack.settlementNames.city, 0);
  const town1 = pickFrom(pack.settlementNames.town, 0);
  const town2 = pickFrom(pack.settlementNames.town, 1);
  const village1 = pickFrom(pack.settlementNames.village, 0);
  const wilds = pack.settlementNames.wilderness.slice(0, 5);

  const locations: LocationNode[] = [
    {
      id: 'loc_city_1',
      name: cityName,
      kind: 'city',
      terrain: 'plain',
      x: 240,
      y: 135,
      description: `${regionName}治所所在，城墙高筑，市集与官署皆聚于此。`,
      discovered: true,
      buildings: buildSettlementBuildings('loc_city_1', 'city'),
    },
    {
      id: 'loc_town_1',
      name: town1,
      kind: 'town',
      terrain: 'hill',
      x: 110,
      y: 80,
      description: '扼守西道商路的集镇，客栈与车马行终日喧嚣。',
      discovered: true,
      buildings: buildSettlementBuildings('loc_town_1', 'town'),
    },
    {
      id: 'loc_town_2',
      name: town2,
      kind: 'town',
      terrain: 'river',
      x: 375,
      y: 90,
      description: '临水而建的渡口大镇，盐船与鱼市最是兴旺。',
      discovered: true,
      buildings: buildSettlementBuildings('loc_town_2', 'town'),
    },
    {
      id: 'loc_village_1',
      name: village1,
      kind: 'village',
      terrain: 'plain',
      x: 155,
      y: 220,
      description: '背山面水的寻常农庄，鸡犬相闻，宗族观念极重。',
      discovered: true,
      buildings: buildSettlementBuildings('loc_village_1', 'village'),
    },
    {
      id: 'loc_wild_1',
      name: wilds[0] ?? '黑松林',
      kind: 'wilderness',
      terrain: 'forest',
      x: 65,
      y: 165,
      description: '古木参天，常有野兽与亡命徒出没。',
      discovered: false,
      buildings: buildSettlementBuildings('loc_wild_1', 'wilderness'),
    },
    {
      id: 'loc_wild_2',
      name: wilds[1] ?? '断碑岭',
      kind: 'wilderness',
      terrain: 'mountain',
      x: 215,
      y: 45,
      description: '山道崎岖，岭上留有前朝残碑，易遭伏击。',
      discovered: false,
      buildings: buildSettlementBuildings('loc_wild_2', 'wilderness'),
    },
    {
      id: 'loc_wild_3',
      name: wilds[2] ?? '芦苇渡',
      kind: 'wilderness',
      terrain: 'river',
      x: 350,
      y: 195,
      description: '荒僻河滩，芦苇齐人高，私渡暗道极多。',
      discovered: false,
      buildings: buildSettlementBuildings('loc_wild_3', 'wilderness'),
    },
    {
      id: 'loc_wild_4',
      name: wilds[3] ?? '旧盐场',
      kind: 'wilderness',
      terrain: 'hill',
      x: 420,
      y: 145,
      description: '荒废多年的盐灶旧址，常有流民与私枭落脚。',
      discovered: false,
      buildings: buildSettlementBuildings('loc_wild_4', 'wilderness'),
    },
    {
      id: 'loc_wild_5',
      name: wilds[4] ?? '白骨坡',
      kind: 'wilderness',
      terrain: 'hill',
      x: 265,
      y: 235,
      description: '昔年乱葬旧坡，风过草低，寻常人不敢夜行。',
      discovered: false,
      buildings: buildSettlementBuildings('loc_wild_5', 'wilderness'),
    },
  ];

  // Small jitter on coordinates for visual variety while deterministic
  const [jitter, rNext] = nextInt(r, -6, 6);
  r = rNext;
  locations[4].y += jitter;
  for (const loc of locations) {
    loc.statusTags = [];
  }

  let roads: RoadEdge[] = [
    { fromId: 'loc_city_1', toId: 'loc_town_1', days: 2, danger: 1 },
    { fromId: 'loc_city_1', toId: 'loc_town_2', days: 2, danger: 1 },
    { fromId: 'loc_city_1', toId: 'loc_village_1', days: 1, danger: 1 },
    { fromId: 'loc_city_1', toId: 'loc_wild_2', days: 2, danger: 2 },
    { fromId: 'loc_city_1', toId: 'loc_wild_5', days: 2, danger: 2 },
    { fromId: 'loc_town_1', toId: 'loc_wild_1', days: 1, danger: 2 },
    { fromId: 'loc_town_1', toId: 'loc_wild_2', days: 2, danger: 2 },
    { fromId: 'loc_village_1', toId: 'loc_wild_1', days: 1, danger: 2 },
    { fromId: 'loc_village_1', toId: 'loc_wild_5', days: 2, danger: 2 },
    { fromId: 'loc_town_2', toId: 'loc_wild_3', days: 1, danger: 2 },
    { fromId: 'loc_town_2', toId: 'loc_wild_4', days: 1, danger: 3 },
    { fromId: 'loc_wild_3', toId: 'loc_wild_5', days: 2, danger: 3 },
    { fromId: 'loc_wild_3', toId: 'loc_wild_4', days: 1, danger: 3 },
  ];

  const targetCount = Number.isFinite(desiredCount) ? Math.max(5, Math.floor(desiredCount)) : 9;
  if (targetCount < locations.length) {
    const kept = locations.slice(0, targetCount);
    const keptIds = new Set(kept.map((l) => l.id));
    roads = roads.filter((rd) => keptIds.has(rd.fromId) && keptIds.has(rd.toId));
    return {
      map: { regionName, locations: kept, roads },
      rng: r,
    };
  }

  if (targetCount > locations.length) {
    const usedNames = new Set(locations.map((l) => l.name));
    const prefixes = ['东', '西', '南', '北', '上', '下', '新', '旧', '远', '外'];
    const extraKinds: Array<{
      kind: LocationNode['kind'];
      terrain: LocationNode['terrain'];
      desc: string;
    }> = [
      { kind: 'town', terrain: 'river', desc: '水陆交汇的繁华新镇，客商与江湖客络绎不绝。' },
      { kind: 'village', terrain: 'plain', desc: '依山傍水的宁静乡里，桑麻成片，民风淳厚。' },
      { kind: 'wilderness', terrain: 'forest', desc: '人迹罕至的荒岭密林，藏着古道遗迹与草莽行踪。' },
      { kind: 'town', terrain: 'hill', desc: '关隘脚下的驿站集市，行商歇脚、消息灵通。' },
      { kind: 'wilderness', terrain: 'mountain', desc: '险峻山谷与乱石古道，常有隐士与流寇出没。' },
    ];
    const pickUniqueName = (kind: LocationNode['kind'], idx: number): string => {
      const pool = pack.settlementNames[kind] ?? pack.settlementNames.town;
      for (const cand of pool) {
        if (!usedNames.has(cand)) {
          usedNames.add(cand);
          return cand;
        }
      }
      const base = pool[idx % pool.length] ?? '新邑';
      for (let p = 0; p < prefixes.length * 3; p++) {
        const prefix = prefixes[p % prefixes.length];
        const suffix = p >= prefixes.length ? `${Math.floor(p / prefixes.length) + 1}` : '';
        const candidate = `${prefix}${base}${suffix}`;
        if (!usedNames.has(candidate)) {
          usedNames.add(candidate);
          return candidate;
        }
      }
      const fallback = `${base}${idx + 1}`;
      usedNames.add(fallback);
      return fallback;
    };

    const extraTotal = targetCount - locations.length;
    for (let i = 0; i < extraTotal; i++) {
      const spec = extraKinds[i % extraKinds.length];
      const id = `loc_extra_${i + 1}`;
      const name = pickUniqueName(spec.kind, i);

      // Pick the best spaced candidate position within [48..432] x [34..248]
      let bestX = 240;
      let bestY = 140;
      let bestMinDistSq = -1;
      for (let attempt = 0; attempt < 18; attempt++) {
        let cx: number;
        let cy: number;
        [cx, r] = nextInt(r, 48, 432);
        [cy, r] = nextInt(r, 34, 248);
        let minDistSq = Infinity;
        for (const existing of locations) {
          const dx = existing.x - cx;
          const dy = existing.y - cy;
          const d2 = dx * dx + dy * dy;
          if (d2 < minDistSq) minDistSq = d2;
        }
        if (minDistSq > bestMinDistSq) {
          bestMinDistSq = minDistSq;
          bestX = cx;
          bestY = cy;
        }
      }

      const newNode: LocationNode = {
        id,
        name,
        kind: spec.kind,
        terrain: spec.terrain,
        x: bestX,
        y: bestY,
        description: spec.desc,
        discovered: spec.kind !== 'wilderness',
        buildings: buildSettlementBuildings(id, spec.kind),
        statusTags: [],
      };

      // Connect to 1-2 nearest existing nodes so map stays connected without spaghetti roads
      const sortedNearest = [...locations]
        .map((existing) => ({
          id: existing.id,
          dist: Math.hypot(existing.x - bestX, existing.y - bestY),
        }))
        .sort((a, b) => a.dist - b.dist);

      locations.push(newNode);
      const links = sortedNearest.slice(0, Math.min(2, sortedNearest.length));
      for (const link of links) {
        const days = link.dist > 140 ? 2 : 1;
        const danger = spec.kind === 'wilderness' ? 2 : 1;
        roads.push({ fromId: id, toId: link.id, days, danger });
      }
    }
  }

  return {
    map: { regionName, locations, roads },
    rng: r,
  };
}

export function previewWorldMap(
  config: WorldCreationConfig,
  pack: EraPack,
): { map: WorldMap; worldTitle: string; regionName: string; summary: string } {
  const preset = pack.presets.find((p) => p.id === config.presetId) ?? pack.presets[0];
  const rng = createRng(config.seed);
  const custom = config.customBackground;
  const dynasty = custom?.dynastyName?.trim() || preset.dynastyName;
  const regionName = preset.regionName;
  const worldTitle = `${dynasty} · ${regionName}`;
  const mapResult = generateWorldMap(regionName, pack, rng, config.locationCount ?? 9);
  if (config.chaos === 'unrest' || config.chaos === 'chaotic') {
    const wild1 = mapResult.map.locations.find((l) => l.id === 'loc_wild_1');
    if (wild1) wild1.statusTags = ['bandit_plague'];
  }
  if (config.chaos === 'chaotic') {
    const town1 = mapResult.map.locations.find((l) => l.id === 'loc_town_1');
    if (town1) town1.statusTags = ['recovering'];
  }
  return {
    map: mapResult.map,
    worldTitle,
    regionName,
    summary: custom?.premise?.trim() || preset.summary,
  };
}

export function generateNpcName(
  pack: EraPack,
  gender: Gender,
  rng: RngState,
  fixedSurname?: string,
): { name: string; rng: RngState } {
  let r = rng;
  let surname = fixedSurname;
  if (!surname) {
    [surname, r] = pickOne(r, pack.surnames);
  }
  const givenPool = gender === 'male' ? pack.givenNamesMale : pack.givenNamesFemale;
  let given1: string;
  [given1, r] = pickOne(r, givenPool);
  let useTwo: number;
  [useTwo, r] = nextInt(r, 0, 2);
  let name = surname + given1;
  if (useTwo === 0) {
    let given2: string;
    [given2, r] = pickOne(r, givenPool);
    if (given2 !== given1) name += given2;
  }
  return { name, rng: r };
}

export function pickTraitsForGroupAndClass(
  pack: EraPack,
  socialClass: SocialClass,
  rng: RngState,
  options?: {
    groupTraits?: string[];
    legacyCommonTraits?: string[];
  },
): { traits: string[]; rng: RngState } {
  let r = rng;
  const classPool =
    pack.traitsByClass?.[socialClass] && pack.traitsByClass[socialClass].length > 0
      ? pack.traitsByClass[socialClass]
      : pack.traits;
  const groupPool = (options?.groupTraits ?? []).map((t) => t.trim()).filter(Boolean);
  const legacyPool = (options?.legacyCommonTraits ?? []).map((t) => t.trim()).filter(Boolean);

  let trait1: string;
  if (groupPool.length > 0) {
    // Members of a group carry 1 trait from their own group's ethos + 1 individual class trait
    [trait1, r] = pickOne(r, groupPool);
  } else if (legacyPool.length > 0) {
    let useLegacy: number;
    [useLegacy, r] = nextInt(r, 1, 100);
    if (useLegacy <= 45) {
      [trait1, r] = pickOne(r, legacyPool);
    } else {
      [trait1, r] = pickOne(r, classPool);
    }
  } else {
    [trait1, r] = pickOne(r, classPool);
  }

  const remainingClassPool = classPool.filter((t) => t !== trait1);
  const secondPool = remainingClassPool.length > 0 ? remainingClassPool : classPool;
  let trait2: string;
  [trait2, r] = pickOne(r, secondPool);

  return {
    traits: trait1 === trait2 ? [trait1] : [trait1, trait2],
    rng: r,
  };
}

const SOCIAL_CLASS_WEIGHTS: Array<{ item: SocialClass; weight: number }> = [
  { item: 'destitute', weight: 15 },
  { item: 'peasant', weight: 35 },
  { item: 'artisan', weight: 22 },
  { item: 'scholar', weight: 10 },
  { item: 'merchant', weight: 12 },
  { item: 'gentry', weight: 6 },
];

/** Who belongs to a group: the pack may list occupations outright, or only the classes that fit its name */
export interface GroupMemberProfile {
  occupations?: string[];
  classes?: SocialClass[];
}

/**
 * Resolves how an opening-setup faction fills its ranks. An explicit occupation list in the preset wins;
 * otherwise the classes implied by the group's name are used; otherwise nothing is assumed.
 */
function resolveGroupMemberProfile(
  groupName: string,
  preset: PresetBackground,
  pack: EraPack,
): GroupMemberProfile | undefined {
  const listed = preset.factionMembers?.[groupName];
  if (listed && listed.length > 0) {
    const known = new Set(Object.values(pack.occupationsByClass).flat());
    const occupations = listed.filter((o) => known.has(o));
    if (occupations.length > 0) return { occupations };
  }
  const classes = groupMemberClassesForName(groupName);
  return classes ? { classes } : undefined;
}

/** Class and occupation for someone whose group tells us what kind of people are in it */
function pickOccupationForGroup(
  pack: EraPack,
  profile: GroupMemberProfile,
  rng: RngState,
): { socialClass: SocialClass; occupation: string; rng: RngState } {
  let r = rng;
  if (profile.occupations && profile.occupations.length > 0) {
    let occupation: string;
    [occupation, r] = pickOne(r, profile.occupations);
    const owningClass = (Object.keys(pack.occupationsByClass) as SocialClass[]).find((c) =>
      pack.occupationsByClass[c].includes(occupation),
    );
    if (owningClass) return { socialClass: owningClass, occupation, rng: r };
  }

  // Keep the usual class proportions, narrowed to the classes this group admits
  const admitted = profile.classes ?? [];
  const weighted = SOCIAL_CLASS_WEIGHTS.filter((w) => admitted.includes(w.item));
  let socialClass: SocialClass;
  [socialClass, r] = pickWeighted<SocialClass>(r, weighted.length > 0 ? weighted : SOCIAL_CLASS_WEIGHTS);
  let occupation: string;
  [occupation, r] = pickOne(r, pack.occupationsByClass[socialClass]);
  return { socialClass, occupation, rng: r };
}

export function createGeneratedNpc(
  id: string,
  pack: EraPack,
  year: number,
  locationId: string,
  rng: RngState,
  options?: {
    surname?: string;
    gender?: Gender;
    age?: number;
    socialClass?: SocialClass;
    depth?: 'full' | 'shallow';
    assignedGroup?: GroupCard;
    /** What kind of people the assigned group is made of; decides class and occupation when both are free */
    groupMemberProfile?: GroupMemberProfile;
    commonTraits?: string[];
  },
): { npc: Character; rng: RngState } {
  let r = rng;
  let gender: Gender = options?.gender ?? 'male';
  if (!options?.gender) {
    let gRoll: number;
    [gRoll, r] = nextInt(r, 0, 1);
    gender = gRoll === 0 ? 'male' : 'female';
  }
  const named = generateNpcName(pack, gender, r, options?.surname);
  r = named.rng;

  let age = options?.age;
  if (age === undefined) {
    [age, r] = nextInt(r, 18, 56);
  }

  let socialClass = options?.socialClass;
  let occupation: string;
  if (socialClass) {
    [occupation, r] = pickOne(r, pack.occupationsByClass[socialClass]);
  } else if (options?.groupMemberProfile) {
    const picked = pickOccupationForGroup(pack, options.groupMemberProfile, r);
    socialClass = picked.socialClass;
    occupation = picked.occupation;
    r = picked.rng;
  } else {
    [socialClass, r] = pickWeighted<SocialClass>(r, SOCIAL_CLASS_WEIGHTS);
    [occupation, r] = pickOne(r, pack.occupationsByClass[socialClass]);
  }
  let appearance: string;
  [appearance, r] = pickOne(r, pack.appearances);

  let physique: number;
  let agility: number;
  let mind: number;
  let charm: number;
  [physique, r] = nextInt(r, -1, 2);
  [agility, r] = nextInt(r, -1, 2);
  [mind, r] = nextInt(r, -1, 2);
  [charm, r] = nextInt(r, -1, 2);

  if (socialClass === 'gentry' || socialClass === 'merchant') {
    charm = Math.min(3, charm + 1);
    mind = Math.min(3, mind + 1);
  }
  const attributes: Attributes = { physique, agility, mind, charm };
  const isMinor = age < BASELINE.adulthoodAge;
  const skills = createEmptySkills();
  if (!isMinor) {
    const skillKeys = Object.keys(skills) as Array<keyof Skills>;
    const skillCount = socialClass === 'gentry' ? 3 : 2;
    for (let i = 0; i < skillCount; i++) {
      let sk: keyof Skills;
      [sk, r] = pickOne(r, skillKeys);
      skills[sk] = Math.min(2, skills[sk] + 1);
    }
  } else {
    occupation = '幼童';
  }

  const pickedTraits = pickTraitsForGroupAndClass(pack, socialClass, r, {
    groupTraits: options?.assignedGroup?.sharedTraits,
    legacyCommonTraits: options?.assignedGroup ? undefined : options?.commonTraits,
  });
  r = pickedTraits.rng;
  const traits = pickedTraits.traits;

  let goal: string;
  let secret: string;
  [goal, r] = pickOne(r, pack.goals);
  [secret, r] = pickOne(r, pack.secrets);

  const depth = options?.depth ?? 'full';
  const maxHp = computeMaxHp(physique, []);

  // Higher-tier adult full NPCs carry explicit troubles for anti-exploit takeover balance
  let trouble: Character['trouble'];
  if (!isMinor && depth === 'full' && SOCIAL_CLASS_POWER[socialClass] >= 4) {
    let tKindRoll: number;
    [tKindRoll, r] = nextInt(r, 0, 2);
    if (tKindRoll === 0) {
      trouble = { kind: 'debt', summary: '暗中欠下漕帮与钱庄一笔高利旧债（200 钱），催债人已盯上门。', amount: 200 };
    } else if (tKindRoll === 1) {
      trouble = { kind: 'rival', summary: '与本地权势结下梁子，常有暗箭防不胜防。' };
    } else {
      trouble = { kind: 'secret', summary: `身怀隐秘（${secret}），一旦败露便有牢狱之灾。` };
    }
  }

  let moneyJitter: number;
  [moneyJitter, r] = nextInt(r, -15, 35);
  const money = isMinor ? 0 : Math.max(5, STARTING_MONEY_BY_CLASS[socialClass] + moneyJitter);

  const npc: Character = {
    id,
    name: named.name,
    gender,
    birthYear: year - age,
    appearance,
    family: { parentIds: [], siblingIds: [], childIds: [] },
    socialClass,
    homeLocationId: locationId,
    locationId,
    occupation,
    attributes,
    skills,
    skillProgress: {},
    hp: maxHp,
    maxHp,
    conditions: [],
    traits: depth === 'full' ? traits : [],
    goal: depth === 'full' ? goal : '',
    secret: depth === 'full' ? secret : '',
    relationships: [],
    inventory: [],
    money,
    reputation: 0,
    fatePoints: 0,
    trouble,
    status: 'alive',
    depth,
    isPlayerControlled: false,
    groupIds: options?.assignedGroup ? [options.assignedGroup.id] : undefined,
  };

  return { npc, rng: r };
}

/**
 * Graduates a character whose occupation is still `'幼童'` into an adult occupation,
 * starter skills (on top of family lessons), and basic pocket money (if 0).
 */
export function promoteMinorCharacterToAdult(
  ch: Character,
  pack: EraPack,
  rng: RngState,
  events: WorldSave['eventLog'] = [],
): { character: Character; rng: RngState } {
  let r = rng;
  const [adultOcc, r1] = pickOne(r, pack.occupationsByClass[ch.socialClass]);
  r = r1;

  const hasAnySkill = Object.values(ch.skills).some((v) => v > 0);
  const skills = { ...ch.skills };
  if (!hasAnySkill || events.some(e => e.type === 'family_lesson' && e.payload?.studentId === ch.id)) {
    const skillKeys = Object.keys(skills) as Array<keyof Skills>;
    const skillCount = ch.socialClass === 'gentry' ? 3 : 2;
    for (let i = 0; i < skillCount; i++) {
      const available = hasAnySkill ? skillKeys.filter(k => skills[k] < 2) : skillKeys;
      if (!available.length) break;
      let sk: keyof Skills;
      [sk, r] = pickOne(r, available);
      skills[sk] = Math.min(2, skills[sk] + 1);
    }
  }

  let money = ch.money;
  if (money <= 0) {
    let jitter: number;
    [jitter, r] = nextInt(r, -10, 20);
    money = Math.max(10, Math.round(STARTING_MONEY_BY_CLASS[ch.socialClass] * 0.6) + jitter);
  }

  return {
    character: {
      ...ch,
      occupation: adultOcc,
      skills,
      money,
    },
    rng: r,
  };
}

export function createWorld(config: WorldCreationConfig, pack: EraPack): WorldSave {
  const preset = pack.presets.find((p) => p.id === config.presetId) ?? pack.presets[0];
  let rng = createRng(config.seed);

  const custom = config.customBackground;
  const dynasty = custom?.dynastyName?.trim() || preset.dynastyName;
  const regionName = preset.regionName;
  const worldTitle = `${dynasty} · ${regionName}`;

  const extraFactions = custom?.factions
    ? custom.factions
        .split(/[、,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const factions = Array.from(new Set([...preset.factions, ...extraFactions]));
  const customs = custom?.customs?.trim() ? `${preset.customs} ${custom.customs.trim()}` : preset.customs;
  const trimmedPremise = custom?.premise?.trim() ?? '';
  const worldSummary =
    trimmedPremise && trimmedPremise !== preset.summary.trim()
      ? `${preset.summary}\n【自定义背景】${trimmedPremise}`
      : preset.summary;

  const commonTraits = (custom?.commonTraits ?? []).map((t) => t.trim()).filter(Boolean);
  const hasDirectives =
    Boolean(custom?.longBackground?.trim()) ||
    Boolean(custom?.collectiveEthos?.trim()) ||
    commonTraits.length > 0 ||
    Boolean(custom?.toneOverride?.trim()) ||
    Boolean(custom?.centralConflict?.trim()) ||
    Boolean(custom?.narrativeScale) ||
    Boolean(custom?.narrativeTaboos?.trim());

  const storyDirectives: StoryDirectives | undefined = hasDirectives
    ? {
        longBackground: (custom?.longBackground?.trim() ?? '').slice(0, CODEX_LIMITS.longBackground),
        collectiveEthos: (custom?.collectiveEthos?.trim() ?? '').slice(0, CODEX_LIMITS.collectiveEthos),
        commonTraits,
        toneOverride: custom?.toneOverride?.trim().slice(0, CODEX_LIMITS.toneOverride) || undefined,
        centralConflict:
          custom?.centralConflict?.trim().slice(0, CODEX_LIMITS.centralConflict) || undefined,
        narrativeScale: custom?.narrativeScale,
        narrativeTaboos:
          custom?.narrativeTaboos?.trim().slice(0, CODEX_LIMITS.narrativeTaboos) || undefined,
      }
    : undefined;

  const mapResult = generateWorldMap(regionName, pack, rng, config.locationCount ?? 9);
  rng = mapResult.rng;
  if (config.chaos === 'unrest' || config.chaos === 'chaotic') {
    const wild1 = mapResult.map.locations.find((l) => l.id === 'loc_wild_1');
    if (wild1) wild1.statusTags = ['bandit_plague'];
  }
  if (config.chaos === 'chaotic') {
    const town1 = mapResult.map.locations.find((l) => l.id === 'loc_town_1');
    if (town1) town1.statusTags = ['recovering'];
  }

  const settlements = mapResult.map.locations.filter((l) => l.kind !== 'wilderness');
  const characters: Record<string, Character> = {};
  let nextIdCounter = 1;

  // Build initial editable GroupCards: player-authored per-group definitions first, then distinct faction cards
  const groupCards: GroupCard[] = [];
  const seenGroupNames = new Set<string>();
  // How each opening group fills its ranks, by group name
  const memberProfiles = new Map<string, GroupMemberProfile>();
  const registerMemberProfile = (groupName: string) => {
    const profile = resolveGroupMemberProfile(groupName, preset, pack);
    if (profile) memberProfiles.set(groupName, profile);
  };

  for (const grp of custom?.initialGroups ?? []) {
    const trimmed = grp.name.trim().slice(0, CODEX_LIMITS.groupName);
    if (!trimmed || seenGroupNames.has(trimmed)) continue;
    seenGroupNames.add(trimmed);
    registerMemberProfile(trimmed);
    const loc =
      grp.locationHint && grp.locationHint !== 'all'
        ? settlements.find((s) => s.kind === grp.locationHint)
        : undefined;
    const cleanedTraits = Array.from(
      new Set(
        grp.sharedTraits
          .map((t) => t.trim().slice(0, CODEX_LIMITS.groupTraitLength))
          .filter(Boolean),
      ),
    ).slice(0, CODEX_LIMITS.groupTraitCount);
    const defaultCard = buildDefaultFactionGroupCard(
      `grp_${nextIdCounter++}`,
      trimmed,
      pack.startYear,
      customs,
      [],
      loc?.id,
      loc?.name,
    );
    groupCards.push({
      ...defaultCard,
      sharedTraits: cleanedTraits.length > 0 ? cleanedTraits : defaultCard.sharedTraits,
      description: grp.description?.trim().slice(0, CODEX_LIMITS.groupDescription) || defaultCard.description,
      attitudeNote:
        grp.attitudeNote?.trim().slice(0, CODEX_LIMITS.groupAttitudeNote) || defaultCard.attitudeNote,
      userEdited: true,
    });
    if (!factions.includes(trimmed)) factions.push(trimmed);
  }

  for (let idx = 0; idx < factions.length; idx++) {
    const facName = factions[idx];
    if (seenGroupNames.has(facName)) continue;
    seenGroupNames.add(facName);
    registerMemberProfile(facName);
    const loc = settlements[idx % settlements.length];
    groupCards.push(
      buildDefaultFactionGroupCard(
        `grp_${nextIdCounter++}`,
        facName,
        pack.startYear,
        customs,
        [],
        loc?.id,
        loc?.name,
      ),
    );
  }
  const traitCards: PersonalTraitCard[] = [];

  // Trait definitions that travelled with the setting template apply to the whole world
  for (const tc of custom?.traitCards ?? []) {
    const name = tc.name.trim();
    if (!name || traitCards.some((t) => t.name === name && !t.characterId)) continue;
    traitCards.push({
      id: `trt_${nextIdCounter++}`,
      name,
      summary: tc.summary.trim(),
      behaviorGuide: tc.behaviorGuide.trim(),
      discoveredYear: pack.startYear,
      source: 'world_setup',
      userEdited: true,
    });
  }

  for (let i = 0; i < BASELINE.initialCoreNpcCount; i++) {
    const loc = settlements[i % settlements.length];
    const id = `npc_${nextIdCounter++}`;
    // Partition ~2/3 of core NPCs into distinct groups (matching location when available),
    // leaving ~1/3 as unaffiliated locals whose traits come from their social class.
    let assignedGroup: GroupCard | undefined;
    if (groupCards.length > 0 && i % 3 !== 2) {
      const localGroups = groupCards.filter((g) => !g.locationId || g.locationId === loc.id);
      const pool = localGroups.length > 0 ? localGroups : groupCards;
      assignedGroup = pool[i % pool.length];
    }
    const created = createGeneratedNpc(id, pack, pack.startYear, loc.id, rng, {
      depth: 'full',
      assignedGroup,
      // Members take a line of work that fits the group they belong to
      groupMemberProfile: assignedGroup ? memberProfiles.get(assignedGroup.name) : undefined,
      commonTraits: assignedGroup ? undefined : commonTraits,
    });
    rng = created.rng;
    characters[id] = created.npc;
  }

  // Spawn player-authored Key NPCs as real interactive core characters with trait/group cards
  for (const keyNpc of custom?.keyNpcs ?? []) {
    const trimmedName = keyNpc.name.trim();
    if (!trimmedName) continue;
    const targetLoc =
      settlements.find((s) => s.kind === keyNpc.locationHint) ?? settlements[0];
    const id = `npc_key_${nextIdCounter++}`;
    const keyTraits = Array.from(
      new Set(
        keyNpc.traits
          .map((t) => t.trim().slice(0, CODEX_LIMITS.traitName))
          .filter(Boolean),
      ),
    );

    let groupIds: string[] | undefined;
    let matchedGroup: GroupCard | undefined;
    const grpName = keyNpc.groupName?.trim();
    if (grpName) {
      let existingGrp = groupCards.find((g) => g.name === grpName);
      if (!existingGrp) {
        existingGrp = buildDefaultFactionGroupCard(
          `grp_${nextIdCounter++}`,
          grpName,
          pack.startYear,
          customs,
          [],
          targetLoc.id,
          targetLoc.name,
        );
        groupCards.push(existingGrp);
        if (!factions.includes(grpName)) factions.push(grpName);
      }
      matchedGroup = existingGrp;
      groupIds = [existingGrp.id];
    }
    const resolvedTraits =
      keyTraits.length > 0
        ? keyTraits.slice(0, 4)
        : matchedGroup && matchedGroup.sharedTraits.length > 0
          ? matchedGroup.sharedTraits.slice(0, 2)
          : ['沉稳'];

    const physique = keyNpc.socialClass === 'gentry' || keyNpc.socialClass === 'scholar' ? 0 : 1;
    const maxHp = computeMaxHp(physique, []);
    const skills = createEmptySkills();
    skills.persuasion = 1;
    skills.perception = 1;
    if (keyNpc.socialClass === 'merchant') skills.trade = 2;
    else if (keyNpc.socialClass === 'scholar') skills.lore = 2;
    else if (keyNpc.socialClass === 'artisan') skills.craft = 2;
    else skills.combat = 1;

    characters[id] = {
      id,
      name: trimmedName,
      gender: keyNpc.gender,
      birthYear:
        pack.startYear -
        Math.max(14, Math.min(85, Math.round(Number.isFinite(keyNpc.age) ? keyNpc.age : 30))),
      appearance: keyNpc.appearance.trim() || '气度不凡，眉宇间似有城府。',
      family: { parentIds: [], siblingIds: [], childIds: [] },
      socialClass: keyNpc.socialClass,
      homeLocationId: targetLoc.id,
      locationId: targetLoc.id,
      occupation: keyNpc.occupation.trim() || '地方名士',
      attributes: {
        physique,
        agility: 1,
        mind: 2,
        charm: 2,
      },
      skills,
      skillProgress: {},
      hp: maxHp,
      maxHp,
      conditions: [],
      traits: resolvedTraits,
      goal: keyNpc.goal.trim() || '在此乱局中守住根基。',
      secret: keyNpc.secret.trim() || '背地里牵涉一桩旧年隐秘。',
      relationships: [],
      inventory: [],
      money: STARTING_MONEY_BY_CLASS[keyNpc.socialClass] + 40,
      reputation: 15,
      fatePoints: 0,
      trouble:
        SOCIAL_CLASS_POWER[keyNpc.socialClass] >= 4
          ? {
              kind: 'secret',
              summary: `身系重责与旧秘（${keyNpc.secret.trim() || '外人难知其底细'}），暗敌环伺。`,
            }
          : undefined,
      status: 'alive',
      depth: 'full',
      isPlayerControlled: false,
      isKeyNpc: true,
      groupIds,
    };

    for (const tr of resolvedTraits) {
      // A description the player wrote for this trait in an earlier world is kept over the stock one
      const authored = keyNpc.traitCards?.find((tc) => tc.name.trim() === tr);
      const defaults = authored
        ? { summary: authored.summary.trim(), behaviorGuide: authored.behaviorGuide.trim() }
        : buildDefaultTraitCardContent(tr, trimmedName);
      traitCards.push({
        id: `trt_${nextIdCounter++}`,
        name: tr,
        characterId: id,
        characterName: trimmedName,
        summary: defaults.summary,
        behaviorGuide: defaults.behaviorGuide,
        discoveredYear: pack.startYear,
        source: 'world_setup',
        userEdited: authored ? true : undefined,
      });
    }
  }

  // Link some initial acquaintances within each settlement
  const charsByLocation = new Map<string, Character[]>();
  for (const ch of Object.values(characters)) {
    const bucket = charsByLocation.get(ch.locationId) ?? [];
    bucket.push(ch);
    charsByLocation.set(ch.locationId, bucket);
  }
  for (const locals of charsByLocation.values()) {
    for (let i = 0; i + 1 < locals.length; i += 3) {
      const a = locals[i];
      const b = locals[i + 1];
      a.relationships.push({ targetId: b.id, type: 'friend', affinity: 25 });
      b.relationships.push({ targetId: a.id, type: 'friend', affinity: 25 });
    }
  }

  const allRumors = [
    ...preset.rumors,
    ...(custom?.rumors?.map((s) => s.trim()).filter(Boolean) ?? []),
  ];

  const facts: WorldFact[] = allRumors.map((rumor, idx) => ({
    id: `fact_init_${idx + 1}`,
    year: pack.startYear,
    season: 'spring',
    locationId: settlements[idx % settlements.length].id,
    involvedNpcIds: [],
    tags: ['rumor', 'world_origin'],
    summary: rumor,
    weight: 2,
  }));

  const legends = allRumors.map((rumor, idx) => ({
    id: `leg_init_${idx + 1}`,
    year: pack.startYear,
    locationId: settlements[idx % settlements.length].id,
    title: idx < preset.rumors.length ? '世间传闻' : '自定义传闻',
    originalText: rumor,
    tags: ['rumor'],
  }));

  let save: WorldSave = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: `world_${config.seed.slice(0, 8)}_${nextIdCounter++}`,
    seed: config.seed,
    rngState: rng,
    eraId: pack.id,
    worldTitle,
    presetId: preset.id,
    worldSummary,
    factions,
    customs,
    customBackground: custom,
    storyDirectives,
    groupCards,
    traitCards,
    chaos: config.chaos,
    supernatural: config.supernatural ?? 'none',
    ironman: Boolean(config.ironman),
    clues: [],
    estates: [],
    year: pack.startYear,
    season: 'spring',
    dayOfYear: 1,
    generation: 0,
    phase: 'infancy',
    pendingRoll: null,
    activeCharacterId: '',
    map: mapResult.map,
    characters,
    activeQuests: [],
    completedQuestIds: [],
    legacyHooks: [],
    facts,
    traces: [],
    legends,
    biographies: [],
    eventLog: [],
    narrativeLog: [],
    storyteller: {
      tension: config.chaos === 'chaotic' ? 45 : config.chaos === 'unrest' ? 30 : 15,
      turnsSinceMajorEvent: 0,
      recentOutcomes: [],
      worldDiceCooldown: 0,
    },
    nextIdCounter,
  };

  save = appendEventLog(save, {
    type: 'world_created',
    summary: `建立世界【${worldTitle}】（预设：${preset.name}，混乱度：${config.chaos}，超自然：${save.supernatural}）`,
    payload: { seed: config.seed, presetId: preset.id, chaos: config.chaos, supernatural: save.supernatural },
  });
  save = appendNarrative(save, 'system', `【${worldTitle}】${worldSummary}`);
  return save;
}

export function promoteShallowNpc(save: WorldSave, shallowId: string, pack: EraPack): WorldSave {
  const npc = save.characters[shallowId];
  if (!npc) {
    throw new Error(`找不到要补全的角色：${shallowId}`);
  }
  if (npc.depth === 'full') return save;

  let r = save.rngState;
  const npcGroup = (npc.groupIds ?? [])
    .map((gid) => (save.groupCards ?? []).find((g) => g.id === gid))
    .find((g): g is GroupCard => Boolean(g));
  const picked = pickTraitsForGroupAndClass(pack, npc.socialClass, r, {
    groupTraits: npcGroup?.sharedTraits,
  });
  r = picked.rng;
  let goal: string;
  let secret: string;
  [goal, r] = pickOne(r, pack.goals);
  [secret, r] = pickOne(r, pack.secrets);

  // Connect to one nearby full NPC if available
  const nearby = Object.values(save.characters).find(
    (c) => c.id !== npc.id && c.status === 'alive' && c.depth === 'full' && c.locationId === npc.locationId,
  );
  const relationships = [...npc.relationships];
  if (nearby && !relationships.some((rel) => rel.targetId === nearby.id)) {
    relationships.push({ targetId: nearby.id, type: 'acquaintance', affinity: 10 });
  }

  let trouble = npc.trouble;
  if (!trouble && save.year - npc.birthYear >= BASELINE.adulthoodAge && SOCIAL_CLASS_POWER[npc.socialClass] >= 4) {
    let tKindRoll: number;
    [tKindRoll, r] = nextInt(r, 0, 2);
    if (tKindRoll === 0) {
      trouble = { kind: 'debt', summary: '暗中欠下漕帮与钱庄一笔高利旧债（200 钱），催债人已盯上门。', amount: 200 };
    } else if (tKindRoll === 1) {
      trouble = { kind: 'rival', summary: '与本地权势结下梁子，常有暗箭防不胜防。' };
    } else {
      trouble = { kind: 'secret', summary: `身怀隐秘（${secret}），一旦败露便有牢狱之灾。` };
    }
  }

  const promoted: Character = {
    ...npc,
    depth: 'full',
    traits: picked.traits,
    goal,
    secret,
    trouble,
    relationships,
  };

  const nextSave: WorldSave = {
    ...save,
    rngState: r,
    characters: {
      ...save.characters,
      [npc.id]: promoted,
    },
  };

  return appendEventLog(nextSave, {
    type: 'npc_promoted',
    actorId: npc.id,
    locationId: npc.locationId,
    summary: `路人【${npc.name}】补全为完整人物（${npc.occupation}）`,
  });
}

export function createShallowBystander(
  save: WorldSave,
  locationId: string,
  pack: EraPack,
): { save: WorldSave; npcId: string } {
  const alloc = allocateId(save, 'npc');
  const created = createGeneratedNpc(alloc.id, pack, save.year, locationId, alloc.save.rngState, {
    depth: 'shallow',
  });
  const nextSave: WorldSave = {
    ...alloc.save,
    rngState: created.rng,
    characters: {
      ...alloc.save.characters,
      [alloc.id]: created.npc,
    },
  };
  return { save: nextSave, npcId: alloc.id };
}
