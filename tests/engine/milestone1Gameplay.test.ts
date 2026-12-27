import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { evaluateRollCircumstances, resolvePendingRoll, startSkillCheck } from '@/engine/dice';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import {
  buildCurrentScene,
  canInviteCompanion,
  commitCombatRoll,
  dismissCompanion,
  findClueRivalBuyers,
  getCompanion,
  interactWithBuilding,
  inviteCompanion,
  isNotorious,
  pawnItem,
  performOutlawJob,
  recordClue,
  sellClueToRival,
  submitClueToYamen,
  travelToLocation,
} from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

function makeAdultSave(seed = 'm1-seed', ironman = false) {
  const pack = loadAncientEraPack();
  let save = createWorld(
    { seed, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful', ironman },
    pack,
  );
  save = spawnNewborn(save, pack);
  while (save.phase === 'infancy') {
    const choice = save.infancyState?.pendingChoiceOptions?.[0];
    save = chooseInfancyDomain(save, choice?.domain ?? 'weather', pack, choice?.id);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  return { save, pack };
}

describe('Milestone 1: Push the Roll, Clues Ledger, Outlaw Route, Companion, Ironman', () => {
  it('supports CoC Push the Roll (0 fate cost, failure escalates to crit_failure with extra HP loss, single push only)', () => {
    const { save } = makeAdultSave('push-roll-seed');
    const pc = save.characters[save.activeCharacterId];

    // Force an ordinary failure roll with extreme DC
    const base: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, hp: 10, maxHp: 12, fatePoints: 0 },
      },
    };
    const started = startSkillCheck(base, {
      purpose: 'adult_action',
      label: '暗夜撬锁',
      actorId: pc.id,
      attribute: 'agility',
      difficulty: 'extreme',
      customDc: 30,
    });
    // Patch pendingRoll to guaranteed ordinary 'failure'
    const failSave: WorldSave = {
      ...started,
      pendingRoll: {
        ...started.pendingRoll!,
        rawD20: 8,
        total: 8,
        dc: 30,
        tier: 'failure',
        canPush: true,
        pushed: false,
      },
    };

    // Push fails against DC 30 -> MUST escalate to crit_failure and deduct extra 2 HP at 0 fate cost
    const pushedFail = resolvePendingRoll(failSave, failSave.pendingRoll!.rollId, 'push');
    expect(pushedFail.resolved.pushed).toBe(true);
    expect(pushedFail.resolved.pushedBackfired).toBe(true);
    expect(pushedFail.resolved.tier).toBe('crit_failure');
    expect(pushedFail.save.characters[pc.id].fatePoints).toBe(0);
    expect(pushedFail.save.characters[pc.id].hp).toBe(8);

    // Push succeeds against DC 1 -> flips failure to success/crit_success without HP penalty
    const easyFailSave: WorldSave = {
      ...started,
      pendingRoll: {
        ...started.pendingRoll!,
        rawD20: 5,
        total: 5,
        dc: 1,
        tier: 'failure',
        canPush: true,
        pushed: false,
      },
    };
    const pushedWin = resolvePendingRoll(easyFailSave, easyFailSave.pendingRoll!.rollId, 'push');
    expect(pushedWin.resolved.pushed).toBe(true);
    expect(pushedWin.resolved.pushedBackfired).toBeUndefined();
    expect(['success', 'crit_success']).toContain(pushedWin.resolved.tier);
    expect(pushedWin.save.characters[pc.id].hp).toBe(10);

    // Longevity & crit_failure cannot be pushed
    const longSave = startSkillCheck(base, {
      purpose: 'longevity',
      label: '寿终检定',
      actorId: pc.id,
      attribute: 'physique',
      difficulty: 'hard',
      customDc: 25,
    });
    expect(longSave.pendingRoll?.canPush).toBe(false);
  });

  it('records clues, grants roll advantage, sells to target rival for silver/affinity, and submits to yamen for renown', () => {
    const { save, pack } = makeAdultSave('clue-ledger-seed');
    const pc = save.characters[save.activeCharacterId];
    const npcs = Object.values(save.characters).filter(
      (c) => c.id !== pc.id && c.status === 'alive' && c.depth === 'full',
    );
    const [target, rival] = npcs;

    let s: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, traits: [], conditions: [], inventory: [], reputation: 0 },
        [target.id]: {
          ...target,
          locationId: pc.locationId,
          relationships: [{ targetId: rival.id, type: 'rival', affinity: -60 }],
        },
        [rival.id]: {
          ...rival,
          locationId: pc.locationId,
          relationships: [{ targetId: target.id, type: 'rival', affinity: -60 }],
        },
      },
    };

    s = recordClue(s, {
      source: '威慑套话',
      targetNpcId: target.id,
      summary: `${target.name}私扣官粮账册`,
    });
    expect(s.clues).toHaveLength(1);
    const clue = s.clues![0];

    // Active clue grants advantage on checks against targetNpcId
    const circ = evaluateRollCircumstances(s, s.characters[pc.id], {
      attribute: 'charm',
      skill: 'persuasion',
      targetNpcId: target.id,
    });
    expect(circ.advantageReasons.some((r) => r.includes('隐秘把柄'))).toBe(true);

    // Rival appears first among clue buyers
    const buyers = findClueRivalBuyers(s, clue);
    expect(buyers.some((b) => b.npcId === rival.id)).toBe(true);

    // Sell clue to rival via gameController
    const sold = dispatchGameCommand(
      s,
      { type: 'SELL_CLUE', clueId: clue.id, buyerNpcId: rival.id },
      pack,
    ).save;
    expect(sold.clues![0].consumed).toBe(true);
    expect(sold.characters[pc.id].money).toBeGreaterThan(pc.money);
    expect(sold.characters[rival.id].relationships.find((r) => r.targetId === pc.id)?.affinity).toBeGreaterThan(0);
    expect(sold.eventLog.some((e) => e.type === 'clue_sold')).toBe(true);

    // Cannot re-sell consumed clue
    expect(() => sellClueToRival(sold, clue.id, rival.id)).toThrow(/已消耗/);

    // Record a second clue and submit to Yamen for renown + silver
    const s2 = recordClue(s, {
      source: '坊间打听',
      targetNpcId: rival.id,
      summary: `${rival.name}私藏盐引`,
    });
    const clue2 = s2.clues![1];
    const submitted = submitClueToYamen(s2, clue2.id);
    expect(submitted.clues!.find((c) => c.id === clue2.id)?.consumed).toBe(true);
    expect(submitted.characters[pc.id].reputation).toBe(8);
    expect(submitted.characters[pc.id].money).toBe(pc.money + 25);
    expect(submitted.eventLog.some((e) => e.type === 'clue_submitted')).toBe(true);
  });

  it('activates notorious outlaw route: intimidate advantage, outlaw gig, wilderness fence, and yamen checkpoint', () => {
    const { save, pack } = makeAdultSave('notorious-seed');
    const pc = save.characters[save.activeCharacterId];
    const wild = save.map.locations.find((l) => l.kind === 'wilderness')!;
    const city = save.map.locations.find((l) => l.kind === 'city')!;
    const yamen = city.buildings.find((b) => b.kind === 'yamen')!;

    const badPc: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          locationId: wild.id,
          reputation: -25,
          traits: [],
          conditions: [],
          inventory: [
            { id: 'it_loot', name: '银镯', category: 'valuables', value: 40, description: '旧银镯' },
          ],
        },
      },
    };
    expect(isNotorious(badPc.characters[pc.id])).toBe(true);

    // Intimidate gains advantage while notorious
    const intCirc = evaluateRollCircumstances(badPc, badPc.characters[pc.id], {
      attribute: 'physique',
      skill: 'intimidate',
    });
    expect(intCirc.advantageReasons.some((r) => r.includes('恶名远扬'))).toBe(true);

    // Outlaw job appears in wilderness scene & starts a stealth check
    const scene = buildCurrentScene(badPc, pack);
    expect(scene.actions.some((a) => a.kind === 'outlaw_job')).toBe(true);
    const afterOutlawStart = performOutlawJob(badPc, pack);
    expect(afterOutlawStart.pendingRoll?.context.action).toBe('outlaw_job');

    // Wilderness black-market fence allowed when notorious
    const fenced = pawnItem(badPc, 'it_loot');
    expect(fenced.characters[pc.id].money).toBeGreaterThan(pc.money);
    expect(fenced.characters[pc.id].inventory).toHaveLength(0);

    // Entering Yamen while notorious triggers wanted checkpoint roll
    const atCity: WorldSave = {
      ...badPc,
      characters: {
        ...badPc.characters,
        [pc.id]: { ...badPc.characters[pc.id], locationId: city.id },
      },
    };
    const checked = interactWithBuilding(atCity, yamen.id, pack);
    expect(checked.pendingRoll?.context.action).toBe('wanted_checkpoint');
  });

  it('supports travelling companion invite/hire, travel sync, skill advantage, crit-failure shield, and dismiss', () => {
    const { save, pack } = makeAdultSave('companion-seed');
    const pc = save.characters[save.activeCharacterId];
    const localNpc = Object.values(save.characters).find(
      (c) =>
        c.id !== pc.id &&
        c.status === 'alive' &&
        c.depth === 'full' &&
        c.locationId === pc.locationId &&
        save.year - c.birthYear >= 16,
    )!;

    const prepared: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          traits: [],
          conditions: [],
          inventory: [],
          skills: { ...pc.skills, combat: 0 },
          relationships: [{ targetId: localNpc.id, type: 'sworn', affinity: 75 }],
        },
        [localNpc.id]: {
          ...localNpc,
          hp: 10,
          maxHp: 10,
          skills: { ...localNpc.skills, combat: 3 },
          relationships: [{ targetId: pc.id, type: 'sworn', affinity: 75 }],
        },
      },
    };

    const elig = canInviteCompanion(prepared, localNpc.id);
    expect(elig.canBondInvite).toBe(true);

    let withComp = inviteCompanion(prepared, localNpc.id, false);
    expect(getCompanion(withComp)?.id).toBe(localNpc.id);

    // Companion with higher combat skill grants advantage
    const combatCirc = evaluateRollCircumstances(withComp, withComp.characters[pc.id], {
      attribute: 'physique',
      skill: 'combat',
    });
    expect(combatCirc.advantageReasons.some((r) => r.includes(`同行伙伴「${localNpc.name}」襄助`))).toBe(true);

    // Companion travels with PC to adjacent destination
    const adjRoad = withComp.map.roads.find(
      (r) => r.fromId === pc.locationId || r.toId === pc.locationId,
    )!;
    const destId = adjRoad.fromId === pc.locationId ? adjRoad.toId : adjRoad.fromId;
    const afterTravel = travelToLocation(withComp, destId, pack);
    expect(afterTravel.characters[pc.id].locationId).toBe(destId);
    expect(afterTravel.characters[localNpc.id].locationId).toBe(destId);

    // On combat crit_failure, companion shields PC and loses HP + affinity
    const combatSave: WorldSave = {
      ...withComp,
      phase: 'combat',
      combatState: {
        enemyName: '悍匪',
        enemyHp: 12,
        enemyMaxHp: 12,
        enemyAttack: 3,
        enemyDefense: 14,
        round: 1,
        contextLabel: '路遇悍匪',
        log: [],
      },
      pendingRoll: {
        rollId: 'r_crit_test',
        purpose: 'combat',
        label: '挥击压制',
        actorId: pc.id,
        attribute: 'physique',
        skill: 'combat',
        difficulty: 'normal',
        dc: 14,
        rawD20: 1,
        modifier: 0,
        total: 1,
        tier: 'crit_failure',
        canUseFate: false,
        fateUsed: false,
        context: { stance: 'attack' },
        preview: { crit_failure: '', failure: '', success: '', crit_success: '' },
      },
    };
    const afterCombat = commitCombatRoll(combatSave, 'r_crit_test', 'accept').save;
    expect(afterCombat.characters[localNpc.id].hp).toBeLessThan(10);
    expect(afterCombat.eventLog.some((e) => e.type === 'companion_shield')).toBe(true);

    // Dismiss leaves companion cleanly
    const dismissed = dismissCompanion(withComp);
    expect(dismissed.companionNpcId).toBeUndefined();
    expect(dismissed.eventLog.some((e) => e.type === 'companion_left')).toBe(true);
  });

  it('persists ironman flag and backfills clues/ironman/companionNpcId cleanly in migrateSave', () => {
    const { save } = makeAdultSave('ironman-seed', true);
    expect(save.ironman).toBe(true);

    const legacyRaw = JSON.parse(JSON.stringify(save));
    delete legacyRaw.clues;
    delete legacyRaw.ironman;
    legacyRaw.companionNpcId = 'nonexistent_npc';
    const migrated = migrateSave(legacyRaw);
    expect(migrated.clues).toEqual([]);
    expect(migrated.ironman).toBe(false);
    expect(migrated.companionNpcId).toBeUndefined();
  });
});
