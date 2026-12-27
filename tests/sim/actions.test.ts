import { describe, expect, it } from 'vitest';
import { actionSuggestions, parseActions, performAction, quoted, splitIntent } from '@/sim/actions';
import { current, type Intent, type World } from '@/sim/model';
import { fixture } from './fixture';
import { openEvent } from '@/sim/history';
import { runText } from '@/sim/play';

function act(w: World, text: string) {
  const [action] = parseActions(w, text);
  return performAction(w, action);
}

describe('离线组合意图', () => {
  it('规则名称不能把一个按钮变成多步命令，交换名允许含“换”字', () => {
    const w=fixture();
    const name='新「节点」，然后重建，“二”"三"';
    expect(parseActions(w,'前往 '+quoted(name))).toEqual([{verb:'move',target:name}]);
    expect(parseActions(w,'交换 转换层 换 圆环 1')).toEqual([
      {verb:'trade',detail:'barter',target:'转换层',item:'圆环',amount:1},
    ]);
  });
  it('分解行动顺序，保留引号内的名称和目标内容', () => {
    expect(splitIntent('我想先前往 A，然后探索，再与 B 交流，接着设定目标「访问 A，帮助 B」')).toEqual([
      '前往 A', '探索', '与 B 交流', '设定目标「访问 A，帮助 B」',
    ]);
    expect(splitIntent('去“A、B”再调查；学习 共振\n等待 2 小时')).toEqual([
      '去“A、B”', '调查', '学习 共振', '等待 2 小时',
    ]);
  });

  it('拒绝空串、未闭合的引号，并完整保留长动作链', () => {
    expect(() => splitIntent('。 ，。。')).toThrow();
    expect(() => splitIntent('调查「未知')).toThrow(/引号/);
    expect(splitIntent(Array(50).fill('调查').join('，'))).toHaveLength(50);
  });

  it('分离可执行参数，时长由当前世界历法换算', () => {
    expect(parseActions(fixture(), '前往乙，再与线交流，然后赠送 线 丝 3，等待两天')).toEqual([
      { verb: 'move', target: '乙' }, { verb: 'talk', target: '线' },
      { verb: 'give', target: '线', item: '丝', amount: 3 }, { verb: 'wait', amount: 24 },
    ]);
    expect(() => parseActions(fixture(), '生产网，再修改属性')).toThrow(/修改属性/);
  });
});

describe('世界书约束行动', () => {
  it('禁止卸任时仍可兼任，但不能通过转任清空旧身份', () => {
    const w=fixture();
    w.rules.roles.push({name:'观察者',level:0,bonus:0});
    w.rules.laws.push({verb:'drop',site:'甲',reason:'不可卸任'});
    expect(()=>act(w,'转任 观察者')).toThrow(/不可卸任/);
    act(w,'兼任 观察者');
    expect(()=>act(w,'转任 观察者')).toThrow(/不可卸任/);
    expect(current(w).roles).toEqual(['编者','观察者']);
    current(w).roles=[];
    expect(act(w,'转任 观察者').success).toBe(true);
  });

  it('私下学习须检查授业者本人的身份和当地法律，公开知识仍可自学', () => {
    const w=fixture(), teacher=w.agents.弦;
    teacher.knowledge.push('链接');
    teacher.bonds[w.player]=50;
    teacher.roles=[];
    w.rules.laws.push({verb:'teach',institution:'共享',exceptRole:'编者',reason:'传授受限'});
    expect(()=>act(w,'学习 链接')).toThrow(/传授受限/);
    expect(current(w).knowledge).not.toContain('链接');
    teacher.roles.push('编者');
    expect(act(w,'学习 链接').success).toBe(true);
    teacher.roles=[];
    w.sites.甲.knowledge.push('映射');
    expect(act(w,'学习 映射').success).toBe(true);
  });

  it('已有 256 种身份时仍可创立非重名身份并学习已有身份', () => {
    const w=fixture();
    for(let i=1;i<256;i++) w.rules.roles.push({name:'类别'+i,level:0,bonus:0});
    current(w).skills.编织=4;
    expect(act(w,'创立身份 更多 编织').success).toBe(true);
    expect(()=>act(w,'创立身份 更多 编织')).toThrow();
    expect(act(w,'兼任 类别1').success).toBe(true);
  });
  it('可通过改制推翻前任制度，随之启停的法律立即改变行动权限', () => {
    const w = fixture();
    w.rules.laws.push({verb:'trade',institution:'分立',reason:'尚未建立交换渠道'});
    current(w).skills.编织=30;
    expect(act(w,'买入 丝 1').success).toBe(true);
    const changed=runText(w,'改制 分立');
    expect(changed.sites.甲.institution).toBe('分立');
    expect(changed.sites.乙.institution).toBe('共享');
    expect(changed.facts.some(f => f.text.includes('共享') && f.text.includes('分立'))).toBe(true);
    expect(()=>act(changed,'买入 丝 1')).toThrow(/交换渠道/);
    expect(()=>act(changed,'改制 分立')).toThrow(/已经/);
    expect(()=>act(changed,'改制 听来的设定')).toThrow();
    const restored=runText(changed,'改制 共享');
    expect(act(restored,'买入 丝 1').success).toBe(true);
  });

  it('改制必须先具备条件，检定失败消耗时间、损伤声望并增加当地压力', () => {
    const w=fixture(), p=current(w);
    p.skills.编织=0;
    expect(()=>act(w,'改制 分立')).toThrow(/支持/);
    p.bonds.弦=30;w.agents.弦.bonds.初=30;
    w.rng=1972;
    const failed=act(w,'改制 分立');
    expect(failed.success).toBe(false);
    expect(failed.hours).toBe(w.rules.calendar.hoursPerDay);
    expect(p.reputation).toBeLessThan(0);
    expect(w.sites.甲.pressures).toBeGreaterThan(0);
    expect(w.sites.甲.institution).toBe('共享');
    w.rules.features=w.rules.features.filter(f=>f!=='innovation');
    expect(()=>act(w,'改制 分立')).toThrow(/启用/);
  });
  it('拒绝多余参数伪造目标或绕开限制', () => {
    const w = fixture();
    expect(() => performAction(w,{verb:'inspect', item:'伪证'})).toThrow();
    expect(() => performAction(w,{verb:'wait', target:'乙',amount:1})).toThrow();
    expect(() => performAction(w,{verb:'trade',detail:'buy',item:'网',target:'点'})).toThrow();
    w.rules.laws.push({verb:'train',reason:'不可训练'});
    expect(() => act(w,'学习 编织')).toThrow(/不可训练/);
    w.rules.laws.push({verb:'adopt',reason:'不可取得身份'});
    current(w).skills.编织 = 3;
    expect(() => act(w,'创立身份 设计者 编织')).toThrow(/不可取得身份/);
  });

  it('只接受已知事件，实地查证和自拟方案会改变走向', () => {
    const w = fixture();
    const far = openEvent(w,{site:'丙',title:'未传开的消息',sides:['末'],days:3});
    expect(() => performAction(w,{verb:'help',target:far.id})).toThrow(/已知/);
    w.tracked = w.events[0].id;
    w.rng = 1972;
    const next = runText(w,'调查，然后提议「用丝换取一次共同勘察」');
    expect(next.facts.some(f => f.incident === w.tracked && f.actor === w.player && f.text.includes('调查'))).toBe(true);
    expect(next.events[0]).toMatchObject({outcome:'proposal',detail:'用丝换取一次共同勘察'});
    expect(next.tracked).toBeUndefined();
    expect(next.hour).toBe(5);
  });

  it('关系影响秘密和组建家庭，重建同时影响地点与资源', () => {
    const w = fixture();
    const p = current(w);
    expect(() => act(w,'结伴 弦')).toThrow();
    p.bonds.弦 = w.agents.弦.bonds.初 = 40;
    expect(act(w,'与弦交流').text).not.toContain('记号');
    expect(p.memories.some(m => m.includes('记号'))).toBe(true);
    w.agents.弦.boundary = '不结伴';
    expect(() => act(w,'结伴 弦')).toThrow();
    w.agents.弦.boundary = '';
    act(w,'结伴 弦');
    expect(p.partner).toBe('弦');
    expect(w.agents.弦.family).toContain('初');
    act(w,'重建');
    expect(w.sites.甲.condition).toBe(80);
    expect(p.assets.丝).toBe(7);
  });

  it('建议都能在初始快照中实际执行且支持带空格的名称', () => {
    const w = fixture();
    w.rules.recipes[0].name = '组合 丝，再生产';
    const commands = actionSuggestions(w);
    expect(commands.some(c=>c.includes('组合 丝'))).toBe(true);
    for (const text of commands) {
      expect(parseActions(w,text)).toHaveLength(1);
      expect(() => runText(w,text)).not.toThrow();
    }
  });
  it('按道路和生境移动，不提前抵达；禁止瞬移', () => {
    const w = fixture();
    expect(() => act(w, '去丙')).toThrow(/通路|相邻/);
    w.rules.species[0].habitats = ['未出现的地形'];
    expect(() => act(w, '去乙')).toThrow(/地形|生境/);
    delete w.rules.species[0].habitats;
    expect(act(w, '去乙').hours).toBe(9);
    expect(w.journey).toEqual({ to: '乙', end: 9 });
    expect(current(w).site).toBe('甲');
    expect(() => act(w, '调查')).toThrow();
  });

  it('不绕过限制，不为失败的校验消耗材料或随机状态', () => {
    const w = fixture();
    w.rules.laws = [{ verb: 'trade', site: '甲', reason: '交换冻结' }];
    const before = structuredClone(w);
    expect(() => act(w, '买入 丝 2')).toThrow(/交换冻结/);
    expect(() => act(w, '交流 线')).toThrow();
    expect(() => act(w, '使用 凭空设定的能力')).toThrow();
    expect(() => act(w, '生产 未定义物品')).toThrow();
    expect(() => performAction(w, { verb: 'give', target: '弦', item: '丝', amount: -5 })).toThrow();
    expect(() => performAction(w, { verb: 'wait', amount: Infinity })).toThrow();
    expect(() => performAction(w, { verb: 'invent' } as unknown as Intent)).toThrow();
    expect(w).toEqual(before);
  });

  it('生产受配方、资质、技能和场地限制，经营身份改善产出', () => {
    const w = fixture();
    w.rules.recipes[0].terrain = '别处';
    expect(() => act(w, '生产 制网')).toThrow(/地形|场地/);
    w.rules.recipes[0].terrain = '层';
    const p = current(w);
    p.skills.编织 = 30;
    const result = act(w, '生产 制网');
    expect(result.hours).toBe(3);
    expect(result.success).toBe(true);
    expect(p.assets.网).toBe(3);
    expect(p.assets.丝).toBe(6);
    expect(result.text).toMatch(/检定/);
    p.assets.丝 = 0;
    expect(() => act(w, '生产 制网')).toThrow(/丝/);
  });

  it('技能检定能失败，失败消耗时间、留下可复现的经验和结果', () => {
    const w = fixture();
    w.rng = 1972;
    current(w).skills.编织 = 0;
    current(w).attributes.感知 = 0;
    const copy = structuredClone(w);
    const result = act(w, '生产 制网');
    expect(result.success).toBe(false);
    expect(result.hours).toBe(3);
    expect(result).toEqual(act(copy, '生产 制网'));
    expect(w).toEqual(copy);
    expect(current(w).skills.编织).toBeGreaterThan(0);
    expect(current(w).assets.网).toBe(1);
  });

  it('交易与赠送转移物资，交换不依赖货币', () => {
    const w = fixture();
    const p = current(w);
    const site = w.sites.甲;
    const price = site.prices.丝;
    act(w, '买入 丝 2');
    expect(p.assets.丝).toBe(10);
    expect(p.assets.点).toBe(40 - 2 * price);
    expect(site.stock.丝).toBe(10);
    expect(site.stock.点).toBe(30 + 2 * price);
    act(w, '卖出 丝 2');
    expect(p.assets.丝).toBe(8);
    delete w.rules.currency;
    expect(() => act(w, '买入 丝')).toThrow(/交换/);
    act(w, '交换 丝 换 网 1');
    expect(p.assets.网).toBe(2);
    expect(p.assets.丝).toBeLessThan(8);
    act(w, '赠送 弦 网 2');
    expect(p.assets.网).toBe(0);
    expect(w.agents.弦.assets.网).toBe(3);
    expect(w.agents.弦.bonds.初).toBeGreaterThan(0);
    expect(w.agents.弦.memories.length).toBeGreaterThan(0);
  });

  it('学习、兼任、转任、授艺及研创由实际经验和已知知识驱动', () => {
    const w = fixture();
    const p = current(w);
    w.rules.roles.push({ name: '连接者', skill: '编织', level: 3, bonus: 0 });
    expect(() => act(w, '兼任 连接者')).toThrow(/编织/);
    act(w, '训练 编织');
    act(w, '兼任 连接者');
    expect(p.roles).toEqual(['编者', '连接者']);
    act(w, '转任 编者');
    expect(p.roles).toEqual(['编者']);
    act(w, '传授 弦 编织');
    expect(w.agents.弦.skills.编织).toBe(3);
    act(w, '创立身份 联合者 编织');
    expect(p.roles).toContain('联合者');
    expect(w.rules.roles.find(r => r.name === '联合者')?.skill).toBe('编织');
    expect(() => act(w, '创立身份 constructor 编织')).toThrow();
    expect(() => act(w, '学习 链接')).toThrow();
    p.skills.编织 = 30;
    act(w, '创造 链接');
    expect(p.knowledge).toContain('链接');
    expect(w.sites.甲.knowledge).toContain('链接');
  });

  it('按能力、技术与成本执行，关闭机制后不展示相应行动', () => {
    const w = fixture();
    w.rules.abilities[0].minimumTech = 999;
    expect(() => act(w, '使用 聚合')).toThrow();
    w.rules.abilities[0].minimumTech = 0;
    act(w, '使用 聚合');
    expect(current(w).assets.丝).toBe(7);
    expect(current(w).assets.网).toBe(2);
    w.rules.features = [];
    for (const text of ['训练 编织', '生产 制网', '买入 丝', '结伴 弦', '建立 联合体', '创造 链接']) {
      expect(() => act(w, text)).toThrow();
    }
    for (const command of actionSuggestions(w)) {
      expect(['train','produce','trade','bond','join','found','create']).not.toContain(parseActions(w,command)[0].verb);
    }
    expect(act(w, '等待 1 轮').hours).toBe(240);
  });

  it('建立、加入、退出组织，结盟和竞争会双向改变组织关系', () => {
    const w = fixture();
    act(w, '加入 左');
    expect(w.groups.左.members).toContain('初');
    act(w, '退出 左');
    expect(w.groups.左.members).not.toContain('初');
    act(w, '建立 中');
    expect(w.groups.中.members).toEqual(['初']);
    act(w, '结盟 左');
    const before = w.groups.中.relations.左;
    expect(before).toBeGreaterThan(0);
    expect(w.groups.左.relations.中).toBe(before);
    act(w, '竞争 左');
    expect(w.groups.中.relations.左).toBeLessThan(before);
    expect(() => act(w, '建立 __proto__')).toThrow();
  });
});
