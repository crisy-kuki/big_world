import type { SkillKey } from '@/types/character';
import type { LocationNode, LocationStatusTag, WorldSave } from '@/types/world';
import { LOCATION_STATUS_TAG_META } from './constants';
import { appendEventLog, appendNarrative } from './eventLog';

export interface LocationEconomicModifiers {
  restCostDelta: number;
  restHealDelta: number;
  clinicCostDelta: number;
  oddJobDelta: number;
  pawnBonusRatio: number;
  dangerDelta: number;
}

export function getLocationModifiers(loc: LocationNode | undefined): LocationEconomicModifiers {
  const tags = loc?.statusTags ?? [];
  const mods: LocationEconomicModifiers = {
    restCostDelta: 0,
    restHealDelta: 0,
    clinicCostDelta: 0,
    oddJobDelta: 0,
    pawnBonusRatio: 0,
    dangerDelta: 0,
  };

  for (const tag of tags) {
    if (tag === 'trade_boom') {
      mods.restCostDelta -= 5;
      mods.oddJobDelta += 10;
      mods.pawnBonusRatio += 0.1;
    } else if (tag === 'bandit_plague') {
      mods.dangerDelta += 1;
    } else if (tag === 'strict_officials') {
      mods.dangerDelta -= 1;
      mods.restCostDelta += 5;
    } else if (tag === 'recovering') {
      mods.restCostDelta += 5;
      mods.clinicCostDelta += 5;
      mods.oddJobDelta -= 5;
    } else if (tag === 'peaceful_order') {
      mods.dangerDelta -= 1;
      mods.restHealDelta += 1;
    } else if (tag === 'corrupt_rule') {
      mods.oddJobDelta -= 5;
    } else if (tag === 'famine_strain') {
      mods.restCostDelta += 10;
      mods.clinicCostDelta += 10;
    } else if (tag === 'folk_gratitude') {
      mods.restCostDelta -= 5;
    }
  }

  return mods;
}

export function getLocationRollEffects(
  loc: LocationNode | undefined,
  skill?: SkillKey,
): { advantageReasons: string[]; disadvantageReasons: string[] } {
  const advantageReasons: string[] = [];
  const disadvantageReasons: string[] = [];
  if (!loc || !skill) return { advantageReasons, disadvantageReasons };
  const tags = loc.statusTags ?? [];

  for (const tag of tags) {
    const label = LOCATION_STATUS_TAG_META[tag]?.label ?? tag;
    if (tag === 'trade_boom' && skill === 'trade') {
      advantageReasons.push(`此地「${label}」`);
    } else if (tag === 'bandit_plague' && (skill === 'combat' || skill === 'survival')) {
      disadvantageReasons.push(`此地「${label}」`);
    } else if (tag === 'strict_officials' && skill === 'stealth') {
      disadvantageReasons.push(`此地「${label}」盘查森严`);
    } else if (tag === 'corrupt_rule') {
      if (skill === 'trade') disadvantageReasons.push(`此地「${label}」盘剥重重`);
      if (skill === 'stealth') advantageReasons.push(`此地「${label}」有机可乘`);
    } else if (tag === 'famine_strain' && skill === 'survival') {
      disadvantageReasons.push(`此地「${label}」`);
    } else if (
      (tag === 'peaceful_order' || tag === 'folk_gratitude' || tag === 'recovering') &&
      skill === 'persuasion'
    ) {
      advantageReasons.push(`此地「${label}」`);
    }
  }

  return { advantageReasons, disadvantageReasons };
}

/**
 * Adds or updates a location's dynamic status tags (0~2 tags max, removing conflicting opposites).
 * Logs a structured eventLog entry and concise narrative notice when the location state actually changes.
 */
export function applyLocationStatusTag(
  save: WorldSave,
  locationId: string,
  tag: LocationStatusTag,
  reason?: string,
): WorldSave {
  const loc = save.map.locations.find((l) => l.id === locationId);
  if (!loc) return save;

  const meta = LOCATION_STATUS_TAG_META[tag];
  if (!meta) return save;

  const prevTags = loc.statusTags ?? [];
  const filtered = prevTags.filter((t) => t !== tag && !meta.opposites.includes(t));
  const nextTags = [...filtered, tag].slice(-2);

  const unchanged =
    prevTags.length === nextTags.length && prevTags.every((t, i) => t === nextTags[i]);
  if (unchanged) return save;

  const removedLabels = prevTags
    .filter((t) => !nextTags.includes(t))
    .map((t) => LOCATION_STATUS_TAG_META[t]?.label ?? t);

  let nextSave: WorldSave = {
    ...save,
    map: {
      ...save.map,
      locations: save.map.locations.map((l) =>
        l.id === locationId ? { ...l, statusTags: nextTags } : l,
      ),
    },
  };

  const replaceNote = removedLabels.length > 0 ? `（原「${removedLabels.join('、')}」随势消退）` : '';
  const summary = `【${loc.name}】世态变为「${meta.label}」${replaceNote}${reason ? `：${reason}` : ''}`;

  nextSave = appendEventLog(nextSave, {
    type: 'location_status_changed',
    locationId,
    summary,
    payload: { tag, prevTags, nextTags, reason },
  });
  nextSave = appendNarrative(
    nextSave,
    'system',
    `【世态更易】${summary}（${meta.shortEffect}）。`,
  );
  return nextSave;
}

export function removeLocationStatusTag(
  save: WorldSave,
  locationId: string,
  tag: LocationStatusTag,
): WorldSave {
  const loc = save.map.locations.find((l) => l.id === locationId);
  if (!loc || !loc.statusTags?.includes(tag)) return save;
  return {
    ...save,
    map: {
      ...save.map,
      locations: save.map.locations.map((l) =>
        l.id === locationId
          ? { ...l, statusTags: (l.statusTags ?? []).filter((t) => t !== tag) }
          : l,
      ),
    },
  };
}
