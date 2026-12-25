import { z } from 'zod';
import type { AiConfig, FreeActionSideEffect, TranslatedFreeAction } from '@/types/ai';
import type { EraPack } from '@/types/era';
import type { WorldSave } from '@/types/world';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { getLegalQuestExits } from '@/engine/questEngine';
import { isAiReady } from './aiConfigStore';
import { runValidatedJsonTask } from './aiGuard';
import type { ClientRequestOptions } from './openaiClient';
import { buildBaseSystemPrompt, formatSliceBrief } from './prompts';

const attributeSchema = z.enum(['physique', 'agility', 'mind', 'charm']);
const skillSchema = z.enum([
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
const difficultySchema = z.enum(['easy', 'normal', 'hard', 'extreme']);

const sideEffectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('moneyDelta'), amount: z.number().int().min(-80).max(80) }),
  z.object({ kind: z.literal('hpDelta'), amount: z.number().int().min(-5).max(3) }),
  z.object({ kind: z.literal('reputationDelta'), amount: z.number().int().min(-12).max(12) }),
  z.object({ kind: z.literal('addFact'), summary: z.string().min(4).max(60) }),
  z.object({
    kind: z.literal('affinityDelta'),
    targetNpcId: z.string().min(1),
    amount: z.number().int().min(-20).max(20),
  }),
]);

const tierTextMapSchema = z.object({
  crit_failure: z.string().min(4).max(120),
  failure: z.string().min(4).max(120),
  success: z.string().min(4).max(120),
  crit_success: z.string().min(4).max(120),
});

const freeActionResponseSchema = z.object({
  feasible: z.boolean(),
  rejectReason: z.string().max(120).optional(),
  label: z.string().min(2).max(28).optional(),
  attribute: attributeSchema.optional(),
  skill: skillSchema.optional(),
  difficulty: difficultySchema.optional(),
  questExitMapping: z
    .object({
      crit_failure: z.string().min(1),
      failure: z.string().min(1),
      success: z.string().min(1),
      crit_success: z.string().min(1),
    })
    .optional(),
  sideEffects: z.array(sideEffectSchema).max(2).optional(),
  outcomePreview: tierTextMapSchema.optional(),
  outcomeText: tierTextMapSchema.optional(),
});

export interface FreeActionTranslateResult {
  translated: TranslatedFreeAction;
  usedFallback: boolean;
  fallbackReason?: string;
}

export async function translateFreeAction(
  userText: string,
  save: WorldSave,
  pack: EraPack,
  config: AiConfig,
  opts?: ClientRequestOptions,
): Promise<FreeActionTranslateResult> {
  const cleanedInput = userText.trim();
  const makeRejected = (reason: string): TranslatedFreeAction => ({
    feasible: false,
    rejectReason: reason,
    userText: cleanedInput,
    label: '未成之举',
    attribute: 'mind',
    difficulty: 'normal',
    sideEffects: [],
    outcomePreview: { crit_failure: '', failure: '', success: '', crit_success: '' },
    outcomeText: { crit_failure: '', failure: '', success: '', crit_success: '' },
  });

  if (!cleanedInput) {
    return { translated: makeRejected('请输入你想采取的行动。'), usedFallback: true };
  }
  if (!isAiReady(config)) {
    return { translated: makeRejected('AI 未启用，请先在设置中启用 AI 再使用自由行动。'), usedFallback: true };
  }

  const slice = buildAiContextSlice(save, pack);
  const activeQuest = save.activeQuests.find((q) => q.status === 'active');
  const legalExits = activeQuest ? getLegalQuestExits(activeQuest, pack) : null;
  const presentNpcIds = new Set(slice.presentNpcs.map((n) => n.id));

  const res = await runValidatedJsonTask({
    config,
    messages: [
      { role: 'system', content: buildBaseSystemPrompt(slice) },
      {
        role: 'user',
        content: [
          formatSliceBrief(slice),
          '',
          `玩家试图采取的自由行动：「${cleanedInput}」`,
          '请判断该行动是否合乎当前处境与写实无超自然世界观，并翻译为结构化检定，只返回 JSON：',
          '- 若不可行（如超自然法术、凭空变物、当前无此人/无此条件），返回 {"feasible":false,"rejectReason":"古风委婉拒绝说明"}。',
          '- 若可行，返回：',
          '{',
          '  "feasible": true,',
          '  "label": "简短行动标题(<=14字)",',
          '  "attribute": "physique|agility|mind|charm",',
          '  "skill": "combat|stealth|perception|persuasion|medicine|survival|lore|craft|trade|intimidate",',
          '  "difficulty": "easy|normal|hard|extreme",',
          ...(legalExits
            ? [
                `  "questExitMapping": {"crit_failure":"白名单之一","failure":"白名单之一","success":"白名单之一","crit_success":"白名单之一"}, // 必须严格选自合法出口白名单：[${legalExits.join(', ')}]`,
              ]
            : []),
          '  "sideEffects": [最多2条，可选 kind: moneyDelta(-80~80), hpDelta(-5~3), reputationDelta(-12~12), addFact(summary), affinityDelta(targetNpcId须在场, amount -20~20)],',
          '  "outcomePreview": {"crit_failure":"...","failure":"...","success":"...","crit_success":"..."},',
          '  "outcomeText": {"crit_failure":"...","failure":"...","success":"...","crit_success":"..."}',
          '}',
        ].join('\n'),
      },
    ],
    schema: freeActionResponseSchema,
    ruleCheck: (d) => {
      if (!d.feasible) {
        return d.rejectReason && d.rejectReason.trim().length >= 3 ? null : 'feasible 为 false 时必须提供 rejectReason';
      }
      if (!d.label || !d.attribute || !d.difficulty || !d.outcomeText) {
        return '可行行动缺少 label / attribute / difficulty / outcomeText';
      }
      if (d.sideEffects) {
        if (d.sideEffects.length > 2) return '副作用最多 2 条';
        for (const se of d.sideEffects) {
          if (se.kind === 'affinityDelta' && !presentNpcIds.has(se.targetNpcId)) {
            return `affinityDelta 引用了不在场人物 ${se.targetNpcId}`;
          }
        }
      }
      if (legalExits) {
        if (!d.questExitMapping) {
          return `当前正在执行委托，必须提供 questExitMapping（合法白名单：${legalExits.join(', ')}）`;
        }
        const legalSet = new Set(legalExits);
        for (const tier of ['crit_failure', 'failure', 'success', 'crit_success'] as const) {
          const mapped = d.questExitMapping[tier];
          if (!legalSet.has(mapped)) {
            return `questExitMapping.${tier}="${mapped}" 不在当前阶段合法出口白名单 [${legalExits.join(', ')}] 内`;
          }
        }
      }
      return null;
    },
    fallback: () => ({
      feasible: false,
      rejectReason: '眼下局势纷杂，此举一时难以施展，不妨改试下方已有选项或换个说法。',
    }),
    retries: 1,
    requestOpts: { ...opts, maxTokens: 520 },
  });

  if (res.usedFallback || !res.data.feasible) {
    return {
      translated: makeRejected(
        res.data.rejectReason || res.fallbackReason || '此举当下难以施行。',
      ),
      usedFallback: res.usedFallback,
      fallbackReason: res.fallbackReason,
    };
  }

  const d = res.data;
  const sideEffects: FreeActionSideEffect[] = (d.sideEffects ?? []).slice(0, 2);

  return {
    translated: {
      feasible: true,
      userText: cleanedInput,
      label: d.label!,
      attribute: d.attribute!,
      skill: d.skill,
      difficulty: d.difficulty!,
      questId: activeQuest?.id,
      questExitMapping: activeQuest ? d.questExitMapping : undefined,
      sideEffects,
      outcomePreview: d.outcomePreview ?? {
        crit_failure: '大失败：弄巧成拙，代价沉重。',
        failure: '失败：事与愿违，局势生变。',
        success: '成功：另辟蹊径达成所图。',
        crit_success: '大成功：奇谋奏效，额外获益。',
      },
      outcomeText: d.outcomeText!,
    },
    usedFallback: false,
  };
}
