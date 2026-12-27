import { describe, expect, it } from 'vitest';
import { classicBook, classicBranch } from '@/data/classicSimulation';
import { BUILTIN_ERA_LIST } from '@/data/eraRegistry';
import { createWorld } from '@/engine/worldGen';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, generateQuestOffers } from '@/engine/questEngine';
import { createSimulation } from '@/sim/start';
import { current, period, year } from '@/sim/model';
import { advance, runText } from '@/sim/play';
import { loadSnapshot } from '@/sim/snapshot';
import { parseBook } from '@/sim/rules';

describe.each(BUILTIN_ERA_LIST)('经典包与模拟分支 $id', ({ id, loader, defaultSupernatural }) => {
  const pack = loader();
  it('独立规则可开局，有本时代的营生、物产、技术和冲突', () => {
    const b = parseBook(classicBook(pack));
    expect(b.roles.length).toBeGreaterThanOrEqual(6);
    expect(b.actors.length).toBeGreaterThan(2);
    expect(b.tensions.length).toBeGreaterThan(0);
    expect(b.resources).toContain(pack.styleGuide.currencyUnit);
    expect(b.technology.length).toBeGreaterThan(1);
    expect(b.items).toContain(pack.shopItems[0].name);
    expect(b.abilities.length > 0).toBe(defaultSupernatural !== 'none');
    const started = createSimulation(b, 'classic-play');
    const acted = runText(started, '生产「' + b.recipes[0].name + '」');
    expect(acted.hour).toBeGreaterThan(0);
    expect(loadSnapshot(JSON.parse(JSON.stringify(acted)))).toEqual(acted);
  });

  it('无人干预时，野地无需口粮，聚落能经受供需波动并维持势力', () => {
    const w = createSimulation(classicBook(pack), 'long1');
    const places = Object.values(w.sites);
    const settled = places.filter(s => s.population > 0);
    for (const s of places.filter(s => !s.population)) expect(s.demand).toEqual({});
    for (const years of [5, 15]) {
      advance(w, years * year(w));
      expect(settled.filter(s => s.condition >= 50 && s.pressures < 50).length)
        .toBeGreaterThanOrEqual(Math.ceil(settled.length * 0.75));
      expect(Object.values(w.groups).some(g => g.influence > 0)).toBe(true);
    }
    expect(w.hour).toBe(20 * year(w));
  });

  it('复制真实存档，不改原档，保留路程、重复人名、亲缘、年代、财富与在办委托', () => {
    const raw = createWorld({
      seed: 'classic-copy', eraId: id, presetId: pack.presets[0].id, chaos: 'peaceful',
      supernatural: defaultSupernatural,
    }, pack);
    const life = skipInfancy(spawnNewborn(raw, pack), pack, { allowGen1: true });
    const source = acceptQuest(life, generateQuestOffers(life, pack)[0], pack);
    source.dayOfYear = 359;
    const hero = source.characters[source.activeCharacterId];
    const parent = source.characters[hero.family.parentIds[0]];
    parent.name = hero.name;
    parent.birthYear = source.year - 89;
    const original = structuredClone(source);
    const w = classicBranch(pack, source);
    expect(current(w).name).toBe(hero.name);
    expect(current(w).age).toBe(source.year - hero.birthYear);
    expect(current(w).assets[pack.styleGuide.currencyUnit]).toBe(hero.money);
    expect(current(w).skills.武艺).toBe(hero.skills.combat);
    expect(current(w).family.some(name => w.agents[name].age === 89)).toBe(true);
    expect(w.hour).toBe(source.year * year(w) + 358 * period(w));
    expect(w.rules.sites).toHaveLength(source.map.locations.length);
    expect(w.rules.roads.map(r => r.hours)).toEqual(source.map.roads.map(r => r.days * period(w)));
    expect(w.events.every(e => e.deadline > w.hour && e.opened === w.hour)).toBe(true);
    expect(current(w).objectives.some(g => g.title.includes(source.activeQuests[0].title))).toBe(true);
    expect(w.tracked).toBeTruthy();
    expect(loadSnapshot(JSON.parse(JSON.stringify(w)))).toEqual(w);
    advance(w, 2 * period(w));
    expect(current(w).age).toBe(original.year - hero.birthYear + 1);
    expect(current(w).family.some(name => w.agents[name].alive && w.agents[name].age === 90)).toBe(true);
    expect(source).toEqual(original);
  });
});
