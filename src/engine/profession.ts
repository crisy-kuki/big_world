import type { Character, Trade } from '@/types/character';
import type { EraPack } from '@/types/era';
import type { LocationStatusTag, WorldSave } from '@/types/world';
import { shiftGroupClout } from './codexEngine';
import { BASELINE } from './constants';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { applyLocationStatusTag, getLocationModifiers } from './locationStatus';
import { advanceDays, recordSkillExperience } from './timeAndSim';

interface TradeProfile {
  title: string;
  work: string;
  business: string;
  leader: string;
  benefit: LocationStatusTag;
}

export const TRADES: Record<Trade, TradeProfile> = {
  craft: { title: '工匠', work: '修造农具', business: '工坊', leader: '工坊师傅', benefit: 'trade_boom' },
  trade: { title: '行商', work: '经手货单', business: '商号', leader: '掌柜', benefit: 'trade_boom' },
  medicine: { title: '医者', work: '随诊施药', business: '医馆', leader: '坐堂大夫', benefit: 'folk_gratitude' },
  lore: { title: '文士', work: '誊抄讲学', business: '学堂', leader: '教书先生', benefit: 'folk_gratitude' },
  combat: { title: '武人', work: '护卫商队', business: '武馆', leader: '武师', benefit: 'peaceful_order' },
  survival: { title: '农人', work: '试种良田', business: '义仓', leader: '粮庄管事', benefit: 'folk_gratitude' },
  persuasion: { title: '公门', work: '说合民讼', business: '调解所', leader: '乡里调解人', benefit: 'peaceful_order' },
};

export const TRAINING_JOBS = 3;
export const WORK_DAYS = 8;
export const OPEN_DAYS = 14;
export const tradeCost = (sponsored: boolean) => sponsored ? 60 : 120;

function workplace(save: WorldSave) {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || save.phase !== 'adult' || pc.status !== 'alive' || save.pendingRoll || save.activeTroubleCrisis) {
    throw new Error('请先处理眼前的事。');
  }
  const loc = save.map.locations.find(l => l.id === pc.locationId);
  if (!loc || loc.kind === 'wilderness') throw new Error('荒野之中无法习业，请先回到聚落。');
  return { pc, loc };
}

export function tradePay(save: WorldSave, trade: Trade): number {
  const pc = save.characters[save.activeCharacterId];
  const local = getLocationModifiers(save.map.locations.find(l => l.id === pc.locationId));
  const established = pc.career?.baseId === pc.locationId && pc.career.trade === trade;
  return 42 + pc.skills[trade] * 6 + local.oddJobDelta + (established ? 24 : 0);
}

function record(save: WorldSave, pc: Character, summary: string, founded: boolean, pack: EraPack) {
  let next: WorldSave = { ...save, characters: { ...save.characters, [pc.id]: pc } };
  next = advanceDays(next, founded ? OPEN_DAYS : WORK_DAYS, pack);
  next = appendEventLog(next, {
    type: founded ? 'trade_established' : 'trade_practiced', actorId: pc.id, locationId: pc.locationId,
    summary, payload: { trade: pc.career?.trade, sponsorId: pc.career?.sponsorId },
  });
  return appendNarrative(next, 'event', summary);
}

export function practiceTrade(save: WorldSave, trade: Trade, pack: EraPack) {
  const { pc, loc } = workplace(save);
  if (!Object.hasOwn(TRADES, trade)) throw new Error('没有这门行当。');
  const field = TRADES[trade];
  if (pc.career?.baseId && pc.career.trade !== trade) throw new Error('立业后不可再换行当。');
  const career = pc.career?.trade === trade ? pc.career : { trade, jobs: 0 };
  const jobs = career.jobs + 1;
  const pay = tradePay(save, trade);
  const updated = {
    ...pc, career: { ...career, jobs }, money: pc.money + pay,
    occupation: career.baseId ? pc.occupation : jobs >= TRAINING_JOBS ? field.title : field.title + '学徒',
  };
  const milestone = jobs === TRAINING_JOBS ? `你已出师，可择地开设${field.business}。` : '';
  const story = `【${field.title}】${pc.name}在${loc.name}${field.work}，用时 ${WORK_DAYS} 日，得 ${pay} 钱。${milestone}`;
  return recordSkillExperience(record(save, updated, story, false, pack), pc.id, trade);
}

export function establishTrade(save: WorldSave, groupId: string | undefined, pack: EraPack) {
  const { pc, loc } = workplace(save);
  const career = pc.career;
  if (!career || career.jobs < TRAINING_JOBS) throw new Error('历练尚浅，还需跟行学艺。');
  if (career.baseId) throw new Error('本世已经立业。');
  const sponsor = save.groupCards.find(g => g.id === groupId);
  if (groupId !== undefined && !sponsor) throw new Error('该势力已不存在。');
  const cost = tradeCost(!!sponsor);
  if (pc.money < cost) throw new Error(`立业需 ${cost} 钱。`);
  const field = TRADES[career.trade];
  const updated: Character = {
    ...pc, occupation: field.leader, career: { ...career, baseId: loc.id, sponsorId: sponsor?.id },
    groupIds: sponsor ? [...new Set([...(pc.groupIds ?? []), sponsor.id])] : pc.groupIds,
    money: pc.money - cost, reputation: Math.min(BASELINE.reputationMax, pc.reputation + (sponsor ? 3 : 10)),
  };
  const deal = sponsor ? `加入「${sponsor.name}」，与其合办` : '独力开设';
  const summary = `【立业】${pc.name}在${loc.name}${deal}${field.business}，耗资 ${cost} 钱。此后在当地从事本行更有把握。`;
  const result = record(save, updated, summary, true, pack);
  const { id, save: next } = allocateId(result, 'fact');
  const fact = {
    id, year: next.year, season: next.season, locationId: loc.id, involvedNpcIds: [pc.id],
    tags: ['trade_established', career.trade], summary, weight: 3,
  };
  const changed = applyLocationStatusTag({ ...next, facts: [...next.facts, fact] }, loc.id, field.benefit, field.business + '开张');
  return sponsor ? shiftGroupClout(changed, sponsor.id, 1, field.business + '开张') : changed;
}
