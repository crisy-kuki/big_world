import { current, enabled, lawApplies, period, uid, type Agent, type Verb, type World } from './model';
import { openEvent, record } from './history';
import { lastEncounter, rememberEvent, type Pledge } from './memory';

const bound = (n: number) => Math.max(-100, Math.min(100, n));
const allowed = (w: World, a: Agent, verb: Verb) => !w.rules.laws.some(l => l.verb === verb
  && lawApplies(w, l, a.site) && !(l.exceptRole && a.roles.includes(l.exceptRole)));
const learns = (a: Agent, trait: string) => {
  if (!a.traits.includes(trait)) a.traits.push(trait);
};
function adjust(a: Agent, b: Agent, scale: number) {
  a.bonds[b.id] = bound((a.bonds[b.id] ?? 0) + scale);
}

export function pledge(w: World, from: Agent, to: Agent, item: string, amount = 1, days = w.rules.calendar.daysPerMonth): Pledge {
  if (!from.alive || !to.alive || from.id === to.id || from.site !== to.site || w.agents[from.id] !== from
    || w.agents[to.id] !== to || !allowed(w, from, 'talk') || !allowed(w, to, 'talk') || !allowed(w, from, 'give')) {
    throw new Error('约定需要双方当面同意，且当地允许交谈和赠予。');
  }
  if (![...w.rules.resources, ...w.rules.items].includes(item) || !Number.isSafeInteger(amount) || amount < 1
    || !Number.isSafeInteger(days) || days < 1 || !Number.isSafeInteger(w.hour + days * period(w))) {
    throw new Error('请指定世界中存在的物品、正整数数量及有效期限。');
  }
  if (w.promises?.some(p => p.from === from.id && p.to === to.id && p.state === 'open')) throw new Error('与对方还有未完成的约定。');
  const prior = lastEncounter(to, from.id);
  const text = from.name + '向' + to.name + '承诺在 ' + days + ' 日内交付 ' + item + ' × ' + amount + '。';
  const cause = record(w, { actor: from.id, subjects: [to.id], site: from.site, text, source: prior?.source });
  const p: Pledge = { id: uid(w, 'p'), from: from.id, to: to.id, item, amount, site: from.site,
    opened: w.hour, due: w.hour + days * period(w), source: cause.id, state: 'open' };
  (w.promises ??= []).push(p);
  rememberEvent(w, from, text, to.id, cause.id, 'promise');
  rememberEvent(w, to, text, from.id, cause.id, 'promise');
  if (from.id === w.player && !w.contacts.includes(to.id)) w.contacts.push(to.id);
  return p;
}

function resolve(w: World, p: Pledge, state: Exclude<Pledge['state'], 'open'>, payer?: Agent) {
  if (p.state !== 'open') throw new Error('约定已经结清。');
  const from = w.agents[p.from], to = w.agents[p.to];
  const donor = payer ?? from;
  if (state === 'kept') {
    if (w.hour >= p.due || !donor.alive || !to.alive || donor.site !== to.site || donor.id === to.id
      || !allowed(w, donor, 'give') || (donor.assets[p.item] ?? 0) < p.amount
      || (to.assets[p.item] ?? 0) + p.amount > Number.MAX_SAFE_INTEGER) throw new Error('交付需要如期当面进行，且持有足量物品并允许赠予。');
    donor.assets[p.item] -= p.amount;
    to.assets[p.item] = (to.assets[p.item] ?? 0) + p.amount;
  }
  const kept = state === 'kept';
  const text = (payer ? donor.name + '代' : '') + from.name + (kept ? '向' + to.name + '履约'
    : state === 'broken' ? '对' + to.name + '失约' : '与' + to.name + '的约定终止') + ' · ' + p.item + ' × ' + p.amount;
  p.state = state;
  const f = record(w, { actor: donor.id, site: donor.site, subjects: [...new Set([from.id, to.id])],
    text, source: p.source, personal: donor.id === w.player || (to.id === w.player && to.site === donor.site) });
  p.result = f.id;
  if (state === 'cancelled') return;
  adjust(to, from, kept ? (payer ? 2 : 12) : -28);
  adjust(from, to, kept ? 5 : -6);
  from.reputation = bound(from.reputation + (kept ? (payer ? 0 : 3) : -8));
  if (payer) {
    adjust(to, donor, 12);
    adjust(from, donor, 8);
    rememberEvent(w, donor, text, from.id, f.id, 'favor');
  }
  rememberEvent(w, from, text, to.id, f.id, kept ? 'favor' : 'grudge');
  rememberEvent(w, to, text, from.id, f.id, kept ? 'favor' : 'grudge');
  if (kept) learns(donor, '守信');
  else {
    learns(to, '谨慎');
    if (to.strategy) to.strategy.review = w.hour;
    if (enabled(w, 'messaging') && allowed(w, to, 'talk') && allowed(w, to, 'compete') && !/不争|不报复/.test(to.boundary)) {
      openEvent(w, { title: to.name + '追问' + from.name + '失约的缘由', site: to.site,
        sides: [to.id, from.id], resource: p.item, days: Math.max(2, w.rules.calendar.daysPerMonth), cause: f.id,
        urgent: from.id === w.player || to.id === w.player });
    }
  }
}

export function respondToPledge(w: World, id: string, action: 'keep' | 'break' | 'assist') {
  const p = w.promises?.find(x => x.id === id);
  const actor = current(w);
  if (!p || !actor.alive || w.hour >= p.due || w.journey) throw new Error('目前无法回应这份约定。');
  if (action === 'assist') {
    if (p.to === actor.id || p.from === actor.id || actor.site !== w.agents[p.from]?.site
      || !allowed(w, actor, 'help') || !w.reports.some(r => r.fact === p.source && r.confirmed)) throw new Error('只能协助已核实且双方在场的约定。');
    resolve(w, p, 'kept', actor);
  } else {
    if (p.from !== actor.id) throw new Error('无法替他人决定是否守约。');
    resolve(w, p, action === 'keep' ? 'kept' : 'broken');
  }
}

/** NPCs may reconsider when circumstances or trust deteriorate. The player always chooses explicitly. */
export function settlePromises(w: World) {
  for (const p of w.promises ?? []) {
    if (p.state !== 'open') continue;
    const a = w.agents[p.from], b = w.agents[p.to];
    if (!a?.alive || !b?.alive) {
      if (w.player !== a.id && w.player !== b.id) resolve(w, p, 'cancelled');
      continue;
    }
    if (w.hour >= p.due) { resolve(w, p, 'broken'); continue; }
    if (a.id === w.player || a.retired || p.opened === w.hour) continue;
    const untrustworthy = /狡猾|欺诈|自私|反复/.test(a.traits.join('')) || (a.bonds[b.id] ?? 0) <= -35;
    if (untrustworthy && !/失信|不欺|守约/.test(a.boundary)) {
      resolve(w, p, 'broken');
    } else if (a.site === b.site && allowed(w, a, 'give') && (a.assets[p.item] ?? 0) >= p.amount
      && (b.assets[p.item] ?? 0) + p.amount <= Number.MAX_SAFE_INTEGER) {
      resolve(w, p, 'kept');
    } else {
      a.goal = '备齐' + p.item + '交给' + b.name;
      if (a.strategy?.steps.at(-1) !== 'deliver') a.strategy = {
        goal: a.goal, reason: '履行约定', target: b.id, evidence: p.source, item: p.item,
        steps: [a.site === b.site ? 'trade' : 'move', 'work', 'deliver'], index: 0, review: p.due, attempts: 0,
      };
    }
  }
}
