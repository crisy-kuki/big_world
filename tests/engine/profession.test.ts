import { expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { dispatchGameCommand } from '@/engine/gameController';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import type { GameCommand } from '@/types/scene';
import type { WorldSave } from '@/types/world';
import { migrateSave } from '@/storage/migrations';

const pack = loadAncientEraPack();
const actor = (s: WorldSave) => s.characters[s.activeCharacterId];
const act = (s: WorldSave, cmd: GameCommand) => dispatchGameCommand(s, cmd, pack).save;
const work = (s: WorldSave) => act(s, { type: 'PRACTICE_TRADE', trade: 'medicine' });
function start() {
  const s = skipInfancy(spawnNewborn(createWorld({
    seed: 'playability-2', presetId: pack.presets[0].id, eraId: pack.id, chaos: 'peaceful',
  }, pack), pack), pack, { allowGen1: true });
  return act(s, { type: 'CHOOSE_WISH', wishId: s.pendingWishChoices![0].id });
}

it('缺少商贸技能的旧档在行商后仍可保存和读取', () => {
  const raw = JSON.parse(JSON.stringify(start()));
  delete raw.characters[raw.activeCharacterId].skills.trade;
  const restored = migrateSave(raw);
  const after = act(restored, { type: 'PRACTICE_TRADE', trade: 'trade' });
  const reread = migrateSave(JSON.parse(JSON.stringify(after)));
  expect(actor(restored).skills.trade).toBe(0);
  expect(actor(reread).money).toBeGreaterThan(actor(restored).money);
});

it('学医推进日历与医术，未出师不能开业', () => {
  const s = start();
  const first = work(s);
  expect(first.dayOfYear).toBeGreaterThan(s.dayOfYear);
  expect(actor(first).money).toBeGreaterThan(actor(s).money);
  expect(() => act(first, { type: 'ESTABLISH_TRADE' })).toThrow(/历练/);
  const trained = work(work(first));
  expect(actor(trained).skills.medicine).toBeGreaterThan(actor(s).skills.medicine);
  expect(actor(trained).career?.jobs).toBe(3);
  expect(actor(s).career).toBeUndefined();
});

it('独立行医和接受势力资助有不同的代价、成员资格及地方影响，开业不可重复', () => {
  const s = work(work(work(start())));
  const group = s.groupCards[0];
  const bySelf = act(s, { type: 'ESTABLISH_TRADE' });
  const sponsored = act(s, { type: 'ESTABLISH_TRADE', groupId: group.id });
  expect(actor(sponsored).money).toBeGreaterThan(actor(bySelf).money);
  expect(actor(sponsored).groupIds).toContain(group.id);
  expect(actor(bySelf).reputation).toBeGreaterThan(actor(sponsored).reputation);
  expect(bySelf.map.locations.find(l => l.id === actor(s).locationId)?.statusTags).toContain('folk_gratitude');
  const saved = migrateSave(JSON.parse(JSON.stringify(bySelf)));
  expect(actor(saved).career?.baseId).toBe(actor(s).locationId);
  expect(() => act(saved, { type: 'ESTABLISH_TRADE' })).toThrow();
  expect(() => act(saved, { type: 'PRACTICE_TRADE', trade: 'trade' })).toThrow();
  expect(() => act(s, { type: 'ESTABLISH_TRADE', groupId: 'missing' })).toThrow();
  expect(() => act({ ...s, characters: { ...s.characters, [actor(s).id]: { ...actor(s), money: 0 } } }, { type: 'ESTABLISH_TRADE' })).toThrow(/钱/);
});

it('不能在荒野坐堂', () => {
  const s = start();
  const pc = actor(s);
  expect(() => work({ ...s, characters: { ...s.characters, [pc.id]: { ...pc, locationId: s.map.locations.find(l => l.kind === 'wilderness')!.id } } })).toThrow(/荒野/);
});
