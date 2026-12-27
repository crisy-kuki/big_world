import { enabled, lawApplies, period, random, uid, year, type Agent, type Values, type World } from './model';
import { record } from './history';
import { rememberEvent } from './memory';
import { agentFrom } from './start';

interface LifeSettings {
  reproduction?: 'pair' | 'solo' | 'both' | 'none';
  intervalDays?: number;
  minimumCondition?: number;
  maxOffspring?: number;
  cost?: Values;
  probability?: number;
  maxParentAge?: number;
  maxAge?: number;
  lifespanVariation?: number;
  annualHazard?: number;
}
export interface LifePolicy extends LifeSettings {
  compatibility?: [string, string][];
  populationLimit?: number;
  forbiddenKinship?: boolean;
  bySpecies?: Record<string, LifeSettings>;
}
export interface LifeState {
  limit?: number; lastBirth?: number; attempted?: number; children?: string[]; parents?: string[];
}

function settings(w: World, a: Agent): LifeSettings {
  const policy = w.rules.lifePolicy;
  const specific = policy?.bySpecies?.[a.species];
  return specific ? { ...policy, ...specific } : policy ?? {};
}

export function adult(w: World, a: Agent) {
  return a.age >= (w.rules.species.find(s => s.name === a.species)?.maturity ?? 0);
}

function suitable(w: World, a: Agent) {
  const habitats = w.rules.species.find(s => s.name === a.species)?.habitats;
  return a.alive && adult(w, a) && (!habitats?.length || habitats.includes(w.sites[a.site].terrain))
    && !w.rules.laws.some(l => l.verb === 'bond' && lawApplies(w, l, a.site)
      && !(l.exceptRole && a.roles.includes(l.exceptRole)));
}

function compatible(w: World, a: Agent, b: Agent) {
  const pairs = w.rules.lifePolicy?.compatibility;
  return pairs ? pairs.some(([x, y]) => (x === a.species && y === b.species)
    || (y === a.species && x === b.species)) : a.species === b.species;
}

export function canPartner(w: World, a: Agent, b: Agent): boolean {
  if (!enabled(w, 'family') || a.id === b.id || a.site !== b.site || a.partner || b.partner
    || !suitable(w, a) || !suitable(w, b) || !compatible(w, a, b)) return false;
  if (w.rules.lifePolicy?.forbiddenKinship !== false &&
    (a.family.includes(b.id) || b.family.includes(a.id) || a.family.some(id => b.family.includes(id)))) return false;
  return ![a, b].some(x => /不结伴|不成家|独身/.test(x.boundary));
}

/** Variation is sampled once per life. Accidents use a separate yearly check, including for ageless species. */
export function ageAndMortality(w: World, a: Agent, annual: boolean) {
  if (enabled(w, 'aging')) a.age = Math.max(0, Math.floor((w.hour - a.born) / year(w)));
  if (!enabled(w, 'death')) return;
  const policy = settings(w, a);
  const kind = w.rules.species.find(s => s.name === a.species);
  let limit = policy.maxAge ?? kind?.lifespan;
  if (limit !== undefined && policy.lifespanVariation) {
    const life = a.life ??= {};
    const range = policy.lifespanVariation;
    limit = life.limit ??= Math.max(1, limit + Math.floor(random(w) * (2 * range + 1)) - range);
  }
  const expired = limit !== undefined && a.age >= limit;
  if (!expired && !(annual && policy.annualHazard && random(w) < policy.annualHazard)) return;
  a.alive = false;
  const partner = a.partner && w.agents[a.partner];
  if (partner && partner.partner === a.id) delete partner.partner;
  delete a.partner;
  const f = record(w, { actor: a.id, site: a.site, subjects: [...a.family],
    text: a.name + (expired ? '寿终' : '因意外离世') + '于' + a.site + '，历经 ' + a.age + ' ' + w.rules.terms.cycle + '。' });
  for (const id of a.family) {
    const relative = w.agents[id];
    if (relative?.alive && relative.site === a.site) rememberEvent(w, relative, f.text, a.id, f.id, 'family');
  }
}

function accepts(w: World, a: Agent, pair: boolean, policy: LifeSettings) {
  const mode = policy.reproduction ?? 'pair';
  if (mode !== 'both' && mode !== (pair ? 'pair' : 'solo')) return false;
  if (!suitable(w, a) || /不育|不生育|不要后代/.test(a.boundary)) return false;
  if (policy.maxParentAge !== undefined && a.age > policy.maxParentAge) return false;
  if (w.sites[a.site].condition < (policy.minimumCondition ?? 35)) return false;
  const last = a.life?.lastBirth ?? a.born;
  const interval = policy.intervalDays ? policy.intervalDays * period(w) : year(w);
  if (w.hour - last < interval || (a.life?.children?.length ?? 0) >= (policy.maxOffspring ?? 2)) return false;
  if (a.life?.attempted !== undefined && w.hour - a.life.attempted < interval) return false;
  return Object.entries(policy.cost ?? {}).every(([k, amount]) => (a.assets[k] ?? 0) >= amount);
}

/** Both parents consent, meet their own species' conditions, and pay only on success. */
export function tryBirth(w: World, a: Agent, b?: Agent, population?: number): Agent | undefined {
  if (!enabled(w, 'birth') || a.retired || b?.retired) return;
  const cap = w.rules.lifePolicy?.populationLimit;
  if (cap && (population ?? Object.values(w.agents).filter(x => x.alive).length) >= cap) return;
  if (b && (!enabled(w, 'family') || a.id === b.id || a.site !== b.site || a.partner !== b.id
    || b.partner !== a.id || !compatible(w, a, b))) return;
  const parents = b ? [a, b] : [a];
  const policies = parents.map(p => settings(w, p));
  if (!parents.every((p, i) => accepts(w, p, !!b, policies[i]))) return;
  for (const p of parents) (p.life ??= {}).attempted = w.hour;
  const chance = Math.min(...policies.map(p => p.probability ?? 1));
  if (chance < 1 && random(w) >= chance) return;
  let name: string;
  do { name = a.name.slice(0, 40) + '·' + uid(w, ''); } while (w.agents[name] || w.groups[name]);
  const parent = b && random(w) < 0.5 ? b : a;
  const child = agentFrom(w, {
    name, site: a.site, species: parent.species, age: 0,
    traits: [...new Set(parents.flatMap(p => p.traits.slice(0, 1)))],
    desire: parent.desire, fear: parent.fear, boundary: parent.boundary, secret: '',
    attributes: Object.fromEntries(w.rules.attributes.map(k =>
      [k, Math.round(parents.reduce((n, p) => n + (p.attributes[k] ?? 0), 0) / parents.length)])),
    skills: {}, assets: {}, roles: [], knowledge: [],
  });
  w.agents[name] = child;
  child.life = { parents: parents.map(p => p.id) };
  const text = parents.map(p => p.name).join('与') + '迎来了后代' + name + '。';
  const f = record(w, { actor: a.id, subjects: b ? [b.id, name] : [name], site: a.site, text });
  for (const [i, p] of parents.entries()) {
    for (const [k, n] of Object.entries(policies[i].cost ?? {})) p.assets[k] = (p.assets[k] ?? 0) - n;
    const life = p.life ??= {};
    life.lastBirth = w.hour;
    (life.children ??= []).push(name);
    if (enabled(w, 'family')) {
      p.family.push(name);
      child.family.push(p.id);
      p.bonds[name] = child.bonds[p.id] = 65;
    }
    rememberEvent(w, p, text, name, f.id, 'family');
  }
  return child;
}

/** Legacy books check once per cycle. An explicit interval may enable shorter cycles. */
export function birthTurn(w: World, a: Agent, annual: boolean, population: number) {
  if (!enabled(w, 'birth')) return;
  const policy = settings(w, a);
  if (!annual && !policy.intervalDays) return;
  const partner = a.partner ? w.agents[a.partner] : undefined;
  if (partner && policy.reproduction !== 'solo') {
    if (a.id < partner.id) return tryBirth(w, a, partner, population);
    return;
  }
  if (policy.reproduction === 'solo' || policy.reproduction === 'both') return tryBirth(w, a, undefined, population);
}
