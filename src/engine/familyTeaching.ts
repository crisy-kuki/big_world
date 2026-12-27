import type { Character, RelationshipType, SkillKey } from '@/types/character';
import type { EraPack } from '@/types/era';
import type { WorldSave } from '@/types/world';
import { BASELINE, SKILL_LABELS } from './constants';
import { appendEventLog, appendNarrative } from './eventLog';
import { advanceDays, recordSkillExperience } from './timeAndSim';

export const LESSON_DAYS = 7;
export const LESSONS_PER_YEAR = 2;
export const LESSON_AFFINITY = 6;
const START_AGE = 6;

/** Both the panel and the command use the same eligibility and yearly quota. */
export function familyStudents(save: WorldSave) {
  const teacher = save.characters[save.activeCharacterId];
  if (!teacher || teacher.status !== 'alive') return [];
  const family = new Map<string, 'child' | 'apprentice'>();
  for (const id of teacher.family.childIds) family.set(id, 'child');
  for (const rel of teacher.relationships) {
    if (rel.type === 'child' || rel.type === 'apprentice') family.set(rel.targetId, rel.type);
  }
  if (!family.size) return [];

  const lessons = new Map<string, number>();
  const latest = new Map<string, string>();
  for (let i = save.eventLog.length - 1; i >= 0; i--) {
    const event = save.eventLog[i];
    if (event.year < save.year) break;
    if (event.type !== 'family_lesson' || typeof event.payload?.studentId !== 'string') continue;
    const id = event.payload.studentId;
    lessons.set(id, (lessons.get(id) ?? 0) + 1);
    if (!latest.has(id)) latest.set(id, event.summary);
  }

  return [...family].flatMap(([id, kind]) => {
    const student = save.characters[id];
    if (!student || student.id === teacher.id || student.status !== 'alive' || student.retired) return [];
    const age = save.year - student.birthYear;
    const place = save.map.locations.find(l => l.id === student.locationId)?.name ?? '外地';
    const remaining = Math.max(0, LESSONS_PER_YEAR - (lessons.get(id) ?? 0));
    const skills = (Object.keys(SKILL_LABELS) as SkillKey[])
      .filter(k => teacher.skills[k] > student.skills[k] && student.skills[k] < BASELINE.skillMax)
      .sort((a, b) => teacher.skills[b] - teacher.skills[a]);
    let reason: string | undefined;
    if (save.phase !== 'adult' || save.pendingRoll) reason = '请在自由行动时传艺。';
    else if (age < START_AGE) reason = `满 ${START_AGE} 岁可启蒙。`;
    else if (student.locationId !== teacher.locationId) reason = `须前往${place}当面传授。`;
    else if (!remaining) reason = '今年的课程已满，来年再教。';
    else if (!skills.length) reason = '对方已学会你所擅长的技艺。';
    return [{
      student, kind, age, place, remaining, skills, reason, latest: latest.get(id),
      affinity: student.relationships.find(r => r.targetId === teacher.id)?.affinity ?? 0,
    }];
  });
}

function deepenBond(person: Character, targetId: string, type: RelationshipType): Character {
  const relationships = person.relationships.some(r => r.targetId === targetId)
    ? person.relationships.map(r => r.targetId !== targetId
      ? r
      : { ...r, affinity: Math.min(100, r.affinity + LESSON_AFFINITY) })
    : [...person.relationships, { targetId, type, affinity: LESSON_AFFINITY }];
  return { ...person, relationships };
}

export function teachFamily(save: WorldSave, npcId: string, skill: SkillKey, pack: EraPack): WorldSave {
  const pupil = familyStudents(save).find(row => row.student.id === npcId);
  if (!pupil) throw new Error('只能向自己健在的子女或徒弟传艺。');
  if (pupil.reason) throw new Error(pupil.reason);
  if (!pupil.skills.includes(skill)) throw new Error('只能传授自己比对方更熟练的技艺。');
  const teacher = save.characters[save.activeCharacterId];
  const { student, kind } = pupil;
  let next = recordSkillExperience(save, student.id, skill);
  const trained = next.characters[student.id];
  const level = trained.skills[skill];
  const progress = trained.skillProgress[skill] ?? 0;
  const result = level > student.skills[skill]
    ? `升至 +${level}`
    : `历练 ${progress}/${BASELINE.skillExpPerRank}`;
  const summary = `${teacher.name}传授${student.name}「${SKILL_LABELS[skill]}」${LESSON_DAYS} 日，${result}。`;
  next = {
    ...next,
    characters: {
      ...next.characters,
      [teacher.id]: deepenBond(teacher, student.id, kind),
      [student.id]: deepenBond(trained, teacher.id, kind === 'child' ? 'parent' : 'mentor'),
    },
  };
  next = appendEventLog(next, {
    type: 'family_lesson', actorId: teacher.id, locationId: teacher.locationId, summary,
    payload: { studentId: student.id, skill, level, progress, days: LESSON_DAYS },
  });
  next = appendNarrative(next, 'narration', `【家门传艺】${summary}朝夕相处，你们愈发亲近。`);
  // Book the lesson in the year it began, even if the last day falls in spring.
  return advanceDays(next, LESSON_DAYS, pack);
}
