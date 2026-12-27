import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { loadFolkloreEraPack } from '@/data/folklore';
import { loadRepublicEraPack } from '@/data/republic';
import {
  advanceClockByKind,
  getDisplayClocks,
  syncSystemClocks,
  tickClocksOnSetback,
} from '@/engine/clocks';
import {
  canRetireCharacter,
  chooseTakeover,
  retireCharacter,
} from '@/engine/deathAndLegacy';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { getRollInnerVoice, getSceneInnerVoice } from '@/engine/innerVoice';
import { peekOracleSeed, resolveOracleEraStyle, rollOraclePrompt } from '@/engine/oracleEngine';
import { isRetiredLegend, talkToNpc, visitRetiredLegend } from '@/engine/sceneEngine';
import { runYearlyWorldTick } from '@/engine/timeAndSim';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

describe('Signature TRPG mechanics: Inner Voice, Oracle, Progress Clocks & Living Retirement', () => {
  const ancientPack = loadAncientEraPack();
  const folklorePack = loadFolkloreEraPack();
  const republicPack = loadRepublicEraPack();

  function makeAdult(seed: string, pack = ancientPack): WorldSave {
    let save = createWorld(
      { seed, eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    const domains = ['weather', 'health', 'war', 'wildlife'] as const;
    for (let i = 0; i < 4 && save.phase === 'infancy'; i++) {
      save = dispatchGameCommand(save, { type: 'INFANCY_CHOOSE_DOMAIN', domain: domains[i] }, pack).save;
      if (save.pendingRoll) {
        save = dispatchGameCommand(
          save,
          { type: 'RESOLVE_PENDING_ROLL', rollId: save.pendingRoll.rollId, decision: 'accept' },
          pack,
        ).save;
      }
    }
    return save;
  }

  it('produces context-sensitive Inner Voice whispers without mutating RNG state and falls back to TraitCard', () => {
    let save = makeAdult('iv-seed');
    const pcId = save.activeCharacterId;
    const rngBefore = save.rngState.state;

    save = {
      ...save,
      characters: {
        ...save.characters,
        [pcId]: {
          ...save.characters[pcId],
          traits: ['多疑', '豪爽'],
        },
      },
      combatState: {
        enemyName: '黑衣刀客',
        enemyHp: 10,
        enemyMaxHp: 10,
        enemyAttack: 3,
        enemyDefense: 12,
        round: 1,
        contextLabel: '林道遇袭',
        log: [],
      },
      phase: 'combat',
    };
    const combatVoice = getSceneInnerVoice(save);
    expect(combatVoice).not.toBeNull();
    expect(combatVoice!.context).toBe('combat');
    expect(save.rngState.state).toBe(rngBefore);

    // Custom trait falls back cleanly to PersonalTraitCard guide
    save = {
      ...save,
      phase: 'adult',
      combatState: undefined,
      characters: {
        ...save.characters,
        [pcId]: { ...save.characters[pcId], traits: ['嗜茶如命'] },
      },
      traitCards: [
        ...(save.traitCards ?? []),
        {
          id: 'tc_tea',
          name: '嗜茶如命',
          characterId: pcId,
          characterName: save.characters[pcId].name,
          summary: '无论身在何处都得先寻一碗热茶',
          behaviorGuide: '先坐下品一口茶，再慢条斯理开口问话',
          discoveredYear: save.year,
          source: 'player',
        },
      ],
    };
    const customVoice = getSceneInnerVoice(save);
    expect(customVoice?.traitName).toBe('嗜茶如命');
    expect(customVoice?.line).toContain('品一口茶');

    // Roll inner voice works on pendingRoll
    save = {
      ...save,
      pendingRoll: {
        rollId: 'r_test',
        purpose: 'near_death',
        label: '濒死检定',
        actorId: pcId,
        attribute: 'physique',
        difficulty: 'hard',
        dc: 16,
        rawD20: 10,
        modifier: 1,
        total: 11,
        tier: 'failure',
        canUseFate: true,
        fateUsed: false,
        context: {},
        preview: {
          crit_failure: '',
          failure: '',
          success: '',
          crit_success: '',
        },
      },
    };
    expect(getRollInnerVoice(save, save.pendingRoll!)?.context).toBe('near_death');
  });

  it('draws era-tailored Ironsworn-style Oracle pairs and wires them into rumor inquiries', () => {
    const aSave = makeAdult('orc-a', ancientPack);
    const fSave = makeAdult('orc-f', folklorePack);
    const rSave = makeAdult('orc-r', republicPack);

    expect(resolveOracleEraStyle(ancientPack, aSave)).toBe('ancient');
    expect(resolveOracleEraStyle(folklorePack, fSave)).toBe('folklore');
    expect(resolveOracleEraStyle(republicPack, rSave)).toBe('republic');

    const seedBefore = peekOracleSeed(aSave, ancientPack);
    expect(peekOracleSeed(aSave, ancientPack)).toBe(seedBefore);

    const draw1 = rollOraclePrompt(aSave, ancientPack, 'rumor');
    const draw2 = rollOraclePrompt(draw1.save, ancientPack, 'building');
    expect(draw1.entry.pairLabel).toContain('·');
    expect(draw2.entry.pairLabel).not.toBe('');
    expect(draw1.save.rngState.state).not.toBe(aSave.rngState.state);

    // Exhaust hidden locations and clues, then talk rumor to verify Oracle triggers
    let exhausted: WorldSave = {
      ...aSave,
      map: {
        ...aSave.map,
        locations: aSave.map.locations.map((l) => ({ ...l, discovered: true })),
      },
      characters: Object.fromEntries(
        Object.entries(aSave.characters).map(([id, c]) => [id, { ...c, secret: '' }]),
      ),
    };
    const pc = exhausted.characters[exhausted.activeCharacterId];
    const localNpc = Object.values(exhausted.characters).find(
      (c) => c.id !== pc.id && c.status === 'alive' && c.locationId === pc.locationId,
    )!;
    exhausted = talkToNpc(exhausted, localNpc.id, 'rumor', ancientPack);
    expect(exhausted.eventLog.some((e) => e.type === 'oracle_rumor')).toBe(true);
    expect(exhausted.narrativeLog[exhausted.narrativeLog.length - 1].text).toContain('神谕双词');
  });

  it('syncs, advances, bursts, clears, and migrates progress clocks cleanly', () => {
    let save = makeAdult('clk-seed');
    const pcId = save.activeCharacterId;
    save = {
      ...save,
      characters: {
        ...save.characters,
        [pcId]: {
          ...save.characters[pcId],
          reputation: -28,
          trouble: { kind: 'debt', summary: '欠下药铺一百八十钱旧债', amount: 180 },
        },
      },
    };

    // Read-only projection works immediately
    const preview = getDisplayClocks(save);
    expect(preview.map((c) => c.kind)).toEqual(['trouble', 'wanted']);

    // Persistent sync creates trouble (4) and wanted (4) clocks
    save = syncSystemClocks(save);
    expect(save.clocks?.length).toBe(2);

    // Ticking trouble clock by 3 fills it (1 + 3 = 4) and triggers activeTroubleCrisis
    const tickRes = tickClocksOnSetback(save, { troubleAmount: 3, reason: '一再拖延旧债' });
    expect(tickRes.troubleTriggered).toBe(true);
    expect(tickRes.save.activeTroubleCrisis?.kind).toBe('debt');
    expect(tickRes.save.eventLog.some((e) => e.type === 'clock_triggered')).toBe(true);
    // Reset to 0 after bursting
    expect(tickRes.save.clocks?.find((c) => c.kind === 'trouble')?.filled).toBe(0);

    // Advancing wanted clock full triggers escalation notice & rep drop
    const wantRes = tickClocksOnSetback(tickRes.save, { wantedAmount: 4, reason: '通缉升级' });
    expect(wantRes.wantedTriggered).toBe(true);
    expect(wantRes.save.characters[pcId].reputation).toBe(-32);

    // Clearing trouble permanently clears its clock
    const paidSave = dispatchGameCommand(
      {
        ...tickRes.save,
        characters: {
          ...tickRes.save.characters,
          [pcId]: { ...tickRes.save.characters[pcId], money: 300 },
        },
      },
      { type: 'TROUBLE_ACTION', optionId: 'trouble_debt_pay' },
      ancientPack,
    ).save;
    expect(paidSave.clocks?.some((c) => c.kind === 'trouble')).toBe(false);
    expect(paidSave.eventLog.some((e) => e.type === 'clock_cleared')).toBe(true);

    // Direct advance helper works cleanly
    const adv = advanceClockByKind(paidSave, 'wanted', 1, '街巷露面');
    expect(adv.save.clocks?.find((c) => c.kind === 'wanted')?.filled).toBe(2);

    // Migration backwards compat: missing clocks defaults to [], invalid filled clamps
    const oldSave = migrateSave({ ...paidSave, clocks: undefined });
    expect(oldSave.clocks).toEqual([]);
    const clampedSave = migrateSave({
      ...paidSave,
      clocks: [{ id: 'c1', label: '测试', kind: 'rumor', filled: 99, segments: 4 }],
    });
    expect(clampedSave.clocks?.[0].filled).toBe(4);
  });

  it('supports Wildermyth-style living retirement, handover into adult phase, aging, and revisiting retired legend', () => {
    let save = makeAdult('retire-seed');
    const pcId = save.activeCharacterId;

    // Young protagonist without wish cannot retire
    expect(canRetireCharacter(save).eligible).toBe(false);

    // Completed wish at age 45 unlocks early retirement
    save = {
      ...save,
      year: save.characters[pcId].birthYear + 46,
      characters: {
        ...save.characters,
        [pcId]: {
          ...save.characters[pcId],
          wish: {
            id: 'w_ret',
            title: '扬名乡里',
            description: '赢得众人敬重',
            kind: 'renown',
            completed: true,
          },
          inventory: [
            {
              id: 'item_blade',
              name: '青锋旧剑',
              category: 'heirloom',
              value: 80,
              description: '随身多年的佩剑',
            },
          ],
          skills: { ...save.characters[pcId].skills, combat: 4 },
        },
      },
    };
    expect(canRetireCharacter(save).eligible).toBe(true);

    const retiredSave = retireCharacter(save, ancientPack, {
      heirloomItemId: 'item_blade',
      partingWords: '持心守正，莫负此剑。',
    });
    expect(retiredSave.phase).toBe('death_settlement');
    expect(retiredSave.deathSettlementState?.isRetirement).toBe(true);
    expect(retiredSave.characters[pcId].status).toBe('alive');
    expect(isRetiredLegend(retiredSave.characters[pcId])).toBe(true);
    expect(retiredSave.biographies.some((b) => b.characterId === pcId && b.retired)).toBe(true);
    expect(retiredSave.traces.some((t) => t.kind === 'relic' && t.ownerCharacterId === pcId)).toBe(true);

    // Handover lands successor directly in 'adult' phase (no corpse aftermath!)
    const candId = retiredSave.deathSettlementState!.candidates[0].characterId;
    let gen2 = chooseTakeover(retiredSave, candId);
    expect(gen2.phase).toBe('adult');
    expect(gen2.generation).toBe(2);

    // Retired predecessor stays alive and can be visited for skill mentoring
    const beforeExp = gen2.characters[gen2.activeCharacterId].skillProgress.combat ?? 0;
    const beforeRank = gen2.characters[gen2.activeCharacterId].skills.combat;
    gen2 = visitRetiredLegend(gen2, pcId, ancientPack);
    const afterPc = gen2.characters[gen2.activeCharacterId];
    expect(afterPc.skills.combat > beforeRank || (afterPc.skillProgress.combat ?? 0) > beforeExp).toBe(true);
    expect(gen2.eventLog.some((e) => e.type === 'visited_retired_legend')).toBe(true);
    expect(gen2.narrativeLog[gen2.narrativeLog.length - 1].text).toContain('持心守正');

    // Once per year cooldown enforced
    expect(() => visitRetiredLegend(gen2, pcId, ancientPack)).toThrow(/今年已登门/);

    // Next year they are still aging and can be visited again if alive
    const ticked = runYearlyWorldTick(gen2, ancientPack).save;
    expect(ticked.year).toBe(gen2.year + 1);
  });
});
