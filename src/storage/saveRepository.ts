import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { WorldPhase, WorldSave } from '@/types/world';
import { migrateSave } from './migrations';

export interface SaveSlotMeta {
  slotId: string;
  updatedAt: number;
  worldTitle: string;
  year: number;
  generation: number;
  characterName: string;
  phase: WorldPhase;
}

interface StoredSlotRecord {
  slotId: string;
  updatedAt: number;
  meta: SaveSlotMeta;
  save: WorldSave;
}

interface BigWorldDB extends DBSchema {
  slots: {
    key: string;
    value: StoredSlotRecord;
  };
  backups: {
    key: string;
    value: StoredSlotRecord;
  };
}

const DB_NAME = 'big_world_text_saves';
const DB_VERSION = 2;

function checkRevision(record: StoredSlotRecord | undefined, expected?: number | null) {
  if (expected !== undefined && (record?.updatedAt ?? null) !== expected) {
    throw new Error('存档已变化，请刷新页面核对槽位后重试。');
  }
}

function slotRecord(slotId: string, save: WorldSave, previous?: StoredSlotRecord): StoredSlotRecord {
  // Monotonic even for two writes in the same millisecond.
  const updatedAt = Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1);
  const meta: SaveSlotMeta = {
    slotId, updatedAt,
    worldTitle: save.worldTitle,
    year: save.year,
    generation: save.generation,
    characterName: save.characters[save.activeCharacterId]?.name ?? '未定',
    phase: save.phase,
  };
  return { slotId, updatedAt, meta, save: JSON.parse(JSON.stringify(save)) as WorldSave };
}

export class SaveRepository {
  private dbPromise: Promise<IDBPDatabase<BigWorldDB>> | null = null;
  private readonly dbName: string;

  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
  }

  private getDb(onBlocked?: () => void): Promise<IDBPDatabase<BigWorldDB>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<BigWorldDB>(this.dbName, DB_VERSION, {
        blocked: () => onBlocked?.(),
        blocking: (_current, _requested, event) => {
          (event.target as IDBDatabase).close();
          this.dbPromise = null;
        },
        upgrade(db) {
          if (!db.objectStoreNames.contains('slots')) {
            db.createObjectStore('slots', { keyPath: 'slotId' });
          }
          if (!db.objectStoreNames.contains('backups')) {
            db.createObjectStore('backups', { keyPath: 'slotId' });
          }
        },
        terminated: () => {
          this.dbPromise = null;
        },
      }).catch((err) => {
        this.dbPromise = null;
        throw err;
      });
    }
    return this.dbPromise;
  }

  async listSlots(onBlocked?: () => void): Promise<SaveSlotMeta[]> {
    const db = await this.getDb(onBlocked);
    const all = await db.getAll('slots');
    return all.map((r) => r.meta).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async listBackups(): Promise<SaveSlotMeta[]> {
    const db = await this.getDb();
    const all = await db.getAll('backups');
    return all.map((r) => r.meta).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async loadSlot(slotId: string, expected?: number | null): Promise<WorldSave | null> {
    const db = await this.getDb();
    const record = await db.get('slots', slotId);
    checkRevision(record, expected);
    if (!record) return null;
    return migrateSave(record.save);
  }

  /** Ordinary progress never rotates the backup. */
  async saveSlot(slotId: string, save: WorldSave, expected?: number | null): Promise<SaveSlotMeta> {
    const db = await this.getDb();
    const tx = db.transaction('slots', 'readwrite');
    const previous = await tx.store.get(slotId);
    checkRevision(previous, expected);
    const record = slotRecord(slotId, save, previous);
    await Promise.all([tx.store.put(record), tx.done]);
    return record.meta;
  }

  /** Back up and change the slot in a single transaction, including out-of-space failures. */
  async replaceSlot(slotId: string, save: WorldSave, expected?: number | null): Promise<SaveSlotMeta> {
    const db = await this.getDb();
    const tx = db.transaction(['slots', 'backups'], 'readwrite');
    const slots = tx.objectStore('slots');
    const previous = await slots.get(slotId);
    checkRevision(previous, expected);
    const record = slotRecord(slotId, save, previous);
    await Promise.all([
      previous && tx.objectStore('backups').put(previous),
      slots.put(record),
      tx.done,
    ]);
    return record.meta;
  }

  async deleteSlot(slotId: string, expected?: number | null): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction(['slots', 'backups'], 'readwrite');
    const slots = tx.objectStore('slots');
    const previous = await slots.get(slotId);
    checkRevision(previous, expected);
    if (!previous) return;
    await Promise.all([tx.objectStore('backups').put(previous), slots.delete(slotId), tx.done]);
  }

  async restoreBackup(slotId: string, expected?: number | null, backupRevision?: number): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction(['slots', 'backups'], 'readwrite');
    const slots = tx.objectStore('slots');
    const backups = tx.objectStore('backups');
    const [current, backup] = await Promise.all([slots.get(slotId), backups.get(slotId)]);
    checkRevision(current, expected);
    checkRevision(backup, backupRevision);
    if (!backup) throw new Error('此槽位暂无可恢复的备份。');
    const restored = slotRecord(slotId, migrateSave(backup.save), current ?? backup);
    await Promise.all([
      current ? backups.put(current) : backups.delete(slotId),
      slots.put(restored),
      tx.done,
    ]);
  }

  async copySlot(sourceSlotId: string, targetSlotId: string): Promise<SaveSlotMeta> {
    const loaded = await this.loadSlot(sourceSlotId);
    if (!loaded) {
      throw new Error(`源槽位 ${sourceSlotId} 为空，无法另存分支。`);
    }
    const forkedSave: WorldSave = {
      ...loaded,
      id: `${loaded.id}_fork_${Date.now().toString(36)}`,
    };
    return this.replaceSlot(targetSlotId, forkedSave);
  }

  exportSaveJson(save: WorldSave): string {
    return JSON.stringify(save, null, 2);
  }

  async importSaveJson(slotId: string, jsonText: string, expected?: number | null): Promise<WorldSave> {
    return (await this.importWithMeta(slotId, jsonText, expected)).save;
  }

  async importWithMeta(slotId: string, jsonText: string, expected?: number | null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error('导入失败：文件不是合法的 JSON 格式。');
    }
    // Validate & migrate BEFORE touching IndexedDB
    const validated = migrateSave(parsed);
    const meta = await this.replaceSlot(slotId, validated, expected);
    return { save: validated, meta };
  }
}

export const saveRepository = new SaveRepository();
