import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAiSettingsStorage,
  createDefaultAiSettings,
  saveAiSettings,
  toActiveAiConfig,
} from '@/ai/aiConfigStore';
import { translateFreeAction } from '@/ai/freeActionTranslator';
import { streamPolishBiography, streamSceneNarration } from '@/ai/streamingNarrator';
import { expandWorldSetupWithAi, polishQuestOffersWithAi } from '@/ai/worldAndNpcAi';
import { loadAncientEraPack } from '@/data/ancient';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { settleDeath } from '@/engine/deathAndLegacy';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, generateQuestOffers } from '@/engine/questEngine';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { SaveRepository } from '@/storage/saveRepository';
import type { WorldDomain } from '@/types/world';

function makeSse(chunks: string[], delayMs = 0): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(c) {
        for (const ch of chunks) {
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
          c.enqueue(enc.encode(ch));
        }
        c.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

describe('Phase 2 AI Layer End-to-End Regression Suite (Task P2-8, All 8 Review Focus)', () => {
  const pack = loadAncientEraPack();

  beforeEach(() => {
    clearAiSettingsStorage();
  });

  it('survives full lifecycle with AI setup, streaming abort, 401 degradation, free-action save round-trip, and zero key leak', async () => {
    const secretKey = 'sk-deepseek-regression-secret-0001';
    const settings = createDefaultAiSettings();
    settings.enabled = true;
    settings.activePreset = 'deepseek';
    settings.profiles.deepseek.apiKey = secretKey;
    saveAiSettings(settings);
    const config = toActiveAiConfig(settings);

    // 1. Create world + AI expansion with streaming intro
    let save = createWorld(
      { seed: 'p2-e2e-seed', eraId: 'ancient', presetId: 'war_turmoil', chaos: 'chaotic' },
      pack,
    );
    let callIdx = 0;
    const setupFetch: typeof fetch = async () => {
      callIdx++;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    extraFactions: ['淮水义社'],
                    customsNote: '乱世行旅多结伴持火把而行。',
                    rumors: ['听说旧盐场藏着节度营遗落的军粮。'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return makeSse([
        'data: {"choices":[{"delta":{"content":"乱世烽烟不绝，淮北道官道上车马稀疏，唯有流民与商队夹缝求活。"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    };

    const introChunks: string[] = [];
    const expanded = await expandWorldSetupWithAi(save, pack, config, {
      onIntroDelta: (c) => introChunks.push(c),
      fetchImpl: setupFetch,
    });
    expect(expanded.usedFallback).toBe(false);
    expect(introChunks.join('')).toContain('淮北道');
    save = spawnNewborn(expanded.save, pack);

    // Walk infancy to adulthood
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    for (let i = 0; i < 4; i++) {
      save = chooseInfancyDomain(save, domains[i], pack);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    }

    // 2. Polish quest offers + accept quest
    const rawOffers = generateQuestOffers(save, pack, undefined, 2);
    const polishFetch: typeof fetch = async () =>
      new Response('unauthorized', { status: 401 });
    // Even on 401, polish falls back cleanly without breaking gameplay
    const polished = await polishQuestOffersWithAi(save, rawOffers, pack, config, {
      fetchImpl: polishFetch,
    });
    expect(polished.usedFallback).toBe(true);
    expect(polished.offers).toEqual(rawOffers);

    save = acceptQuest(save, polished.offers[0], pack);

    // 3. Streaming narration aborted mid-way by a rapid user action (Review Focus #8)
    const scene = buildCurrentScene(save, pack);
    const abortCtrl = new AbortController();
    const slowFetch: typeof fetch = async (_u, init) =>
      new Response(
        new ReadableStream({
          start(c) {
            const enc = new TextEncoder();
            c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"尚未说完的半截文字"}}]}\n\n'));
            init?.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );

    const streamPromise = streamSceneNarration(
      save,
      scene,
      pack,
      config,
      { onNarrationDelta: () => {} },
      { signal: abortCtrl.signal, fetchImpl: slowFetch },
    );
    abortCtrl.abort();
    const abortedRes = await streamPromise;
    expect(abortedRes.usedFallback).toBe(true);

    // 4. Free action while in active quest -> pendingRoll -> export/import -> resolve
    const freeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  feasible: true,
                  label: '借夜色混入商队',
                  attribute: 'agility',
                  skill: 'stealth',
                  difficulty: 'normal',
                  questExitMapping: {
                    crit_failure: 's1',
                    failure: 's2',
                    success: 's2',
                    crit_success: 's2',
                  },
                  sideEffects: [{ kind: 'reputationDelta', amount: 4 }],
                  outcomePreview: {
                    crit_failure: '行迹败露被巡丁拦下',
                    failure: '勉强混入却受了盘问',
                    success: '借夜色顺利混进商队',
                    crit_success: '神不知鬼不觉混入车队',
                  },
                  outcomeText: {
                    crit_failure: '被巡丁当场抓包，处境受挫。',
                    failure: '费了一番口舌才勉强过关。',
                    success: '借着夜色掩护顺利推进委托。',
                    crit_success: '身形灵巧如影，大获全胜！',
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const tr = await translateFreeAction('借夜色混进商队车马', save, pack, config, {
      fetchImpl: freeFetch,
    });
    expect(tr.translated.feasible).toBe(true);
    save = dispatchGameCommand(save, { type: 'FREE_ACTION_TRANSLATED', translated: tr.translated }, pack).save;
    expect(save.pendingRoll?.purpose).toBe('adult_action');

    const repo = new SaveRepository('test_db_p2_e2e');
    const exportedJson = repo.exportSaveJson(save);
    // Review Focus #1: Zero API key leakage!
    expect(exportedJson).not.toContain(secretKey);

    save = await repo.importSaveJson('slot_p2', exportedJson);
    save = dispatchGameCommand(
      save,
      { type: 'RESOLVE_PENDING_ROLL', rollId: save.pendingRoll!.rollId, decision: 'accept' },
      pack,
    ).save;

    // 5. Death + streaming biography polish -> verify non-feedback into buildAiContextSlice (Review Focus #7)
    save = settleDeath(save, '乱世遇伏身故', pack);
    const bio = save.biographies[0];
    const bioRes = await streamPolishBiography(
      bio,
      save,
      pack,
      config,
      () => {},
      {
        fetchImpl: async () =>
          makeSse([
            'data: {"choices":[{"delta":{"content":"UNIQUE_POLISHED_BIO_SENTINEL：生于乱世，行迹匆匆。"}}]}\n\n',
            'data: [DONE]\n\n',
          ]),
      },
    );
    expect(bioRes.usedFallback).toBe(false);
    save = {
      ...save,
      biographies: [{ ...bio, aiPolishedSummary: bioRes.text }],
    };

    const nextSlice = buildAiContextSlice(save, pack);
    expect(JSON.stringify(nextSlice)).not.toContain('UNIQUE_POLISHED_BIO_SENTINEL');
  });
});
