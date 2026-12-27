import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { dispatchGameCommand } from '@/engine/gameController';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { checkWishCompletion } from '@/engine/questEngine';
import { createWorld } from '@/engine/worldGen';
import { chooseReincarnate, settleDeath } from '@/engine/deathAndLegacy';
import { appendEventLog } from '@/engine/eventLog';
import { migrateSave } from '@/storage/migrations';
import type { GameCommand } from '@/types/scene';
import type { WorldSave } from '@/types/world';

const pack = loadAncientEraPack();
const play = (save: WorldSave, cmd: GameCommand) => dispatchGameCommand(save, cmd, pack).save;
const player = (s: WorldSave) => s.characters[s.activeCharacterId];
function start() {
  const world = createWorld({ seed: 'playability-2', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful' }, pack);
  const adult = skipInfancy(spawnNewborn(world, pack), pack, { allowGen1: true });
  const wish = adult.pendingWishChoices!.find(w => w.kind === 'find_kin')!;
  return play(adult, { type: 'CHOOSE_WISH', wishId: wish.id });
}
function at(s: WorldSave, locationId: string) {
  const pc = player(s);
  return { ...s, characters: { ...s.characters, [pc.id]: { ...pc, locationId } } };
}

describe('人生心愿', () => {
  it('缺少故里的旧档在拆信和再次读档后仍有有效的归乡地点', () => {
    const raw = JSON.parse(JSON.stringify(start()));
    delete raw.characters[raw.activeCharacterId].homeLocationId;
    const restored = migrateSave(raw);
    const after = play(restored, { type: 'KIN_SEARCH', action: 'letter' });
    const reread = migrateSave(JSON.parse(JSON.stringify(after)));
    expect(player(reread).wish?.search?.homeId).toBe(player(restored).locationId);
    expect(player(reread).homeLocationId).toBe(player(restored).locationId);
  });
  it('自制包使用独立的任务编号时，旧物心愿仍可推进', () => {
    const custom = { ...pack, id: 'custom', questArchetypes: pack.questArchetypes.map(q => ({ ...q, id: 'custom_' + q.id })) };
    const s = start();
    const pc = player(s);
    const logged = appendEventLog(s, { type: 'quest_completed', actorId: pc.id, summary: '查证旧物',
      payload: { questId: 'test', archetypeId: 'custom_q_relic' } });
    const state = { ...logged, eraId: 'custom', characters: { ...s.characters, [pc.id]: {
      ...pc, wish: { ...pc.wish!, kind: 'relic' as const, targetAmount: 1 },
    } } };
    expect(player(checkWishCompletion(state, custom)).wish?.completed).toBe(true);
  });
  it('提前实现默认心愿后不能重选并领取第二次奖励', () => {
    const s = start();
    const pc = player(s);
    const wish = { ...pc.wish!, kind: 'wealth' as const, targetAmount: 10 };
    const rewarded = checkWishCompletion({
      ...s, pendingWishChoices: [wish, pc.wish!],
      characters: { ...s.characters, [pc.id]: { ...pc, money: 100, wish } },
    });
    expect(player(rewarded).wish?.completed).toBe(true);
    expect(rewarded.pendingWishChoices).toBeUndefined();
    expect(() => play(rewarded, { type: 'CHOOSE_WISH', wishId: wish.id })).toThrow();
  });
  it('拒绝导入无法到达的寻亲目标和非法行当，旧版无主线字段的存档可查信', () => {
    const s = start();
    expect(player(migrateSave(s)).wish?.search).toBeUndefined();
    const next = play(s, { type: 'KIN_SEARCH', action: 'letter' });
    const pc = player(next);
    expect(() => migrateSave({ ...next, characters: { ...next.characters, [pc.id]: {
      ...pc, career: { trade: 'unknown', jobs: 10 },
    } } })).toThrow();
    expect(() => migrateSave({ ...next, characters: { ...next.characters, [pc.id]: {
      ...pc, wish: { ...pc.wish, search: { ...pc.wish!.search, archiveId: 'lost-town' } },
    } } })).toThrow();
  });

  it('四十五年后仍能带回遗书，不能让失散者凭空复生', () => {
    const s = play(start(), { type: 'KIN_SEARCH', action: 'letter' });
    const search = player(s).wish!.search!;
    const rolled = play(at(s, search.archiveId), { type: 'KIN_SEARCH', action: 'contacts' });
    const next = play(rolled, { type: 'RESOLVE_PENDING_ROLL', rollId: rolled.pendingRoll!.rollId, decision: 'accept' });
    const later = at({ ...next, year: next.year + 45 }, search.refugeId);
    expect(() => play(later, { type: 'KIN_SEARCH', action: 'home' })).toThrow();
    const end = play(later, { type: 'KIN_SEARCH', action: 'memorial' });
    expect(player(end).wish?.completed).toBe(true);
    expect(player(end).wish?.targetNpcId).toBeUndefined();
  });

  it('安宁心愿只统计本人完成的相关委托，同一件事只算一次', () => {
    let s = start();
    const pc = player(s);
    s = { ...s, characters: { ...s.characters, [pc.id]: {
      ...pc, wish: { ...pc.wish!, kind: 'peace', targetAmount: 2 },
    } } };
    const done = (questId: string, archetypeId: string, actorId = pc.id) => {
      s = appendEventLog(s, { type: 'quest_completed', actorId, payload: { questId, archetypeId }, summary: '办结' });
    };
    done('a', 'q_hunt');
    done('a', 'q_hunt');
    done('b', 'q_dispute', 'prior-player');
    done('c', 'q_delivery');
    expect(player(checkWishCompletion(s)).wish?.completed).toBe(false);
    done('d', 'q_heal');
    expect(player(checkWishCompletion(s)).wish?.completed).toBe(true);
  });
  it('送货和护送不能替代寻亲', () => {
    let s = start();
    for (const id of ['delivery1', 'escort', 'delivery2']) {
      s = appendEventLog(s, { type: 'quest_completed', actorId: s.activeCharacterId, payload: { questId: id }, summary: '委托完成' });
    }
    expect(player(checkWishCompletion(s)).wish?.completed).toBe(false);
  });
  it('寻亲调查受地点约束，跨存档检定后可选择不同的结局', () => {
    const s = play(start(), { type: 'KIN_SEARCH', action: 'letter' });
    const search = player(s).wish?.search;
    expect(search?.stage).toBe('archive');
    expect(search!.archiveId).not.toBe(player(s).locationId);
    expect(() => play(s, { type: 'KIN_SEARCH', action: 'records' })).toThrow(/前往/);
    const roll = play(at(s, search!.archiveId), { type: 'KIN_SEARCH', action: 'records' });
    expect(roll.pendingRoll?.purpose).toBe('kin_search');
    const next = play(migrateSave(JSON.parse(JSON.stringify(roll))), {
      type: 'RESOLVE_PENDING_ROLL', rollId: roll.pendingRoll!.rollId, decision: 'accept',
    });
    expect(player(next).wish?.search?.stage).toBe('refuge');
    expect(next.map.locations.find(l => l.id === search!.refugeId)?.discovered).toBe(true);
    const meeting = at(next, search!.refugeId);
    const home = play(meeting, { type: 'KIN_SEARCH', action: 'home' });
    const hidden = play(meeting, { type: 'KIN_SEARCH', action: 'hide' });
    const report = play(meeting, { type: 'KIN_SEARCH', action: 'report' });
    for (const end of [home, hidden, report]) {
      expect(player(end).wish?.completed).toBe(true);
      expect(end.eventLog.filter(e => e.type === 'wish_completed')).toHaveLength(1);
      expect(() => play(end, { type: 'KIN_SEARCH', action: 'report' })).toThrow();
    }
    const kin = home.characters[player(home).wish!.targetNpcId!];
    expect(kin.name).toBe(search!.name);
    expect(kin.locationId).toBe(search!.homeId);
    expect(hidden.characters[player(hidden).wish!.targetNpcId!].locationId).toBe(search!.refugeId);
    expect(player(report).money).toBeGreaterThan(player(home).money);
    expect(report.facts.some(f => f.tags.includes('kin_report'))).toBe(true);
    expect(report.legends.at(-1)?.tags).toContain('kin_report');
    expect(report.legends.at(-1)?.tags).not.toContain('renown');
    expect(home.legends.at(-1)?.originalText).toContain(search!.name);
    expect(player(meeting).wish?.completed).toBe(false);
  });
  it('投胎保留未竟寻亲案的进度与旧日姓名', () => {
    const s = play(start(), { type: 'KIN_SEARCH', action: 'letter' });
    const old = player(s).wish!.search;
    expect(old).toBeDefined();
    const next = skipInfancy(chooseReincarnate(settleDeath(s, '意外', pack), pack), pack);
    const inherited = next.pendingWishChoices!.find(w => w.search?.name === old!.name);
    expect(inherited?.search).toEqual(old);
    expect(inherited?.id).not.toBe(player(s).wish!.id);
  });
});
