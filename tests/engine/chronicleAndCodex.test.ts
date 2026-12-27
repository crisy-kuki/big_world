import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { buildChronicleMarkdown } from '@/engine/chronicleExport';
import {
  buildDefaultTraitCardContent,
  discoverEncounterGroupCard,
  ENCOUNTER_GROUP_TEMPLATES,
} from '@/engine/codexEngine';
import { chooseReincarnate, settleDeath } from '@/engine/deathAndLegacy';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import type { WorldSave } from '@/types/world';

describe('Encounter group template pool & Markdown chronicle exporter', () => {
  it('provides 12+ encounter group templates with >= 3 distinct templates per location kind and full trait guides', () => {
    expect(ENCOUNTER_GROUP_TEMPLATES.length).toBeGreaterThanOrEqual(12);
    const kinds: Array<'city' | 'town' | 'village' | 'wilderness'> = [
      'city',
      'town',
      'village',
      'wilderness',
    ];
    for (const kind of kinds) {
      const matching = ENCOUNTER_GROUP_TEMPLATES.filter((t) => t.locationKinds.includes(kind));
      expect(matching.length, `${kind} 至少应有 3 个游历群体模板`).toBeGreaterThanOrEqual(3);
    }

    // All names must be unique and every sharedTrait & personalTraitName must have a real guide
    const names = new Set(ENCOUNTER_GROUP_TEMPLATES.map((t) => t.name));
    expect(names.size).toBe(ENCOUNTER_GROUP_TEMPLATES.length);

    for (const tpl of ENCOUNTER_GROUP_TEMPLATES) {
      for (const tr of [...tpl.sharedTraits, tpl.personalTraitName]) {
        const content = buildDefaultTraitCardContent(tr);
        expect(content.summary, `特质「${tr}」应有真实预设指南`).not.toMatch(/独特品性|世间少见/);
      }
    }

    // Traveling across every location on the map discovers distinct non-repeating encounter group templates
    const pack = loadAncientEraPack();
    let save = createWorld({ seed: 'codex-variety', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' }, pack);
    save = spawnNewborn(save, pack);
    const discoveredNames: string[] = [];
    for (const loc of save.map.locations) {
      const res = discoverEncounterGroupCard(save, loc.id);
      save = res.save;
      expect(res.groupCard, `${loc.name} (${loc.kind}) 应能发现群体卡`).not.toBeNull();
      discoveredNames.push(res.groupCard!.name);
    }
    expect(new Set(discoveredNames).size).toBe(save.map.locations.length);
  });

  it('exports a structured chronological Markdown chronicle with world overview, biographies, high-weight facts, and drifted legends', () => {
    const pack = loadAncientEraPack();
    let save = createWorld(
      {
        seed: 'chronicle-seed',
        eraId: 'ancient',
        presetId: 'stable_county',
        chaos: 'unrest',
        customBackground: {
          premise: '盐税重重，江湖暗涌。',
          longBackground: '清河郡素以盐漕闻名，近年税吏横行。',
          centralConflict: '官署与民间盐帮积怨渐深。',
        },
      },
      pack,
    );
    save = spawnNewborn(save, pack);
    while (save.phase === 'infancy') {
      save = chooseInfancyDomain(save, 'weather', pack);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    }

    const gen1Name = save.characters[save.activeCharacterId].name;
    save = settleDeath(save, '暗巷遭伏身亡', pack);
    save = chooseReincarnate(save, pack);

    // Advance year by 20 years and add high-weight + low-weight facts & AI-drifted legend
    const enriched: WorldSave = {
      ...save,
      year: save.year + 20,
      facts: [
        ...save.facts,
        {
          id: 'fact_low_noise',
          year: save.year - 2,
          season: 'spring',
          locationId: save.map.locations[0].id,
          involvedNpcIds: [],
          tags: ['ambient'],
          summary: '低权重寻常市集闲事',
          weight: 1,
        },
        {
          id: 'fact_major_crisis',
          year: save.year - 1,
          season: 'autumn',
          locationId: save.map.locations[0].id,
          involvedNpcIds: [],
          tags: ['major'],
          summary: '北渡官盐大案震惊全郡',
          weight: 3,
        },
      ],
      legends: save.legends.map((l, idx) =>
        idx === 0 ? { ...l, aiDriftedText: '坊间传言其人曾在月夜孤身退百贼，遗物化作灵光。' } : l,
      ),
    };

    const md = buildChronicleMarkdown(enriched, pack);
    expect(md).toContain(`# 《大世书》历代编年史 · ${enriched.worldTitle}`);
    expect(md).toContain('## 一、世界志与风土');
    expect(md).toContain('清河郡素以盐漕闻名');
    expect(md).toContain('## 二、历代生平录');
    expect(md).toContain(`第 1 世 · ${gen1Name}`);
    expect(md).toContain('暗巷遭伏身亡');
    expect(md).toContain('当世在世 · 第 2 世');
    expect(md).toContain('## 三、世事编年（重要纪事）');
    expect(md).toContain('★ 北渡官盐大案震惊全郡');
    expect(md).not.toContain('低权重寻常市集闲事');
    expect(md).toContain('## 四、坊间传说录');
    expect(md).toContain('旧闻原貌');
    expect(md).toContain('今世流传');
    expect(md).toContain('坊间传言其人曾在月夜孤身退百贼');
  });
});
