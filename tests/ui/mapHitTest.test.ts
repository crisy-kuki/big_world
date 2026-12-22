import { describe, expect, it } from 'vitest';
import {
  clientToCanvasPoint,
  hitTestLocalMap,
  hitTestWorldLocation,
  layoutLocalNpcTokens,
} from '@/ui/canvas/mapHitTest';
import type { Building, LocationNode, Trace } from '@/types/world';

describe('Canvas map hit-testing & coordinate scaling (Task 12)', () => {
  it('converts client coordinates with CSS scaling cleanly', () => {
    const pt = clientToCanvasPoint(250, 150, { left: 50, top: 50, width: 200, height: 100 }, 480, 280);
    expect(pt.x).toBe(480);
    expect(pt.y).toBe(280);
  });

  it('hits nearest world location node within radius', () => {
    const nodes: LocationNode[] = [
      { id: 'a', name: '清河城', kind: 'city', terrain: 'plain', x: 100, y: 100, description: '', discovered: true, buildings: [] },
      { id: 'b', name: '青石镇', kind: 'town', terrain: 'hill', x: 200, y: 100, description: '', discovered: true, buildings: [] },
    ];
    expect(hitTestWorldLocation({ x: 108, y: 105 }, nodes)?.id).toBe('a');
    expect(hitTestWorldLocation({ x: 300, y: 250 }, nodes)).toBeNull();
  });

  it('prioritizes trace > npc > building on local map hit test', () => {
    const buildings: Building[] = [{ id: 'b1', name: '客栈', kind: 'inn', x: 40, y: 40, w: 90, h: 60 }];
    const npcs = layoutLocalNpcTokens([{ id: 'n1', name: '张三', occupation: '铁匠' }]);
    const traces: Trace[] = [
      {
        id: 't1',
        kind: 'grave',
        locationId: 'loc_1',
        x: 70,
        y: 70,
        ownerCharacterId: 'old',
        ownerName: '旧客',
        createdYear: 210,
        items: [],
        inspected: false,
        looted: true,
        description: '',
      },
    ];

    // Inside both building and trace -> trace wins
    expect(hitTestLocalMap({ x: 70, y: 70 }, buildings, npcs, traces)?.kind).toBe('trace');
    // Inside building away from trace -> building
    expect(hitTestLocalMap({ x: 115, y: 80 }, buildings, npcs, traces)?.kind).toBe('building');
    // On NPC token -> npc
    expect(hitTestLocalMap({ x: npcs[0].x, y: npcs[0].y }, buildings, npcs, traces)?.kind).toBe('npc');
  });
});
