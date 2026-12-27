import { openEvent, record } from './history';
import { rememberEvent } from './memory';
import { triggerMechanisms } from './mechanisms';
import {
  current, enabled, lawApplies, month, neighbors, random, year,
  type Group, type Incident, type Resolution, type Site, type Values, type Verb, type World,
} from './model';

/** Quantities in the most recent settlement, separately from cumulative know-how. */
export interface Economy {
  at: number; opening: Values; produced: Values; consumed: Values; imports: Values; exports: Values;
  repairs: Values; other: Values; closing: Values; missing: Values; shortages: Values; carry: Values;
  innovations: Record<string, string>; lost: string[]; practice: Values; resistance: Values;
}

function beginMonth(w: World, s: Site): Economy {
  const old = s.economy;
  return s.economy = {
    at: w.hour, opening: {...s.stock}, closing: {}, produced: {}, consumed: {}, imports: {}, exports: {},
    repairs: {}, other: {}, missing: {}, carry: old?.carry ?? {}, shortages: old?.shortages ?? {},
    innovations: old?.innovations ?? {}, lost: old?.lost ?? [], practice: old?.practice ?? {},
    resistance: old?.resistance ?? {},
  };
}
function add(v: Values, key: string, n: number) { v[key] = (v[key] ?? 0) + n; }

function closeMonth(s: Site) {
  const m = s.economy!;
  m.closing = {...s.stock};
  for (const k of new Set([...Object.keys(m.opening), ...Object.keys(m.closing)])) {
    const rest = (s.stock[k] ?? 0) - (m.opening[k] ?? 0) - (m.produced[k] ?? 0)
      - (m.imports[k] ?? 0) + (m.exports[k] ?? 0) + (m.consumed[k] ?? 0) + (m.repairs[k] ?? 0);
    if (rest) m.other[k] = rest;
  }
}

const bound = (n: number, low = 0, high = 100) => Math.max(low, Math.min(high, n));
const adjust = (v: Values, key: string, amount: number) => { v[key] = bound((v[key] ?? 0) + amount, -100); };
const available = (s: Site, key: string) => Math.max(0, (s.stock[key] ?? 0) - (s.demand[key] ?? 0));

/** Public activity under an exemption requires someone at the site who actually holds that role. */
function allowed(w: World, site: string, verb: Verb): boolean {
  const restrictions = w.rules.laws.filter(l => l.verb === verb && lawApplies(w,l,site));
  return !restrictions.length || Object.values(w.agents).some(a => a.alive && !a.retired && a.site === site
    && restrictions.every(l => l.exceptRole && a.roles.includes(l.exceptRole)));
}

function transfer(from: Values, to: Values, key: string, amount: number) {
  const n = Math.min(Math.max(0, amount), from[key] ?? 0);
  if (n <= 0) return 0;
  from[key] -= n;
  to[key] = (to[key] ?? 0) + n;
  return n;
}

function relate(a: Group, b: Group, delta: number) {
  adjust(a.relations, b.name, delta);
  adjust(b.relations, a.name, delta);
}

function eventFact(w: World, e: Incident, text: string, personal = false) {
  return record(w, {
    text: '「' + e.title + '」' + text, site: e.site, subjects: [...e.sides],
    actor: personal ? w.player : undefined, incident: e.id, source: e.cause,
    personal: personal || (e.site === current(w).site && e.sides.includes(w.player)),
  });
}

function escalate(w: World, e: Incident, text: string, personal = false) {
  e.severity = Math.min(5, e.severity + 1);
  e.deadline = Math.max(w.hour + 1, e.deadline - Math.ceil((e.deadline - w.hour) / 3));
  e.urgent = true;
  const f = eventFact(w, e, text + '。局势升至 ' + e.severity + ' 级，距期限还有 ' + (e.deadline - w.hour) + ' 小时。', personal);
  e.cause = f.id;
}

function respond(w: World, e: Incident, how: Resolution) {
  const groups: Group[] = [];
  const agents = new Set<string>();
  const delegates = new Set<string>();
  const reconcile = how === 'mediate' || how === 'proposal';
  for (const [i, side] of e.sides.entries()) {
    const g = enabled(w, 'organizations') ? w.groups[side] : undefined;
    const delta = how === 'neglect' ? 0 : how === 'profit' ? -6 : reconcile ? 6
      : (i === 0) === (how === 'help') ? 12 : -8;
    if (g) {
      groups.push(g);
      g.influence = bound(g.influence + (how === 'neglect' ? -e.severity : delta / 2));
    }
    let represented = false;
    for (const id of g?.members ?? [side]) {
      const a = w.agents[id];
      if (!a?.alive) continue;
      if (!represented && id !== w.player) { delegates.add(id); represented = true; }
      if (agents.has(id)) continue;
      agents.add(id);
      const memory = '「' + e.title + '」' + (how === 'neglect' ? '未能及时解决'
        : current(w).name + (delta > 0 ? '维护了我的利益' : '损害了我的利益'));
      if (id !== w.player) rememberEvent(w, a, memory, how === 'neglect' ? undefined : w.player, e.cause);
      if (delta && id !== w.player) {
        adjust(a.bonds, w.player, delta);
        adjust(current(w).bonds, id, Math.sign(delta) * 3);
      }
    }
  }
  // Every member remembers the outcome. In large assemblies, only delegates
  // negotiate personally. A shared affiliation does not imply knowing everyone.
  const participants = [...(agents.size <= 12 ? agents : delegates)].filter(id => id !== w.player);
  function negotiate<T>(sides: T[], pair: (a: T, b: T) => void) {
    for (let i = 0; i < sides.length; i++) {
      const end = sides.length <= 12 ? sides.length : Math.min(i + 4, sides.length);
      for (let j = i + 1; j < end; j++) pair(sides[i], sides[j]);
    }
  }
  negotiate(groups, (a, b) => relate(a, b, reconcile ? 16 : -8));
  negotiate(participants, (id, other) => {
    const delta = reconcile ? 8 : -3 * e.severity;
    adjust(w.agents[id].bonds, other, delta);
    adjust(w.agents[other].bonds, id, delta);
  });
}

/** The action layer handles presence and travel. A setback leaves the incident open for a new approach. */
export function resolveIncident(w: World, id: string, resolution: Resolution, detail?: string): void {
  const e = w.events.find(x => x.id === id);
  if (!e || e.outcome) return;
  const site = w.sites[e.site];
  const pc = current(w);
  const how = w.hour >= e.deadline ? 'neglect' : resolution;
  if (how === 'profit' && !enabled(w, 'exchange')) throw new Error('本世界未开放交换。');
  if (how === 'proposal' && !detail?.trim()) throw new Error('请说明你打算怎样处理。');
  const named = how === 'proposal' && detail ? Object.keys(pc.assets)
    .filter(k => detail.includes(k) && pc.assets[k] >= 1)
    .sort((a,b) => detail.indexOf(a) - detail.indexOf(b) || b.length - a.length)[0] : undefined;
  const contribution = named ?? e.resource;
  let note = '';
  if (how !== 'neglect') {
    const giving = how === 'help' || how === 'mediate' || how === 'proposal';
    const offered = giving && contribution && (pc.assets[contribution] ?? 0) >= 1
      && !w.rules.laws.some(l => l.verb === 'give' && lawApplies(w,l,site.name)
        && !(l.exceptRole && pc.roles.includes(l.exceptRole)));
    if (offered) {
      transfer(pc.assets, site.stock, contribution, 1);
      note = '，投入 1 ' + contribution;
    }
    const trust = e.sides.reduce((n, key) => n + (w.agents[key]?.bonds[pc.id] ?? 0), 0) / Math.max(1, e.sides.length);
    const studied = w.facts.some(f => f.incident === e.id && f.actor === pc.id && f.text.startsWith('调查「'));
    const chance = bound(0.95 - 0.12 * e.severity + pc.reputation / 300 + trust / 500
      + (offered ? 0.14 : 0) + (studied ? 0.1 : 0), 0.1, 1);
    if (random(w) > chance) {
      site.pressures = bound(site.pressures + 5);
      pc.reputation = bound(pc.reputation - 2, -100);
      escalate(w, e, (detail ? '提出「' + detail + '」' : '介入') + note + '，未能说服各方', true);
      return;
    }
  }
  const labels: Record<Resolution, string> = {
    help: '支持' + (e.sides[0] ?? '当地') + '的诉求',
    oppose: '阻止' + (e.sides[0] ?? '当地') + '的计划',
    mediate: '各方接受调停', proposal: '各方采纳「' + detail + '」',
    profit: '借此获利', neglect: w.hour >= e.deadline ? '期限已过，各方自行处置' : '因无人接手而中止',
  };
  const good = how === 'mediate' || how === 'proposal';
  if (how === 'proposal' && detail && enabled(w, 'learning') && enabled(w, 'innovation')
    && !w.rules.laws.some(l => l.verb === 'teach' && lawApplies(w,l,site.name)
      && !(l.exceptRole && pc.roles.includes(l.exceptRole)))) {
    const shared = pc.knowledge.find(k => detail.includes(k) && !site.knowledge.includes(k));
    if (shared && /传授|共享|分享|教会|公开/.test(detail)) {
      site.knowledge.push(shared);
      site.tech = site.knowledge.length;
      note += '，当地掌握了「' + shared + '」';
    }
  }
  const harm = how === 'neglect' || how === 'profit';
  const change = harm ? -3 * e.severity : good ? 6 : 2;
  if (harm) {
    const key = [e.resource, w.rules.currency, ...Object.keys(site.stock)].find(k => k && site.stock[k] >= 1);
    if (key) {
      const amount = Math.min(Math.floor(site.stock[key]), e.severity + 1);
      if (how === 'profit') transfer(site.stock, pc.assets, key, amount);
      else site.stock[key] -= amount;
      note += '，' + (how === 'profit' ? '取得' : '损失') + amount + ' ' + key;
    } else if (how === 'profit') note += '，可用物资已经耗尽';
  }
  site.condition = bound(site.condition + change);
  site.pressures = bound(site.pressures - change * 2);
  if (how !== 'neglect') pc.reputation = bound(pc.reputation + (harm ? -6 : good ? 5 : 1), -100);
  respond(w, e, how);
  e.outcome = how;
  triggerMechanisms(w,'resolved',{event:e.id,site:e.site,actor:e.sides[0],target:e.sides[1],success:how!=='neglect'});
  e.detail = how === 'neglect' ? undefined : detail;
  if (w.tracked === e.id) w.tracked = undefined;
  const f = eventFact(w, e, labels[how] + note + '。' + site.name + '的状况变为 ' + site.condition + '。', how !== 'neglect');
  // A serious breakdown creates a single negotiation with a concrete source in the chronicle.
  if (harm && e.severity >= 3 && e.sides.length > 1 && !e.title.startsWith('重新协商 · ')) {
    openEvent(w, { site: e.site, title: '重新协商 · ' + e.title, sides: [...e.sides].reverse(),
      resource: e.resource, days: w.rules.calendar.daysPerMonth, cause: f.id });
  }
}

/** Death transfers a claim once. A deadline always takes precedence over an attempted extension. */
export function expireEvents(w: World): void {
  for (const e of w.events) {
    if (e.outcome) continue;
    if (w.hour >= e.deadline) {
      resolveIncident(w, e.id, 'neglect');
      continue;
    }
    const departed = e.sides.filter(id => !w.agents[id]?.alive && !w.groups[id]);
    if (!departed.length) continue;
    const remaining = e.sides.filter(id => !departed.includes(id));
    const changes = departed.map(id => {
      const heir = enabled(w, 'succession') && w.agents[id]?.family.find(k => w.agents[k]?.alive && !remaining.includes(k));
      if (heir) remaining.push(heir);
      return heir ? id + '的诉求由' + heir + '接手' : id + '退出争议';
    });
    e.sides = remaining;
    if (remaining.length) escalate(w, e, changes.join('，'));
    else {
      eventFact(w, e, changes.join('，') + '，无人再能主张原来的约定。');
      resolveIncident(w, e.id, 'neglect');
    }
  }
}

function production(w: World, s: Site) {
  if (!enabled(w, 'production') || !allowed(w, s.name, 'produce')) return;
  const m = s.economy!;
  const capacity = (0.62 + s.condition * 0.005) * (1 + Math.min(s.tech, 10) * 0.035);
  for (const [k, n] of Object.entries(s.supply)) {
    if (!n) continue;
    const demand = s.demand[k] ?? 0, stock = s.stock[k] ?? 0;
    // Producers cut idle output rather than discarding stock. Existing reserves and
    // trade are untouched. Very small output accumulates instead of rounding to zero.
    const room = Math.max(0, Math.ceil(6 * Math.max(n, demand) + 2 - stock));
    const improved = enabled(w,'innovation') && s.knowledge.some(t => m.innovations[t] === k);
    const effort = demand && stock < demand ? Math.min(0.55, 0.12 * (m.shortages[k] ?? 0)) : 0;
    const planned = n * (capacity + effort + (improved ? 0.25 : 0)) + (m.carry[k] ?? 0);
    m.carry[k] = planned - Math.floor(planned);
    const made = Math.min(room, Math.floor(planned));
    add(s.stock,k,made);
    m.produced[k] = made;
  }
}

/** A fixed route settles when its travel interval ends. Incoming goods cannot be resold on a second edge this month. */
function transport(w: World) {
  if (!enabled(w, 'exchange')) return;
  const reserves = new Map(Object.values(w.sites).map(s => [s.name, { ...s.stock }]));
  const hours = month(w);
  const merchants = new Set(Object.keys(w.sites).filter(site => allowed(w, site, 'trade') && allowed(w, site, 'move')));
  for (const road of w.rules.roads) {
    if (road.closed) continue;
    if (!merchants.has(road.from) || !merchants.has(road.to)) continue;
    if (Math.floor(w.hour / hours) % Math.ceil(road.hours / hours)) continue;
    const a = w.sites[road.from], b = w.sites[road.to];
    let room = Math.max(1, Math.floor(hours / road.hours * Math.min(a.condition, b.condition) / 100));
    for (const [from, to] of [[a, b], [b, a]]) {
      const origin = reserves.get(from.name)!, target = reserves.get(to.name)!;
      for (const [key, demand] of Object.entries(to.demand)) {
        if (key === w.rules.currency || !room) continue;
        const reserve = to.institution===reserveName(w,key) ? 3 : 2;
        const need = Math.max(0, reserve * demand - (to.stock[key] ?? 0));
        const surplus = Math.min((origin[key] ?? 0) - (from.demand[key] ?? 0), available(from, key));
        if (surplus < 1 || need <= 0) continue;
        const payment = w.rules.currency ?? Object.keys(target)
          .filter(k => k !== key && target[k] > (to.demand[k] ?? 0) && available(to,k) >= 1)
          .sort((x,y) => (from.prices[y] ?? 1) - (from.prices[x] ?? 1) || target[y] - target[x])[0];
        if (!payment) continue;
        const price = Math.max(1, Math.ceil((from.prices[key] ?? 1) / (to.prices[payment] || 1)));
        const budget = Math.min(available(to, payment), (target[payment] ?? 0) - (to.demand[payment] ?? 0));
        const qty = Math.floor(Math.min(room, need, surplus, budget / price));
        if (qty < 1) continue;
        const shortage = (to.stock[key] ?? 0) < demand;
        transfer(from.stock, to.stock, key, qty);
        transfer(to.stock, from.stock, payment, qty * price);
        add(from.economy!.exports,key,qty);
        add(to.economy!.imports,key,qty);
        add(to.economy!.exports,payment,qty * price);
        add(from.economy!.imports,payment,qty * price);
        origin[key] -= qty;
        target[payment] -= qty * price;
        room -= qty;
        if (shortage || to.pressures > 40) record(w, {
          site: to.name, text: from.name + '运来 ' + qty + ' ' + key + '，' + to.name + '付出 ' + qty * price + ' ' + payment + '。',
        });
      }
    }
  }
}

function disturbance(w: World, s: Site, reason: string, resource?: string, parties?: string[]) {
  const prior = w.events.find(e => !e.outcome && e.site === s.name && e.resource === resource && e.title === reason);
  if (prior) {
    if (prior.severity < 5 && prior.opened < w.hour) escalate(w, prior, '影响仍在扩大');
    return;
  }
  const groups = enabled(w, 'organizations') ? Object.values(w.groups).filter(g => g.territory.includes(s.name)).map(g => g.name) : [];
  const people = Object.values(w.agents).filter(a => a.alive && a.site === s.name && a.id !== w.player).map(a => a.id);
  const sides = parties ?? [...groups, ...people].slice(0, 3);
  if (!parties && sides.length < 2) {
    const linked = neighbors(w, s.name).map(r => r.name);
    const other = Object.values(w.agents).find(a => a.alive && a.id !== w.player && linked.includes(a.site));
    if (other) sides.push(other.id);
  }
  const cause = record(w, { site: s.name, text: reason + '，当地状况 ' + s.condition + '，压力 ' + s.pressures + '。', subjects: sides });
  openEvent(w, { site: s.name, title: reason, sides, resource, cause: cause.id,
    days: Math.max(2, w.rules.calendar.daysPerMonth * 2), urgent: s.pressures > 70 });
}

function consumption(w: World, s: Site) {
  if (!enabled(w, 'production') && !enabled(w, 'exchange')) return;
  let missing = '', worst = 0;
  const m = s.economy!;
  for (const [k, n] of Object.entries(s.demand)) {
    if (n <= 0) continue;
    const have = s.stock[k] ?? 0;
    m.consumed[k] = Math.min(have,n);
    m.missing[k] = Math.max(0,n-have);
    const prior = m.shortages[k] ?? 0;
    m.shortages[k] = n > have ? prior + 1 : 0;
    if (n <= have && prior >= 2) record(w,{site:s.name,text:s.name+'的'+k+'恢复供应，结束了连续 '+prior+' 个月的短缺。'});
    m.practice[k] = bound((m.practice[k] ?? 0) + (n > have ? 3 : have < 2*n ? 1 : -1),0,120);
    if ((n - have) / n > worst) { missing = k; worst = (n - have) / n; }
    s.stock[k] = Math.max(0, have - n);
  }
  s.pressures = bound(s.pressures + (missing ? Math.ceil(18 * worst) : -10));
  const before = s.condition;
  if (missing) s.condition = bound(before - Math.ceil(5 * worst));
  else if (enabled(w, 'production') && s.pressures < 50 && allowed(w, s.name, 'build')) {
    const target = Math.min(96, 78 + Math.min(s.tech,6) * 2 + (s.population > 0 ? 4 : 0));
    const material = Object.keys(s.supply).find(k => k !== w.rules.currency && available(s, k) >= 2);
    if (material && before < target) {
      s.stock[material]--;
      m.repairs[material] = 1;
      s.condition = Math.min(target,before + 4);
    } else if (before > target) s.condition--;
  }
  if (missing && s.pressures >= 35) disturbance(w, s, s.name + '的' + missing + '供应不足', missing);
  if (before >= 30 && s.condition < 30) record(w, { site: s.name, text: s.name + '的设施受损，供给和运输能力下降。' });
  if (before < 60 && s.condition >= 60) record(w, { site: s.name, text: s.name + '完成重建，生产和运输逐步恢复。' });
  if (enabled(w, 'exchange')) for (const key of Object.keys(s.prices)) {
    const coverage = ((s.stock[key] ?? 0) + 1) / ((s.demand[key] ?? 0) + 1);
    s.prices[key] = key === w.rules.currency ? 1 : bound(Math.ceil((2 + s.pressures / 12) / coverage), 1, 1000);
  }
}

function organizations(w: World, annual: boolean) {
  if (!enabled(w, 'organizations')) return;
  for (const g of Object.values(w.groups)) {
    const s = w.sites[g.site];
    g.members = g.members.filter(id => w.agents[id]?.alive);
    if (!g.members.length || g.influence <= 0) {
      for (const [k, n] of Object.entries(g.holdings)) transfer(g.holdings, s.stock, k, n);
      for (const other of Object.values(w.groups)) delete other.relations[g.name];
      delete w.groups[g.name];
      record(w, { site: g.site, text: g.name + '解散，剩余资产交还' + g.site + '。', subjects: g.members });
      continue;
    }
    const difficulty = s.pressures >= 55;
    const relief = Object.keys(g.holdings).find(k => g.holdings[k] >= 1 && (s.demand[k] ?? 0) > (s.stock[k] ?? 0));
    if (relief && allowed(w, s.name, 'give')) {
      const n = transfer(g.holdings, s.stock, relief, s.demand[relief] - (s.stock[relief] ?? 0));
      g.influence = bound(g.influence + Math.ceil(n));
    } else if (enabled(w, 'production') && allowed(w, s.name, 'produce') && !difficulty) {
      const k = Object.keys(s.supply).find(key => s.supply[key] > 0 && available(s, key) >= 3
        && (g.holdings[key] ?? 0) < 2 * (s.demand[key] ?? 0) + 4);
      if (k) transfer(s.stock, g.holdings, k, 1);
    }
    g.influence = bound(g.influence + (difficulty ? -3 : s.condition >= 60 ? 1 : -1));
    if (!annual) continue;
    if (g.influence >= 75 && allowed(w, s.name, 'move')) {
      const extension = g.territory.flatMap(t => neighbors(w, t))
        .find(edge => !g.territory.includes(edge.name) && allowed(w, edge.name, 'move'));
      if (extension) {
        g.territory.push(extension.name);
        g.influence -= 8;
        record(w, { site: extension.name, text: g.name + '把活动范围扩展到' + extension.name + '。', subjects: g.members });
      }
    } else if (g.influence < 20 && g.territory.length > 1) {
      const old = g.territory.pop()!;
      record(w, { site: old, text: g.name + '因经营困难撤出' + old + '。', subjects: g.members });
    }
  }
  if (!annual) return;
  const groups = Object.values(w.groups);
  for (const [idx, a] of groups.entries()) for (const b of groups.slice(idx + 1)) {
    const shared = a.territory.find(t => b.territory.includes(t));
    if (!shared) continue;
    const s = w.sites[shared];
    const rival = (a.relations[b.name] ?? 0) < -10 || s.pressures >= 40;
    if (!allowed(w, shared, rival ? 'compete' : 'ally')) continue;
    const before = a.relations[b.name] ?? 0;
    relate(a, b, rival ? -10 : 8);
    if (rival && a.relations[b.name] <= -20) {
      disturbance(w, s, a.name + '与' + b.name + '争夺' + shared + '的经营权', undefined, [a.name, b.name]);
    } else if (!rival && before < 15 && a.relations[b.name] >= 15) {
      a.influence = bound(a.influence + 5);
      b.influence = bound(b.influence + 5);
      record(w, { site: shared, text: a.name + '与' + b.name + '协作经营，共同维护' + shared + '。', subjects: [a.name, b.name] });
    }
  }
}

/** A local practice can be rediscovered after its last teacher has gone. Generated
 * names are derived from this world's materials, never from a genre catalogue. */
function invention(w: World, s: Site, key: string) {
  const m = s.economy!;
  if (!s.supply[key] || !allowed(w,s.name,'produce') || !enabled(w,'production')) return;
  const technique = Object.keys(m.innovations).find(t => m.innovations[t] === key)
    ?? (key.length <= 53 ? key + '·分批增产法' : '增产法·' + w.rules.resources.concat(w.rules.items).indexOf(key));
  if (s.knowledge.includes(technique)) return;
  if (!w.rules.technology.includes(technique)) w.rules.technology.push(technique);
  m.innovations[technique] = key;
  m.practice[key] = 0;
  return technique;
}

function needs(w: World, s: Site) {
  return Object.keys(s.demand).filter(k => k !== w.rules.currency && (s.economy!.practice[k] ?? 0) >= 6)
    .sort((a,b) => s.economy!.practice[b]-s.economy!.practice[a])[0];
}

function organizeSupply(w: World, s: Site) {
  const key = needs(w,s);
  if (!key || !enabled(w,'organizations') || !allowed(w,s.name,'found') || !allowed(w,s.name,'join')) return;
  const members = Object.values(w.agents).filter(a => a.id!==w.player && a.site===s.name && a.alive && !a.retired)
    .map(a=>a.id);
  const purpose = '维持'+key+'的供应';
  if (members.length < 2 || Object.values(w.groups).some(g => g.site===s.name && g.purpose===purpose)) return;
  const name = (s.name+'·'+key+'协作组').length<=64 ? s.name+'·'+key+'协作组'
    : '协作组·'+w.rules.sites.findIndex(p=>p.name===s.name)+'·'+Object.keys(s.demand).indexOf(key);
  if (w.groups[name] || w.agents[name]) return;
  const g: Group = w.groups[name] = {name,site:s.name,members,purpose,influence:35,holdings:{},relations:{},territory:[s.name]};
  for (const id of members) {
    const a=w.agents[id];
    if (allowed(w,s.name,'give') && a.assets[key]>=2) transfer(a.assets,g.holdings,key,1);
    rememberEvent(w,a,'为'+purpose+'发起了'+name+'。');
  }
  record(w,{site:s.name,subjects:members,text:members.join('、')+'为'+purpose+'成立了'+name+'。'});
}

function knowledge(w: World, s: Site, previous: Map<string, string[]>) {
  if (!enabled(w, 'innovation')) return;
  const m = s.economy!;
  const before = s.tech;
  let text = '';
  if (s.condition < 25 && s.pressures >= 65 && s.knowledge.length) {
    const forgotten = s.knowledge.pop()!;
    if (!m.lost.includes(forgotten)) m.lost.push(forgotten);
    text = s.name + '的知识传承中断，失去了「' + forgotten + '」。';
  } else if (s.condition >= 40 && allowed(w, s.name, 'learn')) {
    const need = needs(w,s);
    const learned = (k: string, origin: string) => {
      const recovered = m.lost.includes(k);
      m.lost = m.lost.filter(t=>t!==k);
      s.knowledge.push(k);
      text = origin + (recovered ? '重新掌握' : '掌握') + '了「'+k+'」。';
    };
    if (enabled(w, 'learning')) {
      for (const edge of neighbors(w, s.name)) {
        if (edge.hours > year(w) || !allowed(w, edge.name, 'teach')) continue;
        const k = previous.get(edge.name)?.find(item => !s.knowledge.includes(item));
        if (!k) continue;
        const technique = w.sites[edge.name].economy?.innovations[k];
        if (technique) m.innovations[k] = technique;
        learned(k, s.name+'经'+edge.name+'传授，');
        break;
      }
    }
    if (!text && need && allowed(w,s.name,'create')) {
      const method = invention(w,s,need);
      if (method) learned(method, s.name+'因'+need+'紧缺而改良工序，');
    }
    if (!text && s.condition >= 80 && s.pressures <= 20 && allowed(w, s.name, 'create')) {
      const k = [...m.lost,...w.rules.technology].find(item => !s.knowledge.includes(item)
        && (!Object.values(w.sites).some(x=>x.economy?.innovations[item]) || m.lost.includes(item)));
      if (k) learned(k,s.name);
    }
  }
  if (!text) return;
  s.tech = s.knowledge.length;
  for (const ability of w.rules.abilities) {
    if (before < ability.minimumTech && ability.minimumTech <= s.tech) text += '此地已具备使用「' + ability.name + '」的技术条件。';
    if (before >= ability.minimumTech && ability.minimumTech > s.tech) text += '此地暂时无法使用「' + ability.name + '」。';
  }
  record(w, { site: s.name, text });
}

function reserveName(w: World, key: string) {
  return key.length <= 57 ? key + '·互济储备制' : '互济储备制·'+w.rules.resources.concat(w.rules.items).indexOf(key);
}

function institutions(w: World, s: Site) {
  if (!enabled(w, 'innovation') || !allowed(w, s.name, 'create')) return;
  const choices = w.rules.institutions;
  const m = s.economy!;
  const key = needs(w,s);
  if (key && (m.shortages[key] ?? 0) >= 2 && choices.length < 2) {
    const name = reserveName(w,key);
    if (!choices.includes(name)) choices.push(name);
  }
  if (!choices.length) return;
  const currentIndex = choices.indexOf(s.institution);
  // A prolonged crisis can force a different arrangement. A prosperous, connected site
  // may later adopt a neighboring institution that works under similar conditions.
  const candidate = (s.pressures >= 70 && s.condition < 35) || (key && m.shortages[key] >= 2 && !s.institution)
    ? choices[(currentIndex + 1) % choices.length]
    : neighbors(w, s.name).map(edge => w.sites[edge.name])
      .find(other => other.condition > s.condition + 25 && other.pressures < 15 && other.institution)?.institution;
  if (!candidate || candidate === s.institution) return;
  const incumbents = enabled(w,'organizations') ? Object.values(w.groups).filter(g => g.site === s.name && g.influence >= 55) : [];
  const strength = incumbents.reduce((n,g)=>n+g.influence/3,0);
  if (strength && (m.resistance[candidate] ?? 0) < strength && s.pressures < 95) {
    add(m.resistance,candidate,20);
    record(w,{site:s.name,text:incumbents.map(g=>g.name).join('、')+'反对推行「'+candidate+'」，当地沿用旧制。'});
    return;
  }
  m.resistance[candidate] = 0;
  s.institution = candidate;
  s.pressures = bound(s.pressures - 15);
  record(w, { site: s.name, text: s.name + '改行「' + candidate + '」，内部压力暂时缓和。' });
}

function environment(w: World, s: Site) {
  if (!enabled(w, 'environment')) return;
  const roll = random(w);
  if (roll < 0.12) {
    s.condition = bound(s.condition - 12);
    s.pressures = bound(s.pressures + 15);
    disturbance(w, s, s.name + '的' + s.terrain + '环境恶化');
  } else if (roll > 0.85 && s.condition < 90) {
    s.condition = bound(s.condition + 7);
    s.pressures = bound(s.pressures - 6);
    record(w, { site: s.name, text: s.name + '的' + s.terrain + '环境逐渐恢复。' });
  }
}

function migration(w: World) {
  const moved = new Set<string>();
  for (const s of Object.values(w.sites)) {
    if (moved.has(s.name) || !s.population || s.pressures < 50 || !allowed(w, s.name, 'move')) continue;
    const dst = neighbors(w, s.name).filter(edge => edge.hours <= year(w)).map(edge => w.sites[edge.name])
      .find(other => other.pressures + 25 < s.pressures && other.condition > s.condition && allowed(w, other.name, 'move'));
    if (!dst) continue;
    const count = Math.ceil(s.population / 5);
    s.population -= count;
    dst.population += count;
    moved.add(dst.name);
    dst.pressures = bound(dst.pressures + Math.min(10, count));
    record(w, { site: dst.name, text: s.name + '有 ' + count + ' 名' + w.rules.terms.actor + '迁往' + dst.name + '。' });
  }
}

/** Mutates a simulation snapshot at a month boundary. No wall clock or external random source. */
export function monthlySociety(w: World): void {
  // Settle claims before any new shortage can escalate an incident due at this very boundary.
  const sites = Object.values(w.sites);
  for (const s of sites) beginMonth(w, s);
  expireEvents(w);
  const annual = w.hour > 0 && w.hour % year(w) === 0;
  for (const s of sites) production(w, s);
  organizations(w, annual);
  transport(w);
  for (const s of sites) {
    consumption(w, s);
    closeMonth(s);
    s.lastSim = w.hour;
  }
  if (!annual) return;
  const previous = new Map(sites.map(s => [s.name, [...s.knowledge]]));
  for (const s of sites) {
    environment(w, s);
    organizeSupply(w,s);
    institutions(w, s);
    knowledge(w, s, previous);
  }
  if (enabled(w, 'environment')) migration(w);
}
