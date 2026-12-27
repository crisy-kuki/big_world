import type { AttributeKey, Character, Condition, Item } from '@/types/character';
import type { EraPack, WorldEventEntry } from '@/types/era';
import type { RollTier, WorldDomain, WorldFact, WorldSave } from '@/types/world';
import {
  BASELINE,
  computeMaxHp,
  DOMAIN_LABELS,
  ROLL_TIER_LABELS,
} from './constants';
import { evaluateD20Tier } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { applyLocationStatusTag } from './locationStatus';
import { nextInt, pickWeighted } from './prng';
import { beginRegionalDevelopment } from './regionalDevelopments';

export interface WorldDiceOutcome {
  domain: WorldDomain;
  tier: RollTier;
  event: WorldEventEntry;
  summary: string;
}

export function drawWorldEvent(
  save: WorldSave,
  domain: WorldDomain,
  tier: RollTier,
  phase: 'infancy' | 'adult' | 'reincarnation',
  pack: EraPack,
  activeFlags: string[] = [],
): { event: WorldEventEntry; save: WorldSave } {
  const candidates = pack.worldEvents.filter((e) => {
    if (e.domain !== domain || e.tier !== tier) return false;
    if (e.chaosFilter && !e.chaosFilter.includes(save.chaos)) return false;
    if (e.requireFlag && !activeFlags.includes(e.requireFlag)) return false;
    if (phase === 'reincarnation') {
      return e.phases.includes('reincarnation') || e.phases.includes('infancy');
    }
    return e.phases.includes(phase);
  });

  const pool =
    candidates.length > 0
      ? candidates
      : pack.worldEvents.filter((e) => e.domain === domain && e.tier === tier);

  const fallbackPool = pool.length > 0 ? pool : [pack.worldEvents[0]];

  const weighted = fallbackPool.map((item) => {
    let weight = 10;
    if (phase === 'reincarnation' && item.phases.includes('reincarnation') && !item.phases.includes('infancy')) {
      weight += 25;
    }
    if (item.requireFlag && activeFlags.includes(item.requireFlag)) {
      weight += 15;
    }
    if (item.chaosFilter?.includes(save.chaos)) {
      weight += 5;
    }
    return { item, weight };
  });

  const [event, nextRng] = pickWeighted(save.rngState, weighted);
  return {
    event,
    save: { ...save, rngState: nextRng },
  };
}

export function applyWorldEventEffects(
  save: WorldSave,
  event: WorldEventEntry,
  actorId: string,
  phase: 'infancy' | 'adult',
): WorldSave {
  const actor = save.characters[actorId];
  if (!actor) return save;

  let nextSave = save;
  let updated: Character = {
    ...actor,
    attributes: { ...actor.attributes },
    skills: { ...actor.skills },
    conditions: [...actor.conditions],
    inventory: [...actor.inventory],
  };

  const eff = event.effects;

  if (eff.attrDelta) {
    for (const [k, delta] of Object.entries(eff.attrDelta) as Array<[AttributeKey, number]>) {
      updated.attributes[k] = Math.max(
        BASELINE.attrMin,
        Math.min(BASELINE.attrMax, updated.attributes[k] + delta),
      );
    }
  }

  if (eff.grantSkill) {
    updated.skills[eff.grantSkill] = Math.min(
      BASELINE.skillMax,
      updated.skills[eff.grantSkill] + 1,
    );
  }

  if (eff.addScar) {
    const scarAlloc = allocateId(nextSave, 'cond');
    nextSave = scarAlloc.save;
    const scar: Condition = {
      id: scarAlloc.id,
      name: eff.addScar.name,
      kind: 'scar',
      maxHpPenalty: eff.addScar.maxHpPenalty,
    };
    updated.conditions.push(scar);
  }

  updated.maxHp = computeMaxHp(updated.attributes.physique, updated.conditions);

  if (phase === 'adult' && eff.instantDeath) {
    updated.hp = 0;
  } else if (eff.hpDelta !== undefined) {
    const chaosShock =
      phase === 'adult' && event.tier === 'crit_failure'
        ? save.chaos === 'chaotic'
          ? -5
          : save.chaos === 'unrest'
            ? -3
            : 0
        : 0;
    const rawHp = updated.hp + eff.hpDelta + chaosShock;
    // Infancy is strictly non-lethal
    updated.hp =
      phase === 'infancy'
        ? Math.max(1, Math.min(updated.maxHp, rawHp))
        : Math.min(updated.maxHp, rawHp);
  } else if (updated.hp > updated.maxHp) {
    updated.hp = updated.maxHp;
  }

  if (eff.moneyDelta !== undefined) {
    updated.money = Math.max(0, updated.money + eff.moneyDelta);
  }

  if (eff.reputationDelta !== undefined) {
    updated.reputation = Math.max(
      BASELINE.reputationMin,
      Math.min(BASELINE.reputationMax, updated.reputation + eff.reputationDelta),
    );
  }

  if (eff.addItem) {
    const itemAlloc = allocateId(nextSave, 'item');
    nextSave = itemAlloc.save;
    const item: Item = {
      id: itemAlloc.id,
      ...eff.addItem,
    };
    updated.inventory.push(item);
  }

  let infancyState = nextSave.infancyState;
  if (phase === 'infancy' && infancyState) {
    const nextWealth = Math.max(1, Math.min(5, infancyState.familyWealth + (eff.wealthDelta ?? 0)));
    const nextFlags =
      eff.addFlag && !infancyState.flags.includes(eff.addFlag)
        ? [...infancyState.flags, eff.addFlag]
        : infancyState.flags;
    infancyState = {
      ...infancyState,
      familyWealth: nextWealth,
      flags: nextFlags,
      highlights: [...infancyState.highlights, `${nextSave.year}年：${event.title}`],
    };
  }

  // Record structured WorldFact
  const factAlloc = allocateId(nextSave, 'fact');
  nextSave = factAlloc.save;
  const fact: WorldFact = {
    id: factAlloc.id,
    year: nextSave.year,
    season: nextSave.season,
    locationId: updated.locationId,
    involvedNpcIds: [updated.id],
    tags: [event.domain, event.tier, ...(eff.factTag ? [eff.factTag] : [])],
    summary: event.factSummary,
    weight: event.tier === 'crit_failure' || event.tier === 'crit_success' ? 3 : 1,
  };

  let combatState = nextSave.combatState;
  let nextPhase = nextSave.phase;
  if (phase === 'adult' && eff.spawnCombat && nextSave.phase === 'adult' && updated.hp > 0) {
    const chaosAtk = nextSave.chaos === 'chaotic' ? 2 : nextSave.chaos === 'unrest' ? 1 : 0;
    const chaosHp = nextSave.chaos === 'chaotic' ? 4 : nextSave.chaos === 'unrest' ? 2 : 0;
    combatState = {
      enemyName: eff.spawnCombat.enemyName,
      enemyHp: eff.spawnCombat.enemyHp + chaosHp,
      enemyMaxHp: eff.spawnCombat.enemyHp + chaosHp,
      enemyAttack: eff.spawnCombat.enemyAttack + chaosAtk,
      enemyDefense: eff.spawnCombat.enemyDefense,
      round: 1,
      contextLabel: `遭遇${eff.spawnCombat.enemyName}`,
      log: [`${event.text}`],
    };
    nextPhase = 'combat';
  }

  nextSave = {
    ...nextSave,
    phase: nextPhase,
    infancyState,
    combatState,
    characters: {
      ...nextSave.characters,
      [updated.id]: updated,
    },
    facts: [...nextSave.facts, fact],
  };

  nextSave = appendEventLog(nextSave, {
    type: 'world_event',
    actorId: updated.id,
    locationId: updated.locationId,
    summary: `【${DOMAIN_LABELS[event.domain]}·${ROLL_TIER_LABELS[event.tier]}】${event.title}：${event.factSummary}`,
    payload: { eventId: event.id, domain: event.domain, tier: event.tier },
  });

  nextSave = appendNarrative(nextSave, 'event', `【${event.title}】${event.text}`);

  // Major adult world-dice events shift the local area's dynamic status tags
  if (phase === 'adult') {
    if (event.tier === 'crit_failure') {
      if (eff.factTag === 'famine' || eff.factTag === 'flood' || eff.addFlag === 'famine') {
        nextSave = beginRegionalDevelopment(nextSave, updated.locationId, 'famine', event.title);
      } else if (event.domain === 'war') {
        nextSave = beginRegionalDevelopment(nextSave, updated.locationId, 'war', event.title);
      } else if (event.domain === 'wildlife') {
        nextSave = applyLocationStatusTag(nextSave, updated.locationId, 'bandit_plague', event.title);
      } else if (eff.addFlag === 'plague_scare' || eff.factTag === 'plague') {
        nextSave = beginRegionalDevelopment(nextSave, updated.locationId, 'epidemic', event.title);
      } else if (event.domain === 'health') {
        nextSave = applyLocationStatusTag(nextSave, updated.locationId, 'recovering', event.title);
      }

      // War or severe weather calamity can ruin an intact ancestral estate at this location (cache survives in rubble)
      if (event.domain === 'war' || event.domain === 'weather') {
        const targetEstate = (nextSave.estates ?? []).find(
          (e) => e.locationId === updated.locationId && e.status === 'intact',
        );
        if (targetEstate) {
          const efAlloc = allocateId(nextSave, 'fact');
          nextSave = efAlloc.save;
          const ruinSummary = `${nextSave.year}年「${event.title}」波及此地，【${targetEstate.name}】遭毁化为残垣废墟。`;
          nextSave = {
            ...nextSave,
            estates: (nextSave.estates ?? []).map((e) =>
              e.id === targetEstate.id
                ? { ...e, status: 'ruined', ruinedYear: nextSave.year, ruinedReason: event.title }
                : e,
            ),
            facts: [
              ...nextSave.facts,
              {
                id: efAlloc.id,
                year: nextSave.year,
                season: nextSave.season,
                locationId: updated.locationId,
                involvedNpcIds: [updated.id],
                tags: ['estate', 'ruin'],
                summary: ruinSummary,
                weight: 3,
              },
            ],
          };
          nextSave = appendEventLog(nextSave, {
            type: 'estate_ruined',
            actorId: updated.id,
            locationId: updated.locationId,
            summary: ruinSummary,
            payload: { estateId: targetEstate.id },
          });
          nextSave = appendNarrative(
            nextSave,
            'event',
            `【祖宅遭劫】${ruinSummary}${targetEstate.cache ? '地窖中的传家秘匣似乎尚埋于瓦砾之下。' : ''}`,
          );
        }
      }
    } else if (event.tier === 'crit_success') {
      if (eff.addFlag === 'good_harvest') {
        nextSave = beginRegionalDevelopment(nextSave, updated.locationId, 'harvest', event.title);
      } else if (event.domain === 'weather') {
        nextSave = applyLocationStatusTag(nextSave, updated.locationId, 'trade_boom', event.title);
      } else if (event.domain === 'war') {
        nextSave = applyLocationStatusTag(nextSave, updated.locationId, 'peaceful_order', event.title);
      }
    }
  }

  return nextSave;
}

export function rollAdultWorldDice(
  save: WorldSave,
  domain: WorldDomain,
  pack: EraPack,
): { save: WorldSave; outcome: WorldDiceOutcome } {
  const [rawD20, nextRng] = nextInt(save.rngState, 1, 20);
  const chaosMod = save.chaos === 'chaotic' ? -2 : save.chaos === 'unrest' ? -1 : 0;
  const dc = 13;
  let tier = evaluateD20Tier(rawD20, rawD20 + chaosMod, dc);
  // Harsher world-dice calamity rate in unsettled/chaotic eras
  if (
    tier === 'failure' &&
    ((save.chaos === 'unrest' && rawD20 <= 2) || (save.chaos === 'chaotic' && rawD20 <= 3))
  ) {
    tier = 'crit_failure';
  }

  let nextSave: WorldSave = { ...save, rngState: nextRng };
  const drawn = drawWorldEvent(nextSave, domain, tier, 'adult', pack);
  nextSave = applyWorldEventEffects(drawn.save, drawn.event, nextSave.activeCharacterId, 'adult');

  return {
    save: nextSave,
    outcome: {
      domain,
      tier,
      event: drawn.event,
      summary: `【${DOMAIN_LABELS[domain]}·${ROLL_TIER_LABELS[tier]}】${drawn.event.title}`,
    },
  };
}
