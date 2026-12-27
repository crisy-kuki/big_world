import { z } from 'zod';
import { parseBook } from '@/sim/rules';
import type { EraPack } from '@/types/era';

const attributeKeySchema = z.enum(['physique', 'agility', 'mind', 'charm']);
const skillKeySchema = z.enum([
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
]);
const chaosSchema = z.enum(['peaceful', 'unrest', 'chaotic']);
const difficultySchema = z.enum(['easy', 'normal', 'hard', 'extreme']);
const rollTierSchema = z.enum(['crit_failure', 'failure', 'success', 'crit_success']);
const domainSchema = z.enum(['weather', 'war', 'wildlife', 'health']);

const itemTemplateSchema = z.object({
  name: z.string().min(1),
  category: z.enum(['heirloom', 'tool', 'medicine', 'valuables', 'quest', 'misc']),
  value: z.number().int().min(0),
  description: z.string().min(1),
});

const presetBackgroundSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  tagline: z.string().min(1),
  dynastyName: z.string().min(1),
  regionName: z.string().min(1),
  summary: z.string().min(1),
  factions: z.array(z.string().min(1)).min(1),
  customs: z.string().min(1),
  rumors: z.array(z.string().min(1)).min(1),
  defaultChaos: chaosSchema,
  factionMembers: z.record(z.string(), z.array(z.string().min(1)).min(1)).optional(),
});

const worldEventEffectsSchema = z.object({
  wealthDelta: z.number().int().optional(),
  hpDelta: z.number().int().optional(),
  moneyDelta: z.number().int().optional(),
  reputationDelta: z.number().int().optional(),
  addFlag: z.string().optional(),
  addScar: z.object({ name: z.string().min(1), maxHpPenalty: z.number().int().min(1) }).optional(),
  addItem: itemTemplateSchema.optional(),
  grantSkill: skillKeySchema.optional(),
  attrDelta: z.record(attributeKeySchema, z.number().int()).optional(),
  spawnCombat: z
    .object({
      enemyName: z.string().min(1),
      enemyHp: z.number().int().min(1),
      enemyAttack: z.number().int(),
      enemyDefense: z.number().int(),
    })
    .optional(),
  instantDeath: z.boolean().optional(),
  factTag: z.string().optional(),
});

const worldEventEntrySchema = z.object({
  id: z.string().min(1),
  domain: domainSchema,
  tier: rollTierSchema,
  phases: z.array(z.enum(['infancy', 'adult', 'reincarnation'])).min(1),
  chaosFilter: z.array(chaosSchema).optional(),
  requireFlag: z.string().optional(),
  title: z.string().min(1),
  text: z.string().min(1),
  factSummary: z.string().min(1),
  effects: worldEventEffectsSchema,
});

const questOutcomeSchema = z.object({
  text: z.string().min(1),
  nextStageId: z.string().min(1),
  hpDelta: z.number().int().optional(),
  moneyDelta: z.number().int().optional(),
  reputationDelta: z.number().int().optional(),
  days: z.number().int().min(0).optional(),
  addFact: z.string().optional(),
  triggerCombat: z
    .object({
      enemyName: z.string().min(1),
      enemyHp: z.number().int().min(1),
      enemyAttack: z.number().int(),
      enemyDefense: z.number().int(),
    })
    .optional(),
  grantSkillExp: skillKeySchema.optional(),
  suppressBaseRewards: z.boolean().optional(),
  suppressBaseReputation: z.boolean().optional(),
});

const questOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  attribute: attributeKeySchema,
  skill: skillKeySchema.optional(),
  difficulty: difficultySchema,
  outcomes: z.object({
    crit_failure: questOutcomeSchema,
    failure: questOutcomeSchema,
    success: questOutcomeSchema,
    crit_success: questOutcomeSchema,
  }),
});

const questStageSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  locationHint: z.enum(['current', 'other_settlement', 'wilderness']),
  options: z.array(questOptionSchema).min(2),
});

const questArchetypeSchema = z.object({
  id: z.string().min(1),
  archetype: z.string().min(1),
  titleTemplate: z.string().min(1),
  summaryTemplate: z.string().min(1),
  hookPreference: z.array(z.enum(['wish', 'close_npc', 'background', 'predecessor', 'reputation'])).min(1),
  minChaos: z.array(chaosSchema).optional(),
  rewardMoney: z.number().int().min(0),
  rewardReputation: z.number().int(),
  rewardSkill: skillKeySchema,
  stages: z.array(questStageSchema).min(3),
  legacyHookTitle: z.string().min(1),
  legacyHookSummary: z.string().min(1),
}).superRefine((quest, ctx) => {
  const stageIds = new Set<string>();
  for (let i = 0; i < quest.stages.length; i++) {
    const st = quest.stages[i];
    if (stageIds.has(st.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stages', i, 'id'],
        message: `重复的任务阶段 ID：${st.id}`,
      });
    }
    stageIds.add(st.id);
  }
  for (let i = 0; i < quest.stages.length; i++) {
    const st = quest.stages[i];
    const optIds = new Set<string>();
    for (let j = 0; j < st.options.length; j++) {
      const opt = st.options[j];
      if (optIds.has(opt.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['stages', i, 'options', j, 'id'],
          message: `重复的任务选项 ID：${opt.id}`,
        });
      }
      optIds.add(opt.id);
      for (const tier of ['crit_failure', 'failure', 'success', 'crit_success'] as const) {
        const nextId = opt.outcomes[tier].nextStageId;
        if (nextId !== 'COMPLETE' && nextId !== 'FAIL' && !stageIds.has(nextId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['stages', i, 'options', j, 'outcomes', tier, 'nextStageId'],
            message: `无效的跳转阶段 ID：${nextId}`,
          });
        }
      }
    }
  }
});

export const eraPackSchema = z.object({
  simulation: z.unknown().transform((raw, ctx) => {
    try { return parseBook(raw); }
    catch (error) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: (error as Error).message });
      return z.NEVER;
    }
  }).optional(),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  startYear: z.number().int(),
  presets: z.array(presetBackgroundSchema).min(1),
  surnames: z.array(z.string().min(1)).min(5),
  givenNamesMale: z.array(z.string().min(1)).min(5),
  givenNamesFemale: z.array(z.string().min(1)).min(5),
  occupationsByClass: z.object({
    destitute: z.array(z.string().min(1)).min(1),
    peasant: z.array(z.string().min(1)).min(1),
    artisan: z.array(z.string().min(1)).min(1),
    scholar: z.array(z.string().min(1)).min(1),
    merchant: z.array(z.string().min(1)).min(1),
    gentry: z.array(z.string().min(1)).min(1),
  }),
  traits: z.array(z.string().min(1)).min(4),
  traitsByClass: z
    .object({
      destitute: z.array(z.string().min(1)).min(2),
      peasant: z.array(z.string().min(1)).min(2),
      artisan: z.array(z.string().min(1)).min(2),
      scholar: z.array(z.string().min(1)).min(2),
      merchant: z.array(z.string().min(1)).min(2),
      gentry: z.array(z.string().min(1)).min(2),
    })
    .optional(),
  goals: z.array(z.string().min(1)).min(4),
  secrets: z.array(z.string().min(1)).min(4),
  appearances: z.array(z.string().min(1)).min(4),
  settlementNames: z.object({
    city: z.array(z.string().min(1)).min(1),
    town: z.array(z.string().min(1)).min(2),
    village: z.array(z.string().min(1)).min(1),
    wilderness: z.array(z.string().min(1)).min(5),
  }),
  heirlooms: z.array(itemTemplateSchema).min(2),
  shopItems: z.array(itemTemplateSchema).min(2),
  wishTemplates: z
    .array(
      z.object({
        id: z.string().min(1),
        kind: z.enum(['find_kin', 'wealth', 'renown', 'avenge', 'relic', 'peace']),
        title: z.string().min(1),
        description: z.string().min(1),
        triggerFlag: z.string().optional(),
        targetAmount: z.number().int().optional(),
      }),
    )
    .min(2),
  worldEvents: z.array(worldEventEntrySchema).min(16),
  questArchetypes: z.array(questArchetypeSchema).min(1),
  infancyChoices: z
    .array(
      z.object({
        round: z.number().int().min(1).max(4),
        prompt: z.string().min(1),
        options: z
          .array(
            z.object({
              id: z.string().min(1),
              label: z.string().min(1),
              domain: domainSchema,
            }),
          )
          .min(2),
      }),
    )
    .min(1),
  styleGuide: z.object({
    tone: z.string().min(1),
    currencyUnit: z.string().min(1),
    legendDriftTemplates: z
      .array(
        z.string().min(1).refine((s) => s.includes('{text}'), {
          message: '传说走样模板必须包含 {text} 占位符',
        }),
      )
      .min(1),
  }),
}).superRefine((pack, ctx) => {
  const checkUnique = (items: Array<{ id: string }>, field: string) => {
    const seen = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      if (seen.has(items[i].id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field, i, 'id'],
          message: `重复的 ID：${items[i].id}`,
        });
      }
      seen.add(items[i].id);
    }
  };
  checkUnique(pack.presets, 'presets');
  checkUnique(pack.worldEvents, 'worldEvents');
  checkUnique(pack.questArchetypes, 'questArchetypes');
});

export function validateEraPack(raw: unknown): EraPack {
  return eraPackSchema.parse(raw) as EraPack;
}

export function parseEraPackJson(jsonText: string): EraPack {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('自定义时代包不是合法的 JSON 文件，请检查格式。');
  }
  const parsed = eraPackSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || '根节点'}：${issue.message}`)
      .join('；');
    throw new Error(`时代包字段校验未通过（共 ${parsed.error.issues.length} 处）：${details}`);
  }
  return parsed.data as EraPack;
}
