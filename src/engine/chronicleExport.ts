import type { EraPack } from '@/types/era';
import type { WorldSave } from '@/types/world';
import { SEASON_LABELS, SOCIAL_CLASS_LABELS } from './constants';
import { getDriftedLegendText } from './deathAndLegacy';

const CHAOS_LABELS: Record<WorldSave['chaos'], string> = {
  peaceful: '太平',
  unrest: '动荡',
  chaotic: '大乱',
};

/**
 * Pure chronological chronicle exporter turning a WorldSave into a readable Chinese Markdown document:
 * World overview & groups, chronological biographies (+ current living protagonist),
 * high-weight world facts, and legends (including drifted rumor versions).
 */
export function buildChronicleMarkdown(save: WorldSave, pack: EraPack): string {
  const locMap = new Map(save.map.locations.map((l) => [l.id, l.name]));
  const pc = save.characters[save.activeCharacterId];
  const lines: string[] = [];

  lines.push(`# 《大世书》历代编年史 · ${save.worldTitle}`);
  lines.push('');
  lines.push(`> 纪元：${pack.name} · 郡域：${save.map.regionName} · 世道：${CHAOS_LABELS[save.chaos]}`);
  lines.push(
    `> 当前时序：${save.year} 年${SEASON_LABELS[save.season]} · 第 ${save.generation} 世 · 世界种子 \`${save.seed}\``,
  );
  lines.push(
    `> 卷帙统计：已录历代生平 ${save.biographies.length} 卷 · 重要纪事 ${save.facts.filter((f) => f.weight >= 2).length} 条 · 坊间传说 ${save.legends.length} 则 · 世间留痕 ${save.traces.length} 处`,
  );
  lines.push('');

  // Section 1: World Overview & Groups
  lines.push('## 一、世界志与风土');
  lines.push('');
  lines.push(save.worldSummary);
  lines.push('');
  lines.push(`- **民风习俗**：${save.customs}`);
  if (save.factions.length > 0) {
    lines.push(`- **主要势力**：${save.factions.join('、')}`);
  }
  if (save.storyDirectives?.collectiveEthos) {
    lines.push(`- **群体风气**：${save.storyDirectives.collectiveEthos}`);
  }
  if (save.storyDirectives?.centralConflict) {
    lines.push(`- **核心矛盾**：${save.storyDirectives.centralConflict}`);
  }
  if (save.storyDirectives?.longBackground) {
    lines.push('');
    lines.push('### 长篇背景');
    lines.push('');
    lines.push(save.storyDirectives.longBackground);
  }
  if (save.groupCards && save.groupCards.length > 0) {
    lines.push('');
    lines.push('### 各地收录群体');
    lines.push('');
    for (const grp of save.groupCards) {
      const place = grp.locationName ? `（${grp.locationName}）` : '';
      lines.push(
        `- **${grp.name}**${place} · 特征：${grp.sharedTraits.join('、')} —— ${grp.description}`,
      );
    }
  }
  lines.push('');

  // Section 2: Chronological Biographies (+ Living Protagonist)
  lines.push('## 二、历代生平录');
  lines.push('');
  const sortedBios = [...save.biographies].sort(
    (a, b) => a.generation - b.generation || a.deathYear - b.deathYear,
  );
  if (sortedBios.length === 0) {
    lines.push('_尚无先人故去，以下仅记当世行迹。_');
    lines.push('');
  } else {
    for (const bio of sortedBios) {
      const lifespan = Math.max(0, bio.deathYear - bio.birthYear);
      lines.push(
        `### 第 ${bio.generation} 世 · ${bio.name}${bio.epithet ? ` · 「${bio.epithet}」` : ''}（${bio.birthYear}—${bio.deathYear}年${bio.retired ? '·功成归隐' : `，享年 ${lifespan} 岁`}）`,
      );
      lines.push('');
      if (bio.eulogy) {
        lines.push(`> **盖棺判词**：${bio.eulogy}`);
        lines.push('');
      }
      lines.push(
        bio.retired
          ? `- **出身**：${bio.backgroundTitle} · **隐居地**：${bio.deathLocationName} · **去向**：功成归隐`
          : `- **出身**：${bio.backgroundTitle} · **终所**：${bio.deathLocationName} · **死因**：${bio.deathCause}`,
      );
      if (bio.wishTitle) {
        lines.push(`- **生平心愿**：${bio.wishTitle}（${bio.wishCompleted ? '已得偿' : '未竟'}）`);
      }
      lines.push('');
      lines.push(bio.aiPolishedSummary?.trim() || bio.summary);
      const starredForBio = save.narrativeLog
        .filter((e) => e.starred && e.year >= bio.birthYear && e.year <= bio.deathYear)
        .map((e) => e.text.replace(/\s+/g, ' ').trim())
        .filter((txt) => !bio.highlights.some((h) => h.includes(txt.slice(0, 16))))
        .map((txt) => `★ ${txt.slice(0, 80)}`);
      const combinedHighlights = Array.from(new Set([...starredForBio, ...bio.highlights]));
      if (combinedHighlights.length > 0) {
        lines.push('');
        lines.push('**生平要记**：');
        for (const h of combinedHighlights) {
          lines.push(`- ${h}`);
        }
      }
      lines.push('');
    }
  }

  if (pc && pc.status === 'alive' && !save.biographies.some((b) => b.characterId === pc.id)) {
    const age = Math.max(0, save.year - pc.birthYear);
    const curLoc = locMap.get(pc.locationId) ?? '郡中';
    lines.push(`### 当世在世 · 第 ${pc.generation ?? save.generation} 世 ${pc.name}（今 ${age} 岁）`);
    lines.push('');
    lines.push(
      `- **身份**：${SOCIAL_CLASS_LABELS[pc.socialClass]}${pc.occupation} · **所在**：${curLoc} · **银钱**：${pc.money} 钱 · **名声**：${pc.reputation}`,
    );
    if (pc.traits.length > 0) {
      lines.push(`- **性格特质**：${pc.traits.join('、')}`);
    }
    if (pc.wish) {
      lines.push(
        `- **此生心愿**：${pc.wish.title}（${pc.wish.completed ? '已得偿' : '追寻中'}）`,
      );
    }
    lines.push('');
  }

  // Section 3: High-Weight World Facts (Chronological Timeline)
  lines.push('## 三、世事编年（重要纪事）');
  lines.push('');
  const importantFacts = save.facts.filter((f) => f.weight >= 2);
  const factsToShow =
    importantFacts.length > 0 ? importantFacts : save.facts.slice(-20);
  const seasonRank: Record<string, number> = { spring: 1, summer: 2, autumn: 3, winter: 4 };
  const sortedFacts = [...factsToShow].sort(
    (a, b) => a.year - b.year || (seasonRank[a.season] ?? 0) - (seasonRank[b.season] ?? 0),
  );
  if (sortedFacts.length === 0) {
    lines.push('_暂未录得重要世事纪事。_');
  } else {
    for (const fact of sortedFacts) {
      const place = locMap.get(fact.locationId);
      const placeTag = place ? `【${place}】` : '';
      const weightMark = fact.weight >= 3 ? '★ ' : '';
      lines.push(
        `- **${fact.year}年${SEASON_LABELS[fact.season]}** ${placeTag}${weightMark}${fact.summary}`,
      );
    }
  }
  lines.push('');

  // Section 4: Legends (Original + Drifted Versions)
  lines.push('## 四、坊间传说录');
  lines.push('');
  const sortedLegends = [...save.legends].sort((a, b) => a.year - b.year);
  if (sortedLegends.length === 0) {
    lines.push('_暂未流传坊间传说。_');
  } else {
    for (const leg of sortedLegends) {
      const place = locMap.get(leg.locationId);
      const driftedText =
        leg.aiDriftedText?.trim() || getDriftedLegendText(leg, save.year, pack);
      const isDrifted = driftedText !== leg.originalText;
      lines.push(
        `### ${leg.year}年 · ${leg.title}${place ? `（${place}）` : ''}${isDrifted ? ' · 已走样' : ''}`,
      );
      lines.push('');
      lines.push(`- **旧闻原貌**：${leg.originalText}`);
      if (isDrifted) {
        lines.push(`- **今世流传**：${driftedText}`);
      }
      lines.push('');
    }
  }

  const allStarred = save.narrativeLog.filter((e) => e.starred);
  if (allStarred.length > 0) {
    lines.push('## 五、标星高光辑录');
    lines.push('');
    for (const entry of allStarred) {
      lines.push(
        `- **${entry.year}年${SEASON_LABELS[entry.season]}** ★ ${entry.text.replace(/\s+/g, ' ').trim()}`,
      );
    }
    lines.push('');
  }

  if (save.playerNotes && save.playerNotes.trim()) {
    lines.push(allStarred.length > 0 ? '## 六、执笔手记' : '## 五、执笔手记');
    lines.push('');
    lines.push(save.playerNotes.trim());
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}
