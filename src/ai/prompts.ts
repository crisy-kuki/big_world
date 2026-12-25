import type { AiContextSlice } from '@/types/ai';

export function buildBaseSystemPrompt(slice: AiContextSlice): string {
  const superRule =
    slice.supernatural === 'none'
      ? '【严禁超自然】本世界为写实古代，严禁出现修仙、法术、御剑、天雷、妖魔、系统面板等任何超自然元素。'
      : '请贴合当前世界的超自然程度设定。';

  const lines = [
    '你是单机文字跑团游戏《大世书》的叙事与设定助手。',
    `文风要求：${slice.toneOverride || slice.styleTone}。行文简练有画面感，禁用网文套话与现代网络热词，一律使用简体中文。`,
    superRule,
    '【绝对红线】你绝不掷骰、绝不自行决定行动成败、绝不篡改角色属性/金钱/生死数值、绝不凭空编造未出现在上下文中的地名或关键人物。',
    '【群体性格区分】不同群体各自拥有不同的共同性格与行事风格，人物言行须贴合其所属群体特征卡与个人特质，切忌把所有人物写成同一种性格。',
  ];

  if (slice.collectiveEthos) {
    lines.push(`【时代社会大风气】${slice.collectiveEthos}`);
  }
  if (slice.centralConflict) {
    lines.push(`【时代核心矛盾/暗线】${slice.centralConflict}（叙事、传闻与委托钩子应自然贴近此暗线）`);
  }
  if (slice.narrativeTaboos) {
    lines.push(`【玩家叙事偏好与禁区】${slice.narrativeTaboos}`);
  }

  lines.push('不要输出任何思考过程或 <think> 标签。');
  return lines.join('\n');
}

export function formatSliceBrief(slice: AiContextSlice): string {
  const npcText =
    slice.presentNpcs.length > 0
      ? slice.presentNpcs
          .map(
            (n) =>
              `- ${n.name}（id:${n.id}，${n.occupation}${n.groupNames?.length ? `，所属群体:${n.groupNames.join('/')}` : ''}，性格:${n.traits.join('/')}，心愿:${n.goal}${n.affinityWithPlayer !== undefined ? `，好感:${n.affinityWithPlayer}` : ''}）`,
          )
          .join('\n')
      : '（近旁暂无有名人物）';

  const questText = slice.activeQuest
    ? `当前委托：${slice.activeQuest.title}（委托人:${slice.activeQuest.giverName}）\n当前阶段：${slice.activeQuest.stageTitle}（id:${slice.activeQuest.stageId}）— ${slice.activeQuest.stageDescription}\n合法下一阶段出口白名单：${slice.activeQuest.legalNextStageIds.join(', ')}`
    : '当前无进行中委托。';

  const sections = [
    `世界：${slice.worldTitle}（${slice.year}年${slice.seasonLabel}，第${slice.generation}世）`,
    `背景梗概：${slice.worldSummary}`,
  ];

  if (slice.longBackgroundExcerpt) {
    sections.push(`社会长背景：${slice.longBackgroundExcerpt}`);
  }
  sections.push(`风俗与势力：${slice.customs}；势力：${slice.factions.join('、')}`);

  if (slice.relevantGroupCards.length > 0) {
    const grpLines = slice.relevantGroupCards
      .map(
        (g) =>
          `- ${g.name}（共同特征:${g.sharedTraits.join('/')}）：${g.description}${g.attitudeNote ? ` 态度:${g.attitudeNote}` : ''}`,
      )
      .join('\n');
    sections.push(`相关群体特征卡：\n${grpLines}`);
  }

  if (slice.keyNpcHighlights.length > 0) {
    const keyLines = slice.keyNpcHighlights
      .map((k) => `- ${k.name}（${k.occupation}，现居${k.locationName}，性格:${k.traits.join('/')}，所图:${k.goal}）`)
      .join('\n');
    sections.push(`关键人物档案：\n${keyLines}`);
  }

  sections.push(`当前地点：${slice.location.name}（${slice.location.description}）`);
  sections.push(
    `主角：${slice.player.name}，${slice.player.age}岁，${slice.player.socialClass}${slice.player.occupation}，健康${slice.player.hp}/${slice.player.maxHp}，银钱${slice.player.money}，名声${slice.player.reputation}，性格:${slice.player.traits.join('/')}，随身:${slice.player.inventoryNames.join('、') || '无'}${slice.player.wish ? `，心愿:${slice.player.wish}` : ''}`,
  );
  sections.push(`在场人物：\n${npcText}`);

  if (slice.relevantTraitCards.length > 0) {
    const traitLines = slice.relevantTraitCards
      .map(
        (t) =>
          `- ${t.characterName ? `${t.characterName}·` : ''}【${t.name}】：${t.summary} ${t.behaviorGuide}`,
      )
      .join('\n');
    sections.push(`人物特质言行指南：\n${traitLines}`);
  }

  sections.push(questText);
  sections.push(`相关世界事实：\n${slice.relevantFacts.slice(0, 6).join('\n') || '无'}`);
  sections.push(`近期动态：\n${slice.recentEvents.join('\n') || '无'}`);
  sections.push(`更早摘要：${slice.earlierSummary}`);

  return sections.join('\n');
}
