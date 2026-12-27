import type { Character, SkillKey, SocialClass } from '@/types/character';
import type { EraPack } from '@/types/era';
import type { LocationNode, WorldSave } from '@/types/world';
import { features, current, period, uid, year, type Origin, type RuleBook, type Values, type World } from '@/sim/model';
import { parseBook } from '@/sim/rules';
import { createSimulation } from '@/sim/start';
import { rememberEvent } from '@/sim/memory';
import { openEvent, visit } from '@/sim/history';

export const skills: Record<SkillKey, string> = {
  combat: '武艺', stealth: '潜行', perception: '察觉', persuasion: '交涉', medicine: '医术',
  survival: '求生', lore: '学识', craft: '手艺', trade: '商贸', intimidate: '威慑',
};
export const attributes = { physique: '体魄', agility: '身法', mind: '心智', charm: '魅力' };
const terrain = { plain: '平原', hill: '丘陵', forest: '林地', river: '水畔', mountain: '山地' };
const aptitudes: Record<SocialClass, SkillKey> = {
  destitute: 'survival', peasant: 'survival', artisan: 'craft', scholar: 'lore', merchant: 'trade', gentry: 'persuasion',
};
const bound = (value: number) => Math.max(0, value);
const unique = (list: string[]) => [...new Set(list)];
export const key = (name: string) => {
  const text = name.replace(/[\r\n]/g, ' ').trim() || '未名';
  if (text.length>64) throw new Error('经典名称超过规则键的 64 字限制，未截断原名。请在副本中缩短后再试。');
  return text in Object.prototype ? '名·' + text : text;
};
export function assignName(used: Set<string>, raw: string) {
  const base = key(raw);
  let result = base, n = 1;
  while (used.has(result)) result = base.slice(0, 55) + '·' + (++n);
  used.add(result);
  return result;
}

function setting(pack: EraPack) {
  if (pack.id === 'republic_mystery') return {
    medium: '电报', raw: '新闻纸', product: '号外', production: '排印号外',
    knowledge: ['活字排印', '照相制版', '无线电通讯', '有声电影'],
    institutions: ['商会公议', '巡捕辖区', '工会自治'], dispute: '码头工价与报馆立场之争',
  };
  if (pack.id === 'folklore_low_magic') return {
    medium: '驿铃', raw: '艾草', product: '避瘴香', production: '合制避瘴香',
    knowledge: ['辨草木', '观星定向', '地脉勘察', '古卷校勘'],
    institutions: ['乡约', '道观共议', '驿站管辖'], dispute: '雾岭封路后，行商与乡人争执不下',
  };
  return {
    medium: '驿递', raw: '麻纤维', product: '麻布', production: '织布',
    knowledge: ['纺织', '水利灌溉', '雕版印刷', '水力机杼'],
    institutions: ['乡约', '州县治理', '行会共议'], dispute: '漕运受阻，沿岸各家争议粮价',
  };
}

type MapPlace = Pick<LocationNode, 'id' | 'name' | 'kind' | 'terrain' | 'statusTags'>;
function previewSites(pack: EraPack): MapPlace[] {
  return (['city', 'town', 'village', 'wilderness'] as const).flatMap(kind =>
    pack.settlementNames[kind].map((name, i) => ({
      name, id: kind + i, kind, terrain: kind === 'wilderness' ? 'forest' : kind === 'town' ? 'river' : 'plain',
    } as MapPlace)));
}

function compile(pack: EraPack, save?: WorldSave) {
  const era = setting(pack);
  const preset = pack.presets.find(p => p.id === save?.presetId) ?? pack.presets[0];
  const magic = save?.supernatural ?? (pack.id === 'folklore_low_magic' ? 'low' : 'none');
  const money = key(pack.styleGuide.currencyUnit);
  const places = save?.map.locations ?? previewSites(pack);
  const usedSites = new Set<string>();
  const sitesById = new Map(places.map(l => [l.id, assignName(usedSites, l.name)]));
  const hero = save?.characters[save.activeCharacterId];
  if (save && !hero) throw new Error('当前存档还没有可转换的主角。');
  const people = save ? Object.values(save.characters).sort((a, b) => {
    const order = (p: Character) => p.id === save.activeCharacterId ? 0 : p.status === 'alive' ? 1 : 2;
    return order(a) - order(b);
  }) : [];
  const usedNames = new Set<string>();
  const names = new Map(people.map(c => [c.id, assignName(usedNames, c.name)]));
  const resources = unique([money, '口粮', '药材', era.raw]);
  const inventory = people.flatMap(p => p.inventory.map(i => key(i.name)));
  const property = (save?.estates ?? []).filter(e => e.status === 'intact');
  const deeds = property.map(e => key('宅契·' + e.name));
  const items = unique([era.product, ...inventory, ...deeds, ...pack.shopItems.map(i => key(i.name)),
    ...pack.heirlooms.map(i => key(i.name))]).filter(v => !resources.includes(v));
  const medicine = key(pack.shopItems[0].name);
  const occupations = (Object.keys(pack.occupationsByClass) as SocialClass[]).flatMap(cls =>
    pack.occupationsByClass[cls].map(name => ({ name: key(name), skill: aptitudes[cls] })));
  const roles = unique([...people.map(c => key(c.occupation)), ...occupations.map(o => o.name)]).map(name => {
    const original = people.find(p => key(p.occupation) === name);
    const skill = original?.career?.trade ?? (/医|药|郎中/.test(name) ? 'medicine'
      : occupations.find(o => o.name === name)?.skill ?? aptitudes[original?.socialClass ?? 'artisan']);
    return { name, skill: skills[skill], level: 1, bonus: 1, output: skill === 'medicine' ? medicine
      : skill === 'survival' ? '口粮' : era.product };
  });
  const chaos = save?.chaos ?? preset.defaultChaos;
  // The preview's first town has a direct road to the city. It exports grain for
  // finished goods. Imported maps can have different roads, even isolated cities.
  const grainMarket = save ? undefined : places.find(l => l.kind === 'town');
  const sites = places.map(l => {
    const wild = l.kind === 'wilderness';
    const city = l.kind === 'city';
    const village = l.kind === 'village';
    const market = l === grainMarket;
    const tags = l.statusTags ?? [];
    const boom = tags.includes('trade_boom') || tags.includes('peaceful_order');
    const shortage = tags.includes('famine_strain') || tags.includes('bandit_plague');
    const condition = (chaos === 'chaotic' ? 45 : chaos === 'unrest' ? 58 : 70) + (boom ? 13 : 0) - (shortage ? 24 : 0);
    // A shortage affects reserves and current productivity (via condition),
    // without permanently removing the capacity needed to rebuild.
    const stock: Values = wild ? { 药材: 8, [era.raw]: 20 } : {
      [money]: city ? 500 : 130, 口粮: shortage ? 2 : city ? 14 : 10, 药材: city ? 9 : 4,
      [era.raw]: city ? 8 : 20, [era.product]: city ? 7 : village ? 3 : 4, [medicine]: 4,
    };
    const supply: Values = wild ? { 药材: 2, [era.raw]: 2 } : {
      [era.raw]: city ? 2 : 1, 口粮: city && grainMarket ? 5 : city || village ? 6 : 4,
      药材: 2, [era.product]: city ? 4 : village || market ? 1 : 2,
    };
    const demand: Values = wild ? {} : {
      口粮: city ? 8 : 4, 药材: village ? 1 : 2, [era.product]: city ? 4 : village ? 1 : market ? 2 : 3,
    };
    return {
      name: sitesById.get(l.id)!, terrain: terrain[l.terrain], condition, stock, supply, demand,
      population: wild ? 0 : city ? 3000 : l.kind === 'town' ? 850 : 240,
      institution: city || tags.includes('strict_officials') ? era.institutions[1] : era.institutions[0],
      knowledge: era.knowledge.slice(0, city ? 2 : 1),
    };
  });
  const start = sites[0].name;
  const roads = save ? save.map.roads.map(r => ({
    from: sitesById.get(r.fromId)!, to: sitesById.get(r.toId)!, hours: r.days * 24,
  })) : sites.slice(1).map((s, i) => ({
    from: sites[Math.floor(i / 2)].name, to: s.name, hours: 8 + i * 4,
  }));
  const actors: Origin[] = people.map(c => {
    const assets: Values = { [money]: bound(c.money) };
    for (const item of c.inventory) {
      const k = key(item.name);
      assets[k] = (assets[k] ?? 0) + 1;
    }
    if (c.id === hero?.id) for (const k of deeds) assets[k] = (assets[k] ?? 0) + 1;
    return {
      name: names.get(c.id)!, species: '人', site: sitesById.get(c.locationId) ?? start,
      age: Math.max(0, (c.deathInfo?.year ?? save!.year) - c.birthYear),
      traits: c.traits.map(key), desire: c.wish?.title || c.goal,
      fear: c.trouble?.summary ?? '', boundary: '', secret: c.secret,
      attributes: Object.fromEntries((Object.keys(attributes) as (keyof typeof attributes)[]).map(k => [attributes[k], c.attributes[k]])),
      skills: Object.fromEntries((Object.keys(skills) as SkillKey[]).map(k => [skills[k], bound(c.skills[k])])),
      assets, roles: [key(c.occupation)], knowledge: era.knowledge.slice(0, c.skills.lore > 1 ? 2 : 1),
    };
  });
  if (!save) {
    const towns = sites.filter((_, i) => places[i].kind !== 'wilderness');
    for (const [i, role] of roles.entries()) {
      const given = i % 2 ? pack.givenNamesFemale : pack.givenNamesMale;
      actors.push({
        name: assignName(usedNames, pack.surnames[i % pack.surnames.length] + given[i % given.length]),
        species: '人', age: 19 + (i * 7) % 26, site: towns[Math.floor(i / 3) % towns.length].name,
        traits: [key(pack.traits[i % pack.traits.length])], desire: pack.goals[i % pack.goals.length],
        fear: '失去生计', boundary: '不伤害亲友', secret: pack.secrets[i % pack.secrets.length],
        attributes: { 体魄: 2, 身法: 2, 心智: 2, 魅力: 2 }, skills: { [role.skill]: 2 },
        assets: { [money]: 80 + i * 8, 口粮: 5, 药材: 3, [era.raw]: 4 }, roles: [role.name],
        knowledge: era.knowledge.slice(0, 1),
      });
    }
  }
  const cards = save?.groupCards ?? [];
  const factions = unique([...cards.map(g => g.name), ...(save?.factions ?? preset.factions)]);
  const groups = factions.map((f, i) => {
    const card = cards.find(g => g.name === f);
    let members = save ? people.filter(c => card && c.groupIds?.includes(card.id) && c.status === 'alive').map(c => names.get(c.id)!)
      : actors.filter(a => preset.factionMembers?.[f]?.includes(a.roles[0])).map(a => a.name);
    if (!members.length && !save) members = actors.filter((_, j) => j % factions.length === i).map(a => a.name);
    return {
      name: assignName(usedNames, f), site: sitesById.get(card?.locationId ?? '')
        ?? actors.find(a => members.includes(a.name))?.site ?? start,
      members, purpose: card?.description || preset.rumors[i % preset.rumors.length] || preset.summary,
    };
  });
  const abilities: RuleBook['abilities'] = magic === 'none' ? [] : [
    { name: '望气寻药', skill: '察觉', hours: 4, minimumTech: 1, cost: { 口粮: 1 }, effects: { 药材: 3 } },
  ];
  if (magic === 'high') abilities.push({
    name: '化露成丹', skill: '医术', hours: 6, minimumTech: 2, cost: { 药材: 1 }, effects: { [medicine]: 3 },
  });
  const book = parseBook({
    version: 1, title: key(save?.worldTitle ?? pack.name),
    description: save?.worldSummary || preset.summary || pack.description,
    terms: { actor: '人物', site: '地点', group: '势力', cycle: '年', medium: era.medium },
    calendar: { hoursPerDay: 24, daysPerMonth: 30, monthsPerYear: 12, firstCycle: save ? 0 : pack.startYear }, features: [...features],
    species: [{ name: '人', maturity: 16, lifespan: actors.reduce((n,a)=>Math.max(n,a.age+3),82), abilities: abilities.map(a => a.name) }],
    attributes: Object.values(attributes), skills: Object.values(skills), resources, items, currency: money,
    roles, technology: era.knowledge, institutions: era.institutions, abilities,
    recipes: [
      { name: '采集' + era.raw, inputs: {}, outputs: { [era.raw]: 3 }, skill: '求生', hours: 6 },
      { name: era.production, inputs: { [era.raw]: 2 }, outputs: { [era.product]: 2 }, skill: '手艺', knowledge: era.knowledge[0], hours: 8 },
      { name: '收取口粮', inputs: {}, outputs: { 口粮: 3 }, skill: '求生', hours: 8 },
      { name: '调配' + medicine, inputs: { 药材: 2 }, outputs: { [medicine]: 1 }, skill: '医术', hours: 5 },
    ],
    laws: [], sites, roads, actors, groups,
    tensions: [{
      title: key(save?.storyDirectives?.centralConflict || preset.rumors[0] || era.dispute),
      site: actors[0].site, sides: groups.slice(0, 2).map(g => g.name), resource: '口粮', days: 30,
    }],
    signal: { hoursPerHop: pack.id === 'republic_mystery' ? 3 : 18, distortion: chaos === 'chaotic' ? 0.33 : 0.12 },
  });
  return { book, names, sitesById, factions };
}

export function classicBook(pack: EraPack, save?: WorldSave): RuleBook {
  return compile(pack, save).book;
}

export function refreshClassicGoals(w: World) {
  if (!w.classic) return;
  const {save, pack} = w.classic;
  const pc = current(w);
  const prior = new Map(pc.objectives.map(g=>[g.id,g]));
  pc.objectives = pc.objectives.filter(g=>!g.id.startsWith('classic/'));
  const add = (id:string, title:string) => {
    pc.objectives.push({...prior.get(id),id,title:'经典 · '+title,progress:0,required:1,complete:false,evidence:[]});
  };
  for (const q of save.activeQuests) {
    if (q.status!=='active') continue;
    const stage = pack.questArchetypes.find(t=>t.id===q.archetypeId)?.stages.find(s=>s.id===q.currentStageId);
    add('classic/'+q.id,q.title+(stage?' · '+stage.title:''));
  }
  const wish = save.characters[save.activeCharacterId]?.wish;
  if (wish && !wish.completed) add('classic/wish',wish.title);
}

/** Capture the state of one classic timeline without running any classic turn or save operation. */
export function classicBranch(pack: EraPack, save: WorldSave) {
  if (save.eraId !== pack.id) throw new Error('原档和时代包不匹配，请载入原来的时代包后重试。');
  const { book, names, sitesById, factions } = compile(pack, save);
  const w = createSimulation(book, save.seed + ':' + save.rngState.state, names.get(save.activeCharacterId));
  const p = current(w);
  const hours = year(w);
  const epoch = Math.max(0, save.year * hours + (save.dayOfYear - 1) * period(w));
  const related = (ids: string[]) => unique(ids.flatMap(id => names.has(id) ? [names.get(id)!] : []));
  w.hour = epoch;
  w.generation = save.generation;
  // Initial tensions were created at zero. Shift all associated deadlines and signals together.
  for (const e of w.events) { e.opened += epoch; e.deadline += epoch; }
  for (const row of [...w.arrivals, ...w.facts, ...w.reports]) row.at += epoch;
  for (const [id, name] of names) {
    const a = w.agents[name], c = save.characters[id];
    a.born = c.birthYear * hours;
    a.alive = c.status === 'alive';
    a.retired = Boolean(c.retired);
    a.reputation = c.reputation;
    a.lastSim = a.lastContact = a.nextPlan = epoch;
    a.family = related([...c.family.parentIds, ...c.family.siblingIds, ...c.family.childIds]);
    const spouse = c.family.spouseId && save.characters[c.family.spouseId];
    if (spouse) {
      const partner = names.get(spouse.id);
      if (partner && !a.family.includes(partner)) a.family.push(partner);
      if (partner && a.alive && spouse.status === 'alive') a.partner = partner;
    }
    a.bonds = Object.fromEntries(c.relationships.flatMap(r => names.has(r.targetId)
      ? [[names.get(r.targetId)!, r.affinity]] : []));
    const notes = [
      c.backgroundCard?.originSummary, c.deathInfo?.cause, c.retiredPartingWords,
      c.career ? `以${skills[c.career.trade]}为业，已做过 ${c.career.jobs} 次。` : '',
      `转入时健康 ${c.hp}/${c.maxHp}，命运点 ${c.fatePoints}。`,
      ...c.conditions.map(condition => condition.name),
      ...c.relationships.map(r => names.has(r.targetId) ? `${names.get(r.targetId)}，交情 ${r.affinity}。` : ''),
    ].filter((text): text is string => Boolean(text));
    for (const text of notes) rememberEvent(w, a, text);
    a.plan = c.wish && !c.wish.completed ? c.wish.description : c.trouble?.summary ?? c.goal;
  }
  for (const [i, group] of book.groups.entries()) {
    const card = save.groupCards.find(g => g.name === factions[i]);
    w.groups[group.name].influence = card?.clout === 'rising' ? 75 : card?.clout === 'declining' ? 25 : 50;
  }
  for (const l of save.map.locations) {
    const site = w.sites[sitesById.get(l.id)!];
    site.lastSim = epoch;
    site.pressures = l.statusTags?.includes('bandit_plague') || l.statusTags?.includes('famine_strain') ? 55
      : save.chaos === 'chaotic' ? 40 : save.chaos === 'unrest' ? 20 : 5;
    const danger = save.map.roads.filter(r => r.fromId === l.id || r.toId === l.id).map(r => r.danger);
    site.pressures += (Math.max(1, ...danger) - 1) * 5;
  }
  w.contacts = unique([...p.family, ...Object.keys(p.bonds), ...related(save.companionNpcId ? [save.companionNpcId] : [])])
    .filter(id => w.agents[id].alive);
  for (const [i, bio] of save.biographies.entries()) {
    const id = names.get(bio.characterId);
    const successor = names.get(save.biographies[i + 1]?.characterId ?? save.activeCharacterId);
    if (!id || !successor || id === successor) continue;
    w.lineage.push({ id, successor, at: Math.max(0, Math.min(epoch, bio.deathYear * hours)), died: !bio.retired });
  }

  // Historical facts retain their old witnesses. Do not rebroadcast them as fresh news.
  const archive = save.facts.map(source => {
    const witnesses = related(source.involvedNpcIds);
    const id = uid(w, 'f'), at = Math.max(0, Math.min(epoch, source.year * hours));
    const personal = witnesses.includes(w.player);
    for (const name of witnesses) {
      const a = w.agents[name];
      a.known.push(id);
      rememberEvent(w, a, source.summary, undefined, id);
    }
    if (personal) w.reports.push({ fact: id, at, text: source.summary, via: '旧日亲历', confirmed: true });
    return { id, at, text: source.summary, site: sitesById.get(source.locationId) ?? p.site, subjects: witnesses, witnesses, personal };
  });
  w.facts = [...archive,...w.facts];
  w.reports.sort((a, b) => a.at - b.at);
  // One authoritative quest. These read-only goals never pay or advance on generic event actions.
  const copy = JSON.parse(JSON.stringify({save, pack})) as {save:WorldSave;pack:EraPack};
  w.classic = {version:1,...copy,people:Object.fromEntries(names),sites:Object.fromEntries(sitesById),hour:epoch,revision:0};
  refreshClassicGoals(w);
  if (w.events.length) w.tracked = w.events[0].id;
  for (const d of save.regionalDevelopments ?? []) {
    const site = sitesById.get(d.locationId);
    if (!site) continue;
    const title = { war: '战乱', famine: '饥荒', epidemic: '疫病', harvest: '丰收' }[d.kind];
    openEvent(w, { site, title: site + (d.recovering ? '正在恢复 · ' : ' · ') + title,
      sides: book.groups.filter(g => g.site === site).map(g => g.name), days: 60, resource: d.kind === 'epidemic' ? '药材' : '口粮' });
  }
  if (save.activeTroubleCrisis) {
    openEvent(w, { site: p.site, title: save.activeTroubleCrisis.title, sides: [p.id], days: 7, urgent: true });
  }
  w.visits = {};
  visit(w);
  return w;
}
