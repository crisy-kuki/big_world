import { describe, expect, it } from 'vitest';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import { translateFreeAction } from '@/ai/freeActionTranslator';
import { loadAncientEraPack } from '@/data/ancient';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import {
  acceptLegacyHookAsQuest, acceptQuest, commitQuestRoll, convertQuestsOnDeath,
  generateQuestOffers, getRequiredLocationForQuestStage, startQuestOption, trackActiveQuest,
} from '@/engine/questEngine';
import { buildCurrentScene, buildFreeActionSuggestions } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import type { RollTier, WorldSave } from '@/types/world';

const pack = loadAncientEraPack();

function makeAdult() {
  let save = spawnNewborn(createWorld({
    seed: 'quest-routes', eraId: pack.id, presetId: 'stable_county', chaos: 'peaceful',
  }, pack), pack);
  while (save.phase === 'infancy') {
    const choice = save.infancyState?.pendingChoiceOptions?.[0];
    save = chooseInfancyDomain(save, choice?.domain ?? 'weather', pack, choice?.id);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  return save;
}

function take(save: WorldSave, id: string) {
  const offer = generateQuestOffers(save, pack, undefined, 10).find(o => o.archetypeId === id)!;
  return acceptQuest(save, offer, pack);
}

function at(save: WorldSave, locationId: string): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  return { ...save, characters: { ...save.characters, [pc.id]: { ...pc, locationId } } };
}

function play(save: WorldSave, option: string, tier: RollTier = 'success') {
  const quest = save.activeQuests[0];
  const dest = getRequiredLocationForQuestStage(quest, pack);
  const started = startQuestOption(dest ? at(save, dest) : save, quest.id, option, pack);
  const roll = { ...started.pendingRoll!, tier };
  return commitQuestRoll({ ...started, pendingRoll: roll }, roll.rollId, 'accept', pack).save;
}

describe('Quest routes and tracked action consistency', () => {
  it('assigns and reveals separate wilderness and settlement stops for all mixed itineraries', () => {
    const initial = makeAdult();
    const mixed = pack.questArchetypes.filter(a => a.stages.some(s => s.locationHint === 'wilderness')
      && a.stages.some(s => s.locationHint === 'other_settlement'));
    expect(mixed.length).toBeGreaterThanOrEqual(4);
    for (const arch of mixed) {
      const save = take(initial, arch.id);
      const quest = save.activeQuests[0];
      for (const stage of arch.stages.filter(s => s.locationHint !== 'current')) {
        const id = getRequiredLocationForQuestStage({ ...quest, currentStageId: stage.id }, pack);
        const loc = save.map.locations.find(l => l.id === id)!;
        expect(loc.discovered, arch.id).toBe(true);
        expect(loc.kind === 'wilderness', arch.id).toBe(stage.locationHint === 'wilderness');
      }
    }
  });

  it('uses the current stop in travel buttons, summaries and the AI context, then requires delivery in town', () => {
    const save = play(take(makeAdult(), 'q_delivery'), 's1_route');
    const quest = save.activeQuests[0];
    const wild = save.map.locations.find(l => l.id === quest.wildernessLocationId)!;
    const scene = buildCurrentScene(save, pack);
    expect(scene.activeQuestsSummary?.[0].targetLocationId).toBe(wild.id);
    expect(scene.actions.find(a => a.id === 'act_travel_quest_target')?.payload.destLocationId).toBe(wild.id);
    expect(buildAiContextSlice(save, pack).activeQuest?.stageDescription).toContain(wild.name);
    const arrived = play(save, 's2_stealth');
    expect(() => startQuestOption(arrived, quest.id, 's3_trade', pack)).toThrow(/须先赶赴/);
    expect(buildCurrentScene(arrived, pack).activeQuestsSummary?.[0].targetLocationId).toBe(quest.targetLocationId);
    const legacy = convertQuestsOnDeath(arrived, save.activeCharacterId, pack);
    const continued = acceptLegacyHookAsQuest(legacy.save, legacy.createdHooks[0].id, pack);
    expect(continued.activeQuests.find(q => q.status === 'active')?.wildernessLocationId).toBe(wild.id);
  });

  it('branches at the forest, with a public hearing forfeiting the usual fee', () => {
    const save = play(take(makeAdult(), 'q_delivery'), 's1_route');
    const route = play(save, 's2_parley');
    expect(route.activeQuests[0].currentStageId).toBe('ledger');
    expect(play(save, 's2_parley', 'failure').activeQuests[0].currentStageId).toBe('s3');
    const outcome = play(route, 'ledger_public');
    expect(outcome.activeQuests[0].status).toBe('completed');
    expect(outcome.characters[save.activeCharacterId].money).toBe(route.characters[save.activeCharacterId].money);
    expect(outcome.facts.some(f => f.summary.includes('脚钱'))).toBe(true);
  });

  it('lets a missing witness choose sanctuary and a water dispute take a different route through joint repairs', () => {
    const witness = play(play(take(makeAdult(), 'q_missing'), 's1_clue'), 's2_listen');
    expect(witness.activeQuests[0].currentStageId).toBe('sanctuary');
    expect(play(witness, 'sanctuary_letter').activeQuests[0].status).toBe('completed');
    const dam = play(take(makeAdult(), 'q_dispute'), 's1_field');
    expect(dam.activeQuests[0].currentStageId).toBe('sluice');
    expect(play(dam, 'sluice_repair').activeQuests[0].currentStageId).toBe('s3');
    expect(play(dam, 'sluice_repair', 'failure').activeQuests[0].currentStageId).toBe('s2');
  });

  it('keeps the same tracked quest in the scene, suggestions, AI context and translated action', async () => {
    const save = take(take(makeAdult(), 'q_delivery'), 'q_missing');
    const [first, tracked] = save.activeQuests;
    expect(buildCurrentScene(save, pack).activeQuestsSummary?.find(q => q.isTracked)?.id).toBe(tracked.id);
    expect(buildFreeActionSuggestions(save, pack)[0]).toContain(tracked.title);
    expect(buildAiContextSlice(save, pack).activeQuest?.id).toBe(tracked.id);
    const cfg = toActiveAiConfig({ ...createDefaultAiSettings(), enabled: true, activePreset: 'local_qwen' });
    const fetchImpl = async () => new Response(JSON.stringify({ choices: [{ message: {
      content: JSON.stringify({
        feasible: true, label: '循迹', attribute: 'mind', difficulty: 'normal', sideEffects: [],
        questExitMapping: { crit_failure: 's1', failure: 's1', success: 's2', crit_success: 's2' },
        outcomeText: { crit_failure: '惊动眼线', failure: '一无所获', success: '得知去向', crit_success: '认出车辙' },
      }),
    } }] }));
    const result = await translateFreeAction('打听失踪者', save, pack, cfg, { fetchImpl });
    expect(result.translated.questId).toBe(tracked.id);
    expect(buildAiContextSlice(trackActiveQuest(save, first.id), pack).activeQuest?.id).toBe(first.id);
  });
});
