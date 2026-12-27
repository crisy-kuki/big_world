import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, it } from 'vitest';
import { dailyAgents, trustedSecret } from '@/sim/agents';
import { openEvent, record } from '@/sim/history';
import { archiveHistory, lastEncounter, remember, rememberEvent, searchHistory } from '@/sim/memory';
import { current, period, year } from '@/sim/model';
import { advance, takeOver } from '@/sim/play';
import { pledge, respondToPledge, settlePromises } from '@/sim/pledges';
import { loadSnapshot } from '@/sim/snapshot';
import PersonalHistory from '@/ui/sim/PersonalHistory.vue';
import { fixture } from './fixture';

describe('往事、约定和自主计划', () => {
  it('早期约定跨过 65 次互动与 3 年后，亲历仍会改变对方是合作还是求助',()=>{
    const contact=(action:'keep'|'break')=>{
      const w=fixture();
      w.rules.features=['aging'];w.events=[];w.arrivals=[];
      const b=w.agents.弦;
      b.bonds.初=20;
      const p=pledge(w,current(w),b,'网',1,10);
      respondToPledge(w,p.id,action);
      for(let i=0;i<65;i++)rememberEvent(w,b,'普通交流'+i,'初');
      for(let i=0;i<2600;i++)record(w,{site:'甲',text:'日常'+i});
      archiveHistory(w);
      advance(w,3*year(w));
      const copy=loadSnapshot(JSON.parse(JSON.stringify(w)));
      expect(copy.agents.弦.memories).toHaveLength(0);
      expect(copy.facts.some(f=>f.id===p.source)).toBe(true);
      // Hold current affinity fixed. Only long-term experience should distinguish the responses.
      copy.agents.弦.bonds.初=24;
      copy.rules.features.push('messaging');
      advance(copy,period(copy));
      return copy.events.find(e=>e.sides.includes('初')&&e.sides.includes('弦'))?.title;
    };
    expect(contact('keep')).toContain('邀你合作');
    expect(contact('break')).toContain('向你求助');
  });
  it('32 次以后仍有长期恩怨，未完事件的多层前因和已知消息跨压缩、读档、接续保留', () => {
    const w = fixture();
    w.rules.features = ['succession', 'aging'];
    const a = current(w);
    const favor = record(w, { site: '甲', actor: '弦', subjects: [a.id], text: '弦曾救助了初' });
    rememberEvent(w, a, favor.text, '弦', favor.id);
    const old = record(w, { site: '甲', actor: '弦', subjects: ['线'], text: '曾到访甲' });
    const cause = record(w, { site: '甲', text: '起因' });
    const middle = record(w, { site: '甲', text: '转折', source: cause.id });
    const end = record(w, { site: '甲', text: '第三次交涉', source: middle.id });
    const e = openEvent(w, { site: '甲', title: '悬而未决', sides: ['弦', '线'], days: 300, cause: end.id });
    const p = pledge(w, a, w.agents.弦, '网', 1, 180);
    for (let i = 0; i < 65; i++) rememberEvent(w, a, '日常交谈 ' + i, '弦');
    expect(a.memories).toHaveLength(32);
    expect(lastEncounter(a, '弦')?.kind).toBe('promise');
    const hidden = record(w, { site: '丙', actor: '末', text: '尚未公开的原文' });
    w.reports.push({ fact: hidden.id, text: '远方有传闻', confirmed: false, via: '转述', at: w.hour });
    for (let i = 0; i < 2600; i++) record(w, { site: '甲', text: '日常消息' + i });
    archiveHistory(w);
    expect(w.facts.length).toBeLessThan(1800);
    expect(w.facts.map(f => f.id)).toEqual(expect.arrayContaining([cause.id, middle.id, end.id, p.source, favor.id]));
    expect(w.events.some(x => x.id === e.id)).toBe(true);
    expect(w.facts.some(x => x.id === old.id)).toBe(false);
    expect(searchHistory(w, { person: '弦', site: '甲', from: 0, to: 0, query: '到访' })).toHaveLength(1);
    expect(searchHistory(w, { query: '尚未公开' })).toHaveLength(0);
    expect(searchHistory(w, { query: '转述' })[0]).toMatchObject({ text: '远方有传闻', people: [], confirmed: false });
    advance(w, year(w) * 3);
    expect(a.memories).toHaveLength(0);
    const next = takeOver(loadSnapshot(JSON.parse(JSON.stringify(w))), '线', []);
    expect(next.promises?.[0]).toMatchObject({ from: '线', to: '弦', inheritedFrom: '初', state: 'open' });
    expect(current(next).recollections?.some(m => m.kind === 'favor' && m.other === '弦')).toBe(true);
    expect(w.promises?.[0].from).toBe('初');
    expect(loadSnapshot(JSON.parse(JSON.stringify(next)))).toEqual(next);
  });

  it('守约、主动背约及第三人介入分别扣除真实物资、留下嫌隙或改变三方关系', () => {
    for (const action of ['keep', 'break', 'assist'] as const) {
      const w = fixture();
      const a = current(w), b = w.agents.弦;
      w.agents.线.site = a.site;
      const debtor = action === 'assist' ? w.agents.线 : a;
      const p = pledge(w, debtor, b, '丝', 2, 2);
      respondToPledge(w, p.id, action);
      expect(a.assets.丝).toBe(action === 'break' ? 8 : 6);
      expect(b.assets.丝).toBe(action === 'break' ? 8 : 10);
      expect(p.state).toBe(action === 'break' ? 'broken' : 'kept');
      expect(() => respondToPledge(w, p.id, action)).toThrow();
      if (action === 'break') {
        expect(b.traits).toContain('谨慎');
        expect(b.bonds[a.id]).toBeLessThan(0);
        expect(w.events.some(e => e.cause === p.result)).toBe(true);
      }
      if (action === 'assist') {
        expect(debtor.assets.丝).toBe(8);
        expect(debtor.bonds[a.id]).toBeGreaterThan(0);
        expect(b.bonds[a.id]).toBeGreaterThan(0);
      }
    }
  });

  it('到期失约只处理一次。禁止赠予以及物资不足时不能凭空履约', () => {
    const w = fixture(), a = current(w), b = w.agents.弦;
    const p = pledge(w, a, b, '丝', 9, 2);
    expect(() => respondToPledge(w, p.id, 'keep')).toThrow();
    w.rules.laws.push({ verb: 'give', reason: '暂停' });
    expect(() => pledge(w, b, a, '网')).toThrow();
    advance(w, period(w) * 2);
    const rep = a.reputation;
    expect(p.state).toBe('broken');
    settlePromises(w);
    expect(a.reputation).toBe(rep);
    expect(() => loadSnapshot({ ...w, promises: [{ ...p, to: '不存在' }] })).toThrow();
  });

  it('旧怨影响数十次交流后的主动联络，个性和底线影响保密、欺骗与反悔', () => {
    const w = fixture(), a = w.agents.弦, p = current(w);
    w.rules.features = ['messaging'];
    w.events = [];
    a.bonds[p.id] = -30;
    rememberEvent(w, a, '初曾损害我的利益', p.id);
    for (let i = 0; i < 45; i++) remember(a, '路过 ' + i);
    w.hour += period(w);
    dailyAgents(w);
    expect(w.events.some(e => e.title.includes('报复'))).toBe(true);
    a.traits = ['狡猾'];
    a.boundary = '保密';
    expect(trustedSecret(w, a, p)).toBe('');
    a.boundary = '';
    expect(trustedSecret(w, a, p)).toContain('放弃');
    expect(w.reports.some(r => r.text.includes(a.secret))).toBe(false);
    const offer = pledge(w, a, p, '网', 1, 3);
    w.hour += period(w);
    dailyAgents(w);
    expect(offer.state).toBe('broken');
    expect(a.assets.网).toBe(1);
  });

  it('从缺料采购到生产，风险或新消息会触发可追溯的新计划', () => {
    const w = fixture(), a = w.agents.弦;
    w.rules.features = ['production', 'exchange', 'messaging', 'environment'];
    w.events = [];
    a.assets.丝 = 1;
    w.hour += period(w);
    dailyAgents(w);
    expect(a.strategy?.steps).toEqual(['trade', 'work']);
    expect(a.assets.丝).toBe(2);
    expect(a.assets.点).toBeLessThan(40);
    w.hour += period(w);
    dailyAgents(w);
    expect(a.assets.网).toBe(2);
    const f = record(w, { site: '甲', text: '甲的环境恶化' });
    w.hour += period(w);
    dailyAgents(w);
    expect(a.strategy?.evidence).toBe(f.id);
    expect(a.strategy?.reason).toContain('恶化');
    w.sites.甲.condition = 5;
    w.hour += period(w);
    dailyAgents(w);
    expect(a.site).toBe('乙');
  });

  it('三方竞争会把愿意出面的同伴卷入事件，公开界面不会泄露私人秘密和异地约定', async () => {
    const w = fixture(), a = w.agents.弦, p = current(w), c = w.agents.线;
    w.events = [];
    w.rules.features = ['messaging', 'organizations'];
    c.site = '甲';
    a.bonds[p.id] = -55;
    a.bonds[c.id] = c.bonds[a.id] = 70;
    w.hour += period(w);
    dailyAgents(w);
    expect(w.events.find(e => e.sides.includes(p.id))?.sides).toContain(c.id);
    c.site = '丙';
    pledge(w, c, w.agents.末, '网', 7, 2);
    const text = await renderToString(createSSRApp(PersonalHistory, { world: w }));
    expect(text).toContain('立约');
    expect(text).not.toContain('网 × 7');
    expect(text).not.toContain(a.secret);
  });
});
