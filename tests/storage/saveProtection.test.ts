import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { chooseInfancyDomain, spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import { SaveRepository } from '@/storage/saveRepository';

const pack = createFixtureEraPack();

function world(seed: string) {
  return spawnNewborn(createWorld({
    seed, eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful',
  }, pack), pack);
}

describe('save slot protection', () => {
  it('reports a blocked upgrade and resumes when the old game closes', async () => {
    const name = 'blocked-upgrade';
    const legacy = await openDB(name, 1);
    let notified = false;
    const repo = new SaveRepository(name);
    const loading = repo.listSlots(() => { notified = true; legacy.close(); });
    // Also release the connection if the blocked notification is missing.
    const timer = setTimeout(() => legacy.close(), 500);
    try {
      expect(await loading).toEqual([]);
      expect(notified).toBe(true);
    } finally { clearTimeout(timer); }
  });
  it('pins the imported revision even if another tab replaces the slot before refresh', async () => {
    const a = new SaveRepository('import-revision');
    const b = new SaveRepository('import-revision');
    const imported = await a.importWithMeta('slot_1', JSON.stringify(world('a')), null);
    await b.replaceSlot('slot_1', world('b'), imported.meta.updatedAt);
    expect((await a.listSlots())[0].updatedAt).not.toBe(imported.meta.updatedAt);
    await expect(a.saveSlot('slot_1', imported.save, imported.meta.updatedAt)).rejects.toThrow(/已变化/);
    expect((await b.loadSlot('slot_1'))?.seed).toBe('b');
  });
  it('upgrades v1 in place and restores a deleted world, including its pending roll', async () => {
    const name = 'legacy-save-protection';
    const original = chooseInfancyDomain(world('legacy'), 'weather', pack);
    const legacy = await openDB(name, 1, {
      upgrade(db) { db.createObjectStore('slots', { keyPath: 'slotId' }); },
    });
    await legacy.put('slots', {
      slotId: 'slot_1', updatedAt: 1, meta: { slotId: 'slot_1', updatedAt: 1 }, save: original,
    });
    legacy.close();
    const repo = new SaveRepository(name);
    expect((await repo.loadSlot('slot_1'))?.id).toBe(original.id);
    await repo.deleteSlot('slot_1');
    expect(await repo.listSlots()).toHaveLength(0);
    expect(await repo.listBackups()).toHaveLength(1);
    await repo.restoreBackup('slot_1');
    const restored = await repo.loadSlot('slot_1');
    expect(restored?.rngState).toEqual(original.rngState);
    expect(restored?.pendingRoll).toEqual(original.pendingRoll);
    expect(await repo.listBackups()).toHaveLength(0);
  });

  it('keeps one previous world across autosaves, failed imports and undoing a restore', async () => {
    const repo = new SaveRepository('protected-replace');
    const a = world('a');
    const b = world('b');
    await repo.saveSlot('slot_1', a);
    await repo.importSaveJson('slot_1', JSON.stringify(b));
    await repo.saveSlot('slot_1', { ...b, year: b.year + 2 });
    await expect(repo.importSaveJson('slot_1', '{}')).rejects.toThrow();
    await repo.restoreBackup('slot_1');
    expect((await repo.loadSlot('slot_1'))?.id).toEqual(a.id);
    await repo.restoreBackup('slot_1');
    expect((await repo.loadSlot('slot_1'))?.year).toEqual(b.year + 2);
  });

  it('preserves a deleted backup when reusing an empty slot and backs up a fork destination', async () => {
    const repo = new SaveRepository('protected-fork');
    const a = world('original');
    const b = world('fork');
    await repo.saveSlot('slot_1', a);
    await repo.saveSlot('slot_2', b);
    await repo.deleteSlot('slot_1');
    await repo.copySlot('slot_2', 'slot_1');
    expect((await repo.loadSlot('slot_1'))?.id).toContain('_fork_');
    await repo.restoreBackup('slot_1');
    expect((await repo.loadSlot('slot_1'))?.id).toEqual(a.id);
    await repo.copySlot('slot_2', 'slot_1');
    await repo.restoreBackup('slot_1');
    expect((await repo.loadSlot('slot_1'))?.id).toEqual(a.id);
    expect((await repo.loadSlot('slot_2'))?.id).toEqual(b.id);
  });

  it('rejects stale confirmations without clobbering another tab’s newer world', async () => {
    const repo = new SaveRepository('protected-stale');
    const a = world('first');
    const old = await repo.saveSlot('slot_1', a);
    await repo.saveSlot('slot_1', { ...a, year: a.year + 1 });
    await expect(repo.deleteSlot('slot_1', old.updatedAt)).rejects.toThrow(/存档已变化/);
    await expect(repo.replaceSlot('slot_1', world('another'), null)).rejects.toThrow(/存档已变化/);
    expect((await repo.loadSlot('slot_1'))?.year).toBe(a.year + 1);
    expect(await repo.listBackups()).toHaveLength(0);
  });
});
