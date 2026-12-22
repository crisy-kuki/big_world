import type { EventLogEntry, NarrativeEntry, WorldSave } from '@/types/world';

export function allocateId(save: WorldSave, prefix: string): { id: string; save: WorldSave } {
  const seq = save.nextIdCounter;
  return {
    id: `${prefix}_${seq}`,
    save: {
      ...save,
      nextIdCounter: seq + 1,
    },
  };
}

export function appendEventLog(
  save: WorldSave,
  entry: Omit<EventLogEntry, 'id' | 'seq' | 'year' | 'season' | 'dayOfYear'>,
): WorldSave {
  const seq = save.eventLog.length + 1;
  const fullEntry: EventLogEntry = {
    id: `evt_${seq}`,
    seq,
    year: save.year,
    season: save.season,
    dayOfYear: save.dayOfYear,
    ...entry,
  };
  return {
    ...save,
    eventLog: [...save.eventLog, fullEntry],
  };
}

export function appendNarrative(
  save: WorldSave,
  kind: NarrativeEntry['kind'],
  text: string,
): WorldSave {
  const { id, save: next } = allocateId(save, 'nar');
  const entry: NarrativeEntry = {
    id,
    year: next.year,
    season: next.season,
    kind,
    text,
  };
  return {
    ...next,
    narrativeLog: [...next.narrativeLog, entry],
  };
}
