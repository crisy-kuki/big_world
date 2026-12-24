import type { AiContextSlice } from '@/types/ai';

export function buildBaseSystemPrompt(slice: AiContextSlice): string {
  const superRule =
    slice.supernatural === 'none'
      ? '【严禁超自然】本世界为写实古代，严禁出现修仙、法术、御剑、天雷、妖魔、系统面板等任何超自然元素。'
      : '请贴合当前世界的超自然程度设定。';

  return [
    '你是单机文字跑团游戏《大世书》的叙事与设定助手。',
    `文风要求：${slice.styleTone}。行文简练有画面感，禁用网文套话与现代网络热词，一律使用简体中文。`,
    superRule,
    '【绝对红线】你绝不掷骰、绝不自行决定行动成败、绝不篡改角色属性/金钱/生死数值、绝不凭空编造未出现在上下文中的地名或关键人物。',
    '不要输出任何思考过程或 <think> 标签。',
  ].join('\n');
}

export function formatSliceBrief(slice: AiContextSlice): string {
  const npcText =
    slice.presentNpcs.length > 0
      ? slice.presentNpcs
          .map(
            (n) =>
              `- ${n.name}（id:${n.id}，${n.occupation}，性格:${n.traits.join('/')}，心愿:${n.goal}${n.affinityWithPlayer !== undefined ? `，好感:${n.affinityWithPlayer}` : ''}）`,
          )
          .join('\n')
      : '（近旁暂无有名人物）';

  const questText = slice.activeQuest
    ? `当前委托：${slice.activeQuest.title}（委托人:${slice.activeQuest.giverName}）\n当前阶段：${slice.activeQuest.stageTitle}（id:${slice.activeQuest.stageId}）— ${slice.activeQuest.stageDescription}\n合法下一阶段出口白名单：${slice.activeQuest.legalNextStageIds.join(', ')}`
    : '当前无进行中委托。';

  return [
    `世界：${slice.worldTitle}（${slice.year}年${slice.seasonLabel}，第${slice.generation}世）`,
    `风俗与势力：${slice.customs}；势力：${slice.factions.join('、')}`,
    `当前地点：${slice.location.name}（${slice.location.description}）`,
    `主角：${slice.player.name}，${slice.player.age}岁，${slice.player.socialClass}${slice.player.occupation}，健康${slice.player.hp}/${slice.player.maxHp}，银钱${slice.player.money}，名声${slice.player.reputation}，性格:${slice.player.traits.join('/')}，随身:${slice.player.inventoryNames.join('、') || '无'}${slice.player.wish ? `，心愿:${slice.player.wish}` : ''}`,
    `在场人物：\n${npcText}`,
    questText,
    `相关世界事实：\n${slice.relevantFacts.slice(0, 6).join('\n') || '无'}`,
    `近期动态：\n${slice.recentEvents.join('\n') || '无'}`,
    `更早摘要：${slice.earlierSummary}`,
  ].join('\n');
}
