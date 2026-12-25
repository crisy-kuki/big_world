import { z } from 'zod';
import { CURRENT_SCHEMA_VERSION } from '@/engine/constants';
import type { WorldSave } from '@/types/world';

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
    skill: z.string().optional(),
    difficulty: z.enum(['easy', 'normal', 'hard', 'extreme']),
    dc: z.number(),
    rawD20: z.number().int().min(1).max(20),
    modifier: z.number(),
    total: z.number(),
    tier: z.enum(['crit_failure', 'failure', 'success', 'crit_success']),
    canUseFate: z.boolean(),
    fateUsed: z.boolean(),
    context: z.record(z.unknown()),
    preview: z.record(z.string()),
  })
  .nullable();

const worldSaveSchema = z
  .object({
    schemaVersion: z.number().int(),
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
    activeCharacterId: z.string(),
    map: z.object({
      regionName: z.string().min(1),
      locations: z.array(z.record(z.unknown())).min(1),
      roads: z.array(z.record(z.unknown())),
    }),
    characters: z.record(z.record(z.unknown())),
    activeQuests: z.array(z.record(z.unknown())),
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
  .passthrough();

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
    nextIdCounter: typeof raw.nextIdCounter === 'number' ? raw.nextIdCounter : 1000,
  };
}

export function migrateSave(raw: unknown): WorldSave {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('存档格式无效：文件根部必须为 JSON 对象。');
  }

  let data = { ...(raw as Record<string, unknown>) };
  const version = typeof data.schemaVersion === 'number' ? data.schemaVersion : 0;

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

  const normalized = {
    ...parsed.data,
    groupCards: Array.isArray(parsed.data.groupCards) ? parsed.data.groupCards : [],
    traitCards: Array.isArray(parsed.data.traitCards) ? parsed.data.traitCards : [],
  };

  return normalized as unknown as WorldSave;
}
