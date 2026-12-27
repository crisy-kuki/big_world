import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { chooseTakeover, settleDeath } from '@/engine/deathAndLegacy';
import { evaluateRollCircumstances } from '@/engine/dice';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import {
  buildRelationGraph,
  describeRelationshipToPlayer,
  extractCanonicalEdges,
  findMutualAcquaintance,
  getDirectedLabelFrom,
  getRelationCategory,
} from '@/engine/relationGraph';
import { talkToNpc } from '@/engine/sceneEngine';
import { runYearlyWorldTick } from '@/engine/timeAndSim';
import { createWorld } from '@/engine/worldGen';
import type { RelationshipType } from '@/types/character';
import type { WorldSave } from '@/types/world';

function makeAdultSave(seed = 'relation-graph-seed', chaos: WorldSave['chaos'] = 'peaceful') {
  const pack = loadAncientEraPack();
  let save = createWorld({ seed, eraId: 'ancient', presetId: 'stable_county', chaos }, pack);
  save = spawnNewborn(save, pack);
  while (save.phase === 'infancy') {
    const choice = save.infancyState?.pendingChoiceOptions?.[0];
    save = chooseInfancyDomain(save, choice?.domain ?? 'weather', pack, choice?.id);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  return { save, pack };
}

describe('Relation graph canonical extraction & deduplication', () => {
  it('maps all 12 RelationshipTypes into the 4 semantic categories', () => {
    const expected: Record<RelationshipType, string> = {
      parent: 'kin',
      child: 'kin',
      sibling: 'kin',
      spouse: 'kin',
      mentor: 'bond',
      apprentice: 'bond',
      sworn: 'bond',
      benefactor: 'bond',
      friend: 'friendly',
      acquaintance: 'friendly',
      rival: 'conflict',
      creditor: 'conflict',
    };
    for (const [type, cat] of Object.entries(expected)) {
      expect(getRelationCategory(type as RelationshipType)).toBe(cat);
    }
  });

  it('deduplicates reciprocal symmetric/asymmetric links, normalizes senior->junior direction, and includes family & burial links', () => {
    const { save } = makeAdultSave('canon-dedup-seed');
    const pc = save.characters[save.activeCharacterId];
    const npcs = Object.values(save.characters).filter((c) => c.id !== pc.id && c.depth === 'full');
    const [a, b, c, d] = npcs;

    const patched: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          relationships: [
            { targetId: a.id, type: 'mentor', affinity: 60 },
            { targetId: b.id, type: 'sworn', affinity: 80 },
            { targetId: c.id, type: 'rival', affinity: -40 },
          ],
          family: { ...pc.family, parentIds: [d.id] },
        },
        [a.id]: {
          ...a,
          relationships: [{ targetId: pc.id, type: 'apprentice', affinity: 70 }],
        },
        [b.id]: {
          ...b,
          relationships: [{ targetId: pc.id, type: 'sworn', affinity: 70 }],
        },
        [c.id]: {
          ...c,
          relationships: [{ targetId: pc.id, type: 'rival', affinity: -50 }],
        },
        [d.id]: {
          ...d,
          relationships: [],
        },
      },
      traces: [
        ...save.traces,
        {
          id: 'tr_burial_test',
          ownerCharacterId: d.id,
          ownerName: d.name,
          locationId: pc.locationId,
          x: 20,
          y: 20,
          kind: 'grave',
          createdYear: save.year,
          items: [],
          buriedByNpcId: b.id,
          inspected: false,
          looted: false,
          description: '测试坟冢',
        },
      ],
    };

    const edges = extractCanonicalEdges(patched);

    // Mentor/apprentice pair deduplicated to 1 directed edge with senior (a) -> junior (pc)
    const mentorEdges = edges.filter(
      (e) =>
        (e.sourceId === a.id && e.targetId === pc.id) ||
        (e.sourceId === pc.id && e.targetId === a.id),
    );
    expect(mentorEdges).toHaveLength(1);
    expect(mentorEdges[0].directed).toBe(true);
    expect(mentorEdges[0].sourceId).toBe(a.id);
    expect(mentorEdges[0].targetId).toBe(pc.id);
    expect(mentorEdges[0].affinity).toBe(65);
    expect(getDirectedLabelFrom(mentorEdges[0], pc.id)).toBe('师长');
    expect(getDirectedLabelFrom(mentorEdges[0], a.id)).toBe('徒弟');

    // Sworn pair deduplicated to 1 edge with averaged affinity 75
    const swornEdges = edges.filter(
      (e) =>
        (e.sourceId === b.id && e.targetId === pc.id) ||
        (e.sourceId === pc.id && e.targetId === b.id),
    );
    expect(swornEdges).toHaveLength(1);
    expect(swornEdges[0].type).toBe('sworn');
    expect(swornEdges[0].affinity).toBe(75);

    // Family parentId fallback creates directed edge d -> pc
    const parentEdge = edges.find((e) => e.sourceId === d.id && e.targetId === pc.id);
    expect(parentEdge).toBeDefined();
    expect(parentEdge?.category).toBe('kin');
    expect(getDirectedLabelFrom(parentEdge!, pc.id)).toBe('双亲');
    expect(getDirectedLabelFrom(parentEdge!, d.id)).toBe('子女');

    // Burial synthetic edge b -> d
    const burialEdge = edges.find((e) => e.sourceId === b.id && e.targetId === d.id);
    expect(burialEdge).toBeDefined();
    expect(burialEdge?.type).toBe('buried');
    expect(burialEdge?.syntheticKind).toBe('buried');
  });
});

describe('Relation graph layout modes & filters', () => {
  it('builds deterministic 1~2 hop ego layout with non-overlapping rings, filters, and search', () => {
    const { save } = makeAdultSave('ego-layout-seed');
    const pc = save.characters[save.activeCharacterId];
    const others = Object.values(save.characters).filter((c) => c.id !== pc.id && c.depth === 'full');
    const [n1, n2, n3, n4, n5] = others;

    const patched: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          relationships: [
            { targetId: n1.id, type: 'sworn', affinity: 72 },
            { targetId: n2.id, type: 'friend', affinity: 40 },
            { targetId: n3.id, type: 'rival', affinity: -45 },
          ],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
        [n1.id]: {
          ...n1,
          relationships: [
            { targetId: pc.id, type: 'sworn', affinity: 72 },
            { targetId: n4.id, type: 'mentor', affinity: 68 },
            { targetId: n5.id, type: 'creditor', affinity: -30 },
          ],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
        [n2.id]: {
          ...n2,
          status: 'dead',
          deathInfo: { year: save.year, cause: '旧疾复发', locationId: n2.locationId },
          relationships: [{ targetId: pc.id, type: 'friend', affinity: 40 }],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
        [n3.id]: {
          ...n3,
          relationships: [{ targetId: pc.id, type: 'rival', affinity: -45 }],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
        [n4.id]: {
          ...n4,
          relationships: [{ targetId: n1.id, type: 'apprentice', affinity: 68 }],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
        [n5.id]: {
          ...n5,
          relationships: [{ targetId: n1.id, type: 'creditor', affinity: -30 }],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
      },
    };

    const g1 = buildRelationGraph(patched, {
      mode: 'ego',
      focusId: pc.id,
      showDeceased: true,
      searchQuery: n4.name,
    });
    const g2 = buildRelationGraph(patched, {
      mode: 'ego',
      focusId: pc.id,
      showDeceased: true,
      searchQuery: n4.name,
    });

    // Strict determinism
    expect(g1).toEqual(g2);

    const center = g1.nodes.find((n) => n.id === pc.id);
    expect(center?.ring).toBe(0);
    expect(center?.x).toBe(340);
    expect(center?.y).toBe(230);

    const hop1 = g1.nodes.filter((n) => n.ring === 1);
    const hop2 = g1.nodes.filter((n) => n.ring === 2);
    expect(hop1.map((n) => n.id)).toEqual(expect.arrayContaining([n1.id, n2.id, n3.id]));
    expect(hop2.map((n) => n.id)).toEqual(expect.arrayContaining([n4.id, n5.id]));

    const n4Node = hop2.find((n) => n.id === n4.id)!;
    expect(n4Node.bridgeIds).toContain(n1.id);
    expect(g1.matchedSearchIds).toContain(n4.id);

    // Pairwise separation check: no two nodes stacked on the exact same pixel
    for (let i = 0; i < g1.nodes.length; i++) {
      for (let j = i + 1; j < g1.nodes.length; j++) {
        const dist = Math.hypot(g1.nodes[i].x - g1.nodes[j].x, g1.nodes[i].y - g1.nodes[j].y);
        expect(dist).toBeGreaterThan(24);
      }
    }

    // showDeceased: false hides n2
    const aliveOnly = buildRelationGraph(patched, {
      mode: 'ego',
      focusId: pc.id,
      showDeceased: false,
    });
    expect(aliveOnly.nodes.some((n) => n.id === n2.id)).toBe(false);

    // deepOrConflictOnly excludes 'friend' edge to n2
    const deepOnly = buildRelationGraph(patched, {
      mode: 'ego',
      focusId: pc.id,
      deepOrConflictOnly: true,
    });
    expect(deepOnly.edges.every((e) => e.type !== 'friend' && e.type !== 'acquaintance')).toBe(true);
    expect(deepOnly.nodes.some((n) => n.id === n2.id)).toBe(false);

    // Category filter: conflict only
    const conflictOnly = buildRelationGraph(patched, {
      mode: 'ego',
      focusId: pc.id,
      categories: ['conflict'],
    });
    expect(conflictOnly.edges.every((e) => e.category === 'conflict')).toBe(true);
    expect(conflictOnly.nodes.map((n) => n.id)).toContain(n3.id);
    expect(conflictOnly.nodes.map((n) => n.id)).not.toContain(n1.id);
  });

  it('builds cross-generation lineage columns after death and takeover', () => {
    const { save, pack } = makeAdultSave('lineage-mode-seed');
    const gen1Id = save.activeCharacterId;

    const settled = settleDeath(save, '旧伤不治', pack);
    expect(settled.deathSettlementState?.candidates.length).toBeGreaterThan(0);
    const successorId = settled.deathSettlementState!.candidates[0].characterId;
    const gen2Save = chooseTakeover(settled, successorId);

    const lineage = buildRelationGraph(gen2Save, {
      mode: 'lineage',
      showDeceased: true,
    });

    expect(lineage.generationColumns?.length).toBe(2);
    expect(lineage.generationColumns?.[0].generation).toBe(1);
    expect(lineage.generationColumns?.[1].generation).toBe(2);

    const gen1Node = lineage.nodes.find((n) => n.id === gen1Id);
    const gen2Node = lineage.nodes.find((n) => n.id === successorId);
    expect(gen1Node?.protagonistGen).toBe(1);
    expect(gen1Node?.status).toBe('dead');
    expect(gen2Node?.protagonistGen).toBe(2);
    expect(gen2Node?.isActivePc).toBe(true);

    // Connected by either existing bond or synthetic generation edge
    const link = lineage.edges.find(
      (e) =>
        (e.sourceId === gen1Id && e.targetId === successorId) ||
        (e.sourceId === successorId && e.targetId === gen1Id),
    );
    expect(link).toBeDefined();
  });

  it('builds local settlement and group networks accurately', () => {
    const { save } = makeAdultSave('local-mode-seed');
    const pc = save.characters[save.activeCharacterId];

    const byLoc = buildRelationGraph(save, {
      mode: 'local',
      locationId: pc.locationId,
      showDeceased: false,
    });
    expect(byLoc.nodes.length).toBeGreaterThan(0);
    expect(byLoc.nodes.every((n) => n.locationId === pc.locationId && n.status === 'alive')).toBe(
      true,
    );

    const firstGroup = save.groupCards.find((g) =>
      Object.values(save.characters).some((c) => (c.groupIds ?? []).includes(g.id)),
    );
    if (firstGroup) {
      const byGroup = buildRelationGraph(save, {
        mode: 'local',
        groupId: firstGroup.id,
      });
      expect(byGroup.nodes.length).toBeGreaterThan(0);
      expect(
        byGroup.nodes.every((n) =>
          (save.characters[n.id].groupIds ?? []).includes(firstGroup.id),
        ),
      ).toBe(true);
    }
  });
});

describe('Yearly NPC social evolution & mutual-acquaintance advantage', () => {
  it('evolves organic bidirectional NPC relationships and social WorldFacts deterministically during yearly ticks', () => {
    const { save: startA, pack } = makeAdultSave('social-tick-seed');
    const { save: startB } = makeAdultSave('social-tick-seed');

    const countNpcEdges = (s: WorldSave) =>
      extractCanonicalEdges(s, { includeBurialLinks: false }).filter(
        (e) => e.sourceId !== s.activeCharacterId && e.targetId !== s.activeCharacterId,
      ).length;

    const initialNpcEdges = countNpcEdges(startA);
    let simA = startA;
    let simB = startB;
    for (let i = 0; i < 6; i++) {
      simA = runYearlyWorldTick(simA, pack).save;
      simB = runYearlyWorldTick(simB, pack).save;
    }

    const socialFactsA = simA.facts.filter((f) => f.tags.includes('social'));
    const socialFactsB = simB.facts.filter((f) => f.tags.includes('social'));

    expect(socialFactsA.length).toBeGreaterThan(0);
    expect(socialFactsA).toEqual(socialFactsB);
    expect(countNpcEdges(simA)).toBeGreaterThan(initialNpcEdges);

    // Every newly forged social fact involves two valid NPCs with reciprocal relationships
    for (const fact of socialFactsA) {
      expect(fact.involvedNpcIds.length).toBe(2);
      const [id1, id2] = fact.involvedNpcIds;
      const c1 = simA.characters[id1];
      const c2 = simA.characters[id2];
      expect(c1.relationships.some((r) => r.targetId === id2)).toBe(true);
      expect(c2.relationships.some((r) => r.targetId === id1)).toBe(true);
    }
  });

  it('recognizes shared strong-bond acquaintance and grants "故人引荐" advantage on friendly social checks only', () => {
    const { save, pack } = makeAdultSave('mutual-intro-seed');
    const pc = save.characters[save.activeCharacterId];
    const colocated = Object.values(save.characters).filter(
      (c) => c.id !== pc.id && c.status === 'alive' && c.depth === 'full' && c.locationId === pc.locationId,
    );
    const bridge = colocated[0];
    const target = colocated[1] ?? Object.values(save.characters).find(
      (c) => c.id !== pc.id && c.id !== bridge.id && c.status === 'alive' && c.depth === 'full',
    )!;

    const patched: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          traits: [],
          conditions: [],
          inventory: [],
          relationships: [{ targetId: bridge.id, type: 'sworn', affinity: 75 }],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
        [bridge.id]: {
          ...bridge,
          status: 'alive',
          relationships: [
            { targetId: pc.id, type: 'sworn', affinity: 75 },
            { targetId: target.id, type: 'friend', affinity: 62 },
          ],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
        [target.id]: {
          ...target,
          status: 'alive',
          locationId: pc.locationId,
          relationships: [{ targetId: bridge.id, type: 'friend', affinity: 62 }],
          family: { parentIds: [], childIds: [], siblingIds: [] },
        },
      },
    };

    const mutual = findMutualAcquaintance(patched, pc.id, target.id);
    expect(mutual).not.toBeNull();
    expect(mutual?.bridgeNpcId).toBe(bridge.id);
    expect(mutual?.bridgeName).toBe(bridge.name);

    const desc = describeRelationshipToPlayer(patched, target.id);
    expect(desc).toContain('故人引荐');
    expect(desc).toContain(bridge.name);

    // Friendly persuasion gains advantage from mutual acquaintance
    const persuadeCirc = evaluateRollCircumstances(patched, patched.characters[pc.id], {
      attribute: 'charm',
      skill: 'persuasion',
      targetNpcId: target.id,
    });
    expect(persuadeCirc.advantageReasons.some((r) => r.includes(`故人「${bridge.name}」引荐`))).toBe(true);

    // Intimidate must NOT receive friendly mutual-acquaintance introduction advantage
    const intimidateCirc = evaluateRollCircumstances(patched, patched.characters[pc.id], {
      attribute: 'physique',
      skill: 'intimidate',
      targetNpcId: target.id,
    });
    expect(intimidateCirc.advantageReasons.some((r) => r.includes('故人'))).toBe(false);

    // End-to-end talkToNpc('persuade') propagates the advantage reason into pendingRoll
    const afterTalk = talkToNpc(patched, target.id, 'persuade', pack);
    expect(afterTalk.pendingRoll?.advantageReasons?.some((r) => r.includes(`故人「${bridge.name}」引荐`))).toBe(true);

    // If bridge dies, mutual acquaintance is no longer active
    const deadBridgeSave: WorldSave = {
      ...patched,
      characters: {
        ...patched.characters,
        [bridge.id]: { ...patched.characters[bridge.id], status: 'dead' },
      },
    };
    expect(findMutualAcquaintance(deadBridgeSave, pc.id, target.id)).toBeNull();
  });
});
