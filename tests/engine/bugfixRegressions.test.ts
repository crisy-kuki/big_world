import { describe, expect, it } from 'vitest';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import { extractFirstJsonObject } from '@/ai/aiGuard';
import { translateFreeAction } from '@/ai/freeActionTranslator';
import { chatCompletionJson, chatCompletionStream } from '@/ai/openaiClient';
import { DelimiterStreamParser } from '@/ai/thinkFilter';
import { loadAncientEraPack } from '@/data/ancient';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import {
  countDiscoveredGroupsAt,
  exportWorldBlueprintJson,
  parseWorldBlueprintJson,
  suggestTraitsForGroupName,
  upsertGroupCard,
  upsertTraitCard,
} from '@/engine/codexEngine';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { getCharacterModifier, resolvePendingRoll, startSkillCheck } from '@/engine/dice';
import { buildTakeoverCandidates, chooseTakeover, performAftermathAction, settleDeath } from '@/engine/deathAndLegacy';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { acceptLegacyHookAsQuest, acceptQuest, checkWishCompletion, commitQuestRoll, generateQuestOffers, startQuestOption } from '@/engine/questEngine';
import {
  buildRelationGraph,
  extractCanonicalEdges,
  findMutualAcquaintance,
} from '@/engine/relationGraph';
import {
  buildCurrentScene,
  commitAdultActionRoll,
  interactWithTrace,
  performHeal,
  performOddJob,
  performTraitRoleplay,
  startTranslatedFreeAction,
  talkToNpc,
} from '@/engine/sceneEngine';
import { advanceDays, confirmPassingYears, enterPassingYears, runYearlyWorldTick } from '@/engine/timeAndSim';
import { createGeneratedNpc, createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

function makeAdultSave(seed = 'reg-seed') {
  const pack = loadAncientEraPack();
  let save = createWorld({ seed, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' }, pack);
  save = spawnNewborn(save, pack);
  while (save.phase === 'infancy') {
    const choice = save.infancyState?.pendingChoiceOptions?.[0];
    save = chooseInfancyDomain(save, choice?.domain ?? 'weather', pack, choice?.id);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  return { save, pack };
}

describe('Pass 1 bugfix regressions', () => {
  it('enforces canUseFate on crit_success and subtracts Condition.attributePenalty', () => {
    const { save } = makeAdultSave('dice-reg');
    const pc = save.characters[save.activeCharacterId];
    const penalisedPc = {
      ...pc,
      attributes: { physique: 2, agility: 1, mind: 1, charm: 0 },
      conditions: [{ id: 'c1', name: '断指', kind: 'scar' as const, maxHpPenalty: 1, attributePenalty: { physique: 2 } }],
    };
    expect(getCharacterModifier(penalisedPc, 'physique')).toBe(0);

    // Force a crit_success pendingRoll and verify fate point cannot be spent on it
    const withRoll = startSkillCheck(save, {
      purpose: 'adult_action',
      label: '测试检定',
      actorId: pc.id,
      attribute: 'mind',
      difficulty: 'easy',
    });
    const critSave: WorldSave = {
      ...withRoll,
      pendingRoll: {
        ...withRoll.pendingRoll!,
        rawD20: 20,
        tier: 'crit_success',
        canUseFate: false,
      },
    };
    expect(() => resolvePendingRoll(critSave, critSave.pendingRoll!.rollId, 'reroll')).toThrow(/不可动用命运点/);
    expect(() => resolvePendingRoll(critSave, critSave.pendingRoll!.rollId, 'shift_tier')).toThrow(/不可动用命运点/);
  });

  it('fixes parent/child inverted takeover labels and blocks infinite bury/report reputation exploits', () => {
    const { save, pack } = makeAdultSave('death-reg');
    const pc = save.characters[save.activeCharacterId];
    const fatherId = pc.family.parentIds[0];
    expect(fatherId).toBeTruthy();

    // Move father away briefly so settleDeath leaves an unburied corpse, then move him back? Even simpler:
    // keep father at same loc to check relationLabel, and also test unburied corpse separately.
    const settled = settleDeath(save, '意外身亡', pack);
    const fatherCand = settled.deathSettlementState!.candidates.find((c) => c.characterId === fatherId);
    expect(fatherCand).toBeDefined();
    expect(fatherCand!.relationLabel).toMatch(/^双亲/);

    // Now test unburied corpse & aftermath repeat protection
    const otherLoc = save.map.locations.find((l) => l.id !== pc.locationId)!;
    const awaySave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, locationId: otherLoc.id },
      },
    };
    const awaySettled = settleDeath(awaySave, '荒野遇险', pack);
    const candId = awaySettled.deathSettlementState!.candidates[0].characterId;
    let after = chooseTakeover(awaySettled, candId);
    const traceId = after.aftermathState!.traceId;
    const repBefore = after.characters[after.activeCharacterId].reputation;

    after = performAftermathAction(after, 'bury', pack);
    const repAfterFirstBury = after.characters[after.activeCharacterId].reputation;
    expect(repAfterFirstBury).toBe(repBefore + 8);

    // Second bury must be a no-op (no infinite +8 rep!)
    after = performAftermathAction(after, 'bury', pack);
    expect(after.characters[after.activeCharacterId].reputation).toBe(repAfterFirstBury);
    expect(interactWithTrace(after, traceId, 'bury').characters[after.activeCharacterId].reputation).toBe(
      repAfterFirstBury,
    );

    // First report gives +3, second report must be a no-op
    after = performAftermathAction(after, 'report', pack);
    const repAfterFirstReport = after.characters[after.activeCharacterId].reputation;
    expect(repAfterFirstReport).toBe(repAfterFirstBury + 3);
    after = performAftermathAction(after, 'report', pack);
    expect(after.characters[after.activeCharacterId].reputation).toBe(repAfterFirstReport);

    // Scene actions should hide bury and report once completed
    const scene = buildCurrentScene(after, pack);
    expect(scene.actions.some((a) => a.id === 'af_bury')).toBe(false);
    expect(scene.actions.some((a) => a.id === 'af_report')).toBe(false);
  });

  it('prevents free action positive hpDelta from healing on failure and triggers wish completion on free-action quest finish', () => {
    const { save, pack } = makeAdultSave('free-hp-reg');
    const pc = save.characters[save.activeCharacterId];
    const woundedSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          hp: 5,
          wish: {
            id: 'w_test_wealth',
            kind: 'wealth',
            title: '积攒家业',
            description: '攒够 100 钱',
            targetAmount: 100,
            completed: false,
          },
          money: 20,
        },
      },
    };

    const started = startTranslatedFreeAction(woundedSave, {
      feasible: true,
      userText: '趁乱包扎',
      label: '趁乱包扎',
      attribute: 'mind',
      difficulty: 'normal',
      sideEffects: [
        { kind: 'hpDelta', amount: 3 },
        { kind: 'moneyDelta', amount: 80 },
      ],
      outcomePreview: { crit_failure: 'a', failure: 'b', success: 'c', crit_success: 'd' },
      outcomeText: { crit_failure: '大败', failure: '失败', success: '成功', crit_success: '大成' },
    });

    // Force crit_failure: must NOT heal +3, must apply -2 crit_failure penalty
    const forcedFail: WorldSave = {
      ...started,
      pendingRoll: { ...started.pendingRoll!, rawD20: 1, tier: 'crit_failure' },
    };
    const resFail = commitAdultActionRoll(forcedFail, forcedFail.pendingRoll!.rollId, 'accept', pack);
    expect(resFail.save.characters[pc.id].hp).toBe(3);

    // Force success via dispatchGameCommand: money becomes 100, triggering wealth wish completion!
    const forcedSucc: WorldSave = {
      ...started,
      pendingRoll: { ...started.pendingRoll!, rawD20: 18, tier: 'success' },
    };
    const resSucc = dispatchGameCommand(
      forcedSucc,
      { type: 'RESOLVE_PENDING_ROLL', rollId: forcedSucc.pendingRoll!.rollId, decision: 'accept' },
      pack,
    );
    expect(resSucc.save.characters[pc.id].hp).toBe(8);
    expect(resSucc.save.characters[pc.id].wish?.completed).toBe(true);
  });

  it('counts multi-generation wishes per PC and handles quest bribe/docked-fee math accurately', () => {
    const { save, pack } = makeAdultSave('quest-reg');
    const pc = save.characters[save.activeCharacterId];

    // Pre-populate completedQuestIds from previous generations (not by current pc.id)
    const multiGenSave: WorldSave = {
      ...save,
      completedQuestIds: ['old_q1', 'old_q2'],
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          money: 0,
          reputation: 10,
          wish: { id: 'w_test_kin', kind: 'find_kin', title: '寻亲', description: '寻访旧亲', completed: false },
        },
      },
    };
    // Current PC has 0 completed quests in eventLog -> wish must NOT complete!
    expect(checkWishCompletion(multiGenSave).characters[pc.id].wish?.completed).toBe(false);

    // Test q_investigate bribe ending: rewardMoney=200, rewardReputation=16, bribe success gives +90 money and -12 rep
    const invArch = pack.questArchetypes.find((a) => a.id === 'q_investigate')!;
    const npc = Object.values(multiGenSave.characters).find((c) => !c.isPlayerControlled && c.status === 'alive')!;
    let qSave = acceptQuest(
      multiGenSave,
      {
        archetypeId: invArch.id,
        title: '查案',
        summary: '查明旧案',
        giverNpcId: npc.id,
        giverName: npc.name,
        hookText: '',
        targetLocationId: pc.locationId,
        rewardMoney: invArch.rewardMoney,
        difficultyLabel: '普通',
      },
      pack,
    );
    // Jump to stage 3 and take s3_bribe with success
    const qId = qSave.activeQuests[0].id;
    qSave = {
      ...qSave,
      activeQuests: qSave.activeQuests.map((q) => (q.id === qId ? { ...q, currentStageId: 's3' } : q)),
    };
    qSave = startQuestOption(qSave, qId, 's3_bribe', pack);
    qSave = { ...qSave, pendingRoll: { ...qSave.pendingRoll!, rawD20: 15, tier: 'success' } };
    const bribeRes = commitQuestRoll(qSave, qSave.pendingRoll!.rollId, 'accept', pack);
    // Base reward (200 money, +16 rep) suppressed: only +90 money and -12 rep (10 - 12 = -2)
    expect(bribeRes.save.characters[pc.id].money).toBe(90);
    expect(bribeRes.save.characters[pc.id].reputation).toBe(-2);
  });

  it('pins NPC quest offer on talkToNpc(quest) and updates relationships & money cap on intimidate', () => {
    const { save, pack } = makeAdultSave('npc-reg');
    const pc = save.characters[save.activeCharacterId];
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId && c.depth === 'full',
    )!;
    const lowMoneySave: WorldSave = {
      ...save,
      characters: { ...save.characters, [npc.id]: { ...npc, money: 12 } },
    };

    const talked = talkToNpc(lowMoneySave, npc.id, 'quest', pack);
    expect(talked.pinnedQuestOffer?.giverNpcId).toBe(npc.id);
    const scene = buildCurrentScene(talked, pack);
    expect(scene.availableQuestOffers[0]?.giverNpcId).toBe(npc.id);

    // Intimidate crit_success should cap extorted money to npc.money (12) and decrease affinity
    let intim = talkToNpc(lowMoneySave, npc.id, 'intimidate', pack);
    intim = { ...intim, pendingRoll: { ...intim.pendingRoll!, rawD20: 20, tier: 'crit_success' } };
    const intimRes = commitAdultActionRoll(intim, intim.pendingRoll!.rollId, 'accept', pack);
    expect(intimRes.save.characters[pc.id].money).toBe(pc.money + 12);
    expect(intimRes.save.characters[npc.id].money).toBe(0);
    expect(intimRes.save.characters[npc.id].relationships.find((r) => r.targetId === pc.id)?.affinity).toBeLessThan(0);
  });

  it('fixes worldGen acquaintances, faction dedup, minor NPC lifecycle, and codex archetype/trait bugs', () => {
    const pack = loadAncientEraPack();
    const save = createWorld(
      {
        seed: 'worldgen-reg',
        eraId: 'ancient',
        presetId: 'frontier_oldland',
        chaos: 'unrest',
        customBackground: {
          premise: '边城风起',
          factions: '镇边卫、旧朝遗民会、新帮派',
        },
      },
      pack,
    );

    // Factions must be deduplicated
    expect(new Set(save.factions).size).toBe(save.factions.length);

    // Core NPCs must have initial same-location acquaintances
    const withFriends = Object.values(save.characters).filter((c) => c.relationships.length > 0);
    expect(withFriends.length).toBeGreaterThan(0);

    // Archetype regex shadowing fixed
    expect(suggestTraitsForGroupName('旧朝遗民会')).toEqual(['抱团自保', '重乡谊', '刚直倔强']);
    expect(suggestTraitsForGroupName('义庄乡勇')).toEqual(['抱团自保', '重乡谊', '刚直倔强']);

    // Minor NPC has 0 money, 幼童 occupation, and promotes to adult occupation at age 16
    const childCreated = createGeneratedNpc('npc_kid', pack, save.year, save.map.locations[0].id, save.rngState, {
      age: 15,
      socialClass: 'gentry',
      depth: 'full',
    });
    expect(childCreated.npc.occupation).toBe('幼童');
    expect(childCreated.npc.money).toBe(0);
    expect(childCreated.npc.trouble).toBeUndefined();
    const withKid: WorldSave = {
      ...save,
      characters: { ...save.characters, [childCreated.npc.id]: childCreated.npc },
    };
    const ticked = runYearlyWorldTick(withKid, pack);
    expect(ticked.save.characters[childCreated.npc.id].occupation).not.toBe('幼童');

    // Trait card rename + unbind updates previous owner
    const npc = Object.values(save.characters)[0];
    let s1 = upsertTraitCard(save, {
      name: '旧特质',
      characterId: npc.id,
      summary: '描述一',
      behaviorGuide: '行为一',
      source: 'player',
      userEdited: true,
    }).save;
    const cardId = s1.traitCards.find((t) => t.name === '旧特质' && t.characterId === npc.id)!.id;
    s1 = upsertTraitCard(s1, {
      id: cardId,
      name: '新特质',
      characterId: null,
      summary: '描述二',
      behaviorGuide: '行为二',
      source: 'player',
      userEdited: true,
    }).save;
    expect(s1.characters[npc.id].traits).toContain('新特质');
    expect(s1.characters[npc.id].traits).not.toContain('旧特质');
  });

  it('handles advanceDays year-boundary timestamp, passing years sanitization, and strict save migration', () => {
    const { save, pack } = makeAdultSave('time-mig-reg');
    const yearEndSave: WorldSave = { ...save, dayOfYear: 358, season: 'winter' };
    const advanced = advanceDays(yearEndSave, 5, pack);
    const yearPassedEvent = advanced.eventLog.find((e) => e.type === 'year_passed');
    expect(yearPassedEvent?.dayOfYear).toBe(1);
    expect(yearPassedEvent?.season).toBe('spring');

    // Passing years sanitizes NaN / non-integer years and blocks confirm when pendingDeathCause is set
    const py = enterPassingYears(save, Number.NaN, pack);
    expect(Number.isInteger(py.summary.yearsAdvanced)).toBe(true);
    expect(Number.isFinite(py.save.characters[save.activeCharacterId].money)).toBe(true);
    const deadPy: WorldSave = {
      ...py.save,
      pendingRoll: null,
      passingYearsState: { ...py.summary, awaitingLongevityCheck: false, pendingDeathCause: '年迈寿终正寝' },
    };
    expect(() => confirmPassingYears(deadPy)).toThrow(/寿终正寝/);

    // Negative schemaVersion and corrupted activeCharacterId rejected by migrateSave
    expect(() => migrateSave({ ...save, schemaVersion: -1 })).toThrow(/版本号无效/);
    expect(() => migrateSave({ ...save, activeCharacterId: 'nonexistent' })).toThrow(/校验失败/);
    expect(() => migrateSave({ ...save, phase: 'combat', combatState: undefined })).toThrow(/校验失败/);
  });

  it('fixes AI guard JSON extraction, DelimiterStreamParser, temperature clamping, think-only replies, and non-streaming mode', async () => {
    // Multiple JSON objects / brace prose
    expect(extractFirstJsonObject('说明 {示例}\n{"a":1,"b":"{x}"}\n{"c":2}')).toBe('{"a":1,"b":"{x}"}');

    // DelimiterStreamParser does not leak split <<<META_JSON>>> after prose containing <<<
    let prose = '';
    const parser = new DelimiterStreamParser((c) => {
      prose += c;
    });
    parser.push('<<<注意>>> 这里有一段超过四十个字的旁白文本内容用来触发缓冲释放逻辑测试<<<META_');
    parser.push('JSON>>>{"heading":"新标题"}');
    const finished = parser.finish();
    expect(prose).not.toContain('META_JSON');
    expect(finished.hasMetaDelimiter).toBe(true);
    expect(finished.metaRaw).toContain('"heading"');

    // toActiveAiConfig sanitizes empty-string / out-of-range temperature
    const settings = createDefaultAiSettings();
    (settings as unknown as { temperature: unknown }).temperature = '';
    expect(toActiveAiConfig(settings).temperature).toBe(0.7);
    settings.temperature = 9;
    expect(toActiveAiConfig(settings).temperature).toBe(1.5);

    // chatCompletionJson rejects think-only replies
    const cfg = toActiveAiConfig({
      ...createDefaultAiSettings(),
      enabled: true,
      streamEnabled: false,
      activePreset: 'local_qwen',
    });
    const thinkOnlyFetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '<think>思考中</think>' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;
    await expect(
      chatCompletionJson(cfg, [{ role: 'user', content: 'hi' }], { fetchImpl: thinkOnlyFetch }),
    ).rejects.toThrow(/为空/);

    // chatCompletionStream honors streamEnabled = false
    let sentStreamFlag: unknown = null;
    const nonStreamFetch = (async (_url: unknown, init?: RequestInit) => {
      sentStreamFlag = JSON.parse(String(init?.body ?? '{}')).stream;
      return new Response(JSON.stringify({ choices: [{ message: { content: '非流式正文' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    let delta = '';
    const out = await chatCompletionStream(
      cfg,
      [{ role: 'user', content: '写一段' }],
      (c) => {
        delta += c;
      },
      { fetchImpl: nonStreamFetch },
    );
    expect(sentStreamFlag).toBe(false);
    expect(out).toBe('非流式正文');
    expect(delta).toBe('非流式正文');

    // translateFreeAction returns cancelled: true when aborted
    const pack = createFixtureEraPack();
    const { save } = makeAdultSave('free-cancel-reg');
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const cancelRes = await translateFreeAction('翻墙探路', save, pack, cfg, { signal: abortCtrl.signal });
    expect(cancelRes.cancelled).toBe(true);
  });

  it('Pass 2 regressions: contextBuilder NPC priority, wish fate on longevity, sibling graduation, clamped setup, chat cap, wilderness guards, and legacy self-giver', () => {
    const pack = loadAncientEraPack();
    let save = createWorld(
      {
        seed: 'pass2-reg-seed',
        eraId: 'ancient',
        presetId: 'stable_county',
        chaos: 'peaceful',
        customBackground: {
          premise: '测试',
          initialGroups: [
            {
              name: '超长测试群体名称测试一下看看会不会超长限制二十四个字以上',
              sharedTraits: ['这是一个故意写得超过十六个字符的超长特质标签测试'],
              locationHint: 'city',
            },
          ],
          keyNpcs: [
            {
              name: '沈掌柜',
              gender: 'male',
              age: 34.5, // fractional age must round cleanly
              socialClass: 'merchant',
              occupation: '掌柜',
              locationHint: 'city',
              appearance: '衣冠齐整',
              traits: ['这是一个同样超过十六个字符的关键人物特质测试标签'],
              goal: '稳住商号',
              secret: '私藏旧账',
            },
          ],
        },
      },
      pack,
    );
    save = spawnNewborn(save, pack);

    // Fractional age rounded -> passes migrateSave cleanly
    const keyNpc = Object.values(save.characters).find((c) => c.isKeyNpc)!;
    expect(Number.isInteger(keyNpc.birthYear)).toBe(true);
    expect(() => migrateSave(save)).not.toThrow();

    // Advance through infancy
    while (save.phase === 'infancy') {
      const choice = save.infancyState?.pendingChoiceOptions?.[0];
      save = chooseInfancyDomain(save, choice?.domain ?? 'weather', pack, choice?.id);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    }

    // Sibling (if spawned) must have graduated from '幼童' upon PC adulthood
    const pc = save.characters[save.activeCharacterId];
    for (const sibId of pc.family.siblingIds) {
      const sib = save.characters[sibId];
      if (sib && sib.status === 'alive') {
        expect(sib.occupation).not.toBe('幼童');
      }
    }

    // Move PC to keyNpc's city -> buildAiContextSlice must prioritize keyNpc inside presentNpcs
    const citySave: WorldSave = {
      ...save,
      characters: { ...save.characters, [pc.id]: { ...pc, locationId: keyNpc.locationId } },
    };
    const slice = buildAiContextSlice(citySave, pack);
    expect(slice.presentNpcs.some((n) => n.id === keyNpc.id)).toBe(true);

    // TALK_NPC on NPC with clamped oversized group/key trait must NOT crash ensureCharacterTraitCards
    expect(() =>
      dispatchGameCommand(citySave, { type: 'TALK_NPC', npcId: keyNpc.id, intent: 'ask' }, pack),
    ).not.toThrow();

    // talkToNpc('ask') caps free chat affinity at 20 and rejects cross-location/self talks
    let chatSave = citySave;
    for (let i = 0; i < 12; i++) {
      chatSave = talkToNpc(chatSave, keyNpc.id, 'ask', pack);
    }
    const finalAff =
      chatSave.characters[pc.id].relationships.find((r) => r.targetId === keyNpc.id)?.affinity ?? 0;
    expect(finalAff).toBeLessThanOrEqual(20);
    expect(() => talkToNpc(citySave, pc.id, 'ask', pack)).toThrow(/自己/);

    // Player-created group card must NOT count toward countDiscoveredGroupsAt
    const beforeDisc = countDiscoveredGroupsAt(citySave, keyNpc.locationId);
    const withPlayerGrp = upsertGroupCard(citySave, {
      name: '自建书社',
      locationId: keyNpc.locationId,
      sharedTraits: ['好学'],
      description: '玩家自建',
      source: 'player',
      userEdited: true,
    }).save;
    expect(countDiscoveredGroupsAt(withPlayerGrp, keyNpc.locationId)).toBe(beforeDisc);

    // Elderly PC with 0 fatePoints completing wealth wish during START_PASSING_YEARS gets canUseFate=true on longevity roll
    const elderlySave: WorldSave = {
      ...citySave,
      characters: {
        ...citySave.characters,
        [pc.id]: {
          ...citySave.characters[pc.id],
          birthYear: citySave.year - 52,
          fatePoints: 0,
          money: 345,
          wish: {
            id: 'w_elder_wealth',
            kind: 'wealth',
            title: '积攒家业',
            description: '攒够 350 钱',
            targetAmount: 350,
            completed: false,
          },
        },
      },
    };
    const pyRes = dispatchGameCommand(elderlySave, { type: 'START_PASSING_YEARS', years: 1 }, pack);
    expect(pyRes.save.characters[pc.id].wish?.completed).toBe(true);
    expect(pyRes.save.characters[pc.id].fatePoints).toBe(1);
    if (pyRes.save.pendingRoll && pyRes.save.pendingRoll.tier !== 'crit_success') {
      expect(pyRes.save.pendingRoll.canUseFate).toBe(true);
    }

    // Wilderness blocks HEAL and ODD_JOB at engine level
    const wild = citySave.map.locations.find((l) => l.kind === 'wilderness')!;
    const wildSave: WorldSave = {
      ...citySave,
      characters: { ...citySave.characters, [pc.id]: { ...citySave.characters[pc.id], locationId: wild.id, money: 100 } },
    };
    expect(() => performHeal(wildSave, pack)).toThrow(/荒野/);
    expect(() => performOddJob(wildSave, pack)).toThrow(/荒野/);

    // settleDeath & chooseTakeover clear stale lastResolvedRoll
    const withStaleRoll: WorldSave = {
      ...citySave,
      lastResolvedRoll: {
        rollId: 'r_old',
        purpose: 'near_death',
        label: '旧检定',
        actorId: pc.id,
        attribute: 'physique',
        difficulty: 'hard',
        rawD20: 1,
        modifier: 0,
        total: 1,
        dc: 16,
        tier: 'crit_failure',
        context: {},
      },
    };
    const dead = settleDeath(withStaleRoll, '意外', pack);
    expect(dead.lastResolvedRoll).toBeUndefined();
    const took = chooseTakeover(dead, dead.deathSettlementState!.candidates[0].characterId);
    expect(took.lastResolvedRoll).toBeUndefined();

    // acceptLegacyHookAsQuest does not assign activeCharacterId as its own giverNpcId
    const hookSave: WorldSave = {
      ...took,
      legacyHooks: [
        {
          id: 'lh_self',
          originalQuestId: 'q_old_1',
          deceasedId: pc.id,
          deceasedName: pc.name,
          archetypeId: pack.questArchetypes[0].id,
          title: '未竟护送',
          summary: '替故人走完最后一程',
          giverNpcId: took.activeCharacterId,
          targetLocationId: took.map.locations[0].id,
          accepted: false,
          dismissed: false,
        },
      ],
    };
    const acceptedLegacy = acceptLegacyHookAsQuest(hookSave, 'lh_self', pack);
    const createdQuest = acceptedLegacy.activeQuests.find((q) => q.status === 'active')!;
    expect(createdQuest.giverNpcId).not.toBe(took.activeCharacterId);
  });

  it('fixes relationGraph affinity dilution, rival mutual-acquaintance block, and non-overlapping lineage layout', () => {
    const { save } = makeAdultSave('rg-audit-reg');
    const pc = save.characters[save.activeCharacterId];
    const npcs = Object.values(save.characters).filter((c) => c.id !== pc.id && c.depth === 'full');
    const [spouse, parent1, parent2, mentor, rival, bridge, child1, child2] = npcs;

    const patched: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          family: {
            parentIds: [parent1.id, parent2.id],
            siblingIds: [],
            childIds: [child1.id, child2.id],
            spouseId: spouse.id,
          },
          relationships: [
            { targetId: spouse.id, type: 'spouse', affinity: -50 },
            { targetId: parent1.id, type: 'parent', affinity: 65 },
            { targetId: parent2.id, type: 'parent', affinity: 65 },
            { targetId: mentor.id, type: 'mentor', affinity: 70 },
            { targetId: rival.id, type: 'rival', affinity: -45 },
            { targetId: bridge.id, type: 'sworn', affinity: 80 },
            { targetId: child1.id, type: 'child', affinity: 70 },
            { targetId: child2.id, type: 'child', affinity: 70 },
          ],
        },
        [spouse.id]: {
          ...spouse,
          family: { ...spouse.family, spouseId: pc.id },
          relationships: [{ targetId: pc.id, type: 'spouse', affinity: -50 }],
        },
        [bridge.id]: {
          ...bridge,
          status: 'alive',
          relationships: [
            { targetId: pc.id, type: 'sworn', affinity: 80 },
            { targetId: rival.id, type: 'friend', affinity: 75 },
          ],
        },
        [rival.id]: {
          ...rival,
          status: 'alive',
          relationships: [
            { targetId: pc.id, type: 'rival', affinity: -45 },
            { targetId: bridge.id, type: 'friend', affinity: 75 },
          ],
        },
      },
    };

    // Family backfill must NOT dilute explicit -50 spouse affinity
    const edges = extractCanonicalEdges(patched);
    const spouseEdge = edges.find(
      (e) =>
        (e.sourceId === pc.id && e.targetId === spouse.id) ||
        (e.sourceId === spouse.id && e.targetId === pc.id),
    );
    expect(spouseEdge?.affinity).toBe(-50);

    // Hostile rival must NOT receive mutual-acquaintance advantage even with a mutual friend
    expect(findMutualAcquaintance(patched, pc.id, rival.id)).toBeNull();

    // Lineage mode with 3 seniors + multiple below-spine nodes must not stack any two nodes at identical coords
    const lineage = buildRelationGraph(patched, { mode: 'lineage', showDeceased: true });
    for (let i = 0; i < lineage.nodes.length; i++) {
      for (let j = i + 1; j < lineage.nodes.length; j++) {
        const dist = Math.hypot(
          lineage.nodes[i].x - lineage.nodes[j].x,
          lineage.nodes[i].y - lineage.nodes[j].y,
        );
        expect(dist).toBeGreaterThan(24);
      }
    }
  });

  it('fixes fateForbidden wish override, remote free-action quest lock, hostile ask exploit, trait roleplay boundary, takeover non-mutation, blueprint chaos/supernatural, and migration family backfill', async () => {
    const { save, pack } = makeAdultSave('audit-rules-reg');
    const pc = save.characters[save.activeCharacterId];

    // 1. checkWishCompletion must NOT override allowFate: false (fateForbidden)
    const wealthReady: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          money: 999,
          fatePoints: 1,
          wish: { id: 'w_wealth', title: '富甲一方', description: '攒钱', kind: 'wealth', targetAmount: 200, completed: false },
        },
      },
    };
    const withForbiddenRoll = startSkillCheck(wealthReady, {
      purpose: 'longevity',
      label: '大限续命',
      actorId: pc.id,
      attribute: 'physique',
      difficulty: 'hard',
      allowFate: false,
    });
    expect(withForbiddenRoll.pendingRoll?.fateForbidden).toBe(true);
    expect(withForbiddenRoll.pendingRoll?.canUseFate).toBe(false);
    const afterWish = checkWishCompletion(withForbiddenRoll);
    expect(afterWish.characters[pc.id].wish?.completed).toBe(true);
    expect(afterWish.pendingRoll?.canUseFate).toBe(false);

    // 2. Hostile rival must not gain free affinity from talkToNpc('ask')
    const npc = Object.values(save.characters).find(
      (c) => c.id !== pc.id && c.status === 'alive' && c.locationId === pc.locationId,
    )!;
    const hostileSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, relationships: [{ targetId: npc.id, type: 'rival', affinity: -40 }] },
        [npc.id]: { ...npc, relationships: [{ targetId: pc.id, type: 'rival', affinity: -40 }] },
      },
    };
    const afterAsk = talkToNpc(hostileSave, npc.id, 'ask', pack);
    expect(afterAsk.characters[pc.id].relationships.find((r) => r.targetId === npc.id)?.affinity).toBe(-40);

    // 3. performTraitRoleplay logs cooldown in the CURRENT season before advanceDays crosses season boundary
    const seasonEndSave: WorldSave = {
      ...save,
      dayOfYear: 90,
      season: 'spring',
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, traits: ['豪爽'], money: 100, fatePoints: 0 },
      },
    };
    const afterRp = performTraitRoleplay(seasonEndSave, '豪爽', pack);
    const rpEvent = afterRp.eventLog.find((e) => e.type === 'trait_roleplay');
    expect(rpEvent?.season).toBe('spring');

    // 4. buildTakeoverCandidates does NOT mutate non-selected NPCs with debt trouble
    const richNpc = Object.values(save.characters).find(
      (c) => c.id !== pc.id && c.status === 'alive' && c.depth === 'full' && !c.trouble,
    )!;
    const preCandidatesSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, money: 10, socialClass: 'destitute' },
        [richNpc.id]: { ...richNpc, locationId: pc.locationId, money: 500, socialClass: 'peasant', trouble: undefined },
      },
    };
    const built = buildTakeoverCandidates(preCandidatesSave, pc.id, pack);
    expect(built.save.characters[richNpc.id].trouble).toBeUndefined();

    // 5. Remote free action cannot advance or complete a location-locked quest stage
    const offers = generateQuestOffers(save, pack, undefined, 2);
    const targetOffer = offers.find((o) => o.targetLocationId !== pc.locationId) ?? offers[0];
    let qSave = acceptQuest(save, targetOffer, pack);
    const activeQ = qSave.activeQuests.find((q) => q.status === 'active')!;
    const arch = pack.questArchetypes.find((a) => a.id === activeQ.archetypeId)!;
    const remoteStage = arch.stages.find((s) => s.locationHint !== 'current');
    if (remoteStage) {
      qSave = {
        ...qSave,
        activeQuests: qSave.activeQuests.map((q) =>
          q.id === activeQ.id ? { ...q, currentStageId: remoteStage.id } : q,
        ),
      };
      const cfg = toActiveAiConfig({
        ...createDefaultAiSettings(),
        enabled: true,
        activePreset: 'local_qwen',
        streamEnabled: false,
      });
      const okFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    feasible: true,
                    label: '原地打探',
                    attribute: 'mind',
                    skill: 'perception',
                    difficulty: 'normal',
                    sideEffects: [],
                    outcomePreview: {
                      crit_failure: '大失败：打探不成反遭白眼。',
                      failure: '失败：客栈众人缄口不言。',
                      success: '成功：从茶客口中探得些许风声。',
                      crit_success: '大成功：意外听见一桩隐秘旧闻。',
                    },
                    outcomeText: {
                      crit_failure: '你四处打探却招来掌柜冷眼。',
                      failure: '客栈里众人各自低头喝茶，无人搭腔。',
                      success: '你在茶肆间闲谈几句，听来不少近况。',
                      crit_success: '一位老脚夫压低声音，告诉你一条要紧风声。',
                    },
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      const translated = await translateFreeAction('在客栈打探消息', qSave, pack, cfg, {
        fetchImpl: okFetch,
      });
      expect(translated.usedFallback).toBe(false);
      expect(translated.translated.questId).toBeUndefined();
      expect(translated.translated.questExitMapping).toBeUndefined();
    }

    // 6. Blueprint export/import preserves chaos & supernatural
    const bpJson = exportWorldBlueprintJson({
      premise: '志怪乱世',
      chaos: 'chaotic',
      supernatural: 'low',
    });
    const parsedBp = parseWorldBlueprintJson(bpJson);
    expect(parsedBp.chaos).toBe('chaotic');
    expect(parsedBp.supernatural).toBe('low');

    // 7. migrateSave backfills missing character.family & skillProgress defensively
    const rawMissingFam = JSON.parse(JSON.stringify(save));
    delete rawMissingFam.characters[pc.id].family;
    delete rawMissingFam.characters[pc.id].skillProgress;
    const migrated = migrateSave(rawMissingFam);
    expect(migrated.characters[pc.id].family).toEqual({
      parentIds: [],
      siblingIds: [],
      childIds: [],
      spouseId: undefined,
    });
    expect(migrated.characters[pc.id].skillProgress).toEqual({});
  });
});
