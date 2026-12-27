import { SEASON_LABELS } from '@/engine/constants';
import type { Season, WorldSave } from '@/types/world';

export type TimelineCategory = 'all' | 'war' | 'disaster' | 'people' | 'legacy';
export type TimelineItemCategory = Exclude<TimelineCategory, 'all'>;

export interface TimelineItem {
  id: string;
  year: number;
  season?: Season;
  category: TimelineItemCategory;
  badge: string;
  title: string;
  detail: string;
  locationName?: string;
}

export interface TimelineYearGroup {
  year: number;
  items: TimelineItem[];
}

export const TIMELINE_CATEGORY_LABELS: Record<TimelineCategory, string> = {
  all: '全部',
  war: '战乱',
  disaster: '天灾',
  people: '人物',
  legacy: '前世',
};

function classifyFact(tags: string[], summary: string): TimelineItemCategory {
  const joined = `${tags.join(' ')} ${summary}`;
  if (/war|combat|outlaw|战|兵|匪|寇|乱|攻|剿/.test(joined)) return 'war';
  if (/weather|health|disaster|famine|plague|旱|涝|雪|疫|灾|饥|火灾|焚毁|焚屋|灾荒|饥荒|荒年/.test(joined)) {
    return 'disaster';
  }
  if (/legacy|predecessor|trace|estate|legend|death|前世|先人|祖宅|留痕|秘匣|传闻|亡故/.test(joined)) {
    return 'legacy';
  }
  return 'people';
}

/**
 * Aggregates WorldFacts, generational biographies, and legends into a filterable
 * centennial world timeline grouped by year (ascending or descending).
 */
export function buildWorldTimeline(
  save: WorldSave,
  filter: TimelineCategory = 'all',
  order: 'asc' | 'desc' = 'desc',
): TimelineYearGroup[] {
  const locMap = new Map(save.map.locations.map((l) => [l.id, l.name]));
  const items: TimelineItem[] = [];

  for (const bio of save.biographies) {
    items.push({
      id: `tl_bio_birth_${bio.id}`,
      year: bio.birthYear,
      category: 'legacy',
      badge: `第${bio.generation}世·生`,
      title: `【${bio.name}】降生于世`,
      detail: `第 ${bio.generation} 世主角诞生（${bio.birthYear}—${bio.deathYear}年）。`,
    });
    const epithetText = bio.epithet ? ` · ${bio.retired ? '评语' : '盖棺'}「${bio.epithet}」` : '';
    items.push({
      id: `tl_bio_death_${bio.id}`,
      year: bio.deathYear,
      category: 'legacy',
      badge: bio.retired ? `第${bio.generation}世·隐` : `第${bio.generation}世·殁`,
      title: bio.retired
        ? `【${bio.name}】归隐传火${epithetText}`
        : `【${bio.name}】辞世${epithetText}`,
      detail: bio.eulogy ? `${bio.eulogy}（${bio.deathCause}）` : bio.summary,
    });
  }

  const activePc = save.characters[save.activeCharacterId];
  if (activePc && !save.biographies.some((b) => b.characterId === activePc.id)) {
    items.push({
      id: `tl_pc_birth_${activePc.id}`,
      year: activePc.birthYear,
      category: 'legacy',
      badge: `今世·第${save.generation}世`,
      title: `【${activePc.name}】入世`,
      detail: `当代主角降生于 ${locMap.get(activePc.locationId) ?? '乡野'}。`,
      locationName: locMap.get(activePc.locationId),
    });
  }

  for (const leg of save.legends) {
    items.push({
      id: `tl_leg_${leg.id}`,
      year: leg.year,
      category: 'legacy',
      badge: '坊间传说',
      title: leg.title,
      detail: leg.aiDriftedText || leg.originalText,
      locationName: locMap.get(leg.locationId),
    });
  }

  for (const fact of save.facts) {
    const cat = classifyFact(fact.tags, fact.summary);
    const seasonLabel = SEASON_LABELS[fact.season] ?? '';
    items.push({
      id: `tl_fact_${fact.id}`,
      year: fact.year,
      season: fact.season,
      category: cat,
      badge: `${TIMELINE_CATEGORY_LABELS[cat]}${seasonLabel ? `·${seasonLabel}` : ''}`,
      title: locMap.get(fact.locationId) ? `${locMap.get(fact.locationId)}纪事` : '天下纪事',
      detail: fact.summary,
      locationName: locMap.get(fact.locationId),
    });
  }

  const filtered = filter === 'all' ? items : items.filter((item) => item.category === filter);
  const byYear = new Map<number, TimelineItem[]>();
  for (const item of filtered) {
    const arr = byYear.get(item.year) ?? [];
    arr.push(item);
    byYear.set(item.year, arr);
  }

  const seasonRank: Record<string, number> = { spring: 1, summer: 2, autumn: 3, winter: 4 };
  const years = Array.from(byYear.keys()).sort((a, b) => (order === 'asc' ? a - b : b - a));
  return years.map((year) => {
    const groupItems = [...byYear.get(year)!].sort((a, b) => {
      const sa = a.season ? (seasonRank[a.season] ?? 0) : 0;
      const sb = b.season ? (seasonRank[b.season] ?? 0) : 0;
      return order === 'asc' ? sa - sb : sb - sa;
    });
    return { year, items: groupItems };
  });
}
