import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { CURRENT_SCHEMA_VERSION } from '@/engine/constants';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import { SaveRepository } from '@/storage/saveRepository';

describe('SaveRepository & Migrations (Task 5, Review Focus #1, #2, #5)', () => {
  const pack = createFixtureEraPack();

  it('persists multiple slots and preserves pendingRoll & exact rngState across export/import', async () => {
    const repo = new SaveRepository('test_db_roundtrip_1');

    let save = createWorld(
      { seed: 'save-det-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    // Pause right inside a pendingRoll!
    save = chooseInfancyDomain(save, 'weather', pack);
    expect(save.pendingRoll).not.toBeNull();

    await repo.saveSlot('slot_1', save);
    const slots = await repo.listSlots();
    expect(slots).toHaveLength(1);
    expect(slots[0].slotId).toBe('slot_1');
    expect(slots[0].phase).toBe('infancy');

    // Export and import into slot_2
    const exported = repo.exportSaveJson(save);
    const imported = await repo.importSaveJson('slot_2', exported);
    const loaded = await repo.loadSlot('slot_2');
    expect(loaded).not.toBeNull();
    expect(loaded!.pendingRoll).toEqual(save.pendingRoll);
    expect(loaded!.rngState).toEqual(save.rngState);

    // Continue both uninterrupted and imported saves: outcomes must match identically
    const contA = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack);
    const contB = commitInfancyRoll(imported, imported.pendingRoll!.rollId, 'accept', pack);
    expect(contB.roundSummary).toEqual(contA.roundSummary);
    expect(contB.save.rngState).toEqual(contA.save.rngState);

    await repo.deleteSlot('slot_1');
    expect(await repo.loadSlot('slot_1')).toBeNull();
  });

  it('rejects corrupted JSON without overwriting existing slot, and migrates schemaVersion 0 -> 1', async () => {
    const repo = new SaveRepository('test_db_corrupt_2');
    let valid = createWorld(
      { seed: 'valid-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    valid = spawnNewborn(valid, pack);
    await repo.saveSlot('slot_safe', valid);

    await expect(repo.importSaveJson('slot_safe', '{not valid json')).rejects.toThrow(/JSON/);
    await expect(repo.importSaveJson('slot_safe', '{"schemaVersion":1,"foo":"bar"}')).rejects.toThrow(
      /校验失败/,
    );
    await expect(repo.importSaveJson('slot_safe', '{"schemaVersion":99}')).rejects.toThrow(/高于当前程序/);

    // Original valid slot must remain untouched
    const intact = await repo.loadSlot('slot_safe');
    expect(intact?.id).toBe(valid.id);

    // Simulate v0 legacy save missing phase/pendingRoll/legacyHooks
    const legacyRaw: Record<string, unknown> = JSON.parse(JSON.stringify(valid));
    legacyRaw.schemaVersion = 0;
    delete legacyRaw.phase;
    delete legacyRaw.pendingRoll;
    delete legacyRaw.legacyHooks;

    const migrated = migrateSave(legacyRaw);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.phase).toBe('adult');
    expect(migrated.pendingRoll).toBeNull();
    expect(migrated.legacyHooks).toEqual([]);
  });
});
