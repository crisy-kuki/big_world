<script lang="ts">
import type { LifePolicy } from '@/sim/lifePolicy';
import type { RuleBook } from '@/sim/model';
import { parseBook } from '@/sim/rules';

type Settings = NonNullable<LifePolicy['bySpecies']>[string];
type NumericKey = Exclude<keyof Settings, 'reproduction' | 'cost'>;
const modes = { pair: '双体', solo: '单体', both: '单体或双体', none: '停用' };
function effective(policy: LifePolicy | undefined, name: string): Settings {
  return { ...policy, ...policy?.bySpecies?.[name] };
}

/** Diagnose missing configurations independently of current age, location and supplies. */
export function lifeReadiness(book: RuleBook) {
  const policy = book.lifePolicy;
  const pair = new Set<string>();
  let solo = false, mortality = false;
  for (const species of book.species) {
    const p = effective(policy, species.name);
    if ((p.annualHazard ?? 0) > 0 || (p.maxAge ?? species.lifespan) !== undefined) mortality = true;
    if (p.probability === 0 || p.maxOffspring === 0 || (p.maxParentAge ?? Infinity) < (species.maturity ?? 0)) continue;
    const mode = p.reproduction ?? 'pair';
    if (mode === 'solo' || mode === 'both') solo = true;
    if (mode === 'pair' || mode === 'both') pair.add(species.name);
  }
  const paired = book.features.includes('family') && (policy?.compatibility
    ? policy.compatibility.some(([a, b]) => pair.has(a) && pair.has(b)) : pair.size > 0);
  return { birth: book.features.includes('birth') && !solo && !paired,
    death: book.features.includes('death') && !mortality };
}
export function checkLifeDraft(book: RuleBook, policy: LifePolicy, species = book.species) {
  return parseBook({ ...book, species, lifePolicy: Object.keys(policy).length ? policy : undefined });
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';

const props = defineProps<{ book: RuleBook }>();
const emit = defineEmits<{ change: [book: RuleBook] }>();
const scope = ref(''), item = ref(''), left = ref(''), right = ref('');
const policy = ref<LifePolicy>({});
const kinds = ref<RuleBook['species']>([]);
const birth = computed(() => props.book.features.includes('birth'));
const death = computed(() => props.book.features.includes('death'));
const family = computed(() => props.book.features.includes('family'));
const kind = computed(() => kinds.value.find(k => k.name === scope.value));
const local = computed<Settings>(() => scope.value ? policy.value.bySpecies?.[scope.value] ?? {} : policy.value);
const selectedMode = computed(() => {
  const mode = local.value.reproduction;
  if (!family.value && mode === 'both') return 'solo';
  if (!family.value && mode === 'pair') return '';
  return mode ?? '';
});
const goods = computed(() => [...props.book.resources, ...props.book.items].filter(k => !Object.hasOwn(local.value.cost ?? {}, k)));
const pairExists = computed(() => policy.value.compatibility?.some(([a, b]) =>
  (a === left.value && b === right.value) || (a === right.value && b === left.value)));

function reset() {
  policy.value = JSON.parse(JSON.stringify(props.book.lifePolicy ?? {}));
  kinds.value = props.book.species.map(s => ({ ...s }));
  if (!kind.value) scope.value = '';
  left.value = kinds.value[0].name;
  right.value = kinds.value[1]?.name ?? left.value;
}
watch(() => props.book, reset, { immediate: true });
watch(goods, keys => { if (!keys.includes(item.value)) item.value = keys[0] ?? ''; }, { immediate: true });

interface Field { key: NumericKey; title: string; min: number; hint: string; max?: number; step?: string }
const fields = computed(() => {
  const out: Field[] = [];
  if (birth.value) out.push(
    { key: 'intervalDays', title: '尝试间隔（日）', min: 1, hint: '每个周期一次' },
    { key: 'minimumCondition', title: '最低地区状况', min: 0, max: 100, step: 'any', hint: '35' },
    { key: 'maxOffspring', title: '每个个体的后代上限', min: 0, hint: '2' },
    { key: 'maxParentAge', title: '最晚繁衍年龄', min: 0, hint: '不限' },
    { key: 'probability', title: '成功概率（0–1）', min: 0, max: 1, step: 'any', hint: '1' },
  );
  if (death.value) out.push(
    { key: 'maxAge', title: '寿命上限', min: 1, hint: '采用物种寿命' },
    { key: 'lifespanVariation', title: '寿命上下浮动', min: 0, hint: '0' },
    { key: 'annualHazard', title: '每周期意外概率（0–1）', min: 0, max: 1, step: 'any', hint: '0' },
  );
  return out;
});
function edit(fn: (row: Settings) => void) {
  if (!scope.value) return fn(policy.value);
  const row = { ...local.value };
  fn(row);
  const overrides = policy.value.bySpecies ??= {};
  if (Object.keys(row).length) overrides[scope.value] = row;
  else delete overrides[scope.value];
  if (!Object.keys(overrides).length) delete policy.value.bySpecies;
}
function value(e: Event) { return (e.target as HTMLInputElement).value; }
function changeNumber(e: Event, key: NumericKey | 'maturity' | 'lifespan' | 'populationLimit') {
  const n = value(e) === '' ? undefined : Number(value(e));
  if (key === 'populationLimit') {
    if (n === undefined) delete policy.value.populationLimit; else policy.value.populationLimit = n;
  } else if (key === 'maturity' || key === 'lifespan') {
    if (!kind.value) return;
    if (n === undefined) delete kind.value[key]; else kind.value[key] = n;
  } else edit(row => { if (n === undefined) delete row[key]; else row[key] = n; });
}
function setMode(e: Event) {
  const mode = value(e) as Settings['reproduction'];
  edit(row => { if (mode) row.reproduction = mode; else delete row.reproduction; });
}
function setCost(k: string, n?: number) {
  edit(row => {
    const cost = { ...row.cost };
    if (n === undefined) delete cost[k]; else cost[k] = n;
    row.cost = cost;
  });
}
function compat(e: Event) {
  if (value(e) === 'default') delete policy.value.compatibility;
  else policy.value.compatibility = [];
}
const check = computed(() => {
  try {
    const b = checkLifeDraft(props.book, policy.value, kinds.value);
    const dirty = JSON.stringify([props.book.lifePolicy, props.book.species]) !== JSON.stringify([b.lifePolicy, b.species]);
    return { book: b, missing: lifeReadiness(b), dirty };
  } catch (error) {
    return { issue: (error as Error).message };
  }
});
const samples = computed(() => (kind.value ? [kind.value] : kinds.value.slice(0, 3)).map(k => {
  const p = effective(policy.value, k.name);
  const description = [];
  if (birth.value || family.value) description.push('成熟年龄 ' + (k.maturity ?? 0));
  if (birth.value) {
    const mode = p.reproduction ?? 'pair';
    const name = !family.value && mode === 'both' ? modes.solo
      : !family.value && mode === 'pair' ? '当前无可用方式' : modes[mode];
    description.push('繁衍方式为' + name);
    if (mode !== 'none') {
      description.push((p.intervalDays ? '每 ' + p.intervalDays + ' 日' : '每个周期') + '尝试一次',
        '成功率 ' + Number(((p.probability ?? 1) * 100).toFixed(4)) + '%', '后代上限 ' + (p.maxOffspring ?? 2));
      const costs = Object.entries(p.cost ?? {}).map(([key, n]) => key + ' × ' + n);
      if (costs.length) description.push('每位亲代消耗 ' + costs.join('、'));
    }
  }
  if (death.value) {
    const age = p.maxAge ?? k.lifespan, diff = p.lifespanVariation ?? 0;
    description.push(age ? '寿命 ' + (diff ? Math.max(1, age - diff) + '–' + (age + diff) : age) + ' ' + props.book.terms.cycle
      : '无固定寿命', '每周期意外概率 ' + Number(((p.annualHazard ?? 0) * 100).toFixed(4)) + '%');
  }
  return k.name + ' · ' + description.join('，');
}));
function apply() { if (check.value.book && check.value.dirty) emit('change', check.value.book); }
</script>

<template>
  <details v-if="birth || death || family" class="life">
    <summary>生命规则 · {{ kinds.length }} 个物种</summary>
    <form @submit.prevent="apply">
      <div class="row">
        <label>设置范围
          <select v-model="scope" aria-label="生命规则范围">
            <option value="">全局默认</option>
            <option v-for="s in kinds" :key="s.name" :value="s.name">{{ s.name }}{{ policy.bySpecies?.[s.name] ? ' · 已覆盖' : '' }}</option>
          </select>
        </label>
        <label v-if="birth">繁衍方式
          <select :value="selectedMode" @change="setMode">
            <option value="">{{ scope ? '沿用全局' : family ? '默认双体' : '未指定' }}</option>
            <option v-if="family" value="pair">双体</option>
            <option value="solo">单体</option>
            <option v-if="family" value="both">单体或双体</option>
            <option value="none">停用</option>
          </select>
        </label>
        <label v-if="kind && (birth || family)">物种成熟年龄
          <input type="number" min="0" step="1" :value="kind.maturity" placeholder="0" @input="changeNumber($event, 'maturity')" />
        </label>
        <label v-if="kind && death">物种基础寿命
          <input type="number" min="1" step="1" :value="kind.lifespan" placeholder="无固定寿命" @input="changeNumber($event, 'lifespan')" />
        </label>
      </div>
      <small>选择物种可单独覆盖规则。留空沿用上一级设置，年龄以{{ book.terms.cycle }}计算。</small>
      <div class="grid">
        <label v-for="f in fields" :key="f.key">{{ f.title }}
          <input type="number" :aria-label="f.title" :value="local[f.key]" :min="f.min" :max="f.max" :step="f.step ?? 1"
            :placeholder="String((scope ? policy[f.key] : undefined) ?? f.hint)" @input="changeNumber($event, f.key)" />
        </label>
        <label v-if="!scope && birth">存活个体总上限
          <input type="number" min="1" step="1" :value="policy.populationLimit" placeholder="不限" @input="changeNumber($event, 'populationLimit')" />
        </label>
      </div>
      <fieldset v-if="birth && (book.items.length || book.resources.length)">
        <legend>每位亲代的繁衍消耗</legend>
        <div v-for="(n, k) in local.cost" :key="k" class="row">
          <label>{{ k }}<input type="number" min="0" step="any" required :value="n" @input="setCost(String(k), Number(value($event)))" /></label>
          <button type="button" @click="setCost(String(k))">移除</button>
        </div>
        <div class="row">
          <select v-if="goods.length" v-model="item" aria-label="消耗物资"><option v-for="k in goods" :key="k">{{ k }}</option></select>
          <button type="button" v-if="goods.length" @click="setCost(item, 1)">添加消耗</button>
          <button type="button" v-if="scope && local.cost" @click="edit(row => delete row.cost)">沿用全局消耗</button>
          <button type="button" v-if="scope && !local.cost" @click="edit(row => row.cost = {})">免除消耗</button>
        </div>
      </fieldset>
      <fieldset v-if="family && !scope">
        <legend>结伴条件</legend>
        <label class="check"><input type="checkbox" :checked="policy.forbiddenKinship !== false"
          @change="policy.forbiddenKinship = ($event.target as HTMLInputElement).checked" /> 排除亲属及有共同亲属的个体</label>
        <div class="row">
          <select aria-label="物种相容规则" :value="policy.compatibility ? 'custom' : 'default'" @change="compat">
            <option value="default">同物种相容</option><option value="custom">仅允许指定组合</option>
          </select>
          <template v-if="policy.compatibility">
            <select v-model="left" aria-label="相容物种一"><option v-for="s in kinds" :key="s.name">{{ s.name }}</option></select>
            <select v-model="right" aria-label="相容物种二"><option v-for="s in kinds" :key="s.name">{{ s.name }}</option></select>
            <button type="button" :disabled="pairExists" @click="policy.compatibility.push([left, right])">添加组合</button>
          </template>
        </div>
        <small v-if="policy.compatibility?.length === 0">组合为空，当前不允许结伴。</small>
        <button type="button" v-for="([a,b],i) in policy.compatibility" :key="i" @click="policy.compatibility?.splice(i,1)">{{ a }} ↔ {{ b }} · 移除</button>
      </fieldset>
      <p v-if="check.issue" role="alert">{{ check.issue }}</p>
      <div v-else class="result" role="status">
        <strong>生效预览{{ !scope && kinds.length > 3 ? ' · 前三个物种' : '' }}</strong>
        <p v-for="line in samples" :key="line">{{ line }}</p>
        <small v-if="check.missing?.birth">当前没有可用的繁衍方式，请检查方式、概率与个体条件。</small>
        <small v-if="check.missing?.death">未设置有限寿命或意外风险。</small>
      </div>
      <div class="row">
        <button class="jade" type="submit" :disabled="!check.book || !check.dirty">确认应用生命规则</button>
        <button type="button" @click="reset">放弃未应用修改</button>
      </div>
    </form>
  </details>
</template>

<style scoped>
.life { margin:.8rem 0; padding:.7rem 1rem; border:1px solid var(--border); border-radius:var(--radius); overflow-wrap:anywhere }
summary { cursor:pointer; font-weight:600 }
.row,.grid { display:flex; align-items:end; gap:.55rem; flex-wrap:wrap; margin:.8rem 0 }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr)) }
form { font-size:.88rem; color:var(--ink-secondary) }
label:not(.check) { display:grid; gap:.25rem; min-width:0 }
fieldset { border:1px solid var(--border); margin:.75rem 0; min-width:0 }
input,select,button { max-width:100%; min-width:0 }
.result { background:var(--bg-panel); padding:.6rem }
.result p { margin:.3rem 0 }
[role=alert],.result small { color:var(--crimson) }
</style>
