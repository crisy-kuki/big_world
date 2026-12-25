import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import { translateFreeAction } from '@/ai/freeActionTranslator';
import { loadAncientEraPack } from '@/data/ancient';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, generateQuestOffers, getLegalQuestExits } from '@/engine/questEngine';
import { createWorld } from '@/engine/worldGen';
import { SaveRepository } from '@/storage/saveRepository';
import type { WorldDomain } from '@/types/world';

describe('Free-action translator, dynamic nextStageId, pendingRoll save migration, and near-death hook (Task P2-7)', () => {
  const pack = loadAncientEraPack();

  function activeConfig() {
    const s = createDefaultAiSettings();
    s.enabled = true;
    s.activePreset = 'local_qwen';
    return toActiveAiConfig(s);
  }

  function makeAdultWorld(seed: string) {
    let save = createWorld(
      { seed, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    for (let i = 0; i < 4; i++) {
      save = chooseInfancyDomain(save, domains[i], pack);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    }
    return save;
  }

  it('rejects supernatural free actions cleanly without rolling and omits invalid undefined JSON field when not in quest (Review Focus #6)', async () => {
    let save = makeAdultWorld('free-supernatural-seed');
    let capturedPrompt = '';
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedPrompt = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  feasible: false,
                  rejectReason: '此间乃凡俗州县，并无御剑唤雷之法，你只得另寻凡人应对之策。',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const tr = await translateFreeAction('我御剑飞天召唤天雷劈死山匪', save, pack, activeConfig(), {
      fetchImpl: mockFetch,
    });
    expect(capturedPrompt).not.toContain('undefined');
    expect(capturedPrompt).not.toContain('questExitMapping');
    expect(tr.translated.feasible).toBe(false);

    const res = dispatchGameCommand(save, { type: 'FREE_ACTION_TRANSLATED', translated: tr.translated }, pack);
    expect(res.save.pendingRoll).toBeNull();
    expect(res.save.eventLog.some((e) => e.type === 'free_action_rejected')).toBe(true);
  });

  it('rejects hallucinated nextStageId and oversized moneyDelta, then accepts dynamic legal exits + round-trips pendingRoll via SaveRepository (Review Focus #5 & #6)', async () => {
    let save = makeAdultWorld('free-quest-save-seed');
    const offers = generateQuestOffers(save, pack, undefined, 1);
    save = acceptQuest(save, offers[0], pack);
    const quest = save.activeQuests[0];
    const legalExits = getLegalQuestExits(quest, pack);
    const nextStage = legalExits.find((id) => id !== quest.currentStageId)!;

    let attempts = 0;
    const mockFetch: typeof fetch = async () => {
      attempts++;
      const payload =
        attempts === 1
          ? {
              feasible: true,
              label: '越权奇谋',
              attribute: 'agility',
              skill: 'stealth',
              difficulty: 'normal',
              questExitMapping: {
                crit_failure: 's99_nonexistent',
                failure: nextStage,
                success: nextStage,
                crit_success: nextStage,
              },
              sideEffects: [{ kind: 'moneyDelta', amount: 99999 }],
              outcomePreview: { crit_failure: 'a', failure: 'b', success: 'c', crit_success: 'd' },
              outcomeText: { crit_failure: '大败', failure: '小败', success: '成功', crit_success: '大成' },
            }
          : {
              feasible: true,
              label: '惊马扰乱暗哨',
              attribute: 'agility',
              skill: 'stealth',
              difficulty: 'normal',
              questExitMapping: {
                crit_failure: quest.currentStageId,
                failure: nextStage,
                success: nextStage,
                crit_success: nextStage,
              },
              sideEffects: [{ kind: 'moneyDelta', amount: 20 }],
              outcomePreview: {
                crit_failure: '受惊马匹踢伤了你',
                failure: '险险溜走',
                success: '趁乱顺利推进',
                crit_success: '声东击西大获全胜',
              },
              outcomeText: {
                crit_failure: '马匹受惊踢翻木箱，你狼狈避退。',
                failure: '虽惹出动静，你仍借混乱向前推进。',
                success: '你割断马缰引发骚动，趁机推进了委托。',
                crit_success: '群马嘶鸣冲散巡丁，你如入无人之境！',
              },
            };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const tr = await translateFreeAction('悄悄割断旁边的马缰制造混乱', save, pack, activeConfig(), {
      fetchImpl: mockFetch,
    });
    expect(attempts).toBe(2);
    expect(tr.usedFallback).toBe(false);
    expect(tr.translated.feasible).toBe(true);

    // Dispatch into pendingRoll (purpose === 'adult_action')
    save = dispatchGameCommand(save, { type: 'FREE_ACTION_TRANSLATED', translated: tr.translated }, pack).save;
    expect(save.pendingRoll).not.toBeNull();
    expect(save.pendingRoll!.purpose).toBe('adult_action');
    expect(save.pendingRoll!.context.isFreeAction).toBe(true);

    // Save -> Export JSON -> Import via SaveRepository (runs migrateSave + zod!)
    const repo = new SaveRepository('test_db_free_action_pending');
    const json = repo.exportSaveJson(save);
    const restored = await repo.importSaveJson('slot_free', json);
    expect(restored.pendingRoll?.rollId).toBe(save.pendingRoll!.rollId);

    // Resolve restored free-action pendingRoll (using shift_tier if not crit_success)
    const decision = restored.pendingRoll!.canUseFate ? 'shift_tier' : 'accept';
    const settled = dispatchGameCommand(
      restored,
      { type: 'RESOLVE_PENDING_ROLL', rollId: restored.pendingRoll!.rollId, decision },
      pack,
    ).save;
    expect(settled.pendingRoll).toBeNull();
  });

  it('triggers near_death pendingRoll when a free-action hpDelta drops player HP to <= 0 (Review Focus #5)', () => {
    let save = makeAdultWorld('free-neardeath-seed');
    const pcId = save.activeCharacterId;
    save = {
      ...save,
      characters: {
        ...save.characters,
        [pcId]: {
          ...save.characters[pcId],
          hp: 2,
          attributes: { physique: -1, agility: -1, mind: -1, charm: -1 },
          fatePoints: 0,
        },
      },
    };

    // Extreme difficulty with -4 hpDelta on failure
    const risky = {
      feasible: true,
      userText: '纵身跳下高崖截路',
      label: '跃崖抄近道',
      attribute: 'agility' as const,
      difficulty: 'extreme' as const,
      sideEffects: [{ kind: 'hpDelta' as const, amount: -5 }],
      outcomePreview: { crit_failure: '坠崖重伤', failure: '摔成重伤', success: '稳稳落地', crit_success: '轻盈落定' },
      outcomeText: { crit_failure: '失足坠崖', failure: '重重摔落', success: '安稳着地', crit_success: '身轻如燕' },
    };

    // Try a few deterministic seeds until we hit a failure roll
    let triggeredNearDeath = false;
    for (let i = 0; i < 10; i++) {
      const attemptSave = {
        ...save,
        rngState: { state: 100 + i * 777 },
      };
      const withPending = dispatchGameCommand(
        attemptSave,
        { type: 'FREE_ACTION_TRANSLATED', translated: risky },
        pack,
      ).save;
      if (withPending.pendingRoll!.tier === 'failure' || withPending.pendingRoll!.tier === 'crit_failure') {
        const after = dispatchGameCommand(
          withPending,
          { type: 'RESOLVE_PENDING_ROLL', rollId: withPending.pendingRoll!.rollId, decision: 'accept' },
          pack,
        ).save;
        expect(after.characters[pcId].hp).toBeLessThanOrEqual(0);
        expect(after.pendingRoll?.purpose).toBe('near_death');
        triggeredNearDeath = true;
        break;
      }
    }
    expect(triggeredNearDeath).toBe(true);
  });
});
