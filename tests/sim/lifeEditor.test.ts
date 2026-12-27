import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, it } from 'vitest';
import LifeEditor, { checkLifeDraft, lifeReadiness } from '@/ui/sim/LifeEditor.vue';
import type { RuleBook } from '@/sim/model';
import { book } from './fixture';

const render = (b: RuleBook) => renderToString(createSSRApp({ render: () => h(LifeEditor, { book: b }) }));

describe('可视化生命规则', () => {
  it('未启用生命模块时，不显示任何生命字段或遗留参数', async () => {
    const b = book();
    b.features = [];
    b.lifePolicy = { reproduction: 'solo', probability: 0.75, annualHazard: 0.26 };
    const text = await render(b);
    for (const word of ['生命规则', '繁衍', '寿命', '单体', '75%', '26%']) expect(text).not.toContain(word);
    expect(lifeReadiness(b)).toEqual({ birth: false, death: false });
  });

  it('独立开启单体繁衍、意外死亡时不误报家庭或衰老缺失，按物种展示生效值', async () => {
    const b = book();
    b.features = ['birth', 'death'];
    delete b.species[0].lifespan;
    expect(lifeReadiness(b)).toEqual({ birth: true, death: true });
    b.lifePolicy = { reproduction: 'none', annualHazard: 0.25, bySpecies: {
      序列: { reproduction: 'solo', probability: 0.6, cost: { 丝: 3 }, intervalDays: 7, maxOffspring: 6 },
    } };
    expect(lifeReadiness(b)).toEqual({ birth: false, death: false });
    const text = await render(b);
    for (const word of ['单体', '每 7 日', '60%', '25%', '丝 × 3', '后代上限 6', '生效预览', '确认应用生命规则', '放弃未应用修改']) {
      expect(text).toContain(word);
    }
    expect(text).not.toContain('结伴条件');
    expect(text).not.toContain('未设置有限寿命');
    b.features = ['death'];
    const lifeOnly = await render(b);
    expect(lifeOnly).not.toContain('繁衍');
    expect(lifeOnly).not.toContain('后代上限');
  });

  it('兼容组合、概率、成熟条件和个别覆盖会改变诊断，零概率不被默认值覆盖', async () => {
    const b = book();
    b.species.push({ name: '另一类', abilities: [] });
    b.lifePolicy = { compatibility: [], reproduction: 'pair' };
    expect(lifeReadiness(b).birth).toBe(true);
    b.lifePolicy.compatibility = [['另一类', '序列']];
    expect(lifeReadiness(b).birth).toBe(false);
    b.lifePolicy.bySpecies = { 序列: { probability: 0 } };
    expect(lifeReadiness(b).birth).toBe(true);
    const text = await render(b);
    expect(text).toContain('另一类 ↔ 序列');
    expect(text).toContain('成功率 0%');
    b.lifePolicy.bySpecies = { 序列: { maxParentAge: 1 } };
    expect(lifeReadiness(b).birth).toBe(true);
    b.lifePolicy.bySpecies = { 序列: { reproduction: 'both' } };
    b.lifePolicy.compatibility = [];
    expect(lifeReadiness(b).birth).toBe(false);
  });

  it('校验失败不污染原书，合法预览保留其他模块和现有物种定义', () => {
    const b = book();
    const original = structuredClone(b);
    expect(() => checkLifeDraft(b, { probability: 1.2 })).toThrow();
    expect(() => checkLifeDraft(b, { cost: { 不存在: 1 } })).toThrow();
    expect(() => checkLifeDraft(b, { compatibility: [['序列', '不存在']] })).toThrow();
    expect(() => checkLifeDraft(b, {}, [{ ...b.species[0], maturity: 55 }])).toThrow();
    const draft = checkLifeDraft(b, { maxAge: 55, lifespanVariation: 3, reproduction: 'solo' });
    expect(draft.species).toEqual(b.species);
    expect(draft.recipes).toEqual(b.recipes);
    expect(draft.lifePolicy?.maxAge).toBe(55);
    expect(b).toEqual(original);
  });
});
