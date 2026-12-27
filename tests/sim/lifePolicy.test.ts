import { describe, expect, it } from 'vitest';
import { canPartner, tryBirth } from '@/sim/lifePolicy';
import { dailyAgents } from '@/sim/agents';
import { current, period, year } from '@/sim/model';
import { parseBook } from '@/sim/rules';
import { loadSnapshot } from '@/sim/snapshot';
import { book, fixture } from './fixture';

describe('可组合的个体生命规则', () => {
  it('单体繁衍可独立于结伴，按自定义间隔和消耗产生三个后代并保留亲缘', () => {
    const w = fixture(), a = current(w);
    w.rules.features = ['birth'];
    w.rules.lifePolicy = { reproduction: 'solo', intervalDays: 2, maxOffspring: 3, cost: { 丝: 2 }, populationLimit: 8 };
    for (const b of Object.values(w.agents)) if (b !== a) b.assets.丝 = 0;
    for (let i = 0; i < 8; i++) {
      w.hour += period(w);
      dailyAgents(w);
    }
    expect(a.assets.丝).toBe(2);
    expect(a.life?.children).toHaveLength(3);
    expect(a.life?.children?.map(id => w.agents[id].born / period(w))).toEqual([1, 3, 5]);
    expect(a.life?.children?.every(id => w.agents[id].life?.parents?.includes(a.id))).toBe(true);
    expect(loadSnapshot(JSON.parse(JSON.stringify(w)))).toEqual(w);
  });

  it('双方的物种相容、成熟、生境、成本、总人口和意愿都要满足。关闭规则后不会新增', () => {
    const w = fixture(), a = current(w), b = w.agents.弦;
    w.rules.species.push({ name: '另一类', maturity: 3, abilities: [], habitats: ['层'] });
    b.species = '另一类';
    expect(canPartner(w, a, b)).toBe(false);
    w.rules.lifePolicy = { compatibility: [['另一类', '序列']], probability: 1, populationLimit: 5,
      bySpecies: { 另一类: { cost: { 网: 1 }, minimumCondition: 80 } } };
    expect(canPartner(w, a, b)).toBe(true);
    a.partner = b.id;
    b.partner = a.id;
    expect(tryBirth(w, a, b)).toBeUndefined();
    w.sites.甲.condition = 90;
    b.boundary = '不生育';
    expect(tryBirth(w, a, b)).toBeUndefined();
    b.boundary = '';
    expect(tryBirth(w, a, b)?.life?.parents).toEqual([a.id, b.id]);
    expect(b.assets.网).toBe(0);
    w.hour += year(w);
    b.assets.网 = 5;
    expect(tryBirth(w, a, b)).toBeUndefined();
    w.rules.lifePolicy.populationLimit = 20;
    w.rules.lifePolicy.reproduction = 'none';
    expect(tryBirth(w, a, b)).toBeUndefined();
    w.rules.lifePolicy.reproduction = 'pair';
    w.rules.features = ['family'];
    expect(tryBirth(w, a, b)).toBeUndefined();
  });

  it('零概率不扣资源，意外与年龄独立，寿命浮动在读档前后保持相同', () => {
    const w = fixture(), a = current(w);
    w.rules.lifePolicy = { lifespanVariation: 9, reproduction: 'solo', cost: { 丝: 2 }, probability: 0 };
    expect(tryBirth(w, a)).toBeUndefined();
    expect(a.assets.丝).toBe(8);
    w.rules.features = ['aging', 'death'];
    w.hour = period(w);
    dailyAgents(w);
    const copy = loadSnapshot(JSON.parse(JSON.stringify(w)));
    const limit = a.life?.limit;
    expect(limit).toBeGreaterThanOrEqual(41);
    for (const s of [w, copy]) {
      s.hour = year(s);
      dailyAgents(s);
      expect(current(s).life?.limit).toBe(limit);
      s.rules.features = ['death'];
      s.rules.lifePolicy = { annualHazard: 1 };
      s.hour += year(s);
      dailyAgents(s);
      expect(current(s).alive).toBe(false);
      expect(current(s).age).toBe(5);
    }
    expect(copy).toEqual(w);
  });

  it('禁止悬空物种和资源引用，概率、年龄和间隔边界严格校验', () => {
    for (const lifePolicy of [{ compatibility: [['序列', '幽灵']] }, { bySpecies: { 幽灵: {} } },
      { cost: { 幽灵: 1 } }, { probability: 2 }, { intervalDays: 0 }, { maxAge: -1 }]) {
      expect(() => parseBook({ ...book(), lifePolicy })).toThrow();
    }
  });
});
