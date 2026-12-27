import type { Character } from '@/types/character';
import type { ActiveTroubleCrisis, ProgressClock, WorldSave } from '@/types/world';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';

const TROUBLE_CLOCK_META: Record<
  NonNullable<Character['trouble']>['kind'],
  { label: string; segments: 4 | 6; consequence: string }
> = {
  debt: {
    label: '旧债催逼',
    segments: 4,
    consequence: '满格时债主携打手上门逼债，触发隐患危机',
  },
  secret: {
    label: '旧秘败露',
    segments: 4,
    consequence: '满格时风声走漏满城，触发封口危机',
  },
  rival: {
    label: '暗敌逼近',
    segments: 6,
    consequence: '满格时对头设伏发难，触发宿敌危机',
  },
  feud: {
    label: '宿怨寻仇',
    segments: 6,
    consequence: '满格时仇家上门讨债，触发复仇危机',
  },
};

const WANTED_CLOCK_CONSEQUENCE = '满格时官府海捕升级，当场遭遇重重盘查与名声受损';

function isCharNotorious(pc: Character | undefined): boolean {
  return Boolean(pc && pc.reputation <= -20);
}

/**
 * Pure read-only projection of active clocks for UI rendering without mutating WorldSave.
 */
export function getDisplayClocks(save: WorldSave): ProgressClock[] {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') return [];
  const existing = [...(save.clocks ?? [])];

  const hasTroubleClock = existing.findIndex((c) => c.kind === 'trouble');
  if (pc.trouble) {
    const meta = TROUBLE_CLOCK_META[pc.trouble.kind];
    if (hasTroubleClock === -1) {
      existing.unshift({
        id: 'clock_trouble_preview',
        label: meta.label,
        kind: 'trouble',
        filled: save.activeTroubleCrisis ? meta.segments : 1,
        segments: meta.segments,
        linkedNpcId: pc.trouble.relatedNpcId,
        locationId: pc.locationId,
        consequence: meta.consequence,
      });
    } else {
      const cur = existing[hasTroubleClock];
      existing[hasTroubleClock] = {
        ...cur,
        label: meta.label,
        segments: meta.segments,
        consequence: meta.consequence,
        filled: save.activeTroubleCrisis ? meta.segments : Math.min(meta.segments, cur.filled),
      };
    }
  } else if (hasTroubleClock !== -1) {
    for (let i = existing.length - 1; i >= 0; i--) {
      if (existing[i].kind === 'trouble') existing.splice(i, 1);
    }
  }

  const wantedIdx = existing.findIndex((c) => c.kind === 'wanted');
  if (isCharNotorious(pc)) {
    if (wantedIdx === -1) {
      existing.push({
        id: 'clock_wanted_preview',
        label: '官府通缉',
        kind: 'wanted',
        filled: 1,
        segments: 4,
        locationId: pc.locationId,
        consequence: WANTED_CLOCK_CONSEQUENCE,
      });
    }
  } else if (wantedIdx !== -1) {
    for (let i = existing.length - 1; i >= 0; i--) {
      if (existing[i].kind === 'wanted') existing.splice(i, 1);
    }
  }

  return existing.slice(0, 3);
}

/**
 * Synchronizes persistent `save.clocks` with the active protagonist's trouble and notoriety state.
 */
export function syncSystemClocks(save: WorldSave): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') return save;
  let nextSave = save;
  let clocks = [...(save.clocks ?? [])];
  let changed = false;

  // Trouble clock (deduplicate if multiple exist)
  const troubleIndices = clocks
    .map((c, i) => (c.kind === 'trouble' ? i : -1))
    .filter((i) => i !== -1);
  if (pc.trouble) {
    const meta = TROUBLE_CLOCK_META[pc.trouble.kind];
    if (troubleIndices.length === 0) {
      const alloc = allocateId(nextSave, 'clk');
      nextSave = alloc.save;
      clocks.push({
        id: alloc.id,
        label: meta.label,
        kind: 'trouble',
        filled: 1,
        segments: meta.segments,
        linkedNpcId: pc.trouble.relatedNpcId,
        locationId: pc.locationId,
        consequence: meta.consequence,
      });
      changed = true;
    } else {
      const first = clocks[troubleIndices[0]];
      const kindChanged = first.label !== meta.label || first.segments !== meta.segments;
      if (kindChanged || first.linkedNpcId !== pc.trouble.relatedNpcId || troubleIndices.length > 1) {
        const updatedFirst: ProgressClock = {
          ...first,
          label: meta.label,
          segments: meta.segments,
          consequence: meta.consequence,
          linkedNpcId: pc.trouble.relatedNpcId,
          locationId: pc.locationId,
          filled: kindChanged ? 1 : Math.max(0, Math.min(meta.segments, first.filled)),
        };
        clocks = [updatedFirst, ...clocks.filter((c) => c.kind !== 'trouble')];
        changed = true;
      }
    }
  } else if (troubleIndices.length > 0) {
    clocks = clocks.filter((c) => c.kind !== 'trouble');
    changed = true;
  }

  // Wanted clock (恶名通缉, deduplicate if multiple exist)
  const wantedIndices = clocks
    .map((c, i) => (c.kind === 'wanted' ? i : -1))
    .filter((i) => i !== -1);
  if (isCharNotorious(pc)) {
    if (wantedIndices.length === 0) {
      const alloc = allocateId(nextSave, 'clk');
      nextSave = alloc.save;
      clocks.push({
        id: alloc.id,
        label: '官府通缉',
        kind: 'wanted',
        filled: 1,
        segments: 4,
        locationId: pc.locationId,
        consequence: WANTED_CLOCK_CONSEQUENCE,
      });
      changed = true;
    } else if (wantedIndices.length > 1) {
      const firstWanted = clocks[wantedIndices[0]];
      clocks = [...clocks.filter((c) => c.kind !== 'wanted'), firstWanted];
      changed = true;
    }
  } else if (wantedIndices.length > 0) {
    clocks = clocks.filter((c) => c.kind !== 'wanted');
    changed = true;
  }

  if (!changed) return nextSave;
  return { ...nextSave, clocks };
}

export function clearClockByKind(
  save: WorldSave,
  kind: ProgressClock['kind'],
  reason?: string,
): WorldSave {
  const existing = save.clocks ?? [];
  const match = existing.find((c) => c.kind === kind);
  if (!match) return save;
  let nextSave: WorldSave = {
    ...save,
    clocks: existing.filter((c) => c.kind !== kind),
  };
  nextSave = appendEventLog(nextSave, {
    type: 'clock_cleared',
    actorId: save.activeCharacterId,
    summary: `进度钟「${match.label}」已消解${reason ? `（${reason}）` : ''}`,
    payload: { clockId: match.id, kind },
  });
  return nextSave;
}

export function resetClockByKind(save: WorldSave, kind: ProgressClock['kind']): WorldSave {
  const clocks = save.clocks ?? [];
  if (!clocks.some((c) => c.kind === kind)) return save;
  return {
    ...save,
    clocks: clocks.map((c) => (c.kind === kind ? { ...c, filled: 0 } : c)),
  };
}

export function advanceClockByKind(
  save: WorldSave,
  kind: ProgressClock['kind'],
  amount: number,
  reason: string,
): { save: WorldSave; triggered?: ProgressClock } {
  const intAmount = Number.isFinite(amount) ? Math.floor(amount) : 0;
  if (intAmount <= 0) {
    return { save };
  }
  let nextSave = syncSystemClocks(save);
  const clocks = [...(nextSave.clocks ?? [])];
  const idx = clocks.findIndex((c) => c.kind === kind);
  if (idx === -1) {
    return { save: nextSave };
  }

  const cur = clocks[idx];
  const nextFilled = Math.min(cur.segments, cur.filled + intAmount);
  const isFull = nextFilled >= cur.segments;

  if (isFull) {
    // Reset to 0 upon triggering so repeated escalations stay rhythmic
    const triggeredSnap: ProgressClock = { ...cur, filled: cur.segments };
    clocks[idx] = { ...cur, filled: 0 };
    nextSave = { ...nextSave, clocks };
    nextSave = appendEventLog(nextSave, {
      type: 'clock_triggered',
      actorId: nextSave.activeCharacterId,
      summary: `危机钟「${cur.label}」满格（${cur.segments}/${cur.segments}）爆发！原因：${reason}`,
      payload: { clockId: cur.id, kind, segments: cur.segments, reason },
    });
    return { save: nextSave, triggered: triggeredSnap };
  }

  clocks[idx] = { ...cur, filled: nextFilled };
  nextSave = { ...nextSave, clocks };
  nextSave = appendEventLog(nextSave, {
    type: 'clock_advanced',
    actorId: nextSave.activeCharacterId,
    summary: `进度钟「${cur.label}」推进至 ${nextFilled}/${cur.segments}（${reason}）`,
    payload: { clockId: cur.id, kind, filled: nextFilled, segments: cur.segments, reason },
  });
  return { save: nextSave };
}

export function buildTroubleCrisisFromChar(pc: Character): ActiveTroubleCrisis | undefined {
  if (!pc.trouble) return undefined;
  const titleMap: Record<typeof pc.trouble.kind, string> = {
    debt: '旧债催逼上门',
    rival: '暗敌寻衅发难',
    secret: '旧秘风声走漏',
    feud: '宿怨寻仇上门',
  };
  return {
    kind: pc.trouble.kind,
    title: titleMap[pc.trouble.kind],
    summary: pc.trouble.summary,
    amount: pc.trouble.amount,
  };
}

/**
 * Advances active trouble/wanted clocks on delay or setback, immediately firing the linked crisis
 * when a clock fills up.
 */
export function tickClocksOnSetback(
  save: WorldSave,
  opts: {
    troubleAmount?: number;
    wantedAmount?: number;
    reason: string;
  },
): { save: WorldSave; troubleTriggered: boolean; wantedTriggered: boolean } {
  let nextSave = syncSystemClocks(save);
  const pc = nextSave.characters[nextSave.activeCharacterId];
  if (!pc || pc.status !== 'alive' || pc.hp <= 0) {
    return { save: nextSave, troubleTriggered: false, wantedTriggered: false };
  }
  let troubleTriggered = false;
  let wantedTriggered = false;

  if (pc?.trouble && opts.troubleAmount && opts.troubleAmount > 0 && !nextSave.activeTroubleCrisis) {
    const res = advanceClockByKind(nextSave, 'trouble', opts.troubleAmount, opts.reason);
    nextSave = res.save;
    if (res.triggered) {
      troubleTriggered = true;
      const crisis = buildTroubleCrisisFromChar(nextSave.characters[nextSave.activeCharacterId]);
      if (crisis) {
        nextSave = { ...nextSave, activeTroubleCrisis: crisis };
        nextSave = appendEventLog(nextSave, {
          type: 'trouble_triggered',
          actorId: pc.id,
          locationId: pc.locationId,
          summary: `危机钟满格引爆隐患：【${crisis.title}】${crisis.summary}`,
          payload: { kind: crisis.kind, amount: crisis.amount },
        });
        nextSave = appendNarrative(
          nextSave,
          'event',
          `【危机钟满格 · ${crisis.title}】局势再也压不住了：${crisis.summary}`,
        );
      }
    }
  }

  if (isCharNotorious(nextSave.characters[nextSave.activeCharacterId]) && opts.wantedAmount && opts.wantedAmount > 0) {
    const res = advanceClockByKind(nextSave, 'wanted', opts.wantedAmount, opts.reason);
    nextSave = res.save;
    if (res.triggered) {
      wantedTriggered = true;
      const curPc = nextSave.characters[nextSave.activeCharacterId];
      nextSave = {
        ...nextSave,
        characters: {
          ...nextSave.characters,
          [curPc.id]: {
            ...curPc,
            reputation: Math.max(-100, curPc.reputation - 4),
          },
        },
      };
      nextSave = appendNarrative(
        nextSave,
        'event',
        `【通缉钟满格 · 海捕升级】衙署加贴了你的画像与悬赏告示，城门盘查骤紧（名声 -4）！`,
      );
    }
  }

  return { save: nextSave, troubleTriggered, wantedTriggered };
}
