import { current, cycleAt, year, type Agent, type World } from './model';

export type MemoryKind = 'favor' | 'grudge' | 'family' | 'promise' | 'meeting' | 'news';
export interface MemoryEntry {
  at: number; site: string; text: string; kind: MemoryKind; other?: string; source?: string; count: number;
}
export interface HistoryEntry {
  at: number; text: string; via: string; confirmed: boolean; people: string[]; count: number;
  site?: string; fact?: string; source?: string;
}
export interface Pledge {
  id: string; from: string; to: string; site: string; item: string; amount: number;
  opened: number; due: number; source: string; inheritedFrom?: string;
  state: 'open' | 'kept' | 'broken' | 'cancelled'; result?: string;
}
export type Step = 'study' | 'work' | 'trade' | 'cooperate' | 'compete' | 'move' | 'listen' | 'deliver';
export interface Strategy {
  goal: string; reason: string; steps: Step[]; index: number; review: number; attempts: number;
  target?: string; evidence?: string; item?: string;
}

function kindOf(text: string): MemoryKind | undefined {
  if (/背约|失约|失信|反目|报复|损害|欺骗|背叛|结怨/.test(text)) return 'grudge';
  if (/守约|履约|维护了|救助|赠|传授|援助|帮过|恩情/.test(text)) return 'favor';
  if (/结伴|共组家庭|后代|亲人|生命尽头|交棒/.test(text)) return 'family';
  if (/承诺|约定|许诺/.test(text)) return 'promise';
  return undefined;
}

function note(a: Agent, text: string, at: number, other?: string, source?: string, kind?: MemoryKind) {
  if (!text) return;
  if (a.memories.at(-1) !== text) {
    const times = a.memoryTimes ??= a.memories.map(() => at);
    a.memories.push(text);
    times.push(at);
    if (a.memories.length > 32) a.memories.splice(0, a.memories.length - 32);
    if (times.length > a.memories.length) times.splice(0, times.length - a.memories.length);
  }
  const category = kind ?? kindOf(text) ?? (other ? 'meeting' : undefined);
  if (!category || text.includes('的秘密 · ')) return;
  const who = other ?? [...a.family, ...Object.keys(a.bonds)].find(id => text.includes(id));
  const entries = a.recollections ??= [];
  const prior = entries.findIndex(m => m.kind === category && m.other === who);
  const count = prior < 0 ? 1 : entries.splice(prior, 1)[0].count + 1;
  entries.push({ at, site: a.site, text, kind: category, other: who, source, count });
}

/** Recent details fade. Per-person favors, grievances and kinship are retained independently. */
export function remember(a: Agent, text: string): void {
  note(a, text, a.lastSim);
}

export function rememberEvent(w: World, a: Agent, text: string, other?: string, source?: string, kind?: MemoryKind): void {
  note(a, text, w.hour, other, source, kind);
}

export function forgetDetails(w: World, a: Agent): void {
  if (!a.memoryTimes?.length) return;
  const threshold = w.hour - 2 * year(w);
  let n = 0;
  while (n < a.memoryTimes.length && a.memoryTimes[n] < threshold) n++;
  if (n) {
    a.memoryTimes.splice(0, n);
    a.memories.splice(0, n);
  }
}

export function lastEncounter(a: Agent, id: string) {
  let recent: MemoryEntry | undefined;
  for (let i = (a.recollections?.length ?? 0) - 1; i >= 0; i--) {
    const m = a.recollections![i];
    if (m.other !== id) continue;
    if (m.kind !== 'meeting' && m.kind !== 'news') return m;
    recent ??= m;
  }
  return recent;
}

/** Only the player's actual report can enter the searchable archive. A rumor carries no hidden metadata. */
function reported(w: World): HistoryEntry[] {
  const facts = new Map(w.facts.map(f => [f.id, f]));
  return w.reports.map(r => {
    const f = r.confirmed ? facts.get(r.fact) : undefined;
    return {
      at: f?.at ?? r.at, via: r.via, text: r.text, confirmed: r.confirmed, count: 1,
      people: f ? [...new Set([...(f.actor ? [f.actor] : []), ...f.subjects])] : [],
      site: f?.site, fact: r.fact, source: f?.source,
    };
  });
}

export interface HistoryFilter { person?: string; site?: string; from?: number; to?: number; query?: string }
export function searchHistory(w: World, filter: HistoryFilter = {}): HistoryEntry[] {
  const detail: HistoryEntry[] = (current(w).recollections ?? []).map(m => ({
    at: m.at, site: m.site, people: [w.player, ...(m.other ? [m.other] : [])],
    text: m.text, via: '个人记忆', confirmed: true, count: m.count, source: m.source,
  }));
  const term = filter.query?.trim().toLocaleLowerCase();
  return [...w.archive ?? [], ...reported(w), ...detail].filter(r =>
    (!filter.person || r.people.includes(filter.person)) && (!filter.site || r.site === filter.site)
    && (filter.from === undefined || r.at >= filter.from) && (filter.to === undefined || r.at <= filter.to)
    && (!term || (r.text + r.via).toLocaleLowerCase().includes(term))).sort((a, b) => b.at - a.at);
}

export function inheritMemory(w: World, old: Agent, next: Agent) {
  for (const p of w.promises ?? []) {
    if (p.state !== 'open' || (p.from !== old.id && p.to !== old.id)) continue;
    p.inheritedFrom ??= old.id;
    if (p.from === old.id) p.from = next.id;
    if (p.to === old.id) p.to = next.id;
    if (p.from === p.to) p.state = 'cancelled';
    const other = p.from === next.id ? p.to : p.from;
    rememberEvent(w, next, '接续' + old.name + '的约定 · ' + p.item + ' × ' + p.amount, other, p.source, 'promise');
  }
  for (const m of old.recollections ?? []) {
    if (!m.other || m.other === next.id || m.kind === 'meeting' || m.kind === 'news') continue;
    if (!next.recollections?.some(n => n.other === m.other && n.kind === m.kind)) {
      // Summarize the inherited account; never pass a private conversation off as a direct observation.
      const label = { favor: '受过帮助', grudge: '有过嫌隙', family: '有亲缘往来', promise: '订过约定' }[m.kind];
      rememberEvent(w, next, old.name + '留下的记录 · 与' + m.other + label, m.other, m.source, m.kind);
    }
  }
  if (w.archive) for (const row of w.archive) {
    if (!row.confirmed) continue;
    row.confirmed = false;
    row.via = old.name + '留下的记录 · ' + row.via;
  }
}

/** Keep the complete causal closure for unresolved events, pending deliveries and evidence.
 * Closed routine reports collapse by cycle, site, participants and source of the news. */
export function archiveHistory(w: World): void {
  if (w.facts.length < Math.max(2400, (w.historyBoundary ?? 0) + 1000)) return;
  const keep = new Set(w.arrivals.map(a => a.fact));
  for (const future of w.mechanismState?.pending ?? []) if (future.source) keep.add(future.source);
  if (w.queue?.flight) keep.add(w.queue.flight.fact);
  if (w.suspended?.queue?.flight) keep.add(w.suspended.queue.flight.fact);
  const important = new Set([w.player, ...w.contacts, ...current(w).family]);
  const open = new Set<string>();
  for (const e of w.events) if (!e.outcome || e.id === w.paused?.event || e.id === w.suspended?.paused.event || e.id === w.tracked) {
    open.add(e.id);
    if (e.cause) keep.add(e.cause);
  }
  for (const p of w.promises ?? []) if (p.state === 'open') keep.add(p.source);
  for (const a of Object.values(w.agents)) {
    for (const g of a.objectives) for (const fid of g.evidence) keep.add(fid);
    if (a.strategy?.evidence) keep.add(a.strategy.evidence);
    for (const m of a.recollections ?? []) if (m.source && m.kind !== 'meeting' && m.kind !== 'news'
      && (important.has(a.id) || m.other === w.player)) keep.add(m.source);
  }
  const facts = new Map(w.facts.map(f => [f.id, f]));
  for (const f of w.facts.slice(-1200)) keep.add(f.id);
  for (const f of w.facts.filter(f => f.personal || f.incident).slice(-160)) keep.add(f.id);
  for (const f of w.facts) if (f.incident && open.has(f.incident)) keep.add(f.id);
  for (const id of keep) {
    const f = facts.get(id);
    if (f?.source) keep.add(f.source);
  }
  const archive = new Map<string, HistoryEntry>();
  for (const r of reported(w)) {
    if (r.fact && keep.has(r.fact)) continue;
    const key = JSON.stringify([cycleAt(w, r.at), r.site, r.people, r.via, r.confirmed, kindOf(r.text)]);
    const prior = archive.get(key);
    if (prior) r.count += prior.count;
    archive.set(key, r);
  }
  (w.archive ??= []).push(...archive.values());
  w.facts = w.facts.filter(f => keep.has(f.id));
  w.historyBoundary = w.facts.length;
  w.reports = w.reports.filter(r => keep.has(r.fact));
  const eventIds = new Set(w.facts.map(f => f.incident));
  w.events = w.events.filter(e => open.has(e.id) || eventIds.has(e.id));
  w.ignored = w.ignored.filter(id => open.has(id));
  for (const a of Object.values(w.agents)) {
    a.known = a.known.filter(id => keep.has(id));
    for (const id of Object.keys(a.hearsay ?? {})) if (!keep.has(id)) delete a.hearsay![id];
  }
}
