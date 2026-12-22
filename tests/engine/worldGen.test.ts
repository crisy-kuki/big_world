import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { BASELINE } from '@/engine/constants';
import { createShallowBystander, createWorld, promoteShallowNpc } from '@/engine/worldGen';

describe('worldGen & eraPackSchema (Task 3)', () => {
  const pack = createFixtureEraPack();

  it('validates fixture era pack and generates connected map + 36 core NPCs + custom background', () => {
    const save = createWorld(
      {
        seed: 'world-seed-42',
        eraId: 'ancient',
        presetId: 'stable_county',
        chaos: 'unrest',
        customBackground: {
          premise: '北境大雪封山，盐路几度断绝。',
          dynastyName: '大景',
          factions: '白莲暗社、铁衣卫',
          customs: '冬至必祭河神。',
          rumors: ['传言旧盐场夜里常有火光闪烁。'],
        },
      },
      pack,
    );

    expect(save.phase).toBe('infancy');
    expect(save.worldTitle).toContain('大景');
    expect(save.worldSummary).toContain('北境大雪封山');
    expect(save.factions).toContain('白莲暗社');
    expect(save.factions).toContain('铁衣卫');
    expect(save.customs).toContain('冬至必祭河神');
    expect(save.facts.some((f) => f.summary.includes('旧盐场夜里常有火光'))).toBe(true);
    expect(save.legends.some((l) => l.originalText.includes('旧盐场夜里常有火光'))).toBe(true);

    // 4 settlements + 5 wilderness = 9 locations
    expect(save.map.locations).toHaveLength(9);
    expect(save.map.locations.filter((l) => l.kind !== 'wilderness')).toHaveLength(4);
    expect(save.map.locations.filter((l) => l.kind === 'wilderness')).toHaveLength(5);

    // Graph connectivity via BFS
    const visited = new Set<string>([save.map.locations[0].id]);
    const queue = [save.map.locations[0].id];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const road of save.map.roads) {
        const next = road.fromId === cur ? road.toId : road.toId === cur ? road.fromId : null;
        if (next && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    expect(visited.size).toBe(save.map.locations.length);

    // 36 named full core NPCs
    const npcs = Object.values(save.characters);
    expect(npcs).toHaveLength(BASELINE.initialCoreNpcCount);
    expect(npcs.every((n) => n.depth === 'full' && n.name.length >= 2 && n.traits.length >= 1)).toBe(true);
  });

  it('produces identical world with identical seed', () => {
    const cfg = { seed: 'same-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' as const };
    const a = createWorld(cfg, pack);
    const b = createWorld(cfg, pack);
    expect(Object.values(a.characters).map((c) => c.name)).toEqual(Object.values(b.characters).map((c) => c.name));
    expect(a.map).toEqual(b.map);
  });

  it('promotes a shallow NPC to full with traits, goal, secret, and event log entry', () => {
    const save = createWorld(
      { seed: 'promote-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    const { save: withShallow, npcId } = createShallowBystander(save, 'loc_city_1', pack);
    expect(withShallow.characters[npcId].depth).toBe('shallow');

    const promoted = promoteShallowNpc(withShallow, npcId, pack);
    const npc = promoted.characters[npcId];
    expect(npc.depth).toBe('full');
    expect(npc.traits.length).toBeGreaterThanOrEqual(1);
    expect(npc.goal.length).toBeGreaterThan(0);
    expect(npc.secret.length).toBeGreaterThan(0);
    expect(promoted.eventLog.some((e) => e.type === 'npc_promoted' && e.actorId === npcId)).toBe(true);
  });
});
