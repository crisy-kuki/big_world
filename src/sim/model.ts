import type { LifePolicy, LifeState } from './lifePolicy';
import type { MemoryEntry, HistoryEntry, Pledge, Strategy } from './memory';

/** All times in a running world are absolute hours. Names in a rule book are stable local keys. */
export const features = ['learning','production','exchange','organizations','family','birth','aging','death',
  'innovation','environment','messaging','succession','rebirth','crossing','parallel'] as const;
export type Feature = typeof features[number];
export const verbs = ['move','inspect','talk','give','trade','produce','train','learn','adopt','drop','create',
  'found','join','leave','ally','compete','help','oppose','mediate','profit','use','build','teach','bond','wait'] as const;
export type Verb = typeof verbs[number];
export interface Intent { verb: Verb; target?: string; item?: string; amount?: number; detail?: string }
export type Values = Record<string,number>;
export interface Origin {
  name: string; species: string; site: string; age: number; traits: string[];
  desire: string; fear: string; boundary: string; secret: string;
  attributes: Values; skills: Values; assets: Values; roles: string[]; knowledge: string[];
}
export interface Place {
  name: string; terrain: string; stock: Values; supply: Values; demand: Values;
  condition: number; knowledge: string[]; institution: string; population?: number;
}
export interface RuleBook {
  mechanisms?: import('./mechanismSchema').Mechanism[];
  lifePolicy?: LifePolicy;
  version: 1|2; refs?:Record<string,string>; title: string; description: string; terms: { actor: string; site: string; group: string; cycle: string; medium: string };
  calendar: { hoursPerDay: number; daysPerMonth: number; monthsPerYear: number; firstCycle?:number };
  features: Feature[];
  species: {name: string; lifespan?: number; maturity?: number; habitats?: string[]; abilities: string[]}[];
  attributes: string[]; skills: string[]; resources: string[]; items: string[]; currency?: string;
  roles: {name: string; skill?: string; level: number; output?: string; bonus: number}[];
  recipes: {name: string; inputs: Values; outputs: Values; skill?: string; role?: string; knowledge?: string; terrain?: string; hours: number}[];
  abilities: {name: string; cost: Values; effects: Values; skill?: string; hours: number; minimumTech: number}[];
  laws: {verb: Verb; site?: string; institution?:string; exceptRole?: string; reason: string}[];
  technology: string[]; institutions: string[];
  sites: Place[]; roads: {from: string; to: string; hours: number; closed?:boolean}[];
  actors: Origin[]; groups: {name: string; site: string; members: string[]; purpose: string}[];
  tensions: {title: string; site: string; sides: string[]; resource?: string; days: number}[];
  signal: {hoursPerHop: number; distortion: number};
}
export interface Objective {
  id: string; title: string; verb?: Verb; target?: string; required: number; progress: number;
  complete: boolean; inheritedFrom?: string; evidence: string[];
}
export interface Agent extends Origin {
  recollections?: MemoryEntry[]; memoryTimes?: number[]; strategy?: Strategy; life?: LifeState;
  id: string; born: number; alive: boolean; retired: boolean; reputation: number;
  bonds: Values; family: string[]; partner?: string; memories: string[]; known: string[]; hearsay?:Record<string,string>;
  goal: string; plan: string; nextPlan: number; lastContact: number; lastSim: number; objectives: Objective[];
}
export interface Site extends Place {
  economy?: import('./society').Economy;
  prices: Values; tech: number; population: number; pressures: number; lastSim: number;
}
export interface Group {name: string; site: string; members: string[]; purpose: string; influence: number; relations: Values; holdings: Values; territory: string[]}
export type Resolution = 'help'|'oppose'|'mediate'|'profit'|'neglect'|'proposal';
export interface Incident {
  id: string; title: string; site: string; sides: string[]; resource?: string;
  opened: number; deadline: number; severity: number; cause?: string; outcome?: Resolution;
  detail?: string; urgent: boolean;
}
export interface Fact {
  id: string; at: number; site: string; text: string; actor?: string; subjects: string[];
  source?: string; incident?: string; personal: boolean; witnesses: string[];
}
export interface Report {fact: string; at: number; text: string; via: string; confirmed: boolean}
export interface World {
  suspended?:{queue?:import('./queue').ActionQueue;paused:NonNullable<World['paused']>};
  classic?: import('../data/classicState').ClassicState;
  mechanismState?: import('./mechanismSchema').MechanismState;
  promises?: Pledge[]; archive?: HistoryEntry[]; historyBoundary?: number;
  version: 1|2; queue?:import('./queue').ActionQueue; rules: RuleBook; rng: number; seq: number; hour: number; generation: number; player: string;
  agents: Record<string,Agent>; sites: Record<string,Site>; groups: Record<string,Group>;
  events: Incident[]; facts: Fact[]; reports: Report[]; tracked?: string; contacts: string[];
  visits: Record<string,{at: number; condition: number; stock: Values; tech: number; population: number; institution: string}>;
  paused?: {remaining: number; event: string; goals?: string[]}; ignored: string[];
  lineage: {id:string; at:number; successor:string; died:boolean}[];
  arrivals: {fact: string; site: string; at: number; hops: number}[];
  journey?: {to:string; end:number}; pastWorlds: string[];
}
export const period = (w:World) => w.rules.calendar.hoursPerDay;
export const month = (w:World) => period(w) * w.rules.calendar.daysPerMonth;
export const year = (w:World) => month(w) * w.rules.calendar.monthsPerYear;
export const cycleAt = (w:World,hour=w.hour) => (w.rules.calendar.firstCycle??1)+Math.floor(hour/year(w));
export const enabled = (w:World, f:Feature) => w.rules.features.includes(f);
export const current = (w:World) => w.agents[w.player];
export const startingEvents = (b:RuleBook) => b.features.includes('organizations') ? b.tensions :
  b.tensions.filter(t=>t.sides.every(id=>b.actors.some(a=>a.name===id)));
export function lawApplies(w:World,law:RuleBook['laws'][number],site:string) {
  return (!law.site || law.site===site) && (!law.institution || law.institution===w.sites[site].institution);
}
export const neighbors = (w:World, site:string) => w.rules.roads.filter(r => !r.closed && (r.from === site || r.to === site))
  .map(r => ({name: r.from === site ? r.to : r.from, hours: r.hours}));
export function random(w:World) {
  w.rng = (Math.imul(1664525, w.rng) + 1013904223) >>> 0;
  return w.rng / 4294967296;
}
export const uid = (w:World, prefix:string) => prefix + (++w.seq);
