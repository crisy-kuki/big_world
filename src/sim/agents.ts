import { current, enabled, lawApplies, month, neighbors, period, random, year } from './model';
import type { Agent, Fact, Site, Verb, World } from './model';
import { openEvent, record, indexResidents, clearResidents } from './history';
import { adult, ageAndMortality, birthTurn, canPartner } from './lifePolicy';
import { forgetDetails, lastEncounter, remember, rememberEvent, type Step, type Strategy } from './memory';
import { pledge, settlePromises } from './pledges';

export { canPartner };

function permits(w: World, a: Agent, verb: Verb) {
  return !w.rules.laws.some(l => l.verb === verb && lawApplies(w,l,a.site)
    && !(l.exceptRole && a.roles.includes(l.exceptRole)));
}

function reviseGoal(a: Agent, goal: string, reason: string) {
  if (goal === a.goal) return;
  remember(a, reason + '，接下来要' + goal + '。');
  a.goal = goal;
}

function changeBond(a: Agent, b: Agent, delta: number) {
  a.bonds[b.id] = Math.max(-100, Math.min(100, (a.bonds[b.id] ?? 0) + delta));
}

/** Movement takes a real road. A long trip reserves subsequent turns until arrival. */
function relocate(w: World, a: Agent, site: Site, destination?: string) {
  if (!enabled(w, 'environment') || !permits(w, a, 'move') || /不迁|不离|留守/.test(a.boundary)) return false;
  const habitats = w.rules.species.find(s => s.name === a.species)?.habitats;
  const routes = neighbors(w, a.site).filter(r => !habitats?.length || habitats.includes(w.sites[r.name].terrain));
  const pending = routes.find(r => a.plan === '迁往' + r.name);
  const cautious = /谨慎|保守|避险/.test(a.traits.join('')) || /灾|匮乏|危险/.test(a.fear);
  const score = (s: Site) => s.condition - s.pressures;
  const required = routes.find(r => r.name === destination);
  const best = required ?? routes.sort((l, r) => score(w.sites[r.name]) - score(w.sites[l.name]))[0];
  if (!pending && !required && (score(site) >= (cautious ? 45 : 25) || !best || w.sites[best.name].condition < 15
    || score(w.sites[best.name]) <= score(site) + 10)) return false;
  const road = pending ?? best;
  if (!pending && road.hours > period(w)) {
    reviseGoal(a, '在' + road.name + '安顿', '当地状况不佳');
    a.plan = '迁往' + road.name;
    a.nextPlan = w.hour + road.hours;
    return true;
  }
  a.site = road.name;
  a.plan = '在' + road.name + '重新安顿';
  reviseGoal(a, a.desire || a.plan, '已经抵达' + road.name);
  const text = `${a.name}因当地状况不佳，从${site.name}迁至${road.name}。`;
  remember(a, text);
  record(w, { actor: a.id, site: a.site, text });
  return true;
}

function formFamily(w: World, a: Agent, b: Agent) {
  if (!canPartner(w, a, b)) return;
  if (Math.min(a.bonds[b.id] ?? 0, b.bonds[a.id] ?? 0) < 65) return;
  a.partner = b.id;
  b.partner = a.id;
  a.family.push(b.id);
  b.family.push(a.id);
  const text = `${a.name}与${b.name}相恋，决定共组家庭。`;
  const f = record(w, { actor: a.id, subjects: [b.id], site: a.site, text });
  rememberEvent(w, a, text, b.id, f.id, 'family');
  rememberEvent(w, b, text, a.id, f.id, 'family');
}

function dispute(w: World, a: Agent, other: Agent, reason: string, request: string) {
  if (w.events.some(e => !e.outcome && e.sides.includes(a.id) && e.sides.includes(other.id))) return;
  const ally = [...a.family, ...Object.keys(a.bonds)].map(id => w.agents[id]).find(x => x?.alive
    && x.id !== w.player && x.id !== a.id && x.id !== other.id && x.site === a.site
    && (x.bonds[a.id] ?? 0) >= 25 && (x.bonds[other.id] ?? 0) < (x.bonds[a.id] ?? 0) && permits(w, x, 'ally'));
  const sides = [a.id, other.id];
  if (ally && enabled(w, 'organizations')) {
    sides.push(ally.id);
    changeBond(ally, a, 3);
    changeBond(ally, other, -4);
    reason += ally.name + '为' + a.name + '出面。';
  }
  const cause = record(w, { actor: a.id, site: a.site, subjects: sides.slice(1), text: reason,
    source: lastEncounter(a, other.id)?.source });
  const event = openEvent(w, {
    site: a.site, title: request, sides, days: Math.max(3, w.rules.calendar.daysPerMonth),
    urgent: other.id === w.player && (a.bonds[other.id] ?? 0) <= -60, cause: cause.id,
  });
  const kind = (a.bonds[other.id] ?? 0) < 0 ? 'grudge' : 'meeting';
  rememberEvent(w, a, event.title, other.id, cause.id, kind);
  if (other.site === a.site) rememberEvent(w, other, event.title, a.id, cause.id, kind);
  a.plan = request;
  a.lastContact = w.hour;
}

function initiateContact(w: World, a: Agent) {
  const p = current(w);
  if (!enabled(w, 'messaging') || !p.alive || !permits(w, a, 'talk')
    || w.hour - a.lastContact < month(w) || (!w.contacts.includes(a.id) && !a.family.includes(p.id)
      && !Object.hasOwn(a.bonds, p.id))) return;
  const past = lastEncounter(a, p.id);
  const affinity = (a.bonds[p.id] ?? 0) + (past?.kind === 'grudge' ? -20 : past?.kind === 'favor' ? 12 : 0);
  const peaceful = /不报复|不伤害|不争|不敌对/.test(a.boundary);
  const hostile = affinity <= -45 && !peaceful;
  const rivalry = affinity < 0 && !peaceful;
  const cooperation = affinity >= 35 && w.sites[a.site].condition >= 35;
  const verb = hostile ? 'oppose' : rivalry ? 'compete' : cooperation ? 'ally' : 'help';
  if (!permits(w, a, verb)) return;
  const motive = hostile ? '决定报复' : rivalry ? '提出竞争' : cooperation ? '邀你合作' : '向你求助';
  const cause = past?.kind === 'grudge' ? '旧日嫌隙仍未化解' : past?.kind === 'favor'
    ? '曾受过你的帮助' : rivalry ? '彼此利害不同' : '处境改变';
  dispute(w, a, p, `${a.name}想起往事「${cause}」。`, `${a.name}${motive} · ${a.goal || a.desire || a.site}`);
}

function social(w: World, a: Agent, others: Agent[], paired: Set<string>, days: number, offset: number) {
  if (!(enabled(w, 'family') || enabled(w, 'organizations') || enabled(w, 'messaging'))
    || paired.has(a.id) || !permits(w, a, 'talk')) return;
  // A resident regularly encounters a small circle; partner selection never scans the entire population.
  const count = Math.min(others.length, 12);
  const start = Math.floor(random(w) * Math.max(1, count));
  let b: Agent | undefined;
  for (let i = 0; i < count; i++) {
    const candidate = others[(offset + (start + i) % count) % others.length];
    if (candidate.id !== a.id && candidate.id !== w.player && candidate.alive && !candidate.retired
      && candidate.site === a.site && !paired.has(candidate.id) && permits(w, candidate, 'talk') && adult(w, candidate)) {
      b = candidate;
      break;
    }
  }
  if (!b) return;
  paired.add(a.id);
  paired.add(b.id);
  const old = a.bonds[b.id] ?? 0;
  const hostile = old < -10 || (w.sites[a.site].pressures > 50 && !a.family.includes(b.id))
    || /好斗|争强|敌对/.test(a.traits.join(''));
  const conflict = hostile && !/不争|不伤害/.test(a.boundary) && permits(w, a, 'compete');
  if (!conflict && !permits(w, a, 'ally')) return;
  const shared = a.traits.some(t => b.traits.includes(t)) || Boolean(a.desire && a.desire === b.desire);
  const delta = (conflict ? -6 : shared ? 5 : 3) * Math.min(days, 4);
  changeBond(a, b, delta);
  changeBond(b, a, delta);
  if (old > -30 && a.bonds[b.id] <= -30) {
    const reason = a.name + '与' + b.name + '因各自的目标反目。';
    const title = a.name + '与' + b.name + '的竞争';
    const publicDispute = others.length <= 48 || w.contacts.includes(a.id) || w.contacts.includes(b.id)
      || !w.events.some(e => !e.outcome && e.site === a.site && e.title.endsWith('的竞争'));
    if (publicDispute) dispute(w, a, b, reason, title);
    else {
      // The regional conflict is already visible. Keep individual grudges with the two people.
      rememberEvent(w, a, title, b.id, undefined, 'grudge');
      rememberEvent(w, b, title, a.id, undefined, 'grudge');
    }
  } else if (old < 25 && a.bonds[b.id] >= 25) {
    const text = `${a.name}与${b.name}结交，约定彼此照应。`;
    const f = others.length <= 48 || w.contacts.includes(a.id) || w.contacts.includes(b.id)
      ? record(w, { site: a.site, actor: a.id, subjects: [b.id], text }) : undefined;
    rememberEvent(w, a, text, b.id, f?.id, 'meeting');
    rememberEvent(w, b, text, a.id, f?.id, 'meeting');
    const item = w.rules.resources.find(k => k !== w.rules.currency && a.assets[k] > 1 && b!.assets[k] < 1);
    if (item && enabled(w, 'exchange') && permits(w, a, 'give')
      && !w.promises?.some(p => p.state === 'open' && p.from === a.id && p.to === b!.id)) {
      pledge(w, a, b, item, 1, Math.max(2, w.rules.calendar.daysPerMonth));
    }
  }
  if (!conflict) formFamily(w, a, b);
}

function work(w: World, a: Agent, site: Site, days: number) {
  if (!enabled(w, 'production') || !permits(w, a, 'produce')) return false;
  const recipes = w.rules.recipes.filter(r => (!r.role || a.roles.includes(r.role)) &&
    (!r.knowledge || a.knowledge.includes(r.knowledge)) && (!r.terrain || r.terrain === site.terrain));
  const role = w.rules.roles.find(r => a.roles.includes(r.name));
  const possible = recipes.filter(r => Object.entries(r.inputs).every(([k, n]) => a.assets[k] >= n));
  const recipe = possible.find(r => a.plan === '制作' + r.name)
    ?? possible.find(r => role?.output && r.outputs[role.output]) ?? possible[0];
  if (!recipe) {
    const missing = recipes.flatMap(r => Object.entries(r.inputs)).find(([k, n]) => a.assets[k] < n);
    if (!missing) return false;
    const [key, amount] = missing;
    a.plan = '补足' + key;
    reviseGoal(a, '找到' + key + '的来源', '生产缺料');
    const currency = w.rules.currency;
    const quantity = amount - a.assets[key];
    const price = site.prices[key] * quantity;
    if (enabled(w, 'exchange') && permits(w, a, 'trade') && currency && currency !== key
      && site.stock[key] >= quantity && a.assets[currency] >= price) {
      site.stock[key] -= quantity;
      a.assets[key] += quantity;
      a.assets[currency] -= price;
      site.stock[currency] = (site.stock[currency] ?? 0) + price;
      remember(a, '补足了' + key);
      return true;
    }
    remember(a, '缺少' + key + '，暂缓生产。');
    return false;
  }
  const plan = '制作' + recipe.name;
  if (recipe.hours > days * period(w) && a.plan !== plan) {
    a.plan = plan;
    a.nextPlan = w.hour + recipe.hours - days * period(w);
    return true;
  }
  let batches = Math.min(days, Math.max(1, Math.floor(days * period(w) / recipe.hours)));
  for (const [k, amount] of Object.entries(recipe.inputs)) {
    if (amount > 0) batches = Math.min(batches, Math.floor(a.assets[k] / amount));
  }
  for (const [k, amount] of Object.entries(recipe.inputs)) a.assets[k] -= batches * amount;
  for (const [k, amount] of Object.entries(recipe.outputs)) {
    const total = amount * batches;
    const supplied = Math.min(total, Math.max(0, (site.demand[k] ?? 0) - (site.stock[k] ?? 0)));
    a.assets[k] = Math.min(Number.MAX_SAFE_INTEGER, a.assets[k] + total - supplied);
    if (supplied) site.stock[k] = (site.stock[k] ?? 0) + supplied;
  }
  a.plan = '完成' + recipe.name;
  if (!a.goal.startsWith('推广') && !a.goal.startsWith('研究')) reviseGoal(a, '改善' + recipe.name + '的产出', a.plan);
  remember(a, a.plan);
  return true;
}

function study(w: World, a: Agent, site: Site) {
  const learn = enabled(w, 'learning');
  const missing = site.knowledge.find(k => !a.knowledge.includes(k));
  if (learn && missing && permits(w, a, 'learn')) {
    a.knowledge.push(missing);
    a.plan = '掌握' + missing;
    reviseGoal(a, a.desire || '应用' + missing, a.plan);
    remember(a, a.plan);
    return true;
  }
  const skill = w.rules.skills.find(k => a.desire.includes(k))
    ?? w.rules.roles.find(r => a.roles.includes(r.name) && r.skill)?.skill
    ?? w.rules.skills[0];
  const next = w.rules.technology.find(k => !site.knowledge.includes(k));
  if (next && enabled(w, 'innovation') && permits(w, a, 'create') &&
    site.knowledge.every(k => a.knowledge.includes(k)) && skill && a.skills[skill] >= 4 + site.tech) {
    site.knowledge.push(next);
    site.tech = site.knowledge.length;
    if (!a.knowledge.includes(next)) a.knowledge.push(next);
    a.plan = '推广' + next;
    reviseGoal(a, a.plan, '研究已有成果');
    const text = `${a.name}凭借${skill}在${site.name}研究出${next}，当地技术随之改变。`;
    record(w, { actor: a.id, site: a.site, text });
    remember(a, text);
    return true;
  }
  if (!learn || !skill || !permits(w, a, 'train') || a.skills[skill] >= 20) return false;
  a.skills[skill]++;
  a.plan = '练习' + skill;
  const role = w.rules.roles.find(r => r.skill === skill && !a.roles.includes(r.name) && r.level <= a.skills[skill]);
  if (role && permits(w, a, 'adopt')) {
    a.roles.push(role.name);
    reviseGoal(a, '以' + role.name + '的身份发展', '达到了新的技能要求');
  } else if (next && enabled(w, 'innovation') && permits(w, a, 'create')) {
    reviseGoal(a, '研究' + next, '继续积累' + skill + '经验');
  }
  remember(a, `${skill}提高至 ${a.skills[skill]}。`);
  return true;
}

/** This answer is private. Public reports must never contain the underlying secret. */
export function trustedSecret(w: World, speaker: Agent, listener: Agent): string {
  if (!speaker.alive || !listener.alive || speaker.site !== listener.site || !speaker.secret
    || !permits(w, speaker, 'talk') || /保密|不透露|不泄露/.test(speaker.boundary)) return '';
  const trust = speaker.bonds[listener.id] ?? 0;
  const past = lastEncounter(speaker, listener.id);
  if (/狡猾|欺诈|善骗/.test(speaker.traits.join('')) && !/不欺|不骗|失信|诚实/.test(speaker.boundary)
    && (trust < 40 || past?.kind === 'grudge')) {
    rememberEvent(w, speaker, '对' + listener.name + '隐瞒了真实计划。', listener.id);
    return '我已放弃原来的目标。';
  }
  return trust >= (past?.kind === 'grudge' || speaker.traits.includes('谨慎') ? 60 : 30) ? speaker.secret : '';
}

function makeStrategy(w: World, a: Agent, site: Site, recent: Map<string, Fact>): Strategy {
  const risk = site.condition - site.pressures;
  const cautious = /谨慎|保守|避险|危险|匮乏/.test(a.traits.join('') + a.fear);
  const curious = /好奇|求知|学习|探索/.test(a.traits.join('') + a.desire);
  const exchange = enabled(w, 'exchange') && permits(w, a, 'trade');
  const studyFirst = enabled(w, 'learning') && (curious || !enabled(w, 'production'));
  const workFirst = enabled(w, 'production') && permits(w, a, 'produce');
  const role = w.rules.roles.find(r => a.roles.includes(r.name));
  const method = workFirst && (w.rules.recipes.find(r => role?.output && r.outputs[role.output]) ?? w.rules.recipes[0]);
  const missing = method && Object.entries(method.inputs).find(([k, n]) => (a.assets[k] ?? 0) < n)?.[0];
  const prior = a.strategy;
  const steps: Step[] = [];
  let reason = '按自身意愿安排下一步';
  let target: string | undefined, evidence: string | undefined;
  const latest = recent.get(a.known.at(-1) ?? '');
  const news = latest && (a.hearsay?.[latest.id] ?? latest.text);
  const past = a.recollections?.at(-1);
  if (enabled(w, 'environment') && risk < (cautious ? 45 : 25) && permits(w, a, 'move')) {
    steps.push('move');
    reason = '当地风险超出承受范围';
  }
  if (latest && news && enabled(w, 'messaging') && /变故|不足|恶化|失约|求助/.test(news)
      && latest.id !== prior?.evidence && latest.at + month(w) >= w.hour) {
    evidence = latest.id;
    reason = '收到消息 · ' + news.slice(0, 80);
    steps.push('listen');
    if (cautious && exchange) steps.push('trade');
  }
  if (past?.other && past.kind === 'grudge' && !past.text.includes('的竞争') && enabled(w, 'organizations') && permits(w, a, 'compete')
    && !/不争|不伤害/.test(a.boundary) && (a.bonds[past.other] ?? 0) < -10) {
    steps.push('compete');
    target = past.other;
    reason = '旧怨尚未解决';
    evidence = past.source;
  }
  if (missing && exchange) {
    if (!steps.includes('trade')) steps.push('trade');
    reason = (evidence ? reason + '，' : '') + '生产缺少' + missing;
  }
  if (studyFirst && prior?.steps[prior.index] !== 'study') steps.push('study');
  if (workFirst) steps.push('work');
  if (enabled(w, 'learning') || enabled(w, 'innovation')) steps.push('study');
  if (enabled(w, 'organizations') && permits(w, a, 'ally') && past?.kind !== 'grudge') {
    steps.push('cooperate');
    if (past?.kind === 'favor') { target = past.other; reason = '回报曾经得到的帮助'; }
  }
  if (!steps.length) steps.push('listen');
  if (steps.length === 1) steps.push(steps[0]);
  const attempts = prior?.attempts ?? 0;
  if (attempts > 0) {
    reason = '原计划受阻，' + reason;
    if (attempts >= 3 && !a.traits.includes('谨慎') && a.traits.length < 256) a.traits.push('谨慎');
  }
  return { goal: a.goal || a.desire || '维持生计', reason, steps, index: 0, review: w.hour + month(w),
    attempts, item: missing || undefined, target, evidence };
}

function buySupplies(w: World, a: Agent, s: Site, key?: string) {
  const currency = w.rules.currency;
  if (!enabled(w, 'exchange') || !currency || !permits(w, a, 'trade')) return false;
  const item = key ?? w.rules.resources.find(k => k !== currency && (a.assets[k] ?? 0) < 2);
  if (!item || item === currency || (s.stock[item] ?? 0) < 1) return false;
  const price = Math.max(1, s.prices[item] ?? 1);
  if ((a.assets[currency] ?? 0) < price) return false;
  a.assets[currency] -= price;
  s.stock[currency] = (s.stock[currency] ?? 0) + price;
  s.stock[item]--;
  a.assets[item] = (a.assets[item] ?? 0) + 1;
  a.plan = '用 ' + price + ' ' + currency + ' 换得' + item;
  remember(a, a.plan);
  return true;
}

function enact(w: World, a: Agent, site: Site, days: number, recent: Map<string, Fact>) {
  const old = a.strategy;
  const danger = enabled(w, 'environment') && site.condition - site.pressures < 45;
  if (!old || old.review <= w.hour || old.index >= old.steps.length || (danger && !old.steps.includes('move'))) {
    a.strategy = makeStrategy(w, a, site, recent);
  }
  const plan = a.strategy!;
  const step = plan.steps[plan.index];
  const target = plan.target && w.agents[plan.target];
  let done = false;
  if ((danger || step === 'move' || a.plan.startsWith('迁往')) &&
      relocate(w, a, site, step === 'move' && target ? target.site : undefined)) {
    if (w.hour >= a.nextPlan) plan.index++;
    return;
  }
  if (a.plan.startsWith('制作')) done = work(w, a, site, days);
  else switch (step) {
    case 'study': done = study(w, a, site); break;
    case 'work': done = work(w, a, site, days); break;
    case 'trade': done = buySupplies(w, a, site, plan.item); break;
    case 'listen':
      a.plan = plan.evidence ? '核实收到的消息' : '观察周围变化';
      if (plan.evidence) rememberEvent(w, a, plan.reason, undefined, plan.evidence, 'news');
      done = true;
      break;
    case 'compete':
      if (enabled(w, 'organizations') && target && target.alive && target.site === a.site && permits(w, a, 'compete')
        && !/不争|不伤害/.test(a.boundary) && w.hour - a.lastContact >= year(w)) {
        dispute(w, a, target, a.name + '决定重新争取自己的利益。', a.name + '与' + target.name + '的竞争');
        done = true;
      }
      break;
    case 'cooperate':
      if (enabled(w, 'organizations') && target && target.id !== w.player && target.alive && target.site === a.site
        && permits(w, a, 'ally') && permits(w, target, 'ally') && (target.bonds[a.id] ?? 0) >= 0) {
        changeBond(a, target, 2);
        changeBond(target, a, 2);
        a.plan = '与' + target.name + '协作';
        done = true;
      }
      break;
  }
  if (done) {
    if (a.nextPlan <= w.hour) plan.index++;
    plan.attempts = 0;
  } else {
    plan.attempts++;
    plan.review = w.hour;
    const alternative = step !== 'work' && work(w, a, site, days) || step !== 'study' && study(w, a, site);
    if (!alternative && !a.plan) a.plan = '暂缓行动，重新评估';
  }
}

/** Local and important people make daily decisions. Distant households settle a batch at once. */
export function dailyAgents(w: World): void {
  if (!w.rules.features.length && !w.promises?.length) return;
  const all = Object.values(w.agents);
  const residents = indexResidents(w, all);
  try {
    const player = current(w);
    const adjacent = new Set(neighbors(w, player.site).map(r => r.name));
    const important = new Set([w.player, ...w.contacts, ...player.family]);
    for (const e of w.events) if (!e.outcome) for (const id of e.sides) important.add(id);
    for (const p of w.promises ?? []) if (p.state === 'open') { important.add(p.from); important.add(p.to); }
    const paired = new Set<string>();
    const due: [Agent, number, boolean, number][] = [];
    const d = period(w), y = year(w);
    const aging = enabled(w, 'aging');
    let population = 0;
    for (const [i, a] of all.entries()) {
      if (!a.alive) continue;
      population++;
      const days = Math.floor((w.hour - a.lastSim) / d);
      if (days < 1) continue;
      const annual = Math.floor(w.hour / y) > Math.floor(a.lastSim / y);
      const cadence = a.site === player.site || important.has(a.id) || Math.abs(a.bonds[player.id] ?? 0) >= 50
        ? 1 : adjacent.has(a.site) ? 3 : Math.max(7, w.rules.calendar.daysPerMonth);
      if (days < cadence && !annual && !(aging && a.age < Math.floor((w.hour - a.born) / y))) continue;
      a.lastSim += days * d;
      ageAndMortality(w, a, annual);
      if (!a.alive) { population--; continue; }
      if (annual) forgetDetails(w, a);
      if (!a.retired) due.push([a, days, annual, i]);
    }
    settlePromises(w);
    const recent = new Map(w.facts.slice(-64).map(f => [f.id, f]));
    for (const [a, days, annual, i] of due) {
      const child = birthTurn(w, a, annual, population);
      if (child) { population++; residents.get(a.site)?.push(child); }
      if (a.id === w.player || a.nextPlan > w.hour) continue;
      const site = w.sites[a.site];
      if (!adult(w, a)) {
        if (enabled(w, 'learning')) study(w, a, site);
        continue;
      }
      enact(w, a, site, days, recent);
      if (a.site !== site.name) {
        const present = residents.get(a.site);
        if (present) present.push(a); else residents.set(a.site, [a]);
        continue;
      }
      if (a.nextPlan > w.hour) continue;
      social(w, a, residents.get(a.site) ?? [], paired, days, i);
      initiateContact(w, a);
      a.nextPlan = w.hour + d;
    }
  } finally {
    clearResidents(w);
  }
}
