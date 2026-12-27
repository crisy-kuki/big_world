import type { Character, KinSearch, SearchAction } from '@/types/character';
import type { EraPack } from '@/types/era';
import type { WorldSave } from '@/types/world';
import { BASELINE } from './constants';
import { evaluateRollCircumstances, resolvePendingRoll, startSkillCheck, type RollDecision } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { applyLocationStatusTag } from './locationStatus';
import { pickOne } from './prng';
import { advanceDays, recordSkillExperience } from './timeAndSim';
import { createGeneratedNpc } from './worldGen';

function note(save: WorldSave, summary: string, tag: string, target?: string) {
  const pc = save.characters[save.activeCharacterId];
  const { id, save: next } = allocateId(save, 'fact');
  const fact = {
    id, year: save.year, season: save.season, locationId: pc.locationId,
    involvedNpcIds: target ? [pc.id, target] : [pc.id],
    tags: ['kin_search', tag], weight: 3, summary,
  };
  const logged = appendEventLog({ ...next, facts: [...save.facts, fact] }, {
    type: 'kin_search', summary, actorId: pc.id, locationId: pc.locationId,
    payload: { tag, target },
  });
  return appendNarrative(logged, 'event', `【寻亲记】${summary}`);
}

function setLead(save: WorldSave, pc: Character, search: KinSearch, destination: string): WorldSave {
  return {
    ...save,
    characters: { ...save.characters, [pc.id]: { ...pc, wish: { ...pc.wish!, search, targetNpcId: undefined } } },
    map: { ...save.map, locations: save.map.locations.map(l =>
      l.id === destination ? { ...l, discovered: true } : l) },
  };
}

function readLetter(save: WorldSave, pc: Character, pack: EraPack) {
  const locations = save.map.locations;
  const towns = locations.filter(l => l.kind !== 'wilderness' && l.id !== pc.locationId);
  const [archive, r1] = pickOne(save.rngState, towns.length ? towns : locations);
  const others = locations.filter(l => l.id !== archive.id);
  const wild = others.filter(l => l.kind === 'wilderness');
  const [refuge, r2] = pickOne(r1, wild.length ? wild : others.length ? others : locations);
  const home = locations.find(l => l.id === pc.homeLocationId)
    ?? locations.find(l => l.id === pc.locationId && l.kind !== 'wilderness') ?? archive;
  const surname = pack.surnames.find(s => pc.name.startsWith(s)) ?? pc.name.slice(0, 1);
  const taken = new Set(Object.values(save.characters).map(ch => ch.name));
  const names = pack.givenNamesMale.map(n => surname + n).filter(n => !taken.has(n));
  const [name, rngState] = pickOne(r2, names.length ? names : [surname + '远山']);
  const search: KinSearch = {
    name, originId: pc.id, startedYear: save.year, stage: 'archive',
    homeId: home.id, archiveId: archive.id, refugeId: refuge.id,
  };
  const next = setLead({ ...save, rngState }, pc, search, archive.id);
  return note(next, `家书夹着半张征调凭据。族亲${name}当年随队离乡，最后一封信从${archive.name}寄来。纸角还留着旧营的印记。`, 'kin_letter');
}

export function searchExpired(save: WorldSave, search: KinSearch) {
  return save.year - search.startedYear >= 45;
}

function conclude(save: WorldSave, pc: Character, search: KinSearch, action: NonNullable<KinSearch['ending']>, pack: EraPack) {
  const archive = save.map.locations.find(l => l.id === search.archiveId)!;
  const home = save.map.locations.find(l => l.id === search.homeId)!;
  const documented = search.evidence === 'roster';
  const backed = search.evidence === 'witness';
  const report = action === 'report';
  let next = save;
  let targetId: string | undefined;
  let summary: string;
  let rep: number;
  if (action === 'memorial') {
    summary = `村人送来${search.name}生前缝好的布包。你把那封没能寄出的家书带回族中，几代人的等待终于有了回音。`;
    rep = 4;
  } else {
    const alloc = allocateId(next, 'kin');
    targetId = alloc.id;
    const destination = action === 'home' ? home.id : report ? archive.id : search.refugeId;
    const { npc, rng } = createGeneratedNpc(targetId, pack, save.year, destination, next.rngState, {
      age: 31 + save.year - search.startedYear, gender: 'male', socialClass: 'peasant',
    });
    const affinity = report ? -65 : action === 'home' ? 75 : 55;
    const type = report ? 'rival' : 'friend';
    const kin: Character = {
      ...npc, name: search.name, isKeyNpc: true,
      goal: report ? '查明当初是谁出卖了自己' : '护住当年同行的乡人',
      secret: '当年背着受伤的同袍离队，名册却记作逃兵。',
      relationships: [{ targetId: pc.id, type, affinity }],
    };
    pc = { ...pc, relationships: [...pc.relationships, { targetId, type, affinity }] };
    next = { ...alloc.save, rngState: rng, characters: { ...next.characters, [targetId]: kin } };
    if (report) {
      rep = -12;
      summary = `你将藏身处告知巡队，领了 90 钱。${kin.name}被押回${archive.name}，当众记下了你的名字。沿途设卡，乡人避你而行。`;
    } else if (action === 'home') {
      rep = documented ? 12 : backed ? 6 : -5;
      const defense = documented ? '凭原册上的救人记录洗去逃名' : backed ? '请来旧部联名作保' : '找不到人证，只得冒险具结担保';
      summary = `你${defense}，送${kin.name}回到${home.name}。灯下，两半旧信终于拼在了一起。名声 ${rep > 0 ? '+' : ''}${rep}。`;
    } else {
      rep = 3;
      summary = `你替${kin.name}把旧名藏好，约定每年春天托行商捎信。他留在当地照看伤兵，村民也开始接济过路人。名声 +3。`;
    }
  }
  pc = {
    ...pc, money: pc.money + (report ? 90 : 0),
    reputation: Math.max(BASELINE.reputationMin, Math.min(BASELINE.reputationMax, pc.reputation + rep)),
    wish: { ...pc.wish!, targetNpcId: targetId, search: { ...search, stage: 'resolved', ending: action } },
  };
  next = { ...next, characters: { ...next.characters, [pc.id]: pc } };
  const locId = action === 'home' ? home.id : search.refugeId;
  next = applyLocationStatusTag(next, locId,
    report ? 'strict_officials' : action === 'home' ? 'peaceful_order' : 'folk_gratitude', '寻亲旧事');
  return note(next, summary, `kin_${action}`, targetId);
}

export function pursueKin(save: WorldSave, action: SearchAction, pack: EraPack): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  const wish = pc?.wish;
  if (save.phase !== 'adult' || save.pendingRoll || save.activeTroubleCrisis || save.pendingWishChoices?.length ||
      !wish || wish.kind !== 'find_kin' || wish.completed) throw new Error('眼下无法追查这封家书。');
  const search = wish.search;
  if (!search && action === 'letter') return readLetter(save, pc, pack);
  if (!search || search.stage === 'resolved') throw new Error('这条线索已经失效。');
  const destId = search.stage === 'archive' ? search.archiveId : search.refugeId;
  if (pc.locationId !== destId) throw new Error('请先前往线索所指的地点。');
  if (search.stage === 'archive' && (action === 'records' || action === 'contacts')) {
    const records = action === 'records';
    const attribute = records ? 'mind' : 'charm';
    const skill = records ? 'lore' : 'persuasion';
    const circ = evaluateRollCircumstances(save, pc, { attribute, skill, locationId: pc.locationId });
    return startSkillCheck(save, {
      purpose: 'kin_search', label: records ? '对照印记查阅旧军籍' : '走访旧部，请人作证',
      actorId: pc.id, attribute, skill, difficulty: records ? 'normal' : 'easy',
      advantageReasons: circ.advantageReasons, disadvantageReasons: circ.disadvantageReasons,
      context: { action, wishId: wish.id },
      preview: {
        crit_success: '取得凭据，另获 20 钱盘缠，耗时 1 日。',
        success: records ? '取得军籍原册，足以洗清逃名，耗时 1 日。' : '找到愿意作保的旧部，耗时 1 日。',
        failure: '辗转 3 日只问到藏身处，没有凭据。',
        crit_failure: '惊动巡队，耗时 5 日，名声 -5，仍能得知藏身处。',
      },
    });
  }
  if (search.stage === 'refuge' &&
      (searchExpired(save, search) ? action === 'memorial' : ['home', 'hide', 'report'].includes(action))) {
    return conclude(save, pc, search, action as NonNullable<KinSearch['ending']>, pack);
  }
  throw new Error('此时不可如此行事。');
}

export function commitSearchRoll(save: WorldSave, rollId: string, decision: RollDecision, pack: EraPack) {
  const { save: after, resolved } = resolvePendingRoll(save, rollId, decision);
  const pc = after.characters[after.activeCharacterId];
  const search = pc.wish?.search;
  if (resolved.purpose !== 'kin_search' || resolved.actorId !== pc.id || !search ||
      search.stage !== 'archive' || pc.locationId !== search.archiveId || pc.wish?.id !== resolved.context.wishId) {
    throw new Error('寻亲线索与检定不符。');
  }
  const success = resolved.tier === 'success' || resolved.tier === 'crit_success';
  const records = resolved.context.action === 'records';
  const evidence = !success ? 'rumor' : records ? 'roster' : 'witness';
  const reward = resolved.tier === 'crit_success' ? 20 : 0;
  const caught = resolved.tier === 'crit_failure';
  const updated = { ...pc, money: pc.money + reward, reputation: Math.max(BASELINE.reputationMin, pc.reputation - (caught ? 5 : 0)) };
  let next = setLead(after, updated, { ...search, stage: 'refuge', evidence }, search.refugeId);
  const dest = save.map.locations.find(l => l.id === search.refugeId)!;
  const clue = evidence === 'roster' ? '军籍原册记着他曾背负伤兵离队' : evidence === 'witness' ? '一位旧部愿替他作保' : '没人肯作证，只剩一句耳语';
  if (success) next = recordSkillExperience(next, pc.id, records ? 'lore' : 'persuasion');
  next = advanceDays(next, success ? 1 : caught ? 5 : 3, pack);
  return note(next, `${clue}。${search.name}最后落脚在${dest.name}。${caught ? '巡队起疑，名声 -5。' : reward ? '另得 20 钱盘缠。' : ''}`, 'kin_lead');
}
