import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, it } from 'vitest';
import { openEvent, record } from '@/sim/history';
import type { World } from '@/sim/model';
import WorldJournal from '@/ui/sim/WorldJournal.vue';
import { fixture } from './fixture';

const render = (world: World) => renderToString(createSSRApp(WorldJournal, { world }));

describe('世界见闻按来源披露', () => {
  it('未抵达的消息和走样的传闻不显示原文、远方当事人、当前状态或隐藏前因', async () => {
    const w = fixture();
    const secret = record(w, { site: '丙', text: '一份尚未传到的原始记录' });
    const event = openEvent(w, {
      title: '远方未核实的真实标题', site: '丙', sides: ['末'], days: 7, cause: secret.id,
    });
    w.tracked = event.id;
    const first = await render(w);
    expect(first).not.toContain(event.title);
    expect(first).not.toContain(secret.text);
    const source = w.facts.find(f => f.incident === event.id)!;
    w.reports.push({ fact: source.id, at: w.hour, confirmed: false, text: '远处似有变故', via: '转述' });
    const rumor = await render(w);
    expect(rumor).toContain('远处似有变故');
    expect(rumor).not.toContain(event.title);
    expect(rumor).not.toContain('涉及 末');
    expect(rumor).not.toContain(secret.text);
    expect(rumor).not.toContain('追溯前因');
    Object.assign(w.reports.at(-1)!, { confirmed: true, text: source.text });
    const verified = await render(w);
    expect(verified).toContain(event.title);
    expect(verified).not.toContain(secret.text);
    expect(verified).not.toContain('追溯前因');
    expect(verified).not.toContain('涉及 末');
  });

  it('到场后显示已知事件的调查和提议入口，关闭交换时不提供获利', async () => {
    const w = fixture();
    w.tracked = w.events[0].id;
    w.rules.features = [];
    const html = await render(w);
    expect(html).toContain('交换之争');
    expect(html).toContain('提出方案');
    expect(html).toContain('调查');
    expect(html).not.toContain('获利');
    expect(html).not.toContain(w.agents.弦.secret);
  });
});
