import { describe, expect, it } from 'vitest';
import { dailyAgents } from '@/sim/agents';
import { current, month, period, year, type World } from '@/sim/model';
import { fixture } from './fixture';

function advance(w: World, days: number) {
  for (let i = 0; i < days; i++) {
    w.hour += period(w);
    dailyAgents(w);
  }
}

describe('自主生活', () => {
  it('能力全关不发生隐式模拟，开放后按远近和重要性分频，同一时刻不重复结算', () => {
    const w = fixture();
    const empty = fixture();
    empty.rules.features = [];
    empty.hour += year(empty) * 120;
    const before = structuredClone(empty);
    dailyAgents(empty);
    expect(empty).toEqual(before);
    w.contacts = [];
    w.events = [];
    w.rules.features = ['learning'];
    advance(w, 1);
    expect(w.agents.弦.lastSim).toBe(w.hour);
    expect(w.agents.末.lastSim).toBeLessThan(w.hour);
    const once = structuredClone(w);
    dailyAgents(w);
    expect(w).toEqual(once);
    w.contacts.push('末');
    advance(w, 1);
    expect(w.agents.末.lastSim).toBe(w.hour);
    expect(w.agents.线.lastSim).toBeLessThan(w.hour);
  });

  it('同一种子可重演，学习、生产和发明会改变个人与地区', () => {
    const w = fixture();
    w.rules.features = ['learning', 'production', 'innovation'];
    w.agents.弦.skills.编织 = 8;
    const copy = structuredClone(w);
    advance(w, 60);
    advance(copy, 60);
    expect(w).toEqual(copy);
    expect(w.agents.末.skills.编织).toBeGreaterThan(2);
    expect(w.agents.弦.assets.丝).toBeLessThan(8);
    expect(w.agents.弦.assets.网 + w.sites.甲.stock.网).toBeGreaterThan(6);
    expect(w.sites.甲.knowledge).toContain('链接');
    expect(w.agents.弦.memories.length).toBeGreaterThan(0);
    expect(w.agents.弦.plan).toBeTruthy();
  });

  it('缺料不空造，生境和当地禁令会改变计划，改善条件后可迁徙', () => {
    const w = fixture();
    w.rules.features = ['production', 'environment'];
    const a = w.agents.弦;
    a.assets.丝 = 0;
    w.sites.甲.condition = 5;
    w.sites.甲.pressures = 90;
    w.rules.species[0].habitats = ['层'];
    w.sites.乙.terrain = '其他';
    advance(w, 4);
    expect(a.site).toBe('甲');
    expect(a.assets.网).toBe(1);
    expect(a.goal).toContain('丝');
    expect(a.plan).toBeTruthy();
    w.sites.乙.terrain = '层';
    w.rules.laws = [{ verb: 'move', site: '甲', reason: '封闭' }];
    advance(w, 5);
    expect(a.site).toBe('甲');
    w.rules.laws = [];
    advance(w, 8);
    expect(a.site).toBe('乙');
    expect(a.memories.some(m => m.includes('乙'))).toBe(true);
  });

  it('学习带来新职业，不能越过禁令直接取得技术或生产结果', () => {
    const w = fixture();
    w.rules.features = ['learning', 'production', 'innovation'];
    w.rules.roles.push({ name: '新身份', skill: '编织', level: 3, bonus: 1 });
    w.rules.laws = [{ verb: 'create', reason: '禁止' }, { verb: 'produce', reason: '暂停' }];
    advance(w, 15);
    expect(w.agents.弦.roles).toContain('新身份');
    expect(w.agents.弦.assets.网).toBe(1);
    expect(w.sites.甲.knowledge).toEqual(['交叠']);
    w.rules.laws = [{ verb: 'create', exceptRole: '新身份', reason: '持证方可' }];
    advance(w, 5);
    expect(w.sites.甲.knowledge).toContain('链接');
    expect(w.agents.弦.goal).not.toBe('扩展');
  });

  it('远方矛盾可自行升级并留下因果，个人底线能阻止婚配', () => {
    const w = fixture();
    w.rules.features = ['family', 'organizations'];
    w.events = [];
    const knownBefore = structuredClone(w.reports);
    const a = w.agents.线, b = w.agents.末;
    b.site = a.site;
    a.boundary = '独身';
    a.bonds[b.id] = b.bonds[a.id] = 85;
    advance(w, 3);
    expect(a.partner).toBeUndefined();
    a.bonds[b.id] = b.bonds[a.id] = -24;
    advance(w, 3);
    expect(a.bonds[b.id]).toBeLessThanOrEqual(-30);
    expect(w.events.some(e => e.sides.includes(a.id) && e.sides.includes(b.id) && e.cause)).toBe(true);
    expect(w.reports).toEqual(knownBefore);
  });

  it('异地双方可自主结伴、繁衍，亲缘双向可追溯；关闭生育后不新增成员', () => {
    const w = fixture();
    w.rules.features = ['family', 'aging'];
    const a = w.agents.线, b = w.agents.末;
    b.site = a.site;
    a.bonds[b.id] = b.bonds[a.id] = 85;
    advance(w, 25);
    expect(a.partner).toBe(b.id);
    expect(b.partner).toBe(a.id);
    expect(Object.keys(w.agents)).toHaveLength(4);
    w.rules.features.push('birth');
    advance(w, 45);
    const child = Object.values(w.agents).find(c => c.family.includes(a.id) && c.family.includes(b.id));
    expect(child).toBeDefined();
    expect(a.family).toContain(child!.id);
    expect(b.family).toContain(child!.id);
    expect(child!.species).toBe(a.species);
  });

  it('角色能向玩家求援、提议协作或发起报复，留有可回应事件且有冷却', () => {
    for (const [bond, pattern] of [[-80, /报复/], [80, /合作/], [10, /求助/]] as const) {
      const w = fixture();
      w.rules.features = ['messaging'];
      w.events = [];
      const a = w.agents.弦;
      a.bonds[w.player] = bond;
      a.lastContact = -month(w) * 2;
      w.contacts = [a.id];
      advance(w, 1);
      const event = w.events.find(e => e.sides.includes(a.id) && e.sides.includes(w.player));
      expect(event?.title).toMatch(pattern);
      expect(event?.cause).toBeTruthy();
      expect(a.memories.some(m => pattern.test(m))).toBe(true);
      const count = w.events.length;
      advance(w, 1);
      expect(w.events).toHaveLength(count);
    }
  });

  it('寿命依据本世界历法，死亡可单独关闭，交接由上层处理', () => {
    const w = fixture();
    w.rules.features = ['aging'];
    w.rules.species[0].lifespan = 5;
    const id = w.player;
    advance(w, year(w) / period(w));
    expect(current(w).age).toBe(5);
    expect(current(w).alive).toBe(true);
    w.rules.features.push('death');
    advance(w, 1);
    expect(w.player).toBe(id);
    expect(current(w).alive).toBe(false);
    expect(w.lineage).toHaveLength(0);
  });
});
