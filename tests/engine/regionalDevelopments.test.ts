import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { buildChronicleMarkdown } from '@/engine/chronicleExport';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { applyLocationStatusTag, getLocationModifiers } from '@/engine/locationStatus';
import { acceptQuest, applyQuestOutcomeLocationStatus, generateQuestOffers } from '@/engine/questEngine';
import { enterPassingYears, runYearlyWorldTick } from '@/engine/timeAndSim';
import { applyWorldEventEffects } from '@/engine/worldDice';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

const pack = loadAncientEraPack();
function adult() {
  let save = spawnNewborn(createWorld({
    eraId: pack.id, presetId: 'stable_county', seed: 'regional-change', chaos: 'peaceful',
  }, pack), pack);
  while (save.phase === 'infancy') {
    const opt = save.infancyState?.pendingChoiceOptions?.[0];
    save = chooseInfancyDomain(save, opt?.domain ?? 'weather', pack, opt?.id);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  const pc = save.characters[save.activeCharacterId];
  return {
    ...save,
    map: { ...save.map, locations: save.map.locations.map(l => ({ ...l, statusTags: [] })) },
    characters: { ...save.characters, [pc.id]: { ...pc, locationId: 'loc_city_1' } },
  } as WorldSave;
}

function strike(save: WorldSave, eventId: string) {
  return applyWorldEventEffects(save, pack.worldEvents.find(e => e.id === eventId)!, save.activeCharacterId, 'adult');
}
function nextYear(save: WorldSave) {
  return runYearlyWorldTick(save, pack).save;
}

describe('Regional consequences of adult world events', () => {
  it('a failed relief bargain does not immediately turn famine into a trade boom', () => {
    const hit = strike(adult(), 'ev_weather_cf_1');
    const offered = generateQuestOffers(hit, pack, undefined, 10).find(q => q.archetypeId === 'q_delivery')!;
    const s = acceptQuest(hit, { ...offered, targetLocationId: 'loc_city_1' }, pack);
    const failed = applyQuestOutcomeLocationStatus(s, s.activeQuests[0], 'completed', true);
    const tags = failed.map.locations.find(l => l.id === 'loc_city_1')?.statusTags;
    expect(tags).toContain('famine_strain');
    expect(tags).not.toContain('trade_boom');
    expect(nextYear(failed).regionalDevelopments?.find(d => d.locationId === 'loc_city_1')?.delayed).toBe(true);
  });
  it('spreads only one road, reports the affected town and restores its actual prices after recovery', () => {
    const start = adult();
    const hit = strike(start, 'ev_weather_cf_1');
    expect(hit.rngState).toEqual(start.rngState);
    const saved = migrateSave(JSON.parse(JSON.stringify(hit)));
    expect(saved.regionalDevelopments).toHaveLength(1);
    const first = runYearlyWorldTick(saved, pack);
    expect(first.save.regionalDevelopments).toHaveLength(2);
    const neighbor = first.save.regionalDevelopments!.find(d => d.spreadFromId)!;
    const place = first.save.map.locations.find(l => l.id === neighbor.locationId)!;
    expect(place.kind).not.toBe('wilderness');
    expect(first.yearlySummaries.join('')).toContain(place.name);
    expect(getLocationModifiers(place).clinicCostDelta).toBe(10);
    expect(buildChronicleMarkdown(first.save, pack)).toContain('粮荒波及');
    const second = nextYear(first.save);
    expect(second.regionalDevelopments).toHaveLength(2);
    expect(getLocationModifiers(second.map.locations.find(l => l.id === 'loc_city_1')).clinicCostDelta).toBe(5);
    const done = nextYear(nextYear(second));
    expect(done.regionalDevelopments).toHaveLength(0);
    expect(getLocationModifiers(done.map.locations.find(l => l.id === place.id)).clinicCostDelta).toBe(0);
    expect(done.rngState).toEqual(nextYear(nextYear(nextYear(nextYear(start)))).rngState);
  });

  it('offers local aid and stops spread on success, while a setback delays recovery only once', () => {
    const hit = strike(adult(), 'ev_health_cf_1');
    const offer = generateQuestOffers(hit, pack).find(o => o.archetypeId === 'q_heal')!;
    expect(offer.targetLocationId).toBe('loc_city_1');
    expect(offer.hookText).toContain('时疫');
    const accepted = acceptQuest(hit, offer, pack);
    const q = accepted.activeQuests[0];
    const done = applyQuestOutcomeLocationStatus(accepted, q, 'completed');
    expect(done.regionalDevelopments).toHaveLength(0);
    expect(nextYear(done).map.locations.some(l => l.statusTags?.includes('recovering'))).toBe(false);
    expect(done.map.locations.find(l => l.id === q.targetLocationId)?.statusTags).toContain('folk_gratitude');
    const failed = applyQuestOutcomeLocationStatus(accepted, q, 'failed');
    expect(failed.regionalDevelopments?.[0].delayed).toBe(true);
    expect(failed.map.locations.find(l => l.id === q.targetLocationId)?.statusTags).not.toContain('famine_strain');
    const later = nextYear(nextYear(nextYear(failed)));
    expect(later.regionalDevelopments?.some(d => d.locationId === q.targetLocationId)).toBe(true);
    expect(nextYear(later).regionalDevelopments).toHaveLength(0);
  });

  it('lets an abundant harvest reach one neighboring market, and reports the developments during passing years', () => {
    const hit = strike(adult(), 'ev_weather_cs_1');
    const passed = enterPassingYears(hit, 1, pack);
    expect(passed.summary.summaryLines.join('')).toContain('余粮');
    expect(nextYear(nextYear(nextYear(hit))).map.locations.some(l => l.statusTags?.includes('trade_boom'))).toBe(false);
  });

  it('does not turn a private injury into an epidemic or revive a threat settled by a later event', () => {
    expect(strike(adult(), 'ev_health_cf_2').regionalDevelopments ?? []).toHaveLength(0);
    const hit = strike(adult(), 'ev_war_cf_1');
    expect(generateQuestOffers(hit, pack).some(o => o.hookText.includes('兵乱'))).toBe(true);
    const safe = strike(hit, 'ev_war_cs_1');
    const after = nextYear(safe);
    expect(after.regionalDevelopments).toHaveLength(0);
    expect(after.map.locations.some(l => l.statusTags?.includes('bandit_plague'))).toBe(false);
  });

  it('keeps an established trade route and validates imported regional records', () => {
    const permanent = applyLocationStatusTag(adult(), 'loc_city_1', 'trade_boom');
    const end = nextYear(nextYear(nextYear(strike(permanent, 'ev_weather_cs_1'))));
    expect(end.map.locations.find(l => l.id === 'loc_city_1')?.statusTags).toContain('trade_boom');
    expect(() => migrateSave({ ...end, regionalDevelopments: [{ kind: 'invalid' }] })).toThrow(/regionalDevelopments/);
  });
});
