import { z } from 'zod';
import { CURRENT_SCHEMA_VERSION, VALID_LOCATION_STATUS_TAGS } from '@/engine/constants';
import { createEmptySkills } from '@/engine/worldGen';
import type { LocationStatusTag, WorldSave } from '@/types/world';

const worldPhaseSchema = z.enum([
  'infancy',
  'adult',
  'combat',
  'passing_years',
  'aftermath',
  'death_settlement',
]);

const pendingRollSchema = z
  .object({
    rollId: z.string().min(1),
    purpose: z.enum([
      'kin_search',
      'infancy',
      'quest',
      'adult_action',
      'combat',
      'near_death',
      'longevity',
      'world_event',
    ]),
    label: z.string(),
    actorId: z.string().min(1),
    attribute: z.enum(['physique', 'agility', 'mind', 'charm']),
    skill: z
      .enum([
        'combat',
        'stealth',
        'perception',
        'persuasion',
        'medicine',
        'survival',
        'lore',
        'craft',
        'trade',
        'intimidate',
      ])
      .optional(),
    difficulty: z.enum(['easy', 'normal', 'hard', 'extreme']),
    dc: z.number(),
    dcModifierNotes: z.array(z.string()).optional(),
    contested: z
      .object({
        opponentName: z.string(),
        opponentId: z.string().optional(),
        opponentRawD20: z.number().int().min(1).max(20),
        opponentModifier: z.number(),
        opponentTotal: z.number(),
        opponentReason: z.string().optional(),
      })
      .optional(),
    rollMode: z.enum(['normal', 'advantage', 'disadvantage']).optional(),
    d20Rolls: z.tuple([z.number().int().min(1).max(20), z.number().int().min(1).max(20)]).optional(),
    advantageReasons: z.array(z.string()).optional(),
    disadvantageReasons: z.array(z.string()).optional(),
    rawD20: z.number().int().min(1).max(20),
    modifier: z.number(),
    total: z.number(),
    tier: z.enum(['crit_failure', 'failure', 'success', 'crit_success']),
    canUseFate: z.boolean(),
    fateForbidden: z.boolean().optional(),
    fateUsed: z.boolean(),
    canPush: z.boolean().optional(),
    pushed: z.boolean().optional(),
    context: z.record(z.unknown()),
    preview: z.record(z.string()),
  })
  .passthrough()
  .nullable();

const locationNodeSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    kind: z.enum(['city', 'town', 'village', 'wilderness']),
    terrain: z.enum(['plain', 'hill', 'forest', 'river', 'mountain']),
    x: z.number(),
    y: z.number(),
    description: z.string(),
    discovered: z.boolean(),
    buildings: z.array(z.record(z.unknown())),
    statusTags: z.array(z.string()).optional(),
  })
  .passthrough();

const wishSchema = z.object({
  kind: z.enum(['find_kin', 'wealth', 'renown', 'relic', 'peace', 'avenge']),
  completed: z.boolean(),
  search: z.object({
    name: z.string().min(1),
    startedYear: z.number().int(),
    originId: z.string().min(1),
    homeId: z.string().min(1),
    archiveId: z.string().min(1),
    refugeId: z.string().min(1),
    stage: z.enum(['archive', 'refuge', 'resolved']),
    evidence: z.enum(['roster', 'witness', 'rumor']).optional(),
    ending: z.enum(['home', 'hide', 'report', 'memorial']).optional(),
  }).optional(),
}).passthrough();

const characterSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    birthYear: z.number().int(),
    locationId: z.string().min(1),
    occupation: z.string(),
    career: z.object({
      trade: z.enum(['craft', 'trade', 'medicine', 'lore', 'combat', 'survival', 'persuasion']),
      jobs: z.number().int().nonnegative(),
      baseId: z.string().min(1).optional(),
      sponsorId: z.string().min(1).optional(),
    }).optional(),
    wish: wishSchema.optional(),
    hp: z.number(),
    maxHp: z.number().min(1),
    money: z.number(),
    reputation: z.number(),
    fatePoints: z.number().int().min(0),
    status: z.enum(['alive', 'dead']),
    attributes: z.object({
      physique: z.number(),
      agility: z.number(),
      mind: z.number(),
      charm: z.number(),
    }),
    skills: z.record(z.number()),
    conditions: z.array(z.record(z.unknown())),
    traits: z.array(z.string()),
    relationships: z.array(z.record(z.unknown())),
    inventory: z.array(z.record(z.unknown())),
  })
  .passthrough();

const worldSaveSchema = z
  .object({
    schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
    id: z.string().min(1),
    seed: z.string().min(1),
    rngState: z.object({
      state: z.number().int(),
    }),
    eraId: z.string().min(1),
    worldTitle: z.string().min(1),
    presetId: z.string().min(1),
    worldSummary: z.string(),
    factions: z.array(z.string()),
    customs: z.string(),
    chaos: z.enum(['peaceful', 'unrest', 'chaotic']),
    supernatural: z.enum(['none', 'low', 'high']),
    year: z.number().int(),
    season: z.enum(['spring', 'summer', 'autumn', 'winter']),
    dayOfYear: z.number().int().min(1).max(360),
    generation: z.number().int().min(0),
    phase: worldPhaseSchema,
    pendingRoll: pendingRollSchema,
    activeCharacterId: z.string().min(1),
    map: z.object({
      regionName: z.string().min(1),
      locations: z.array(locationNodeSchema).min(1),
      roads: z.array(z.record(z.unknown())),
    }),
    characters: z.record(characterSchema),
    pendingWishChoices: z.array(wishSchema).optional(),
    regionalDevelopments: z.array(z.object({
      kind: z.enum(['war', 'famine', 'epidemic', 'harvest']),
      locationId: z.string().min(1),
      startedYear: z.number().int(),
      spreadFromId: z.string().min(1).optional(),
      delayed: z.boolean().optional(),
      recovering: z.boolean().optional(),
    })).optional(),
    activeQuests: z.array(z.record(z.unknown())),
    trackedQuestId: z.string().optional(),
    completedQuestIds: z.array(z.string()),
    legacyHooks: z.array(z.record(z.unknown())),
    facts: z.array(z.record(z.unknown())),
    traces: z.array(z.record(z.unknown())),
    legends: z.array(z.record(z.unknown())),
    biographies: z.array(z.record(z.unknown())),
    groupCards: z.array(z.record(z.unknown())).optional(),
    traitCards: z.array(z.record(z.unknown())).optional(),
    storyDirectives: z.record(z.unknown()).optional(),
    eventLog: z.array(z.record(z.unknown())),
    narrativeLog: z.array(z.record(z.unknown())),
    storyteller: z.object({
      tension: z.number(),
      turnsSinceMajorEvent: z.number().int(),
      recentOutcomes: z.array(z.string()),
      worldDiceCooldown: z.number().int(),
    }),
    nextIdCounter: z.number().int().min(1),
  })
  .passthrough()
  .superRefine((save, ctx) => {
    const places = new Set(save.map.locations.map(l => l.id));
    const wishes = [...(save.pendingWishChoices ?? [])];
    for (const ch of Object.values(save.characters)) {
      if (ch.career?.baseId && !places.has(ch.career.baseId)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['characters', ch.id, 'career'], message: '立业地点不存在' });
      }
      if (ch.wish) wishes.push(ch.wish);
    }
    for (const wish of wishes) {
      const search = wish.search;
      if (!search) continue;
      if (wish.kind !== 'find_kin' || !save.characters[search.originId] || search.startedYear > save.year ||
          ![search.homeId, search.refugeId, search.archiveId].every(id => places.has(id)) ||
          (search.stage === 'resolved') !== wish.completed || !!search.ending !== wish.completed) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['wish', 'search'], message: '寻亲线索与世界不符' });
      }
    }
    if (save.pendingRoll?.purpose === 'kin_search') {
      const roll = save.pendingRoll;
      const ch = save.characters[save.activeCharacterId];
      if (!ch || roll.actorId !== ch.id || save.phase !== 'adult' || ch.wish?.search?.stage !== 'archive' ||
          roll.context.wishId !== ch.wish.id || ch.locationId !== ch.wish.search.archiveId ||
          !['records', 'contacts'].includes(String(roll.context.action))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pendingRoll'], message: '寻亲检定与当前人物或地点不符' });
      }
    }
    if (!save.characters[save.activeCharacterId]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['activeCharacterId'],
        message: '当前角色不存在于人物表中',
      });
    }
    if (save.pendingRoll && !save.characters[save.pendingRoll.actorId]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pendingRoll', 'actorId'],
        message: '待决掷骰关联的角色不存在于人物表中',
      });
    }
    if (save.phase === 'infancy' && !save.infancyState) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['infancyState'], message: '婴儿期缺少状态数据' });
    }
    if (save.phase === 'combat' && !save.combatState) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['combatState'], message: '战斗阶段缺少战斗状态' });
    }
    if (save.phase === 'passing_years' && !save.passingYearsState) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['passingYearsState'], message: '流年阶段缺少结算状态' });
    }
    if (save.phase === 'aftermath' && !save.aftermathState) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['aftermathState'], message: '后事阶段缺少后事状态' });
    }
    if (save.phase === 'death_settlement' && !save.deathSettlementState) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deathSettlementState'], message: '死亡结算阶段缺少结算数据' });
    }
  });

function migrateV0ToV1(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    ...raw,
    schemaVersion: 1,
    phase: raw.phase ?? 'adult',
    pendingRoll: raw.pendingRoll ?? null,
    legacyHooks: Array.isArray(raw.legacyHooks) ? raw.legacyHooks : [],
    narrativeLog: Array.isArray(raw.narrativeLog) ? raw.narrativeLog : [],
    storyteller: raw.storyteller ?? {
      tension: 20,
      turnsSinceMajorEvent: 0,
      recentOutcomes: [],
      worldDiceCooldown: 0,
    },
    nextIdCounter:
      typeof raw.nextIdCounter === 'number' && Number.isInteger(raw.nextIdCounter) && raw.nextIdCounter >= 1
        ? raw.nextIdCounter
        : 1000,
  };
}

export function migrateSave(raw: unknown): WorldSave {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('存档格式无效：文件根部必须为 JSON 对象。');
  }

  let data = { ...(raw as Record<string, unknown>) };
  const rawVersion = data.schemaVersion;
  const version = rawVersion === undefined ? 0 : rawVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new Error('存档版本号无效，无法导入。');
  }

  if (version > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `存档版本（v${version}）高于当前程序支持的版本（v${CURRENT_SCHEMA_VERSION}），无法导入。`,
    );
  }

  if (version === 0) {
    data = migrateV0ToV1(data);
  }

  const parsed = worldSaveSchema.safeParse(data);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const path = firstIssue?.path.join('.') || '根节点';
    throw new Error(`存档字段校验失败（${path}）：${firstIssue?.message ?? '结构不完整'}`);
  }

  const { locations } = parsed.data.map;
  const locIdSet = new Set(locations.map(l => l.id));
  const settlements = new Set(locations.filter(l => l.kind !== 'wilderness').map(l => l.id));
  const fallbackHome = locations.find(l => settlements.has(l.id))?.id ?? locations[0].id;
  const normalizedChars: Record<string, unknown> = {};
  for (const [cid, ch] of Object.entries(parsed.data.characters)) {
    const rawFam =
      ch.family && typeof ch.family === 'object' ? (ch.family as Record<string, unknown>) : {};
    normalizedChars[cid] = {
      ...ch,
      homeLocationId: typeof ch.homeLocationId === 'string' && locIdSet.has(ch.homeLocationId)
        ? ch.homeLocationId
        : settlements.has(ch.locationId) ? ch.locationId : fallbackHome,
      skills: { ...createEmptySkills(), ...ch.skills },
      retired: ch.retired === true ? true : undefined,
      family: {
        parentIds: Array.isArray(rawFam.parentIds) ? rawFam.parentIds : [],
        siblingIds: Array.isArray(rawFam.siblingIds) ? rawFam.siblingIds : [],
        childIds: Array.isArray(rawFam.childIds) ? rawFam.childIds : [],
        spouseId: typeof rawFam.spouseId === 'string' ? rawFam.spouseId : undefined,
      },
      skillProgress:
        ch.skillProgress && typeof ch.skillProgress === 'object' ? ch.skillProgress : {},
    };
  }

  const seenClockIds = new Set<string>();
  const normalizedClocks = Array.isArray((parsed.data as Record<string, unknown>).clocks)
    ? ((parsed.data as Record<string, unknown>).clocks as Array<Record<string, unknown>>)
        .map((c) => {
          if (!c || typeof c !== 'object') return null;
          const id = typeof c.id === 'string' ? c.id.trim() : '';
          const label = typeof c.label === 'string' ? c.label.trim() : '';
          const kind = c.kind;
          if (
            !id ||
            !label ||
            seenClockIds.has(id) ||
            (kind !== 'trouble' && kind !== 'wanted' && kind !== 'rumor' && kind !== 'opportunity')
          ) {
            return null;
          }
          seenClockIds.add(id);
          const segments: 4 | 6 = c.segments === 6 ? 6 : 4;
          const rawFilled =
            typeof c.filled === 'number' && Number.isFinite(c.filled) ? Math.floor(c.filled) : 0;
          const linkedNpcId =
            typeof c.linkedNpcId === 'string' && normalizedChars[c.linkedNpcId]
              ? c.linkedNpcId
              : undefined;
          const locationId =
            typeof c.locationId === 'string' && locIdSet.has(c.locationId)
              ? c.locationId
              : undefined;
          const consequence =
            typeof c.consequence === 'string' && c.consequence.trim()
              ? c.consequence.trim()
              : undefined;
          return {
            id,
            label,
            kind,
            segments,
            filled: Math.max(0, Math.min(segments, rawFilled)),
            ...(linkedNpcId ? { linkedNpcId } : {}),
            ...(locationId ? { locationId } : {}),
            ...(consequence ? { consequence } : {}),
          };
        })
        .filter((c): c is NonNullable<typeof c> => c !== null)
    : [];

  const normalizedBios = parsed.data.biographies.map((b) => ({
    ...b,
    retired: b.retired === true ? true : undefined,
  }));

  const normalizedNarrativeLog = parsed.data.narrativeLog.map((entry) => ({
    ...entry,
    starred: entry.starred === true ? true : undefined,
  }));

  const rawDs = (parsed.data as Record<string, unknown>).deathSettlementState;
  const normalizedDs =
    rawDs && typeof rawDs === 'object'
      ? {
          ...(rawDs as Record<string, unknown>),
          isRetirement: (rawDs as Record<string, unknown>).isRetirement === true ? true : undefined,
        }
      : undefined;

  const normalized = {
    ...parsed.data,
    pendingWishChoices: parsed.data.characters[parsed.data.activeCharacterId].wish?.completed
      ? undefined : parsed.data.pendingWishChoices,
    characters: normalizedChars,
    biographies: normalizedBios,
    narrativeLog: normalizedNarrativeLog,
    deathSettlementState: normalizedDs,
    map: {
      ...parsed.data.map,
      locations: parsed.data.map.locations.map((loc) => ({
        ...loc,
        statusTags: Array.isArray(loc.statusTags)
          ? Array.from(
              new Set(
                loc.statusTags.filter((t): t is LocationStatusTag =>
                  VALID_LOCATION_STATUS_TAGS.has(t as LocationStatusTag),
                ),
              ),
            ).slice(0, 2)
          : [],
      })),
    },
    groupCards: Array.isArray(parsed.data.groupCards)
      ? parsed.data.groupCards.map((g) => ({
          ...g,
          clout:
            g.clout === 'declining' || g.clout === 'steady' || g.clout === 'rising'
              ? g.clout
              : 'steady',
        }))
      : [],
    traitCards: Array.isArray(parsed.data.traitCards) ? parsed.data.traitCards : [],
    clues: Array.isArray((parsed.data as Record<string, unknown>).clues)
      ? ((parsed.data as Record<string, unknown>).clues as unknown[])
      : [],
    estates: Array.isArray((parsed.data as Record<string, unknown>).estates)
      ? ((parsed.data as Record<string, unknown>).estates as unknown[])
      : [],
    clocks: normalizedClocks,
    ironman: (parsed.data as Record<string, unknown>).ironman === true,
    playerNotes:
      typeof (parsed.data as Record<string, unknown>).playerNotes === 'string'
        ? ((parsed.data as Record<string, unknown>).playerNotes as string).slice(0, 600)
        : undefined,
    companionNpcId:
      typeof (parsed.data as Record<string, unknown>).companionNpcId === 'string' &&
      normalizedChars[(parsed.data as Record<string, unknown>).companionNpcId as string]
        ? ((parsed.data as Record<string, unknown>).companionNpcId as string)
        : undefined,
  };

  return normalized as unknown as WorldSave;
}
