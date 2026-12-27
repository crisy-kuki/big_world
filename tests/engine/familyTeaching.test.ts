import { describe, expect, it } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { settleDeath } from '@/engine/deathAndLegacy';
import { familyStudents } from '@/engine/familyTeaching';
import { dispatchGameCommand } from '@/engine/gameController';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { advanceDays } from '@/engine/timeAndSim';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';
import FamilyTeaching from '@/ui/components/FamilyTeaching.vue';

const pack = createFixtureEraPack();

function family(kind: 'apprentice' | 'child' = 'child') {
  const world = createWorld({
    seed: 'family-teaching', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful',
  }, pack);
  const life = skipInfancy(spawnNewborn(world, pack), pack, { allowGen1: true });
  const teacher = life.characters[life.activeCharacterId];
  const student = Object.values(life.characters).find(c =>
    c.id !== teacher.id && c.depth === 'full' && c.status === 'alive' &&
    !teacher.relationships.some(r => r.targetId === c.id),
  )!;
  const save: WorldSave = {
    ...life, dayOfYear: 1, pendingWishChoices: undefined,
    characters: {
      ...life.characters,
      [teacher.id]: {
        ...teacher, birthYear: life.year - 42,
        skills: { ...teacher.skills, craft: 3, lore: 1, stealth: 0 },
        family: { ...teacher.family, childIds: kind === 'child' ? [student.id] : [] },
        relationships: [...teacher.relationships, { targetId: student.id, type: kind, affinity: 76 }],
      },
      [student.id]: {
        ...student, birthYear: life.year - 17, locationId: teacher.locationId,
        skills: { ...student.skills, craft: 0, lore: 0, stealth: 0 }, skillProgress: {},
        family: { ...student.family, parentIds: kind === 'child' ? [teacher.id] : [] },
        relationships: [{ targetId: teacher.id, type: kind === 'child' ? 'parent' : 'mentor', affinity: 98 }],
      },
    },
  };
  const teach = { type: 'TEACH_FAMILY', npcId: student.id, skill: 'craft' } as const;
  return { save, teacher, student, teach };
}

describe('家门传艺', () => {
  it('面板说明传艺成本、对象和读档后的课程上限', async () => {
    const { save, teach, student } = family();
    const render = (life: WorldSave) => renderToString(createSSRApp({
      render: () => h(FamilyTeaching, { save: life }),
    }));
    const ready = await render(save);
    expect(ready).toContain(student.name);
    expect(ready).toContain('亲授 7 日');
    expect(ready).toContain('今年还可学 2 次');
    const one = dispatchGameCommand(save, teach, pack).save;
    const two = dispatchGameCommand(one, teach, pack).save;
    const full = await render(migrateSave(JSON.parse(JSON.stringify(two))));
    expect(full).toContain('今年的课程已满');
    expect(full).toContain('升至 +1');
    expect(full).not.toContain('亲授 7 日');
  });

  it.each(['child', 'apprentice'] as const)('亲授 %s 花费七日，亲近双向增加，读档和接班后保留技能历练', kind => {
    const { save, student, teacher, teach } = family(kind);
    const next = dispatchGameCommand(save, teach, pack).save;
    expect(next.dayOfYear - save.dayOfYear).toBe(7);
    expect(next.characters[student.id].skillProgress.craft).toBe(1);
    expect(next.characters[student.id].relationships[0].affinity).toBe(100);
    expect(next.characters[teacher.id].relationships.find(r => r.targetId === student.id)?.affinity).toBe(82);
    expect(save.characters[student.id].skillProgress.craft).toBeUndefined();
    const loaded = migrateSave(JSON.parse(JSON.stringify(next)));
    expect(familyStudents(loaded)[0].remaining).toBe(1);
    const ended = settleDeath(loaded, '意外', pack);
    const taken = dispatchGameCommand(ended, { type: 'CHOOSE_TAKEOVER', candidateId: student.id }, pack).save;
    expect(taken.characters[taken.activeCharacterId].skillProgress.craft).toBe(1);
  });

  it('每位后辈每年两次，跨年按开课年份计，调换技能不能绕过次数', () => {
    const { save, teach, student } = family();
    const one = dispatchGameCommand({ ...save, dayOfYear: 345 }, teach, pack).save;
    const two = dispatchGameCommand(one, teach, pack).save;
    expect(two.characters[student.id].skills.craft).toBe(1);
    expect(() => dispatchGameCommand(two, { ...teach, skill: 'lore' }, pack)).toThrow(/今年/);
    const nextYear = advanceDays(two, 2, pack);
    expect(familyStudents(nextYear)[0].remaining).toBe(2);
    const throughWinter = dispatchGameCommand({ ...save, dayOfYear: 359 }, teach, pack).save;
    expect(throughWinter.year).toBe(save.year + 1);
    expect(familyStudents(throughWinter)[0].remaining).toBe(2);
  });

  it('幼年受教升阶不挤占十六岁成年时的入门技艺', () => {
    const { save, student, teach } = family();
    const child = {
      ...save.characters[student.id], birthYear: save.year - 15,
      occupation: '幼童', socialClass: 'artisan' as const,
    };
    const start = { ...save, characters: { ...save.characters, [child.id]: child } };
    const one = dispatchGameCommand(start, teach, pack).save;
    const two = dispatchGameCommand(one, teach, pack).save;
    const after = advanceDays(two, 360, pack).characters[student.id];
    const total = (s: typeof after.skills) => Object.values(s).reduce((sum, rank) => sum + rank, 0);
    expect(after.occupation).not.toBe('幼童');
    expect(after.skills.craft).toBeGreaterThanOrEqual(1);
    expect(total(after.skills)).toBe(total(child.skills) + 3);
  });

  it('不能教授陌生人、异地或已故后辈，也不能传授自己尚未掌握的技艺', () => {
    const { save, teach, teacher, student } = family();
    const foreign = Object.values(save.characters).find(c => c.id !== teacher.id && c.id !== student.id)!;
    expect(() => dispatchGameCommand(save, { ...teach, npcId: foreign.id }, pack)).toThrow(/子女|徒弟/);
    expect(() => dispatchGameCommand(save, { ...teach, skill: 'stealth' }, pack)).toThrow(/技艺/);
    for (const override of [{ locationId: 'away' }, { status: 'dead' as const }, { birthYear: save.year - 3 }]) {
      const unavailable = { ...save, characters: {
        ...save.characters, [student.id]: { ...save.characters[student.id], ...override },
      } };
      expect(() => dispatchGameCommand(unavailable, teach, pack)).toThrow();
    }
    expect(() => dispatchGameCommand({ ...save, phase: 'combat' }, teach, pack)).toThrow();
  });
});
