import { describe, expect, it } from 'vitest';
import { buildBaseSystemPrompt } from '@/ai/prompts';
import { loadAncientEraPack } from '@/data/ancient';
import { parseEraPackJson } from '@/data/eraPackSchema';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import {
  buildingKindToSprite,
  getSeasonalPalette,
  getSpritePixelMatrix,
  locationKindToSprite,
  PIXEL_SPRITE_KEYS,
  terrainToSprite,
} from '@/ui/canvas/pixelSprites';
import type { BuildingKind, LocationKind, Season, TerrainKind } from '@/types/world';

describe('Stage 3: 16x16 procedural pixel sprites, seasonal palettes, supernatural knob & custom EraPack import', () => {
  it('defines strictly 16x16 pixel matrices for every sprite and distinct seasonal palettes', () => {
    expect(PIXEL_SPRITE_KEYS.length).toBeGreaterThanOrEqual(20);
    for (const key of PIXEL_SPRITE_KEYS) {
      const mat = getSpritePixelMatrix(key);
      expect(mat.length, `${key} 应为 16 行`).toBe(16);
      for (let r = 0; r < 16; r++) {
        expect(mat[r].length, `${key} 第 ${r} 行应为 16 列`).toBe(16);
      }
    }

    const seasons: Season[] = ['spring', 'summer', 'autumn', 'winter'];
    const foliageColors = new Set(seasons.map((s) => getSeasonalPalette(s).foliageMain));
    const groundColors = new Set(seasons.map((s) => getSeasonalPalette(s).wildGround));
    expect(foliageColors.size).toBe(4);
    expect(groundColors.size).toBe(4);

    const bKinds: BuildingKind[] = ['inn', 'market', 'clinic', 'yamen', 'notice', 'home', 'shrine', 'camp'];
    for (const bk of bKinds) {
      expect(PIXEL_SPRITE_KEYS).toContain(buildingKindToSprite(bk));
    }
    const lKinds: LocationKind[] = ['city', 'town', 'village', 'wilderness'];
    for (const lk of lKinds) {
      expect(PIXEL_SPRITE_KEYS).toContain(locationKindToSprite(lk, true));
      expect(locationKindToSprite(lk, false)).toBe('map_fog');
    }
    const tKinds: TerrainKind[] = ['plain', 'hill', 'forest', 'river', 'mountain'];
    for (const tk of tKinds) {
      expect(PIXEL_SPRITE_KEYS).toContain(terrainToSprite(tk));
    }
  });

  it('wires supernatural knob into WorldSave and AI system prompt (default none, optional low)', () => {
    const pack = loadAncientEraPack();
    const defaultWorld = spawnNewborn(
      createWorld({ seed: 'sup-none', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful' }, pack),
      pack,
    );
    expect(defaultWorld.supernatural).toBe('none');
    expect(buildBaseSystemPrompt(buildAiContextSlice(defaultWorld, pack))).toContain('严禁超自然');

    const lowMagicWorld = spawnNewborn(
      createWorld(
        {
          seed: 'sup-low',
          eraId: pack.id,
          presetId: pack.presets[0].id,
          chaos: 'unrest',
          supernatural: 'low',
        },
        pack,
      ),
      pack,
    );
    expect(lowMagicWorld.supernatural).toBe('low');
    const slice = buildAiContextSlice(lowMagicWorld, pack);
    expect(slice.supernatural).toBe('low');
    expect(buildBaseSystemPrompt(slice)).toContain('低魔/微超自然');
  });

  it('parses valid external EraPack JSON without mutating built-in pack and reports clear field errors on invalid JSON', () => {
    const builtIn = loadAncientEraPack();
    const customClone = JSON.parse(JSON.stringify(builtIn));
    customClone.id = 'custom_tang_zhiguai';
    customClone.name = '盛唐志怪（外部测试包）';
    customClone.presets[0].name = '长安坊市夜谈';

    const parsed = parseEraPackJson(JSON.stringify(customClone));
    expect(parsed.id).toBe('custom_tang_zhiguai');
    expect(parsed.name).toBe('盛唐志怪（外部测试包）');
    // Built-in ancient pack remains untouched
    expect(loadAncientEraPack().id).toBe('ancient');
    expect(loadAncientEraPack().presets[0].name).not.toBe('长安坊市夜谈');

    // Invalid JSON text -> clear Chinese error
    expect(() => parseEraPackJson('{not json')).toThrow(/不是合法的 JSON/);

    // Missing required fields -> clear Chinese field-path error
    const broken = { ...customClone, name: '', worldEvents: [] };
    expect(() => parseEraPackJson(JSON.stringify(broken))).toThrow(/时代包字段校验未通过.*name|worldEvents/);
  });
});
