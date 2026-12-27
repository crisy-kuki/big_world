import type { QuestArchetype } from '@/types/era';
import type { ActiveQuest } from '@/types/scene';
import type { LocationStatusTag, RegionalDevelopment, WorldSave } from '@/types/world';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { applyLocationStatusTag, removeLocationStatusTag } from './locationStatus';

type Kind = RegionalDevelopment['kind'];
const effects: Record<Kind, { tag: LocationStatusTag; label: string; relief: string[] }> = {
  famine: { tag: 'famine_strain', label: '粮荒', relief: ['q_dispute', 'q_delivery'] },
  war: { tag: 'bandit_plague', label: '兵乱', relief: ['q_rescue', 'q_escort', 'q_hunt'] },
  epidemic: { tag: 'recovering', label: '时疫', relief: ['q_heal'] },
  harvest: { tag: 'trade_boom', label: '丰年', relief: [] },
};

function currentTag(d: RegionalDevelopment): LocationStatusTag {
  return d.recovering ? 'recovering' : effects[d.kind].tag;
}

function isCurrent(save: WorldSave, d: RegionalDevelopment): boolean {
  return !!save.map.locations.find(l => l.id === d.locationId)?.statusTags?.includes(currentTag(d));
}

/** Start a temporary world-event effect without applying a second set of economic modifiers. */
export function beginRegionalDevelopment(
  save: WorldSave, locationId: string, kind: Kind, reason: string,
): WorldSave {
  const existing = save.regionalDevelopments ?? [];
  const prior = existing.find(d => d.locationId === locationId);
  const { tag } = effects[kind];
  // A permanent local benefit such as a trade route must not expire with a later harvest.
  if (!prior && save.map.locations.find(l => l.id === locationId)?.statusTags?.includes(tag)) return save;
  let next = save;
  if (prior && currentTag(prior) !== tag) {
    next = removeLocationStatusTag(next, locationId, currentTag(prior));
  }
  next = applyLocationStatusTag(next, locationId, tag, reason);
  return {
    ...next,
    regionalDevelopments: [
      ...existing.filter(d => d.locationId !== locationId),
      { kind, locationId, startedYear: save.year },
    ],
  };
}

/** Follow-up facts reach both the timeline and the exported chronicle. */
function recordChange(save: WorldSave, d: RegionalDevelopment, summary: string, actorId?: string) {
  const fact = allocateId(save, 'fact');
  return appendEventLog({
    ...fact.save,
    facts: [...save.facts, {
      id: fact.id, year: save.year, season: save.season, locationId: d.locationId,
      involvedNpcIds: actorId ? [actorId] : [], tags: ['regional', d.kind], summary, weight: 2,
    }],
  }, { type: 'regional_change', actorId, locationId: d.locationId, summary, payload: { ...d } });
}

/** Prefer the shortest direct road. Map order breaks ties deterministically, without consuming a roll. */
function neighbor(save: WorldSave, d: RegionalDevelopment, occupied: Set<string>) {
  const destinations = save.map.roads
    .filter(r => r.fromId === d.locationId || r.toId === d.locationId)
    .sort((a, b) => a.days - b.days);
  for (const road of destinations) {
    const id = road.fromId === d.locationId ? road.toId : road.fromId;
    const loc = save.map.locations.find(l => l.id === id);
    if (!loc || loc.kind === 'wilderness' || occupied.has(id)) continue;
    if (loc.statusTags?.includes(effects[d.kind].tag)) continue;
    if (d.kind === 'war' && loc.statusTags?.includes('peaceful_order')) continue;
    return loc;
  }
}

/**
 * Called after each calendar-year increment, including each year inside a skip.
 * Year 1 can affect a single neighbor. In year 2 markets cool and disasters enter
 * one year of recovery. A failed intervention extends the active phase once.
 * Append player-facing messages to the caller's yearly summary, never to the input save.
 */
export function advanceRegionalDevelopments(save: WorldSave, summaries: string[]): WorldSave {
  const pending = save.regionalDevelopments;
  if (!pending?.length) return save;
  const occupied = new Set(pending.map(d => d.locationId));
  const ongoing: RegionalDevelopment[] = [];
  let next = save;
  for (const d of pending) {
    // A later event or an unrelated quest can already have displaced the original status.
    if (!isCurrent(next, d)) continue;
    const origin = save.map.locations.find(l => l.id === d.locationId)!;
    const age = save.year - d.startedYear;
    const { label, tag } = effects[d.kind];
    const harvest = d.kind === 'harvest';
    if (age === 1 && !d.spreadFromId) {
      const dest = neighbor(next, d, occupied);
      if (dest) {
        const child = { locationId: dest.id, kind: d.kind, startedYear: save.year, spreadFromId: origin.id };
        const detail = harvest
          ? `${origin.name}的余粮运到${dest.name}，客商沿路设摊，集市兴旺起来。`
          : `${origin.name}的${label}波及${dest.name}，沿路乡民纷纷求援。`;
        next = applyLocationStatusTag(next, dest.id, tag, `${origin.name}${label}的余波`);
        next = recordChange(next, child, detail);
        summaries.push(`${save.year}年，${detail}`);
        ongoing.push(child);
        occupied.add(dest.id);
      }
    }
    const recoveryAge = d.delayed ? 3 : 2;
    if (age < recoveryAge) {
      ongoing.push(d);
      continue;
    }
    const recovering = !harvest && !d.recovering;
    if (currentTag(d) !== 'recovering' || !recovering) {
      next = removeLocationStatusTag(next, d.locationId, currentTag(d));
    }
    if (recovering) {
      if (tag !== 'recovering') next = applyLocationStatusTag(next, d.locationId, 'recovering', `${label}渐退`);
      ongoing.push({ ...d, recovering: true });
    }
    const detail = harvest
      ? `${origin.name}的余粮售罄，集市行情恢复平常。`
      : recovering ? `${origin.name}${label}渐退，乡人开始重整生计。`
        : `${origin.name}已从${label}中恢复，客栈、医馆和短工的生意重回常态。`;
    next = recordChange(next, d, detail);
    summaries.push(`${save.year}年，${detail}`);
  }
  return { ...next, regionalDevelopments: ongoing };
}

/** Fill one local notice slot when the era has a suitable commission. */
export function getLocalRelief(save: WorldSave, available: QuestArchetype[]) {
  const loc = save.map.locations.find(l => l.id === save.characters[save.activeCharacterId]?.locationId);
  if (!loc || loc.kind === 'wilderness') return;
  const d = save.regionalDevelopments?.find(x => x.locationId === loc.id && !x.recovering);
  if (!d || !isCurrent(save, d)) return;
  const { label, relief } = effects[d.kind];
  for (const id of relief) {
    const archetype = available.find(a => a.id === id && a.stages.some(s => s.locationHint === 'other_settlement'));
    if (archetype) return {
      archetype, loc,
      hook: `${loc.name}${label}未平。办成此事可让乡里提前恢复。`,
    };
  }
}

/** Resolve before the regular quest applies any permanent gratitude/order tags. */
export function interveneRegionally(save: WorldSave, quest: ActiveQuest, succeeded: boolean): WorldSave {
  const d = save.regionalDevelopments?.find(x => x.locationId === quest.targetLocationId
    && !x.recovering && effects[x.kind].relief.includes(quest.archetypeId));
  if (!d || !isCurrent(save, d) || (!succeeded && d.delayed)) return save;
  const loc = save.map.locations.find(l => l.id === d.locationId)!;
  const next = succeeded ? removeLocationStatusTag(save, d.locationId, currentTag(d)) : save;
  const developments = succeeded
    ? save.regionalDevelopments!.filter(x => x !== d)
    : save.regionalDevelopments!.map(x => x === d ? { ...d, delayed: true } : x);
  const detail = succeeded
    ? `你办妥了「${quest.title}」，${loc.name}的${effects[d.kind].label}提前平息。`
    : `「${quest.title}」受挫，${loc.name}的${effects[d.kind].label}还要多拖一年。`;
  const recorded = recordChange({ ...next, regionalDevelopments: developments }, d, detail, save.activeCharacterId);
  return appendNarrative(recorded, 'event', `【地方消息】${detail}`);
}
