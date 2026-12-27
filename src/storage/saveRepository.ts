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
}

const DB_NAME = 'big_world_text_saves';
const DB_VERSION = 1;

export class SaveRepository {
  private dbPromise: Promise<IDBPDatabase<BigWorldDB>> | null = null;
  private readonly dbName: string;

  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
  }

  private getDb(): Promise<IDBPDatabase<BigWorldDB>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<BigWorldDB>(this.dbName, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('slots')) {
            db.createObjectStore('slots', { keyPath: 'slotId' });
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

  async listSlots(): Promise<SaveSlotMeta[]> {
    const db = await this.getDb();
    const all = await db.getAll('slots');
    return all.map((r) => r.meta).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async loadSlot(slotId: string): Promise<WorldSave | null> {
    const db = await this.getDb();
    const record = await db.get('slots', slotId);
    if (!record) return null;
    return migrateSave(record.save);
  }

  async saveSlot(slotId: string, save: WorldSave): Promise<SaveSlotMeta> {
    const db = await this.getDb();
    const updatedAt = Date.now();
    const activeChar = save.characters[save.activeCharacterId];
    const meta: SaveSlotMeta = {
      slotId,
      updatedAt,
      worldTitle: save.worldTitle,
      year: save.year,
      generation: save.generation,
      characterName: activeChar?.name ?? '未定',
      phase: save.phase,
    };
    const record: StoredSlotRecord = {
      slotId,
      updatedAt,
      meta,
      save: JSON.parse(JSON.stringify(save)) as WorldSave,
    };
    await db.put('slots', record);
    return meta;
  }

  async deleteSlot(slotId: string): Promise<void> {
    const db = await this.getDb();
    await db.delete('slots', slotId);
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
    return this.saveSlot(targetSlotId, forkedSave);
  }

  exportSaveJson(save: WorldSave): string {
    return JSON.stringify(save, null, 2);
  }

  async importSaveJson(slotId: string, jsonText: string): Promise<WorldSave> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error('导入失败：文件不是合法的 JSON 格式。');
    }
    // Validate & migrate BEFORE touching IndexedDB
    const validated = migrateSave(parsed);
    await this.saveSlot(slotId, validated);
    return validated;
  }
}

export const saveRepository = new SaveRepository();
