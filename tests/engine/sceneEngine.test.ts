import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { BASELINE } from '@/engine/constants';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import {
  buildCurrentScene,
  commitCombatRoll,
  commitNearDeathRoll,
  interactWithTrace,
  performOddJob,
  performRest,
  startCombatAction,
  talkToNpc,
  travelToLocation,
  triggerNearDeathCheck,
} from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import type { WorldDomain } from '@/types/world';

function makeAdultSave(seed: string) {
  const pack = createFixtureEraPack();
  let save = createWorld({ seed, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' }, pack);
  save = spawnNewborn(save, pack);
  const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
  for (let i = 0; i < 4; i++) {
    save = chooseInfancyDomain(save, domains[i], pack);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  return { save, pack };
}

describe('Adult scene engine, travel, combat, near-death, and traces (Task 9)', () => {
  it('builds opening scene with disabled free-input reason and supports travel, rest, odd job, and NPC talk', () => {
    let { save, pack } = makeAdultSave('scene-basic-seed');
    const scene = buildCurrentScene(save, pack);
    expect(scene.phase).toBe('adult');
    expect(scene.freeInputDisabledReason).toBe(BASELINE.freeInputDisabledReason);
    expect(scene.actions.length).toBeGreaterThanOrEqual(3);

    const pcId = save.activeCharacterId;
    const startMoney = save.characters[pcId].money;
    save = performOddJob(save, pack);
    expect(save.characters[pcId].money).toBeGreaterThan(startMoney);

    // Travel to a connected neighbor
    const curLoc = save.characters[pcId].locationId;
    const road = save.map.roads.find((r) => r.fromId === curLoc || r.toId === curLoc)!;
    const destId = road.fromId === curLoc ? road.toId : road.fromId;
    save = travelToLocation(save, destId, pack);
    if (save.phase === 'combat') {
      save = { ...save, phase: 'adult', combatState: undefined };
    }
    expect(save.characters[pcId].locationId).toBe(destId);
    expect(save.map.locations.find((l) => l.id === destId)!.discovered).toBe(true);

    // Talk to a local NPC
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === save.characters[pcId].locationId,
    );
    if (npc) {
      save = talkToNpc(save, npc.id, 'rumor', pack);
      expect(save.eventLog.some((e) => e.type === 'rumor_npc')).toBe(true);
    }

    // Rest works
    save = performRest(save, pack);
    expect(save.eventLog.some((e) => e.type === 'rest')).toBe(true);
  });

  it('enforces combat phase gating and near-death pendingRoll with baseline DC', () => {
    let { save, pack } = makeAdultSave('combat-neardeath-seed');
    const pcId = save.activeCharacterId;
    save = {
      ...save,
      phase: 'combat',
      combatState: {
        enemyName: '荒野恶狼',
        enemyHp: 10,
        enemyMaxHp: 10,
        enemyAttack: 3,
        enemyDefense: 11,
        round: 1,
        contextLabel: '荒野遇袭',
        log: [],
      },
    };

    // Travel blocked during combat
    expect(() => travelToLocation(save, 'loc_city_1', pack)).toThrow(/不能赶路/);

    save = startCombatAction(save, 'attack');
    expect(save.pendingRoll?.purpose).toBe('combat');
    const cRes = commitCombatRoll(save, save.pendingRoll!.rollId, 'accept');
    save = cRes.save;

    // Directly test near-death check formula & resolution
    if (!save.pendingRoll) {
      save = {
        ...save,
        phase: 'adult',
        combatState: undefined,
        characters: {
          ...save.characters,
          [pcId]: { ...save.characters[pcId], hp: -6 },
        },
      };
      save = triggerNearDeathCheck(save, '坠崖重伤');
      expect(save.pendingRoll?.purpose).toBe('near_death');
      // Base 13 + overkill 3 (+ scars*2)
      expect(save.pendingRoll!.dc).toBeGreaterThanOrEqual(16);

      const ndRes = commitNearDeathRoll(save, save.pendingRoll!.rollId, 'accept', pack);
      expect(typeof ndRes.died).toBe('boolean');
      if (!ndRes.died) {
        expect(ndRes.save.characters[pcId].hp).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('interacts with traces (inspect, bury -> grave, loot -> inventory)', () => {
    let { save } = makeAdultSave('trace-interact-seed');
    const pcId = save.activeCharacterId;
    const locId = save.characters[pcId].locationId;

    save = {
      ...save,
      traces: [
        {
          id: 'tr_1',
          kind: 'corpse',
          locationId: locId,
          x: 120,
          y: 120,
          ownerCharacterId: 'old_pc',
          ownerName: '前尘旧客',
          createdYear: save.year - 2,
          items: [{ id: 'it_rel', name: '青铜匕首', category: 'heirloom', value: 45, description: '旧物' }],
          inspected: false,
          looted: false,
          description: '横卧荒草间的尸骨。',
        },
      ],
    };

    save = interactWithTrace(save, 'tr_1', 'inspect');
    expect(save.traces[0].inspected).toBe(true);

    save = interactWithTrace(save, 'tr_1', 'loot');
    expect(save.traces[0].looted).toBe(true);
    expect(save.characters[pcId].inventory.some((i) => i.name === '青铜匕首')).toBe(true);

    save = interactWithTrace(save, 'tr_1', 'bury');
    expect(save.traces[0].kind).toBe('grave');
    expect(save.traces[0].buriedByNpcId).toBe(pcId);
  });
});
