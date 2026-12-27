import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { buildChronicleMarkdown } from '@/engine/chronicleExport';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { buildFreeActionSuggestions, planMultiHopTravel } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import { SaveRepository } from '@/storage/saveRepository';
import { buildBiographyCardData } from '@/ui/canvas/biographyCardPng';
import {
  ALL_SAVE_SLOTS,
  loadUiPrefs,
  resetUiPrefsCacheForTests,
  setLastPlayedSlotId,
  setShowInnerVoice,
  setUiFontSize,
  setUiTheme,
} from '@/ui/prefs/uiPrefs';
import type { Biography } from '@/types/world';

describe('QoL polish: multi-hop path plan, starred highlight priority, fork save & UI prefs', () => {
  const pack = loadAncientEraPack();

  function createAdultSave(seed = 'qol-seed-1') {
    let save = createWorld(
      { seed, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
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

  it('plans multi-hop shortest path for discovered distant locations and refuses undiscovered non-adjacent targets', () => {
    let save = createAdultSave('qol-multihop');
    const pcLocId = save.characters[save.activeCharacterId].locationId;
    const directNeighbors = new Set(
      save.map.roads
        .filter((r) => r.fromId === pcLocId || r.toId === pcLocId)
        .map((r) => (r.fromId === pcLocId ? r.toId : r.fromId)),
    );
    const farLoc = save.map.locations.find((l) => l.id !== pcLocId && !directNeighbors.has(l.id));
    expect(farLoc).toBeDefined();

    // Undiscovered far location should not be auto-routed
    save = {
      ...save,
      map: {
        ...save.map,
        locations: save.map.locations.map((l) =>
          l.id === farLoc!.id ? { ...l, discovered: false } : l,
        ),
      },
    };
    expect(planMultiHopTravel(save, farLoc!.id)).toBeNull();

    // Once discovered, multi-hop plan returns valid viaNames, totalDays, totalCost & maxDanger
    save = {
      ...save,
      map: {
        ...save.map,
        locations: save.map.locations.map((l) =>
          l.id === farLoc!.id ? { ...l, discovered: true } : l,
        ),
      },
    };
    const plan = planMultiHopTravel(save, farLoc!.id);
    expect(plan).not.toBeNull();
    expect(plan!.isDirect).toBe(false);
    expect(plan!.hops).toBeGreaterThanOrEqual(2);
    expect(plan!.viaNames.length).toBe(plan!.hops - 1);
    expect(plan!.totalDays).toBeGreaterThan(0);
    expect(plan!.totalCost).toBeGreaterThan(0);
    expect(plan!.maxDanger).toBeGreaterThanOrEqual(1);

    // Contextual free-action suggestions are non-empty and deterministic
    const chips = buildFreeActionSuggestions(save);
    expect(chips.length).toBeGreaterThanOrEqual(2);
    expect(chips.length).toBeLessThanOrEqual(3);
  });

  it('prioritizes starred narrative entries in Markdown chronicle and rice-paper biography card and migrates playerNotes safely', () => {
    let save = createAdultSave('qol-starred');
    const starEntry = {
      id: 'nar_star_1',
      year: save.year,
      season: save.season,
      kind: 'narration' as const,
      text: '雨夜独闯盐仓，逼得恶霸当众认罪。',
      starred: true,
    };
    const bio: Biography = {
      id: 'bio_qol',
      generation: 1,
      characterId: save.activeCharacterId,
      name: '顾青岩',
      birthYear: save.year - 40,
      deathYear: save.year + 1,
      deathCause: '寿终正寝',
      deathLocationName: '清河镇',
      backgroundTitle: '书香寒门',
      wishCompleted: true,
      epithet: '青衫断案人',
      eulogy: '半纸清风留古驿，一灯寒雨照孤舟。',
      summary: '一生奔走查案，护持一方安宁。',
      highlights: ['普通事迹甲', '普通事迹乙'],
    };
    save = {
      ...save,
      narrativeLog: [...save.narrativeLog, starEntry],
      biographies: [bio],
      playerNotes: '下一世记得去城南寻旧宅秘匣。',
    };

    const md = buildChronicleMarkdown(save, pack);
    expect(md).toContain('标星高光辑录');
    expect(md).toContain('雨夜独闯盐仓');
    expect(md).toContain('执笔手记');
    expect(md).toContain('寻旧宅秘匣');

    const card = buildBiographyCardData(bio, save);
    expect(card.highlights[0]).toContain('雨夜独闯盐仓');

    // Old save without starred/playerNotes migrates cleanly; overly long notes clamp to 600 chars
    const migrated = migrateSave({
      ...save,
      playerNotes: '字'.repeat(700),
    });
    expect(migrated.playerNotes?.length).toBe(600);
    const oldSave = migrateSave({ ...save, playerNotes: undefined });
    expect(oldSave.playerNotes).toBeUndefined();
  });

  it('copies save slots cleanly across 6 slots and reads/writes UI preferences safely', async () => {
    expect(ALL_SAVE_SLOTS).toHaveLength(6);
    const repo = new SaveRepository(`qol_test_db_${Date.now()}`);
    const save = createAdultSave('qol-fork');

    await repo.saveSlot('slot_1', save);
    const copiedMeta = await repo.copySlot('slot_1', 'slot_5');
    expect(copiedMeta.slotId).toBe('slot_5');

    const loadedCopy = await repo.loadSlot('slot_5');
    expect(loadedCopy).not.toBeNull();
    expect(loadedCopy!.worldTitle).toBe(save.worldTitle);
    expect(loadedCopy!.seed).toBe(save.seed);

    resetUiPrefsCacheForTests();
    expect(loadUiPrefs()).toEqual({
      theme: 'paper',
      fontSize: 'medium',
      lastSlotId: null,
      showInnerVoice: true,
    });
    setUiTheme('jade_night');
    setUiFontSize('large');
    setLastPlayedSlotId('slot_5');
    setShowInnerVoice(false);
    expect(loadUiPrefs()).toEqual({
      theme: 'jade_night',
      fontSize: 'large',
      lastSlotId: 'slot_5',
      showInnerVoice: false,
    });
    resetUiPrefsCacheForTests();
  });
});
