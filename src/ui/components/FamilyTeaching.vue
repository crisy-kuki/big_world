<script setup lang="ts">
import { computed, ref } from 'vue';
import { BASELINE, SKILL_LABELS } from '@/engine/constants';
import { familyStudents, LESSON_AFFINITY, LESSON_DAYS, LESSONS_PER_YEAR } from '@/engine/familyTeaching';
import type { SkillKey } from '@/types/character';
import type { GameCommand } from '@/types/scene';
import type { WorldSave } from '@/types/world';

const props = defineProps<{ save: WorldSave; disabled?: boolean }>();
const emit = defineEmits<{ (e: 'command', cmd: GameCommand): void }>();
const selected = ref<Record<string, SkillKey>>({});
const students = computed(() => familyStudents(props.save).map(row => {
  const choice = selected.value[row.student.id];
  const skill = row.skills.includes(choice) ? choice : row.skills[0];
  const rank = row.student.skills[skill];
  const exp = row.student.skillProgress[skill] ?? 0;
  const progress = exp + 1 >= BASELINE.skillExpPerRank
    ? `本次可升至 +${rank + 1}`
    : `历练 ${exp} → ${exp + 1}/${BASELINE.skillExpPerRank}`;
  return { ...row, skill, progress };
}));
</script>

<template>
  <section class="teaching" aria-label="家门传艺">
    <h4 class="serif">家门传艺</h4>
    <p v-if="!students.length" class="muted">
      有了子女或收徒后，可在此亲授技艺。后辈接班时会保留所学。
    </p>
    <template v-else>
      <p class="muted">
        每人每年可学 {{ LESSONS_PER_YEAR }} 次，每次历练 +1、彼此好感各 +{{ LESSON_AFFINITY }}（上限 100）。接班时保留所学。
      </p>
      <article v-for="row in students" :key="row.student.id">
        <div class="heading">
          <strong>{{ row.student.name }}</strong>
          <span class="badge">{{ row.kind === 'child' ? '子女' : '徒弟' }}</span>
          <span>{{ row.age }} 岁 · {{ row.place }} · 好感 {{ row.affinity }}</span>
          <span class="quota">今年还可学 {{ row.remaining }} 次</span>
        </div>
        <p v-if="row.reason" class="muted">{{ row.reason }}</p>
        <div v-else class="actions">
          <select
            :aria-label="`选择传授给${row.student.name}的技艺`"
            :value="row.skill"
            :disabled="props.disabled"
            @change="selected[row.student.id] = ($event.target as HTMLSelectElement).value as SkillKey"
          >
            <option v-for="skill in row.skills" :key="skill" :value="skill">
              {{ SKILL_LABELS[skill] }} +{{ row.student.skills[skill] }}（你 +{{ props.save.characters[props.save.activeCharacterId].skills[skill] }}）
            </option>
          </select>
          <span class="muted">{{ row.progress }}</span>
          <button
            type="button" class="gold" :disabled="props.disabled"
            @click="emit('command', { type: 'TEACH_FAMILY', npcId: row.student.id, skill: row.skill })"
          >亲授 {{ LESSON_DAYS }} 日</button>
        </div>
        <p v-if="row.latest" class="result" aria-live="polite">{{ row.latest }}</p>
      </article>
    </template>
  </section>
</template>

<style scoped>
.teaching {
  margin-block: 0.75rem;
  padding: 0.8rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-panel);
  font-size: 0.87rem;
  line-height: 1.55;
}
h4 { margin: 0; font-size: 1.02rem; }
p { margin: 0.3rem 0 0; }
article { border-top: 1px solid var(--border); margin-top: 0.7rem; padding-top: 0.65rem; }
.heading, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 0.45rem; }
.heading { color: var(--ink-secondary); }
.heading strong { color: var(--ink-primary); }
.quota, button { margin-inline-start: auto; }
.quota, .result { color: var(--jade); }
.actions { margin-top: 0.45rem; }
select { max-width: 100%; }
</style>
