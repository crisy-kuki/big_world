import { current, enabled, lawApplies, month, neighbors, period, random, year } from './model';
import type { Agent, Feature, Intent, Values, Verb, World } from './model';
import { intentSchema } from './rules';
import { exchangeNews, knownEvents, record, verifyLocal } from './history';
import { resolveIncident } from './society';
import { canPartner, trustedSecret } from './agents';
import { rememberEvent } from './memory';
import { simple } from './vocabulary';
import { assignRefs } from './versions';
import { checkText } from './limits';
import { mechanismSuggestions, parseMechanism, performMechanism } from './mechanisms';

export interface ActionResult { hours: number; text: string; success: boolean }

const quotation: Record<string, string> = { '「': '」', '“': '”', '"': '"' };
const connectors = /^(?:[，,。；;、\n]+|然后|接着|随后|之后再|并且|再(?=去|前往|调查|探索|与|和|找|学|买|卖|生产|训练|建立|等))/;
const strip = (s: string) => {
  if (s.length < 2 || quotation[s[0]] !== s.at(-1)) return s;
  return s[0] === '「' ? s.slice(1,-1).replaceAll('」」','」') : s.slice(1,-1);
};
export function quoted(s: string) {
  if (!/\s|[，,。；;、「“"]|然后|接着|随后|之后再|并且|再/.test(s)) return s;
  return '「'+s.replaceAll('」','」」')+'」';
}

/** Quoted names stay indivisible even when a rule book uses punctuation or spaces. */
export function splitIntent(input: string): string[] {
  checkText(input);
  const parts: string[] = [];
  let part = '';
  let close = '';
  const flush = () => {
    const command = part.trim().replace(/^(?:我(?:想要|想|要|准备|打算)?\s*)?(?:先|再|接下来)?\s*/, '');
    if (command) parts.push(command);
    part = '';
  };
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (close) {
      part += char;
      if (char === '」' && char === close && input[i+1] === char) part += input[++i];
      else if (char === close) close = '';
    } else if (Object.hasOwn(quotation, char)) {
      close = quotation[char];
      part += char;
    } else {
      const match = input.slice(i).match(connectors);
      if (match) { flush(); i += match[0].length - 1; }
      else part += char;
    }
  }
  if (close) throw new Error('请补全引号。');
  flush();
  if (!parts.length) throw new Error('请输入想做的事。');
  return parts;
}

const numberPattern = /^[0-9０-９]+$|^[一二两三四五六七八九十]+$/;
function amount(text: string): number {
  const n = text.normalize('NFKC').replaceAll('两','二');
  const digits = '零一二三四五六七八九';
  if (/^\d+$/.test(n)) return Number(n);
  if (n.length === 1 && digits.includes(n)) return digits.indexOf(n);
  const ten = n.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/);
  if (ten) return (ten[1] ? digits.indexOf(ten[1]) : 1) * 10 + digits.indexOf(ten[2]);
  throw new Error('请使用正整数数量。');
}
const words = (s: string) => (s.match(/「(?:[^」]|」」)*」|“[^”]*”|"[^"]*"|[^\s]+/g) ?? []).map(strip);
function goods(text: string) {
  const parts = words(text);
  let count = 1;
  if (parts.length > 1 && numberPattern.test(parts.at(-1)!)) count = amount(parts.pop()!);
  else if (parts.length > 1 && numberPattern.test(parts[0])) count = amount(parts.shift()!);
  if (parts.length !== 1) throw new Error('请写明物品名称和数量，含空格的名称用引号括起。');
  return { item: parts[0], amount: count };
}
function parsePart(w: World, part: string): Intent {
  const custom=parseMechanism(w,part);
  if(custom)return custom;
  const wait = part.match(/^(?:等待|休息|跳过|度过|停留)\s*([0-9０-９一二两三四五六七八九十]+)\s*(.*)$/);
  if (wait) {
    const scale = new Map([['',1],['小时',1],['时',1],['天',period(w)],['日',period(w)],
      ['月',month(w)],['年',year(w)],[w.rules.terms.cycle,year(w)]]);
    const hours = scale.get(wait[2]);
    if (!hours) throw new Error('无法识别时间单位。');
    return { verb: 'wait', amount: amount(wait[1]) * hours };
  }
  const chat = part.match(/^(?:与|和|找|跟)\s*(.+?)\s*(交流|交谈|聊天|对话|结盟|合作|竞争|结伴)$/);
  if (chat) return { verb: ({ 结盟:'ally', 合作:'ally', 竞争:'compete', 结伴:'bond' } as Record<string,Verb>)[chat[2]] ?? 'talk', target: strip(chat[1]) };
  const purchase = part.match(/^(买入|购买|买|卖出|出售|卖)\s*(.+)$/);
  if (purchase) return { verb: 'trade', detail: /^[卖出]/.test(purchase[1]) ? 'sell' : 'buy', ...goods(purchase[2]) };
  if (/^(?:交换|用)/.test(part)) {
    const [given,separator,...rest] = words(part.replace(/^(?:交换|用)/,''));
    if (separator === '换' || separator === '换取') {
      return {verb:'trade',target:given,detail:'barter',...goods(rest.map(quoted).join(' '))};
    }
  }
  const barter = part.match(/^(?:交换|用)\s*(.+?)\s*换(?:取)?\s*(.+)$/);
  if (barter) return { verb: 'trade', target: strip(barter[1]), detail: 'barter', ...goods(barter[2]) };
  const pair = part.match(/^(传授|教导|赠送|送给|给|创立身份|创建身份)\s*(.+)$/);
  if (pair) {
    const [target, ...args] = words(pair[2]);
    if (pair[1].includes('身份') && args.length === 1) return { verb:'create', target, detail:'role', item:args[0] };
    if (/^传授|^教导/.test(pair[1]) && args.length === 1) return { verb:'teach', target, item:args[0] };
    if (/^赠送|^送给|^给/.test(pair[1])) return { verb:'give', target, ...goods(args.map(quoted).join(' ')) };
    throw new Error('请依次写明名称和技能。');
  }
  const switchRole = part.match(/^(?:转任|改任|转为)\s*(.+)$/);
  if (switchRole) return { verb:'adopt', target:strip(switchRole[1]), detail:'switch' };
  const reform = part.match(/^(?:改制为|改制|推行制度)\s*(.+)$/);
  if (reform) return { verb:'create', target:strip(reform[1]), detail:'reform' };
  const proposal = part.match(/^(?:提议|建议|提出方案)\s*(.+)$/);
  if (proposal) return { verb:'mediate', detail: strip(proposal[1]) };
  for (const [verb, pattern] of simple) {
    if (!pattern.test(part)) continue;
    const target = strip(part.replace(pattern, '').trim());
    return target ? { verb, target } : { verb };
  }
  throw new Error(`无法识别「${part}」。请试试下方行动，可用“然后”连接多步。`);
}

export function parseActions(w: World, text: string): Intent[] {
  return splitIntent(text).map(part => parsePart(w, part));
}

const modules: Partial<Record<Verb,Feature>> = {
  trade:'exchange', profit:'exchange', produce:'production', train:'learning', teach:'learning', learn:'learning',
  found:'organizations', join:'organizations', leave:'organizations', ally:'organizations', compete:'organizations',
  bond:'family', create:'innovation', build:'environment',
};

export function restriction(w: World, verb: Verb, pc = current(w)) {
  const gate = modules[verb];
  if (gate && !enabled(w, gate)) return '此世界没有启用这项规则。';
  return w.rules.laws.find(l => l.verb === verb && lawApplies(w,l,pc.site)
    && (!l.exceptRole || !pc.roles.includes(l.exceptRole)))?.reason;
}

function requireValue<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}
const result = (hours: number, text: string, success = true) => ({hours, text, success});
const bound = (n: number) => Math.min(100, Math.max(-100, n));
const goodsList = (w: World) => [...w.rules.resources,...w.rules.items];
function companion(w: World, id?: string) {
  const other = id && w.agents[id];
  if (!other || !other.alive || id === w.player || other.site !== current(w).site) {
    throw new Error('请指定同处一地的其他'+w.rules.terms.actor+'。');
  }
  return other;
}
function remember(w: World, other: Agent, text: string, delta: number) {
  const pc = current(w);
  for (const [actor, partner] of [[pc,other],[other,pc]]) {
    actor.bonds[partner.id] = bound((actor.bonds[partner.id] ?? 0) + delta);
    rememberEvent(w,actor,text,partner.id);
  }
  other.lastContact = w.hour;
  if (!w.contacts.includes(other.id)) w.contacts.push(other.id);
}
function available(assets: Values, cost: Values, owner = '') {
  for (const [item, n] of Object.entries(cost)) {
    if ((assets[item] ?? 0) < n) throw new Error(`${owner}「${item}」不足，需要 ${n}，现有 ${assets[item] ?? 0}。`);
  }
}
function add(assets: Values, changes: Values, sign = 1) {
  for (const [item, count] of Object.entries(changes)) {
    assets[item] = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0,(assets[item] ?? 0) + sign * count));
  }
}
export const describeAssets = (stock: Values) => Object.entries(stock).map(([item,n]) => item+' × '+n).join('、');
function learnByDoing(w: World, skill: string) {
  if (enabled(w,'learning')) add(current(w).skills,{[skill]:1});
}
function check(w: World, skill: string | undefined, difficulty: number) {
  if (!skill) return {success:true, text:''};
  const pc = current(w);
  const die = 1 + Math.floor(20 * random(w));
  const strength = Math.floor(Math.max(0,...Object.values(pc.attributes)) / 2);
  const bonus = w.rules.roles.filter(r => r.skill === skill && pc.roles.includes(r.name)).length > 0 ? 1 : 0;
  const mod = (pc.skills[skill] ?? 0) + strength + bonus;
  const success = die + mod >= difficulty;
  learnByDoing(w,skill);
  return { success, text: `${skill}检定 ${die} + ${mod} / ${difficulty}，${success ? '成功' : '失手'}。` };
}

export function productionPlan(w: World, intent: Intent) {
  const p = current(w);
  const site = w.sites[p.site];
  const {target} = intent;
  const recipe = intent.verb === 'produce' ? w.rules.recipes.find(r => r.name === target) : undefined;
  const ability = intent.verb === 'use' ? w.rules.abilities.find(r => r.name === target) : undefined;
  if (!recipe && !ability) throw new Error('世界书没有定义这项操作。');
  if (recipe?.role && !p.roles.includes(recipe.role)) throw new Error('需要身份「'+recipe.role+'」。');
  if (recipe?.terrain && recipe.terrain !== site.terrain) throw new Error('需要地形「'+recipe.terrain+'」。');
  if (recipe?.knowledge && !p.knowledge.includes(recipe.knowledge)) throw new Error('需要掌握「'+recipe.knowledge+'」。');
  if (ability) {
    const species = w.rules.species.find(s => s.name === p.species);
    if (!species?.abilities.includes(ability.name)) throw new Error(p.species+'不具备这种能力。');
    if (ability.minimumTech > site.tech) throw new Error('此处的技术条件不足。');
  }
  const inputs = recipe?.inputs ?? ability!.cost;
  const outputs = {...(recipe?.outputs ?? ability!.effects)};
  if (recipe) for (const name of Object.keys(outputs)) {
    const bonus = w.rules.roles.filter(r => p.roles.includes(r.name) && r.output === name).map(r=>r.bonus);
    outputs[name] += Math.max(0,...bonus);
  }
  return { inputs, outputs, skill:recipe?.skill ?? ability?.skill, hours:recipe?.hours ?? ability!.hours,
    difficulty:site.condition < 30 ? 12 : 8 };
}

function practice(w: World, intent: Intent) {
  const p = current(w);
  const {inputs, outputs, skill, hours, difficulty} = productionPlan(w,intent);
  available(p.assets,inputs);
  const roll = check(w,skill,difficulty);
  add(p.assets,inputs,-1);
  if (roll.success) add(p.assets,outputs);
  const spent = Object.keys(inputs).length ? '消耗 '+describeAssets(inputs)+'。' : '';
  const gain = roll.success && Object.keys(outputs).length ? '获得 '+describeAssets(outputs)+'。' : '';
  return result(hours,`${intent.target}。${roll.text}${spent}${gain}`,roll.success);
}

function exchange(w: World, {item, target, amount = 1, detail}: Intent) {
  const p = current(w);
  const local = w.sites[p.site];
  const goods = goodsList(w);
  if (!item || !goods.includes(item)) throw new Error('请指定世界书中存在的物品。');
  if (detail && !['buy','sell','barter'].includes(detail)) throw new Error('请输入买入、卖出或交换。');
  const barter = detail === 'barter' || (!detail && !!target);
  const payment = barter ? target : w.rules.currency;
  if (!payment || !goods.includes(payment)) throw new Error('请以「交换 A 换 B 数量」指定两项物资。');
  if (payment === item) throw new Error('请指定两种不同的物资。');
  const sale = detail === 'sell';
  const price = (name: string) => name === w.rules.currency ? 1 : Math.max(1,local.prices[name] ?? 1);
  const value = amount * price(item) / price(payment);
  const due = sale ? Math.floor(value) : Math.ceil(value);
  if (!due || due > 1e9) throw new Error('交换数量不合适，请调整。');
  const paid = sale ? {[item]:amount} : {[payment]:due};
  const received = sale ? {[payment]:due} : {[item]:amount};
  available(p.assets,paid);
  available(local.stock,received,'当地');
  add(p.assets,paid,-1);
  add(local.stock,paid);
  add(local.stock,received,-1);
  add(p.assets,received);
  return result(1,`在${p.site}用 ${describeAssets(paid)} 换得 ${describeAssets(received)}。`);
}

function meet(w: World, {verb,target,item,amount=1}: Intent) {
  const p = current(w);
  const other = companion(w,target);
  const common = p.roles.filter(r => other.roles.includes(r));
  switch (verb) {
    case 'give': {
      if (!item || !goodsList(w).includes(item)) throw new Error('请写明要送出的物品。');
      const gift = {[item]:amount};
      available(p.assets,gift);
      add(p.assets,gift,-1);
      add(other.assets,gift);
      const text = `${p.name}赠送给${other.name} ${describeAssets(gift)}。`;
      remember(w,other,text,Math.min(12,amount + 3));
      return result(1,text);
    }
    case 'teach': {
      if (!item) throw new Error('请写明要传授的技能或知识。');
      if (w.rules.skills.includes(item)) {
        if (p.skills[item] <= other.skills[item]) throw new Error('对方的熟练度已不低于你。');
        add(other.skills,{[item]:1});
      } else if (p.knowledge.includes(item) && !other.knowledge.includes(item)) {
        other.knowledge.push(item);
      } else throw new Error('需要自己掌握且对方尚未掌握的知识。');
      const text = `${p.name}向${other.name}传授了「${item}」。`;
      remember(w,other,text,5);
      return result(3,text);
    }
    case 'bond': {
      if (!canPartner(w,p,other)) throw new Error('双方的成熟度、关系或意愿不允许结伴。');
      if ((p.bonds[other.id] ?? 0) < 20 || (other.bonds[p.id] ?? 0) < 20) throw new Error('双方关系都达到 20 后才能结伴。');
      other.partner = p.id;
      p.partner = other.id;
      p.family.push(other.id);
      other.family.push(p.id);
      const text = p.name+'与'+other.name+'决定结伴。';
      remember(w,other,text,15);
      return result(2,text);
    }
    default: {
      const n = exchangeNews(w,other.id);
      const topic = common.length ? '有了「'+common[0]+'」的共同话题。' : '';
      const entrusted = trustedSecret(w,other,p);
      const known = entrusted ? '对方私下向你透露了一件秘密。' : other.goal ? '对方正打算'+other.goal+'。' : '';
      const text = `与${other.name}交流，获悉或核实 ${n} 条消息。${topic}${known}`;
      remember(w,other,p.name+'与'+other.name+'交流了近况。',common.length ? 5 : 3);
      if (entrusted) rememberEvent(w,p,other.name+'的秘密 · '+entrusted,other.id);
      return result(1,text);
    }
  }
}

/** Only local support counts. Reading the preview must not consume a roll. */
export function reformSupport(w: World) {
  const p = current(w);
  const skill = Math.floor(Math.max(0,...Object.values(p.skills)));
  const reputation = Math.trunc(p.reputation / 5);
  const allies = Object.values(w.agents).filter(a => a.id !== p.id && a.alive && a.site === p.site
    && (a.bonds[p.id] ?? 0) >= 20);
  const relations = Math.min(6,allies.length*2);
  const groups = enabled(w,'organizations') ? Object.values(w.groups).filter(g => g.members.includes(p.id)
    && (g.site === p.site || g.territory.includes(p.site))) : [];
  const influence = Math.min(6,Math.floor(Math.max(0,...groups.map(g=>g.influence))/5));
  const total = skill + reputation + relations + influence;
  const threshold = 13 + Math.floor(w.sites[p.site].pressures/20);
  return {total,threshold,skill,reputation,relations,influence};
}

function reform(w: World, target: string) {
  const p = current(w);
  const site = w.sites[p.site];
  if (!w.rules.institutions.includes(target)) throw new Error('世界书中没有这项制度。');
  if (target === site.institution) throw new Error('这里已经采用该制度。');
  const {total,threshold} = reformSupport(w);
  if (total < 2) throw new Error('当地支持不足。可以先提升技能、改善声望或争取当地支持。');
  const roll = 1 + Math.floor(random(w)*20);
  const success = roll + total >= threshold;
  const before = site.institution;
  if (success) site.institution = target;
  site.pressures = Math.max(0,Math.min(100,site.pressures + (success ? -8 : 8)));
  p.reputation = bound(p.reputation + (success ? 4 : -3));
  const verdict = success
    ? (before ? '由「'+before+'」改为' : '开始采用')+'「'+target+'」，新规则已生效，声望 +4。'
    : '未能推行「'+target+'」，声望 -3，当地压力上升。';
  return result(period(w),`改制检定 ${roll} + ${total} / ${threshold}。${site.name}${verdict}`,success);
}


export function learningSource(w: World, target: string): {teacher?: Agent; reason?: string} {
  const p = current(w);
  if (w.sites[p.site].knowledge.includes(target)) return {};
  let refused: string | undefined;
  for (const a of Object.values(w.agents)) {
    if (a.id === p.id || !a.alive || a.site !== p.site || !a.knowledge.includes(target) || (a.bonds[p.id] ?? 0) < 5) continue;
    const reason = restriction(w,'teach',a);
    if (!reason) return {teacher:a};
    refused = reason;
  }
  return {reason:refused ?? '当地缺少这项知识，试着结识掌握它的'+w.rules.terms.actor+'。'};
}

function development(w: World, {verb,target,item,detail}: Intent) {
  const p = current(w);
  const local = w.sites[p.site];
  if (!target) throw new Error('请写明要发展的技能、知识或身份。');
  if (verb === 'create' && detail === 'reform') return reform(w,target);
  if (verb === 'train' || (verb === 'learn' && w.rules.skills.includes(target))) {
    if (!w.rules.skills.includes(target)) throw new Error('世界书没有定义技能「'+target+'」。');
    learnByDoing(w,target);
    return result(3,`训练「${target}」，熟练度达到 ${p.skills[target]}。`);
  }
  if (verb === 'learn') {
    if (p.knowledge.includes(target)) throw new Error('已经掌握这项知识。');
    const {teacher,reason} = learningSource(w,target);
    if (reason) throw new Error(reason);
    p.knowledge.push(target);
    const text = `从${teacher?.name ?? local.name}学到了「${target}」。`;
    if (teacher) remember(w,teacher,text,2);
    return result(4,text);
  }
  if (verb === 'create' && detail === 'role') {
    if (!enabled(w,'learning')) throw new Error('当前规则未启用技能学习。');
    if (!item || !w.rules.skills.includes(item) || (p.skills[item] ?? 0) < 3) throw new Error('需要指定一项熟练度达到 3 的技能。');
    if (w.rules.roles.some(r => r.name === target)) throw new Error('已有此身份。');
    w.rules.roles.push({name:target,skill:item,level:3,bonus:0});
    w.rules.refs=assignRefs(w.rules);
    p.roles.push(target);
    return result(period(w),`以「${item}」为基础创立了「${target}」，其他${w.rules.terms.actor}也可以成为${target}。`);
  }
  if (verb === 'create') {
    const index = w.rules.technology.indexOf(target);
    if (index < 0) throw new Error('请从世界书规定的技术中选择。');
    if (local.knowledge.includes(target)) throw new Error('本地已有这项知识。');
    const prior = w.rules.technology.slice(0,index).find(k => !local.knowledge.includes(k) && !p.knowledge.includes(k));
    if (prior) throw new Error('需要先掌握「'+prior+'」。');
    const skill = w.rules.skills.slice().sort((a,b) => p.skills[b]-p.skills[a])[0];
    const roll = check(w,skill,Math.min(18,10+index));
    if (roll.success) {
      if (!p.knowledge.includes(target)) p.knowledge.push(target);
      local.knowledge.push(target);
      local.tech = local.knowledge.length;
      p.reputation = bound(p.reputation + 2);
    }
    return result(period(w),roll.text+(roll.success ? local.name+'获得了「'+target+'」。' : '暂未掌握「'+target+'」。'),roll.success);
  }
  if (verb === 'drop') {
    if (!p.roles.includes(target)) throw new Error('你没有这项身份。');
    p.roles = p.roles.filter(r => r !== target);
    return result(1,'卸任「'+target+'」。');
  }
  const role = requireValue(w.rules.roles.find(r => r.name === target),'世界书中没有这项身份。');
  if (role.skill && (p.skills[role.skill] ?? 0) < role.level) throw new Error(`需要「${role.skill}」熟练度达到 ${role.level}。`);
  if (detail === 'switch') {
    const blocked = p.roles.some(name => name !== target) && restriction(w,'drop');
    if (blocked) throw new Error(blocked);
    if (p.roles.length === 1 && p.roles[0] === target) throw new Error('你已拥有这项身份。');
    p.roles = [target];
  }
  else if (p.roles.includes(target)) throw new Error('你已拥有这项身份。');
  else p.roles.push(target);
  return result(2,(detail === 'switch' ? '转任' : '兼任')+'「'+target+'」。');
}

function organize(w: World, {verb,target,item,detail}: Intent) {
  const p = current(w);
  const label = w.rules.terms.group;
  if (!target) throw new Error('请写明'+label+'名称。');
  if (verb === 'found') {
    if (w.groups[target] || w.agents[target]) throw new Error('该名称已被使用。');
    w.groups[target] = {name:target,site:p.site,members:[p.id],purpose:detail ?? p.goal,
      influence:10,relations:{},holdings:{},territory:[p.site]};
    return result(period(w),'在'+p.site+'建立了「'+target+'」。');
  }
  const g = requireValue(w.groups[target],'找不到指定的'+label+'。');
  if (verb === 'leave') {
    if (!g.members.includes(p.id)) throw new Error('你还没有加入。');
    g.members = g.members.filter(id => id !== p.id);
    if (!g.members.length) g.influence = 0;
    return result(1,'退出「'+g.name+'」。');
  }
  if (g.site !== p.site && !g.territory.includes(p.site)) throw new Error('对方在这里没有活动。');
  if (g.members.includes(p.id)) throw new Error('你已是其中一员。');
  if (verb === 'join') {
    if (g.members.some(id => (w.agents[id]?.bonds[p.id] ?? 0) <= -30)) throw new Error('有成员反对，请先修复关系。');
    g.members.push(p.id);
    g.influence = bound(g.influence+2);
    return result(2,'加入「'+g.name+'」，共同目标为'+g.purpose+'。');
  }
  const own = requireValue(Object.values(w.groups).find(a => a.members.includes(p.id) && (!item || item === a.name)),
    '请先建立或加入一个'+label+'。');
  const ally = verb === 'ally';
  const change = ally ? 20 : -25;
  const relation = bound((own.relations[g.name] ?? 0)+change);
  own.relations[g.name] = g.relations[own.name] = relation;
  own.influence = Math.min(100,own.influence+2);
  g.influence = Math.max(0,Math.min(100,g.influence+(ally?2:-2)));
  return result(4,`${own.name}与${g.name}${ally ? '结盟' : '展开竞争'}，关系变为 ${relation}。`);
}

function investigate(w: World, target?: string) {
  const p = current(w);
  const site = w.sites[p.site];
  const visible = knownEvents(w).filter(e => !e.outcome && e.site === p.site);
  const e = target ? visible.find(e => e.title === target || e.id === target) : visible.find(e => e.id === w.tracked);
  if (target && !e && ![p.site,site.terrain,'周围','周边','附近','环境','当地','这里'].includes(target)
      && !Object.hasOwn(site.stock,target)) throw new Error('这里没有可核实的「'+target+'」。');
  const checked = verifyLocal(w);
  if (e) {
    const evidence = '调查「'+e.title+'」，'+(e.sides.length ? '相关方有'+e.sides.join('、')+'，' : '')
      +(e.resource ? e.resource+'余量 '+(site.stock[e.resource] ?? 0)+'，' : '')+'距期限 '+(e.deadline-w.hour)+' 小时。';
    record(w,{site:p.site,actor:p.id,incident:e.id,subjects:e.sides,source:e.cause,text:evidence});
    return result(2,'取得「'+e.title+'」的实地证据，另核实 '+checked+' 条消息。');
  }
  const local = Object.keys(site.stock).length ? '储备 '+describeAssets(site.stock)+'。' : '';
  return result(2,`${site.name} · ${site.terrain}，状况 ${site.condition}。${local}核实了 ${checked} 条消息。`);
}

function intervene(w: World, {verb,target,detail}: Intent) {
  if (verb !== 'help' && verb !== 'oppose' && verb !== 'mediate' && verb !== 'profit') throw new Error('无法执行此操作。');
  const p = current(w);
  const visible = knownEvents(w).filter(e => !e.outcome && e.deadline > w.hour);
  const name = target ?? w.tracked;
  const local = visible.filter(e => e.site === p.site);
  const explicit = name && visible.find(e => e.id === name || e.title === name);
  const involved = target && (verb === 'help' || verb === 'oppose') && local.find(e => e.sides.includes(target));
  const e = explicit || involved || (!name && local.length === 1 && local[0]);
  if (!e) throw new Error('请指定一件已知、尚未结束的事件，或先选择追踪。');
  if (e.site !== p.site) throw new Error('请先前往'+e.site+'。');
  let how: 'proposal' | typeof verb = verb === 'mediate' && detail?.trim() ? 'proposal' : verb;
  if (involved && !explicit && target !== e.sides[0]) {
    if (e.sides.length > 2) throw new Error('有多方卷入，请追踪事件后用“提议”说明方案。');
    how = verb === 'help' ? 'oppose' : 'help';
    const reason = restriction(w, how);
    if (reason) throw new Error(reason);
  }
  resolveIncident(w,e.id,how,how === 'proposal' ? detail : undefined);
  const success = !!e.outcome && e.outcome !== 'neglect';
  return result(3,`「${e.title}」${success ? '已处理' : '仍在发展，局势更加紧迫'}。`,success);
}

function repair(w: World, target?: string) {
  const p = current(w);
  const s = w.sites[p.site];
  if (target && target !== p.site) throw new Error('只能修复所在地点。');
  if (s.condition >= 100) throw new Error('这里暂不需要修复。');
  const materials = goodsList(w).filter(k => k !== w.rules.currency);
  const chosen = materials.find(k => (p.assets[k] ?? 0) >= 1);
  if (materials.length && !chosen) throw new Error('需要携带 1 份可用物资。');
  if (chosen) p.assets[chosen]--;
  s.condition = Math.min(100,s.condition+10);
  s.pressures = Math.max(0,s.pressures-5);
  p.reputation++;
  return result(period(w),(chosen ? '投入 1 '+chosen+'，' : '')+'修复了'+s.name+'，状况达到 '+s.condition+'。');
}

// Only operands actually consumed by a verb may count towards a personal objective.
function checkOperands(w: World, {verb, target, item, amount, detail}: Intent) {
  const invalid = (amount !== undefined && !['trade','give','wait'].includes(verb))
    || (target !== undefined && (verb === 'wait' || (verb === 'trade' && detail && detail !== 'barter')))
    || (item !== undefined && !['trade','give','teach','ally','compete'].includes(verb) && !(verb === 'create' && detail === 'role'))
    || (detail !== undefined && !['trade','found','mediate'].includes(verb)
        && !(verb === 'create' && ['role','reform'].includes(detail)) && !(verb === 'adopt' && detail === 'switch'));
  if (invalid) throw new Error('行动包含无关参数，请核对目标和操作。');
  const also = verb === 'learn' && target && w.rules.skills.includes(target) ? 'train'
    : verb === 'create' && detail === 'role' ? 'adopt' : undefined;
  const reason = restriction(w,verb) || (also && restriction(w,also));
  if (reason) throw new Error(reason);
}

/** Mutates a caller-owned draft. The scheduler resolves travel, deadlines and clock movement. */
export function performAction(w: World, raw: Intent): ActionResult {
  const input = intentSchema.safeParse(raw);
  if (!input.success) throw new Error('行动或参数无效，请检查名称和数量。');
  if (w.journey) throw new Error('请先完成当前移动。');
  const {verb,target,amount} = input.data;
  const p = current(w);
  if (!p.alive) throw new Error('当前生命已经结束。');
  if(verb==='use' && input.data.detail?.startsWith('mechanism'))return performMechanism(w,input.data);
  checkOperands(w,input.data);
  switch (verb) {
    case 'wait': {
      if (!amount || !Number.isSafeInteger(w.hour+amount)) throw new Error('时间超出可精确表示的整数范围。');
      return result(amount,'安排等待 '+amount+' 小时。');
    }
    case 'move': {
      const road = requireValue(neighbors(w,p.site).find(r => r.name === target),'目的地须有相邻通路，请逐段前往。');
      const habitats = w.rules.species.find(s => s.name === p.species)?.habitats;
      const destination = w.sites[road.name];
      if (habitats?.length && !habitats.includes(destination.terrain)) throw new Error('这里的地形不适合'+p.species+'。');
      w.journey = {to:road.name,end:w.hour+road.hours};
      return result(road.hours,`从${p.site}出发前往${road.name}，预计 ${road.hours} 小时。`);
    }
    case 'inspect': return investigate(w,target);
    case 'talk': case 'give': case 'teach': case 'bond': return meet(w,input.data);
    case 'trade': return exchange(w,input.data);
    case 'produce': case 'use': return practice(w,input.data);
    case 'train': case 'learn': case 'adopt': case 'drop': case 'create': return development(w,input.data);
    case 'found': case 'join': case 'leave': case 'ally': case 'compete': return organize(w,input.data);
    case 'mediate': case 'profit': case 'oppose': case 'help': return intervene(w,input.data);
    case 'build': return repair(w,target);
  }
}

/** These are the same commands as free input, filtered against local rules and availability. */
export function actionSuggestions(w: World) {
  const p = current(w);
  if (!p.alive || w.journey) return [];
  const s = w.sites[p.site];
  const kind = w.rules.species.find(k => k.name === p.species);
  const out: string[] = [];
  const offer = (verb: Verb, command: string) => {
    if (!restriction(w,verb)) out.push(command);
  };
  const afford = (cost: Values) => Object.entries(cost).every(([k,n]) => (p.assets[k] ?? 0) >= n);
  offer('inspect','调查');
  const events = knownEvents(w).filter(e => e.site === s.name && !e.outcome);
  const active = events.find(e => e.id === w.tracked) ?? events[0];
  if (active) {
    const name = quoted(active.title.length > 64 ? active.id : active.title);
    offer('inspect','调查 '+name);
    offer('mediate','调停 '+name);
  }
  const other = Object.values(w.agents).find(a => a.alive && a.site === s.name && a.id !== p.id);
  if (other) offer('talk','与'+quoted(other.name)+'交流');
  for (const edge of neighbors(w,p.site).slice(0,4)) {
    if (!kind?.habitats?.length || kind.habitats.includes(w.sites[edge.name].terrain)) offer('move','前往 '+quoted(edge.name));
  }
  const recipe = w.rules.recipes.find(r => (!r.terrain || r.terrain === s.terrain) && (!r.role || p.roles.includes(r.role))
    && (!r.knowledge || p.knowledge.includes(r.knowledge)) && afford(r.inputs));
  if (recipe) offer('produce','生产 '+quoted(recipe.name));
  const ability = w.rules.abilities.find(a => kind?.abilities.includes(a.name) && a.minimumTech <= s.tech && afford(a.cost));
  if (ability) offer('use','使用 '+quoted(ability.name));
  const role = w.rules.roles.find(r => !p.roles.includes(r.name) && (!r.skill || p.skills[r.skill] >= r.level));
  if (role) offer('adopt','兼任 '+quoted(role.name));
  if (w.rules.skills.length) offer('train','训练 '+quoted(w.rules.skills[0]));
  const unknown = s.knowledge.find(k => !p.knowledge.includes(k));
  if (unknown) offer('learn','学习 '+quoted(unknown));
  const group = Object.values(w.groups).find(g => g.territory.includes(s.name) && !g.members.includes(p.id)
    && !g.members.some(id => (w.agents[id]?.bonds[p.id] ?? 0) <= -30));
  if (group) offer('join','加入 '+quoted(group.name));
  const money = w.rules.currency;
  if (money) {
    const good = goodsList(w).find(k => k !== money && s.stock[k] >= 1 && p.assets[money] >= Math.ceil(s.prices[k] ?? 1));
    if (good) offer('trade','买入 '+quoted(good)+' 1');
  } else {
    const held = goodsList(w).find(k => p.assets[k] >= 1);
    const wanted = held && goodsList(w).find(k => k !== held && s.stock[k] >= 1 && p.assets[held] >= Math.ceil((s.prices[k]??1)/(s.prices[held]??1)));
    if (held && wanted) offer('trade','交换 '+quoted(held)+' 换 '+quoted(wanted)+' 1');
  }
  const supplies = goodsList(w).filter(k => k !== money);
  if (s.condition < 100 && (!supplies.length || supplies.some(k => p.assets[k] >= 1))) offer('build','重建');
  if (!w.paused) offer('wait','等待 1 天');
  return [...out,...mechanismSuggestions(w)];
}
