import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { buildWorldTimeline } from '@/engine/timelineBuilder';
import { createWorld } from '@/engine/worldGen';
import { spawnNewborn } from '@/engine/infancy';
import {
  loadAudioPrefs,
  playCritFailure,
  playCritSuccess,
  playDiceRoll,
  playPageTurn,
  playTravelHooves,
  resetAudioPrefsCacheForTests,
  setAudioMuted,
  setAudioVolume,
} from '@/ui/audio/soundEffects';
import { buildBiographyCardData } from '@/ui/canvas/biographyCardPng';
import {
  createWeatherParticles,
  resolveWeatherParticleMode,
  stepWeatherParticles,
} from '@/ui/canvas/weatherParticles';
import type { Biography } from '@/types/world';

describe('Milestone 5: WebAudio SFX, weather particles, centennial timeline & biography card data', () => {
  const pack = loadAncientEraPack();

  it('safely handles audio preferences and no-ops SFX calls in headless/Node environments', () => {
    resetAudioPrefsCacheForTests();
    const initial = loadAudioPrefs();
    expect(initial.muted).toBe(false);
    expect(initial.volume).toBeGreaterThan(0);

    const muted = setAudioMuted(true);
    expect(muted.muted).toBe(true);
    const vol = setAudioVolume(0.75);
    expect(vol.volume).toBe(0.75);
    expect(setAudioVolume(5).volume).toBe(1);
    expect(setAudioVolume(-1).volume).toBe(0);

    // Must never throw without AudioContext
    expect(() => {
      playDiceRoll();
      playCritSuccess();
      playCritFailure();
      playPageTurn();
      playTravelHooves();
    }).not.toThrow();

    setAudioMuted(false);
  });

  it('selects seasonal/event weather particle modes and advances particles within bounds', () => {
    let save = createWorld(
      { seed: 'm5-weather', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = { ...save, season: 'winter' };
    expect(resolveWeatherParticleMode(save)).toBe('snow');

    save = { ...save, season: 'autumn' };
    expect(resolveWeatherParticleMode(save)).toBe('leaves');

    save = { ...save, season: 'spring' };
    expect(resolveWeatherParticleMode(save)).toBe('rain');

    save = { ...save, season: 'summer', chaos: 'chaotic' };
    expect(resolveWeatherParticleMode(save)).toBe('embers');

    const particles = createWeatherParticles('snow', 480, 280, 16);
    expect(particles).toHaveLength(16);
    const yBefore = particles[0].y;
    stepWeatherParticles(particles, 'snow', 480, 280, 50);
    expect(particles[0].y).not.toBe(yBefore);
  });

  it('aggregates centennial world timeline with category filters and builds rice-paper biography card data', () => {
    let save = createWorld(
      { seed: 'm5-timeline', eraId: 'ancient', presetId: 'stable_county', chaos: 'unrest' },
      pack,
    );
    save = spawnNewborn(save, pack);

    const bio: Biography = {
      id: 'bio_1',
      characterId: 'char_old',
      generation: 1,
      name: '林远山',
      birthYear: save.year - 62,
      deathYear: save.year - 2,
      deathCause: '寿终正寝',
      deathLocationName: '清河镇',
      backgroundTitle: '农家子弟',
      wishCompleted: true,
      epithet: '清河义侠',
      eulogy: '半生仗义走江湖，一卷残灯照清河。',
      summary: '少年出身农家，中年剿匪安民，晚年归乡立宅。',
      highlights: ['剿平黑风寨', '修筑清河渡口'],
    };

    save = {
      ...save,
      biographies: [bio],
      facts: [
        ...save.facts,
        {
          id: 'fact_war_1',
          year: save.year - 10,
          season: 'autumn',
          locationId: save.map.locations[0].id,
          involvedNpcIds: [],
          tags: ['war'],
          summary: '流寇攻掠城郊，乡勇奋力击退。',
          weight: 4,
        },
        {
          id: 'fact_dis_1',
          year: save.year - 5,
          season: 'summer',
          locationId: save.map.locations[0].id,
          involvedNpcIds: [],
          tags: ['weather', 'disaster'],
          summary: '大旱连月，河渠干涸。',
          weight: 4,
        },
      ],
    };

    const allGroups = buildWorldTimeline(save, 'all', 'desc');
    expect(allGroups.length).toBeGreaterThanOrEqual(3);
    expect(allGroups[0].year).toBeGreaterThanOrEqual(allGroups[allGroups.length - 1].year);

    const warGroups = buildWorldTimeline(save, 'war');
    expect(warGroups.flatMap((g) => g.items).some((i) => i.detail.includes('流寇攻掠'))).toBe(true);
    expect(warGroups.flatMap((g) => g.items).every((i) => i.category === 'war')).toBe(true);

    const disasterGroups = buildWorldTimeline(save, 'disaster');
    expect(disasterGroups.flatMap((g) => g.items).some((i) => i.detail.includes('大旱连月'))).toBe(true);

    const legacyGroups = buildWorldTimeline(save, 'legacy');
    expect(legacyGroups.flatMap((g) => g.items).some((i) => i.title.includes('林远山'))).toBe(true);

    const cardData = buildBiographyCardData(bio, save);
    expect(cardData.name).toBe('林远山');
    expect(cardData.epithet).toBe('清河义侠');
    expect(cardData.lifespanLabel).toContain('60 岁');
    expect(cardData.highlights).toHaveLength(2);
  });
});
