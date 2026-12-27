import { describe, expect, it } from 'vitest';
import { current, month, year, type World } from '@/sim/model';
import { expireEvents, monthlySociety, resolveIncident } from '@/sim/society';
import { fixture } from './fixture';

function cycle(w: World, count = 1) {
  for (let i = 0; i < count; ++i) {
    w.hour += month(w);
    expireEvents(w);
    monthlySociety(w);
  }
}

function markets() {
  const w = fixture();
  w.rules.features = ['exchange'];
  w.events = [];
  w.rules.roads = [{ from: '甲', to: '乙', hours: 6 }];
  for (const loc of Object.values(w.sites)) {
    loc.stock = { 丝: 0, 点: 0, 网: 0 };
    loc.supply = {};
    loc.demand = {};
  }
  w.sites.甲.stock.丝 = 15;
  w.sites.乙.stock.点 = 35;
  w.sites.乙.demand.丝 = 3;
  return w;
}

describe('地方经济与长期变化', () => {
  it('大型组织参与争议时所有成员记得结果，只有代表互相结识', () => {
    const w = fixture();
    w.groups.左.members = Array.from({ length: 1000 }, (_, i) => {
      const id = '成员' + i;
      w.agents[id] = { ...structuredClone(w.agents.弦), name: id, id };
      return id;
    });
    const e = w.events[0];
    e.sides = ['左', '右'];
    resolveIncident(w, e.id, 'neglect');
    expect(w.agents.成员999.memories.at(-1)).toContain(e.title);
    expect(w.agents.成员0.bonds.线).toBeLessThan(0);
    expect(w.groups.左.members.reduce((n, id) => n + Object.keys(w.agents[id].bonds).length, 0)).toBe(1);
  });

  it('断路停止双边支付，恢复后按供需恢复运输，每地每项月账可核对', () => {
    const w=markets();
    w.rules.features.push('production');
    w.sites.甲.supply.丝=8;
    w.rules.roads[0].closed=true;
    cycle(w,2);
    const s=w.sites.乙;
    expect(s.economy!.shortages.丝).toBe(2);
    expect(s.economy!.imports).toEqual({});
    const expensive=s.prices.丝;
    w.rules.roads[0].closed=false;
    cycle(w);
    expect(s.economy!.shortages.丝).toBe(0);
    expect(s.prices.丝).toBeLessThan(expensive);
    expect(s.economy!.imports.丝).toBe(w.sites.甲.economy!.exports.丝);
    for (const place of Object.values(w.sites)) {
      const m=place.economy!;
      for (const k of Object.keys(place.stock)) {
        expect((m.opening[k]??0)+(m.produced[k]??0)+(m.imports[k]??0)-(m.exports[k]??0)
          -(m.consumed[k]??0)-(m.repairs[k]??0)+(m.other[k]??0)).toBe(m.closing[k]);
      }
    }
  });

  it('有持续需求才形成工艺、互济制度和经营组织，危机后还能重新掌握失传工艺', () => {
    const w=markets();
    w.rules.features=['production','innovation','organizations'];
    w.rules.technology=['交叠'];
    w.rules.institutions=[];
    w.rules.roads=[];
    for (const p of Object.values(w.sites)) p.institution='';
    w.agents.末.site='乙';
    const s=w.sites.乙;
    s.condition=88;
    s.demand.丝=6;
    s.supply.丝=3;
    cycle(w,4);
    const method=Object.keys(s.economy!.innovations)[0];
    expect(s.knowledge).toContain(method);
    expect(s.institution).toContain('丝');
    expect(Object.values(w.groups).some(g=>g.purpose.includes('丝'))).toBe(true);
    expect(w.sites.甲.knowledge).not.toContain(method);
    s.condition=10; s.pressures=95; s.supply={};
    cycle(w,4);
    expect(s.economy!.lost).toContain(method);
    s.stock.丝=70; s.supply.丝=12; s.condition=90; s.pressures=0;
    cycle(w,4);
    expect(s.knowledge).toContain(method);
    expect(s.economy!.lost).not.toContain(method);
    expect(w.facts.some(f=>f.text.includes('重新掌握'))).toBe(true);
  });

  it('积压会让生产者停产，既有大额库存不会被截断', () => {
    const w=markets();
    w.rules.features=['production'];
    const s=w.sites.甲;
    s.supply.丝=1;
    s.stock.丝=1_000_000_001;
    s.condition=100;
    cycle(w);
    expect(s.economy!.produced.丝).toBe(0);
    expect(s.stock.丝).toBe(1_000_000_001);
  });
  it('先运输再消费，库存、支付守恒，禁运导致短缺和价格上涨', () => {
    const open = markets();
    const closed = markets();
    closed.rules.laws.push({ site: '乙', verb: 'trade', reason: '暂不交换' });
    cycle(open);
    cycle(closed);
    expect(open.sites.甲.stock.丝).toBeLessThan(15);
    expect(open.sites.甲.stock.丝 + open.sites.乙.stock.丝).toBe(12);
    expect(open.sites.甲.stock.点).toBeGreaterThan(0);
    expect(open.sites.甲.stock.点 + open.sites.乙.stock.点).toBe(35);
    expect(closed.sites.甲.stock.丝).toBe(15);
    expect(closed.sites.乙.prices.丝).toBeGreaterThan(open.sites.乙.prices.丝);
    expect(closed.sites.乙.pressures).toBeGreaterThan(open.sites.乙.pressures);
  });

  it('无货币时以物易物，路途耗时限制到货，不能无偿获得物资', () => {
    const w = markets();
    delete w.rules.currency;
    w.sites.乙.stock = { 丝: 0, 网: 10 };
    w.rules.roads[0].hours = month(w) * 2;
    cycle(w);
    expect(w.sites.甲.stock.丝).toBe(15);
    cycle(w);
    expect(w.sites.甲.stock.丝).toBeLessThan(15);
    expect(w.sites.甲.stock.网).toBeGreaterThan(0);
    expect(w.sites.甲.stock.网 + w.sites.乙.stock.网).toBe(10);
    const empty = markets();
    empty.sites.乙.stock = {};
    cycle(empty);
    expect(empty.sites.甲.stock.丝).toBe(15);
  });

  it('开关限制生产、制度更替、地区建设和技术传播', () => {
    const off = markets();
    off.rules.features = [];
    off.sites.甲.supply = { 丝: 4 };
    off.sites.乙.demand = {};
    off.sites.甲.condition = 95;
    const on = structuredClone(off);
    on.rules.features = ['production', 'innovation', 'learning'];
    cycle(off, 8);
    cycle(on, 8);
    expect(off.sites.甲.stock.丝).toBe(15);
    expect(on.sites.甲.stock.丝).toBeGreaterThan(15);
    expect(off.sites.甲.knowledge).toEqual(['交叠']);
    expect(on.sites.甲.knowledge).toContain('链接');
    expect(on.sites.乙.knowledge).toContain('链接');
    expect(on.sites.甲.tech).toBeGreaterThan(off.sites.甲.tech);
  });

  it('长期困顿可损毁设施、改变制度、遗失技术，也能在重新供给后恢复', () => {
    const w = markets();
    w.rules.features = ['production', 'innovation', 'environment'];
    const s = w.sites.乙;
    s.condition = 20;
    s.pressures = 90;
    s.knowledge = [...w.rules.technology];
    s.tech = s.knowledge.length;
    cycle(w, 4);
    expect(s.condition).toBeLessThan(20);
    expect(s.knowledge.length).toBeLessThan(w.rules.technology.length);
    expect(s.institution).toBe('分立');
    const damaged = s.condition;
    s.supply = { 丝: 30 };
    s.stock.丝 = 80;
    cycle(w, 12);
    expect(s.condition).toBeGreaterThan(damaged);
  });

  it('组织经营受成员和物资制约，实力足够可以扩张，消亡时资产回到地点', () => {
    const w = fixture();
    w.rules.features = ['organizations', 'production'];
    const g = w.groups.左;
    g.influence = 98;
    w.sites.甲.stock.丝 = 60;
    cycle(w, 4);
    expect(g.territory.length).toBeGreaterThan(1);
    expect(Object.values(g.holdings).some(n => n > 0)).toBe(true);
    g.holdings.网 = 3;
    const before = w.sites.甲.stock.网;
    g.members = [];
    cycle(w);
    expect(w.groups.左).toBeUndefined();
    expect(w.sites.甲.stock.网).toBe(before + 3);
  });

  it('相同世界和行动有一致结果，长时间运行没有负库存或无穷大', () => {
    const w = fixture();
    const twin = fixture();
    cycle(w, 36);
    cycle(twin, 36);
    expect(w).toEqual(twin);
    for (const s of Object.values(w.sites)) {
      expect([...Object.values(s.stock), ...Object.values(s.prices)].every(n => n >= 0 && Number.isFinite(n))).toBe(true);
    }
  });
});

describe('多方事件', () => {
  it('参与、偏袒、提议与缺席会留下不同的关系、地点和资源后果', () => {
    const help = fixture();
    const oppose = fixture();
    const proposal = fixture();
    for (const w of [help, oppose, proposal]) {
      w.events[0].severity = 1;
      current(w).reputation = 100;
    }
    resolveIncident(help, help.events[0].id, 'help');
    resolveIncident(oppose, oppose.events[0].id, 'oppose');
    resolveIncident(proposal, proposal.events[0].id, 'proposal', '用网轮流交换丝');
    expect(help.agents.弦.bonds[help.player]).toBeGreaterThan(oppose.agents.弦.bonds[oppose.player]);
    expect(proposal.events[0].outcome).toBe('proposal');
    expect(proposal.facts.some(f => f.text.includes('用网轮流交换丝'))).toBe(true);
    expect(current(proposal).assets.网).toBe(0);
    const late = fixture();
    late.hour = late.events[0].deadline;
    const condition = late.sites.甲.condition;
    expireEvents(late);
    expect(late.events[0].outcome).toBe('neglect');
    expect(late.sites.甲.condition).toBeLessThan(condition);
    const done = structuredClone(late);
    expireEvents(late);
    expect(late).toEqual(done);
  });

  it('提议可传播已知技术，不能凭空生成未知知识', () => {
    const w = fixture();
    current(w).reputation = 100;
    current(w).knowledge.push('链接');
    resolveIncident(w, w.events[0].id, 'proposal', '分享链接和映射');
    expect(w.sites.甲.knowledge).toEqual(['交叠', '链接']);
    expect(w.sites.甲.tech).toBe(2);
  });

  it('失败缩短期限，严重事件到期后留下有来源的新争议', () => {
    const w = fixture();
    w.rng = 1000;
    const e = w.events[0];
    e.severity = 4;
    const due = e.deadline;
    current(w).reputation = -100;
    resolveIncident(w, e.id, 'mediate');
    expect(e.outcome).toBeUndefined();
    expect(e.deadline).toBeLessThan(due);
    expect(e.severity).toBe(5);
    w.hour = e.deadline;
    expireEvents(w);
    const followup = w.events.find(x => x.id !== e.id)!;
    expect(w.facts.find(f => f.id === followup.cause)?.incident).toBe(e.id);
    expect(followup.sides).toEqual([...e.sides].reverse());
  });

  it('一方去世会让家人承接利益并缩短时限，不会重复结算', () => {
    const w = fixture();
    const event = w.events[0];
    const deadline = event.deadline;
    w.agents.弦.alive = false;
    w.agents.弦.family = ['末'];
    expireEvents(w);
    expect(event.sides).toContain('末');
    expect(event.sides).not.toContain('弦');
    expect(event.deadline).toBeLessThan(deadline);
    const count = w.facts.length;
    expireEvents(w);
    expect(w.facts).toHaveLength(count);
  });

  it('短缺会带来有期限的冲突，再次出现同一短缺会升级而非反复开案', () => {
    const w = markets();
    w.rules.features = ['production'];
    w.sites.乙.pressures = 80;
    w.sites.乙.stock.丝 = 0;
    cycle(w);
    const e = w.events.find(i => i.site === '乙' && i.resource === '丝')!;
    expect(e.deadline).toBeGreaterThan(w.hour);
    const severity = e.severity;
    e.deadline = w.hour + year(w);
    cycle(w);
    expect(w.events.filter(i => i.site === '乙' && !i.outcome)).toHaveLength(1);
    expect(e.severity).toBeGreaterThan(severity);
  });
});
