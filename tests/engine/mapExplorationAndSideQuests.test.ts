import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { dispatchGameCommand } from '@/engine/gameController';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, generateQuestOffers, trackActiveQuest } from '@/engine/questEngine';
import { buildCurrentScene, exploreCurrentLocation } from '@/engine/sceneEngine';
import { createWorld, previewWorldMap } from '@/engine/worldGen';

describe('Map preview, custom location count, unlimited side quests, and local exploration', () => {
  const pack = loadAncientEraPack();

  it('previews and generates a connected world map with arbitrary locationCount and picked startLocationId', () => {
    const cfg = {
      seed: 'big-map-seed-14',
      eraId: pack.id,
      presetId: pack.presets[0].id,
      chaos: 'unrest' as const,
      locationCount: 14,
      startLocationId: 'loc_extra_2',
    };
    const preview = previewWorldMap(cfg, pack);
    expect(preview.map.locations).toHaveLength(14);
    expect(new Set(preview.map.locations.map((l) => l.name)).size).toBe(14);

    // Graph connectivity check via BFS
    const adj = new Map<string, string[]>();
    for (const loc of preview.map.locations) adj.set(loc.id, []);
    for (const rd of preview.map.roads) {
      adj.get(rd.fromId)?.push(rd.toId);
      adj.get(rd.toId)?.push(rd.fromId);
    }
    const visited = new Set<string>();
    const queue = [preview.map.locations[0].id];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) queue.push(nxt);
      }
    }
    expect(visited.size).toBe(14);

    // Actual world matches preview and spawns at chosen startLocationId + startAsAdult via skipInfancy
    let save = createWorld(cfg, pack);
    expect(save.map.locations).toHaveLength(14);
    save = spawnNewborn(save, pack, { startLocationId: 'loc_extra_2' });
    expect(save.characters[save.activeCharacterId].locationId).toBe('loc_extra_2');
    expect(save.map.locations.find((l) => l.id === 'loc_extra_2')?.discovered).toBe(true);

    save = skipInfancy(save, pack, { allowGen1: true });
    expect(save.phase).toBe('adult');
  });

  it('allows accepting multiple simultaneous side quests without cap and switching tracked quest', () => {
    let save = createWorld(
      { seed: 'multi-quest-seed', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'unrest' },
      pack,
    );
    save = spawnNewborn(save, pack);
    save = skipInfancy(save, pack, { allowGen1: true });

    const offers1 = generateQuestOffers(save, pack, undefined, 2);
    expect(offers1.length).toBeGreaterThanOrEqual(2);
    save = acceptQuest(save, offers1[0], pack);
    save = acceptQuest(save, offers1[1], pack);

    // Third quest can also be accepted freely
    const offers2 = generateQuestOffers(save, pack, undefined, 2);
    if (offers2.length > 0) {
      save = acceptQuest(save, offers2[0], pack);
    }

    const active = save.activeQuests.filter((q) => q.status === 'active');
    expect(active.length).toBeGreaterThanOrEqual(2);

    // Switch tracked quest
    save = trackActiveQuest(save, active[0].id);
    expect(save.trackedQuestId).toBe(active[0].id);

    const scene = buildCurrentScene(save, pack);
    expect(scene.activeQuestsSummary?.length).toBe(active.length);
    expect(scene.activeQuestsSummary?.find((q) => q.id === active[0].id)?.isTracked).toBe(true);
    expect(scene.actions.some((a) => a.kind === 'explore')).toBe(true);
    expect(scene.presentNpcsSummary && scene.presentNpcsSummary.length > 0).toBe(true);
  });

  it('supports EXPLORE_LOCAL in both settlements and wilderness to meet NPCs, reveal locations, or find clues', () => {
    let save = createWorld(
      { seed: 'explore-local-seed', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'unrest' },
      pack,
    );
    save = spawnNewborn(save, pack);
    save = skipInfancy(save, pack, { allowGen1: true });

    const beforeLog = save.eventLog.length;
    const res = dispatchGameCommand(save, { type: 'EXPLORE_LOCAL' }, pack);
    expect(res.save.eventLog.length).toBeGreaterThan(beforeLog);
    expect(res.save.eventLog.some((e) => e.type === 'local_explore')).toBe(true);

    // Also works directly in wilderness
    const wildLoc = res.save.map.locations.find((l) => l.kind === 'wilderness')!;
    const pc = res.save.characters[res.save.activeCharacterId];
    const inWild = {
      ...res.save,
      characters: {
        ...res.save.characters,
        [pc.id]: { ...pc, locationId: wildLoc.id },
      },
    };
    const wildExplored = exploreCurrentLocation(inWild, pack);
    expect(wildExplored.eventLog.filter((e) => e.type === 'local_explore').length).toBeGreaterThanOrEqual(2);
  });
});
