import { describe, expect, it } from 'vitest';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import {
  streamPolishBiography,
  streamPolishLegend,
  streamSceneNarration,
} from '@/ai/streamingNarrator';
import { loadAncientEraPack } from '@/data/ancient';
import { settleDeath } from '@/engine/deathAndLegacy';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import type { WorldDomain } from '@/types/world';

function makeSse(chunks: string[]): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode(ch));
        c.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

describe('streamingNarrator: single-call scene stream & small-model prose preservation (Task P2-6, Review Focus #3)', () => {
  const pack = loadAncientEraPack();

  function activeConfig() {
    const s = createDefaultAiSettings();
    s.enabled = true;
    s.activePreset = 'local_qwen';
    return toActiveAiConfig(s);
  }

  function makeAdultWorld() {
    let save = createWorld(
      { seed: 'stream-scene-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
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

  it('streams prose live and applies only legal actionLabels from <<<META_JSON>>>', async () => {
    const save = makeAdultWorld();
    const scene = buildCurrentScene(save, pack);
    const legalActId = scene.actions[0].id;

    const mockFetch: typeof fetch = async () =>
      makeSse([
        'data: {"choices":[{"delta":{"content":"<<<NARRATION>>>\\n晨雾笼罩街巷，"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"早市蒸笼白气腾腾。<<<ME"}}]}\n\n',
        `data: {"choices":[{"delta":{"content":"TA_JSON>>>{\\"heading\\":\\"晨雾早市\\",\\"actionLabels\\":{\\"${legalActId}\\":\\"先看早市委托\\",\\"hallucinated_id\\":\\"非法按钮\\"}}"}}]}\n\n`,
        'data: [DONE]\n\n',
      ]);

    const deltas: string[] = [];
    const res = await streamSceneNarration(
      save,
      scene,
      pack,
      activeConfig(),
      { onNarrationDelta: (c) => deltas.push(c) },
      { fetchImpl: mockFetch },
    );

    expect(res.usedFallback).toBe(false);
    expect(res.metaFallback).toBe(false);
    expect(deltas.join('')).toBe('晨雾笼罩街巷，早市蒸笼白气腾腾。');
    expect(res.heading).toBe('晨雾早市');
    expect(res.actionLabels[legalActId]).toBe('先看早市委托');
    expect(res.actionLabels.hallucinated_id).toBeUndefined();
  });

  it('preserves already-streamed prose when small model omits or breaks <<<META_JSON>>> (Review Focus #3)', async () => {
    const save = makeAdultWorld();
    const scene = buildCurrentScene(save, pack);

    const brokenMetaFetch: typeof fetch = async () =>
      makeSse([
        'data: {"choices":[{"delta":{"content":"暮色将近，老槐树下三五乡邻低声议论着近日河工之事。"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"<<<META_JSON>>>{broken json"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);

    const deltas: string[] = [];
    const res = await streamSceneNarration(
      save,
      scene,
      pack,
      activeConfig(),
      { onNarrationDelta: (c) => deltas.push(c) },
      { fetchImpl: brokenMetaFetch },
    );

    expect(res.usedFallback).toBe(false);
    expect(res.metaFallback).toBe(true);
    // Streamed prose MUST be kept, not overwritten with template!
    expect(res.narration).toBe('暮色将近，老槐树下三五乡邻低声议论着近日河工之事。');
    expect(deltas.join('')).not.toContain('broken json');
    expect(res.heading).toBe(scene.heading);
    expect(res.actionLabels).toEqual({});
  });

  it('streams biography polish and legend rewrite with clean fallback on network error', async () => {
    let save = makeAdultWorld();
    save = settleDeath(save, '积劳成疾', pack);
    const bio = save.biographies[0];
    const leg = save.legends[save.legends.length - 1];

    const bioFetch: typeof fetch = async () =>
      makeSse([
        'data: {"choices":[{"delta":{"content":"此人一生奔走州县，终以劳疾辞世，然乡邻犹记其旧名。"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    const bioDeltas: string[] = [];
    const bioRes = await streamPolishBiography(bio, save, pack, activeConfig(), (c) => bioDeltas.push(c), {
      fetchImpl: bioFetch,
    });
    expect(bioRes.usedFallback).toBe(false);
    expect(bioDeltas.join('')).toContain('奔走州县');

    const failFetch: typeof fetch = async () => {
      throw new Error('network down');
    };
    const legRes = await streamPolishLegend(leg, save, pack, activeConfig(), () => {}, {
      fetchImpl: failFetch,
    });
    expect(legRes.usedFallback).toBe(true);
    expect(legRes.text).toBe(leg.originalText);
  });
});
