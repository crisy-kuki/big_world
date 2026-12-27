import type { Building, LocationNode, Trace } from '@/types/world';

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface LocalNpcToken {
  npcId: string;
  name: string;
  occupation: string;
  x: number;
  y: number;
  radius: number;
}

export type LocalMapHit =
  | { kind: 'trace'; trace: Trace }
  | { kind: 'npc'; npc: LocalNpcToken }
  | { kind: 'building'; building: Building };

/**
 * Converts client mouse coordinates into logical canvas coordinate space.
 */
export function clientToCanvasPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  logicalWidth: number,
  logicalHeight: number,
): CanvasPoint {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: ((clientX - rect.left) / rect.width) * logicalWidth,
    y: ((clientY - rect.top) / rect.height) * logicalHeight,
  };
}

export function hitTestWorldLocation(
  point: CanvasPoint,
  locations: LocationNode[],
  hitRadius = 20,
): LocationNode | null {
  let best: LocationNode | null = null;
  let bestDistSq = hitRadius * hitRadius;
  for (const loc of locations) {
    const dx = point.x - loc.x;
    const dy = point.y - loc.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestDistSq) {
      bestDistSq = d2;
      best = loc;
    }
  }
  return best;
}

export function layoutLocalNpcTokens(
  npcs: Array<{ id: string; name: string; occupation: string }>,
): LocalNpcToken[] {
  return npcs.slice(0, 12).map((npc, idx) => {
    const col = idx % 6;
    const row = Math.floor(idx / 6);
    return {
      npcId: npc.id,
      name: npc.name,
      occupation: npc.occupation,
      x: 56 + col * 62,
      y: 196 + row * 46,
      radius: 12,
    };
  });
}

export function hitTestLocalMap(
  point: CanvasPoint,
  buildings: Building[],
  npcs: LocalNpcToken[],
  traces: Trace[],
): LocalMapHit | null {
  // Priority 1: Traces (small distinct markers)
  for (const trace of traces) {
    const dx = point.x - trace.x;
    const dy = point.y - trace.y;
    if (dx * dx + dy * dy <= 16 * 16) {
      return { kind: 'trace', trace };
    }
  }

  // Priority 2: Present NPCs (include retired legend golden outer ring)
  for (const npc of npcs) {
    const dx = point.x - npc.x;
    const dy = point.y - npc.y;
    const hitRadius = npc.radius + 3;
    if (dx * dx + dy * dy <= hitRadius * hitRadius) {
      return { kind: 'npc', npc };
    }
  }

  // Priority 3: Buildings
  for (const b of buildings) {
    if (point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + b.h) {
      return { kind: 'building', building: b };
    }
  }

  return null;
}
