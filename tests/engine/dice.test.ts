import { describe, expect, it } from 'vitest';
import {
  BASELINE,
  computeLongevityDc,
  computeMaxHp,
  computeNearDeathDc,
  CURRENT_SCHEMA_VERSION,
  DIFFICULTY_DC,
} from '@/engine/constants';
import {
  evaluateD20Tier,
  resolvePendingRoll,
  rollContestedCheck,
  shiftTierUp,
  startSkillCheck,
} from '@/engine/dice';
import { appendEventLog } from '@/engine/eventLog';
import { createRng, nextInt } from '@/engine/prng';
import type { Character } from '@/types/character';
import type { WorldSave } from '@/types/world';

function makeMinimalSave(seed = 'seed-alpha'): WorldSave {
  const actor: Character = {
    id: 'char_1',
    name: '沈青',
    gender: 'male',
    birthYear: 100,
    appearance: '眉目清朗',
    family: { parentIds: [], siblingIds: [], childIds: [] },
    socialClass: 'peasant',
    homeLocationId: 'loc_1',
    locationId: 'loc_1',
    occupation: '杂役',
    attributes: { physique: 1, agility: 1, mind: 0, charm: 0 },
    skills: {
      combat: 1,
      stealth: 0,
      perception: 1,
      persuasion: 0,
      medicine: 0,
      survival: 1,
      lore: 0,
      craft: 0,
      trade: 0,
      intimidate: 0,
    },
    skillProgress: {},
    hp: 14,
    maxHp: 14,
    conditions: [],
    traits: ['沉稳'],
    goal: '谋生',
    secret: '无',
    relationships: [],
    inventory: [],
    money: 60,
    reputation: 0,
    fatePoints: 2,
    status: 'alive',
    depth: 'full',
    isPlayerControlled: true,
    generation: 1,
  };

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: 'world_1',
    seed,
    rngState: createRng(seed),
    eraId: 'ancient',
    worldTitle: '测试九州',
    presetId: 'stable',
    worldSummary: '测试',
    factions: [],
    customs: '礼法',
    groupCards: [],
    traitCards: [],
    chaos: 'peaceful',
    supernatural: 'none',
    year: 116,
    season: 'spring',
    dayOfYear: 1,
    generation: 1,
    phase: 'adult',
    pendingRoll: null,
    activeCharacterId: 'char_1',
    map: { regionName: '清河郡', locations: [], roads: [] },
    characters: { char_1: actor },
    activeQuests: [],
    completedQuestIds: [],
    legacyHooks: [],
    facts: [],
    traces: [],
    legends: [],
    biographies: [],
    eventLog: [],
    narrativeLog: [],
    storyteller: { tension: 20, turnsSinceMajorEvent: 0, recentOutcomes: [], worldDiceCooldown: 0 },
    nextIdCounter: 1,
  };
}

describe('PRNG determinism & serialization (Review Focus #2)', () => {
  it('produces identical sequence across runs and after JSON serialization of rngState', () => {
    let r1 = createRng('deterministic-seed');
    let r2 = createRng('deterministic-seed');
    const seq1: number[] = [];
    const seq2: number[] = [];

    for (let i = 0; i < 10; i++) {
      const [a, next1] = nextInt(r1, 1, 20);
      const [b, next2] = nextInt(r2, 1, 20);
      seq1.push(a);
      seq2.push(b);
      r1 = next1;
      r2 = next2;
    }
    expect(seq1).toEqual(seq2);

    // Serialize mid-stream and continue
    const restored = JSON.parse(JSON.stringify(r1));
    const afterContinuous: number[] = [];
    const afterRestored: number[] = [];
    let rc = r1;
    let rr = restored;
    for (let i = 0; i < 10; i++) {
      const [a, nc] = nextInt(rc, 1, 20);
      const [b, nr] = nextInt(rr, 1, 20);
      afterContinuous.push(a);
      afterRestored.push(b);
      rc = nc;
      rr = nr;
    }
    expect(afterRestored).toEqual(afterContinuous);
  });
});

describe('d20 tiers, baselines & contested checks', () => {
  it('enforces nat 20 crit_success, nat 1 crit_failure, and baseline DCs', () => {
    expect(DIFFICULTY_DC).toEqual({ easy: 10, normal: 13, hard: 16, extreme: 19 });
    expect(evaluateD20Tier(20, 15, 19)).toBe('crit_success');
    expect(evaluateD20Tier(1, 20, 10)).toBe('crit_failure');
    expect(evaluateD20Tier(12, 13, 13)).toBe('success');
    expect(evaluateD20Tier(11, 12, 13)).toBe('failure');
    expect(shiftTierUp('crit_failure')).toBe('failure');
    expect(shiftTierUp('failure')).toBe('success');
    expect(shiftTierUp('success')).toBe('crit_success');
    expect(shiftTierUp('crit_success')).toBe('crit_success');
  });

  it('computes baseline HP, near-death DC, and longevity DC accurately', () => {
    expect(computeMaxHp(2, [])).toBe(16);
    expect(computeMaxHp(0, [{ maxHpPenalty: 2 }])).toBe(10);
    expect(computeMaxHp(-2, [{ maxHpPenalty: 10 }])).toBe(BASELINE.minMaxHp);

    expect(computeNearDeathDc(-2, 0)).toBe(BASELINE.nearDeathBaseDc);
    expect(computeNearDeathDc(-2, 2)).toBe(BASELINE.nearDeathBaseDc + 4);
    expect(computeNearDeathDc(-6, 1)).toBe(BASELINE.nearDeathBaseDc + 2 + 3);

    expect(computeLongevityDc(49)).toBe(0);
    expect(computeLongevityDc(50)).toBe(8);
    expect(computeLongevityDc(60)).toBe(16);
  });

  it('resolves contested check with defender winning ties', () => {
    const rng = createRng('contested-1');
    const res = rollContestedCheck({ attributeMod: 1 }, { attributeMod: 1 }, rng);
    expect(['attacker', 'defender']).toContain(res.winner);
    if (res.attackerTotal === res.defenderTotal) {
      expect(res.winner).toBe('defender');
    }
  });
});

describe('pendingRoll lifecycle & fate points (Review Focus #1)', () => {
  it('blocks concurrent checks and double resolution, and consumes 1 fate point on shift_tier/reroll', () => {
    const base = makeMinimalSave('fate-test-seed');
    const withPending = startSkillCheck(base, {
      purpose: 'adult_action',
      label: '翻越院墙',
      actorId: 'char_1',
      attribute: 'agility',
      skill: 'stealth',
      difficulty: 'hard',
    });

    expect(withPending.pendingRoll).not.toBeNull();
    expect(withPending.eventLog).toHaveLength(1);
    expect(withPending.eventLog[0].type).toBe('roll_started');

    // Cannot start a second check while pendingRoll exists
    expect(() =>
      startSkillCheck(withPending, {
        purpose: 'adult_action',
        label: '重复检定',
        actorId: 'char_1',
        attribute: 'mind',
        difficulty: 'easy',
      }),
    ).toThrow(/待确认/);

    // Wrong rollId rejected
    expect(() => resolvePendingRoll(withPending, 'roll_wrong', 'accept')).toThrow(/不匹配/);

    // Use fate point to shift tier
    const rollId = withPending.pendingRoll!.rollId;
    const origTier = withPending.pendingRoll!.tier;
    const { save: afterShift, resolved } = resolvePendingRoll(withPending, rollId, 'shift_tier');
    expect(afterShift.pendingRoll).toBeNull();
    expect(afterShift.characters.char_1.fatePoints).toBe(1);
    expect(resolved.usedFate).toBe('shift_tier');
    expect(resolved.tier).toBe(shiftTierUp(origTier));
    expect(afterShift.eventLog).toHaveLength(2);
    expect(afterShift.eventLog[1].seq).toBe(2);

    // Double resolution rejected
    expect(() => resolvePendingRoll(afterShift, rollId, 'accept')).toThrow(/没有待确认/);
  });

  it('supports reroll via fate point and preserves immutability of eventLog', () => {
    const base = makeMinimalSave('reroll-seed');
    const withPending = startSkillCheck(base, {
      purpose: 'quest',
      label: '盘问账房',
      actorId: 'char_1',
      attribute: 'charm',
      skill: 'persuasion',
      difficulty: 'normal',
    });
    const prevLogLen = withPending.eventLog.length;
    const { save: afterReroll, resolved } = resolvePendingRoll(
      withPending,
      withPending.pendingRoll!.rollId,
      'reroll',
    );
    expect(withPending.eventLog).toHaveLength(prevLogLen);
    expect(afterReroll.characters.char_1.fatePoints).toBe(1);
    expect(resolved.usedFate).toBe('reroll');

    const extra = appendEventLog(afterReroll, { type: 'test_evt', summary: '附加记录' });
    expect(extra.eventLog[extra.eventLog.length - 1].seq).toBe(extra.eventLog.length);
  });
});
