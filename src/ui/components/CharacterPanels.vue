<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  ATTRIBUTE_LABELS,
  BASELINE,
  SKILL_LABELS,
  SOCIAL_CLASS_LABELS,
} from '@/engine/constants';
import type { AttributeKey, SkillKey } from '@/types/character';
import type { WorldSave } from '@/types/world';

const props = defineProps<{
  save: WorldSave;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-codex'): void;
}>();

const tab = ref<'character' | 'relations' | 'quests'>('character');
const pc = computed(() => props.save.characters[props.save.activeCharacterId]);
const age = computed(() => (pc.value ? props.save.year - pc.value.birthYear : 0));

const pcTraitCards = computed(() => {
  if (!pc.value) return [];
  const all = props.save.traitCards ?? [];
  return pc.value.traits.map((tName) => {
    const card = all.find((c) => c.name === tName && (c.characterId === pc.value!.id || !c.characterId));
    return {
      name: tName,
      summary: card?.summary ?? '可在「世界书 / 卡片」补充或修改该特质描述。',
      behaviorGuide: card?.behaviorGuide ?? '',
    };
  });
});

const groupNameMap = computed(() => {
  const m = new Map<string, string>();
  for (const g of props.save.groupCards ?? []) m.set(g.id, g.name);
  return m;
});

const attrKeys: AttributeKey[] = ['physique', 'agility', 'mind', 'charm'];
const skillKeys: SkillKey[] = [
  'combat',
  'stealth',
  'perception',
  'persuasion',
  'medicine',
  'survival',
  'lore',
  'craft',
  'trade',
  'intimidate',
];

const relationRows = computed(() => {
  if (!pc.value) return [];
  return pc.value.relationships
    .map((r) => {
      const target = props.save.characters[r.targetId];
      if (!target) return null;
      return {
        ...r,
        name: target.name,
        occupation: target.occupation,
        status: target.status,
        isKeyNpc: target.isKeyNpc,
        traits: target.traits,
        groupNames: (target.groupIds ?? [])
          .map((gid) => groupNameMap.value.get(gid))
          .filter((x): x is string => Boolean(x)),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
});
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card card">
      <header class="modal-header">
        <div class="tabs">
          <button :class="{ primary: tab === 'character' }" @click="tab = 'character'">角色与身世</button>
          <button :class="{ primary: tab === 'relations' }" @click="tab = 'relations'">人际关系</button>
          <button :class="{ primary: tab === 'quests' }" @click="tab = 'quests'">委托与遗愿</button>
        </div>
        <button @click="emit('close')">关闭</button>
      </header>

      <div v-if="pc && tab === 'character'" class="panel-body">
        <h3 class="serif" style="margin-top: 0;">
          {{ pc.name }}（{{ age }} 岁 · {{ SOCIAL_CLASS_LABELS[pc.socialClass] }}{{ pc.occupation }}）
        </h3>
        <p class="muted">{{ pc.appearance }}</p>

        <div class="sub-box">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem;">
            <strong>个人特质卡</strong>
            <button type="button" style="padding: 0.15rem 0.5rem; font-size: 0.78rem;" @click="emit('open-codex')">
              编辑特质 / 群体卡
            </button>
          </div>
          <div v-for="tc in pcTraitCards" :key="tc.name" style="margin-bottom: 0.35rem; font-size: 0.88rem;">
            <span class="badge">【{{ tc.name }}】</span>
            <span style="margin-left: 0.35rem;">{{ tc.summary }}</span>
            <div v-if="tc.behaviorGuide" class="muted" style="font-size: 0.82rem; margin-top: 0.1rem;">
              {{ tc.behaviorGuide }}
            </div>
          </div>
        </div>

        <div v-if="pc.backgroundCard" class="sub-box">
          <strong>身世卡：{{ pc.backgroundCard.title }}</strong>
          <p style="margin: 0.3rem 0;">{{ pc.backgroundCard.originSummary }}</p>
          <p class="muted" style="margin: 0;">{{ pc.backgroundCard.starterNote }}</p>
        </div>

        <div v-if="pc.wish" class="sub-box">
          <strong>此生心愿：{{ pc.wish.title }}</strong>
          <span class="badge" style="margin-left: 0.4rem;">{{ pc.wish.completed ? '已达成' : '未了' }}</span>
          <p class="muted" style="margin: 0.25rem 0 0;">{{ pc.wish.description }}</p>
        </div>

        <div v-if="pc.trouble" class="error-banner" style="margin-top: 0.6rem;">
          <strong>随身隐患：</strong>{{ pc.trouble.summary }}
        </div>

        <div class="grid-2">
          <div>
            <h4 class="serif">四项属性</h4>
            <ul class="kv-list">
              <li v-for="k in attrKeys" :key="k">
                <span>{{ ATTRIBUTE_LABELS[k] }}</span>
                <strong>{{ pc.attributes[k] >= 0 ? `+${pc.attributes[k]}` : pc.attributes[k] }}</strong>
              </li>
            </ul>
            <h4 class="serif">伤病与旧疤</h4>
            <p v-if="pc.conditions.length === 0" class="muted">目前无明显伤病。</p>
            <ul v-else class="kv-list">
              <li v-for="c in pc.conditions" :key="c.id">
                <span>{{ c.name }}</span>
                <span class="muted">上限 -{{ c.maxHpPenalty }}</span>
              </li>
            </ul>
          </div>

          <div>
            <h4 class="serif">十项技能（满 {{ BASELINE.skillExpPerRank }} 历练升 1 级，上限 +{{ BASELINE.skillMax }}）</h4>
            <ul class="kv-list">
              <li v-for="sk in skillKeys" :key="sk">
                <span>{{ SKILL_LABELS[sk] }}</span>
                <span>
                  <strong>+{{ pc.skills[sk] }}</strong>
                  <span v-if="pc.skills[sk] < BASELINE.skillMax" class="muted">
                    （历练 {{ pc.skillProgress[sk] ?? 0 }}/{{ BASELINE.skillExpPerRank }}）
                  </span>
                </span>
              </li>
            </ul>
          </div>
        </div>

        <h4 class="serif">随身物品</h4>
        <p v-if="pc.inventory.length === 0" class="muted">行囊空空如也。</p>
        <ul v-else class="kv-list">
          <li v-for="item in pc.inventory" :key="item.id">
            <span><strong>{{ item.name }}</strong>（{{ item.description }}）</span>
            <span class="muted">估价 {{ item.value }} 钱</span>
          </li>
        </ul>
      </div>

      <div v-else-if="tab === 'relations'" class="panel-body">
        <p v-if="relationRows.length === 0" class="muted">尚未结交相熟之人。</p>
        <ul v-else class="kv-list">
          <li v-for="r in relationRows" :key="r.targetId">
            <span>
              <strong>{{ r.name }}</strong>（{{ r.occupation }}）
              <span class="badge">{{ r.type }}</span>
              <span v-if="r.isKeyNpc" class="badge crit_success">关键人物</span>
              <span v-for="gn in r.groupNames" :key="gn" class="badge">{{ gn }}</span>
              <span v-if="r.status === 'dead'" class="badge crit_failure">已故</span>
              <div v-if="r.traits.length > 0" class="muted" style="font-size: 0.8rem;">
                特质：{{ r.traits.join('、') }}
              </div>
            </span>
            <span>好感 {{ r.affinity }}</span>
          </li>
        </ul>
      </div>

      <div v-else-if="tab === 'quests'" class="panel-body">
        <h4 class="serif" style="margin-top: 0;">进行中与过往委托</h4>
        <p v-if="props.save.activeQuests.length === 0" class="muted">尚无委托记录。</p>
        <ul v-else class="quest-list">
          <li v-for="q in props.save.activeQuests" :key="q.id" class="sub-box">
            <div style="display: flex; justify-content: space-between;">
              <strong>{{ q.title }}</strong>
              <span class="badge">{{ q.status }}</span>
            </div>
            <p class="muted" style="margin: 0.25rem 0;">{{ q.summary }}</p>
            <div class="muted">委托人：{{ q.giverName }} · 酬银 {{ q.rewardMoney }} 钱</div>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(25, 20, 15, 0.55);
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1rem;
  z-index: 50;
}
.modal-card {
  width: min(760px, 96vw);
  max-height: 86vh;
  overflow-y: auto;
}
.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 0.7rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 0.9rem;
}
.tabs {
  display: flex;
  gap: 0.45rem;
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
}
@media (max-width: 680px) {
  .grid-2 {
    grid-template-columns: 1fr;
  }
}
.sub-box {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.6rem 0.8rem;
  margin-bottom: 0.65rem;
}
.kv-list,
.quest-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.kv-list li {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.3rem 0;
  border-bottom: 1px dashed var(--border);
  font-size: 0.9rem;
}
</style>
