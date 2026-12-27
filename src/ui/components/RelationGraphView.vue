<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { GROUP_CLOUT_META, SOCIAL_CLASS_LABELS } from '@/engine/constants';
import {
  ALL_RELATION_CATEGORIES,
  buildRelationGraph,
  describeRelationshipToPlayer,
  extractCanonicalEdges,
  getDirectedLabelFrom,
  RELATION_CATEGORY_META,
  type GraphEdge,
  type GraphNode,
  type RelationCategory,
  type RelationGraphMode,
} from '@/engine/relationGraph';
import type { WorldSave } from '@/types/world';

const props = defineProps<{
  save: WorldSave;
  aiReady?: boolean;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'locate-local'): void;
  (e: 'talk-npc-direct', npcId: string): void;
  (e: 'free-chat-direct', npcId: string): void;
  (e: 'visit-retired-direct', legendCharId: string): void;
}>();

const mode = ref<RelationGraphMode>('ego');
const focusId = ref<string>(props.save.activeCharacterId);
const selectedId = ref<string>(props.save.activeCharacterId);
const selectedLocationId = ref<string>(
  props.save.characters[props.save.activeCharacterId]?.locationId ?? props.save.map.locations[0]?.id ?? '',
);
const selectedGroupId = ref<string>('');
const showDeceased = ref<boolean>(true);
const deepOrConflictOnly = ref<boolean>(false);
const activeCategories = ref<RelationCategory[]>([...ALL_RELATION_CATEGORIES]);
const searchQuery = ref<string>('');

const hoveredNodeId = ref<string | null>(null);
const hoveredEdgeId = ref<string | null>(null);

watch(
  () => [props.save.id, props.save.activeCharacterId],
  () => {
    focusId.value = props.save.activeCharacterId;
    selectedId.value = props.save.activeCharacterId;
    selectedGroupId.value = '';
    hoveredNodeId.value = null;
    hoveredEdgeId.value = null;
    selectedLocationId.value =
      props.save.characters[props.save.activeCharacterId]?.locationId ??
      props.save.map.locations[0]?.id ??
      '';
  },
);

function toggleCategory(cat: RelationCategory) {
  const has = activeCategories.value.includes(cat);
  if (has) {
    if (activeCategories.value.length <= 1) return; // keep at least 1 category active
    activeCategories.value = activeCategories.value.filter((c) => c !== cat);
  } else {
    activeCategories.value = [...activeCategories.value, cat];
  }
}

const graph = computed(() =>
  buildRelationGraph(props.save, {
    mode: mode.value,
    focusId: focusId.value,
    locationId: selectedLocationId.value,
    groupId: selectedGroupId.value || undefined,
    showDeceased: showDeceased.value,
    deepOrConflictOnly: deepOrConflictOnly.value,
    categories: activeCategories.value,
    searchQuery: searchQuery.value,
    maxNodes: 24,
  }),
);

const nodeMap = computed(() => {
  const m = new Map<string, GraphNode>();
  for (const n of graph.value.nodes) m.set(n.id, n);
  return m;
});

const matchedSet = computed(() => new Set(graph.value.matchedSearchIds));

watch(graph, (g) => {
  if (hoveredNodeId.value && !g.nodes.some((n) => n.id === hoveredNodeId.value)) {
    hoveredNodeId.value = null;
  }
  if (hoveredEdgeId.value && !g.edges.some((e) => e.id === hoveredEdgeId.value)) {
    hoveredEdgeId.value = null;
  }
});

const hoveredEdge = computed<GraphEdge | null>(() => {
  if (!hoveredEdgeId.value) return null;
  return graph.value.edges.find((e) => e.id === hoveredEdgeId.value) ?? null;
});

const validHoveredNodeId = computed<string | null>(() =>
  hoveredNodeId.value && nodeMap.value.has(hoveredNodeId.value) ? hoveredNodeId.value : null,
);

const highlightedNodeIds = computed<Set<string> | null>(() => {
  if (hoveredEdge.value) {
    return new Set([hoveredEdge.value.sourceId, hoveredEdge.value.targetId]);
  }
  if (validHoveredNodeId.value) {
    const set = new Set<string>([validHoveredNodeId.value]);
    for (const e of graph.value.edges) {
      if (e.sourceId === validHoveredNodeId.value) set.add(e.targetId);
      else if (e.targetId === validHoveredNodeId.value) set.add(e.sourceId);
    }
    return set;
  }
  return null;
});

function isEdgeHighlighted(edge: GraphEdge): boolean {
  if (hoveredEdge.value) return edge.id === hoveredEdge.value.id;
  if (validHoveredNodeId.value) {
    return edge.sourceId === validHoveredNodeId.value || edge.targetId === validHoveredNodeId.value;
  }
  return true;
}

function isNodeDimmed(nodeId: string): boolean {
  if (!highlightedNodeIds.value) return false;
  return !highlightedNodeIds.value.has(nodeId);
}

function edgeLineCoords(edge: GraphEdge) {
  const a = nodeMap.value.get(edge.sourceId);
  const b = nodeMap.value.get(edge.targetId);
  if (!a || !b) return { x1: 0, y1: 0, x2: 0, y2: 0, mx: 0, my: 0 };
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const rStart = a.isFocus ? 22 : 17;
  const rEnd = b.isFocus ? 24 : 19;
  const x1 = a.x + (dx / dist) * rStart;
  const y1 = a.y + (dy / dist) * rStart;
  const x2 = b.x - (dx / dist) * rEnd;
  const y2 = b.y - (dy / dist) * rEnd;
  return { x1, y1, x2, y2, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
}

function edgeColor(edge: GraphEdge): string {
  return RELATION_CATEGORY_META[edge.category]?.color ?? '#777';
}

function edgeDash(edge: GraphEdge): string | undefined {
  if (edge.syntheticKind === 'generation') return '6 4';
  if (edge.type === 'acquaintance') return '3 3';
  if (mode.value === 'ego' && !edge.isDirectToFocus) return '5 3';
  return undefined;
}

function selectNode(nodeId: string) {
  selectedId.value = nodeId;
}

function centerOnCharacter(charId: string) {
  if (!props.save.characters[charId]) return;
  hoveredNodeId.value = null;
  hoveredEdgeId.value = null;
  focusId.value = charId;
  selectedId.value = charId;
  mode.value = 'ego';
}

function backToPlayer() {
  hoveredNodeId.value = null;
  hoveredEdgeId.value = null;
  focusId.value = props.save.activeCharacterId;
  selectedId.value = props.save.activeCharacterId;
  mode.value = 'ego';
}

function handleSearchEnter() {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return;
  if (graph.value.matchedSearchIds.length > 0) {
    selectedId.value = graph.value.matchedSearchIds[0];
    return;
  }
  const groupNameById = new Map((props.save.groupCards ?? []).map((g) => [g.id, g.name.toLowerCase()]));
  const found = Object.values(props.save.characters).find(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      c.occupation.toLowerCase().includes(q) ||
      (c.groupIds ?? []).some((gid) => (groupNameById.get(gid) ?? '').includes(q)),
  );
  if (found) {
    centerOnCharacter(found.id);
  }
}

const selectedChar = computed(() => props.save.characters[selectedId.value] ?? props.save.characters[props.save.activeCharacterId]);
const pc = computed(() => props.save.characters[props.save.activeCharacterId]);

const selectedDossier = computed(() => {
  const ch = selectedChar.value;
  if (!ch) return null;
  const locName =
    props.save.map.locations.find((l) => l.id === ch.locationId)?.name ?? '外地';
  const groupPills = (ch.groupIds ?? [])
    .map((gid) => (props.save.groupCards ?? []).find((g) => g.id === gid))
    .filter((g): g is NonNullable<typeof g> => Boolean(g))
    .map((g) => ({
      id: g.id,
      name: g.name,
      cloutLabel: GROUP_CLOUT_META[g.clout ?? 'steady'].label,
      cloutClass: GROUP_CLOUT_META[g.clout ?? 'steady'].badgeClass,
    }));
  const ageOrLifespan =
    ch.status === 'dead' && ch.deathInfo
      ? Math.max(0, ch.deathInfo.year - ch.birthYear)
      : Math.max(0, props.save.year - ch.birthYear);
  const allEdges = extractCanonicalEdges(props.save, { includeBurialLinks: true });
  const directConnections = allEdges
    .filter((e) => e.sourceId === ch.id || e.targetId === ch.id)
    .map((e) => {
      const otherId = e.sourceId === ch.id ? e.targetId : e.sourceId;
      const other = props.save.characters[otherId];
      if (!other) return null;
      return {
        id: otherId,
        name: other.name,
        status: other.status,
        label: getDirectedLabelFrom(e, ch.id),
        category: e.category,
        affinity: e.affinity,
        syntheticKind: e.syntheticKind,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => Math.abs(b.affinity) - Math.abs(a.affinity))
    .slice(0, 8);

  const canTalkLocally =
    ch.status === 'alive' &&
    !ch.isPlayerControlled &&
    pc.value &&
    ch.locationId === pc.value.locationId &&
    props.save.phase === 'adult';

  const retiredVisitedThisYear =
    Boolean(ch.retired) &&
    ch.status === 'alive' &&
    props.save.eventLog.some(
      (e) =>
        e.type === 'visited_retired_legend' &&
        e.year === props.save.year &&
        e.actorId === props.save.activeCharacterId &&
        e.payload?.legendCharId === ch.id,
    );

  return {
    char: ch,
    locName,
    groupPills,
    ageOrLifespan,
    relationToPc: describeRelationshipToPlayer(props.save, ch.id),
    directConnections,
    canTalkLocally,
    retiredVisitedThisYear,
  };
});

function formatHoveredEdgeSummary(edge: GraphEdge): string {
  const s = props.save.characters[edge.sourceId]?.name ?? edge.sourceId;
  const t = props.save.characters[edge.targetId]?.name ?? edge.targetId;
  const aff = edge.syntheticKind ? '' : ` · 好感 ${edge.affinity}`;
  return `${s} — ${edge.label} — ${t}${aff}`;
}
</script>

<template>
  <div class="rg-root">
    <!-- Top mode & search bar -->
    <div class="rg-toolbar">
      <div class="rg-modes">
        <button type="button" :class="{ primary: mode === 'ego' }" @click="mode = 'ego'">
          以人为中心（1~2跳）
        </button>
        <button type="button" :class="{ primary: mode === 'lineage' }" @click="mode = 'lineage'">
          历代谱系传承
        </button>
        <button type="button" :class="{ primary: mode === 'local' }" @click="mode = 'local'">
          同地 / 群体脉络
        </button>
        <button
          v-if="focusId !== save.activeCharacterId || mode !== 'ego'"
          type="button"
          class="gold"
          @click="backToPlayer"
        >
          回到主角
        </button>
      </div>

      <div class="rg-search">
        <input
          v-model="searchQuery"
          type="text"
          placeholder="搜索人物姓名/营生/群体，回车定位…"
          @keydown.enter="handleSearchEnter"
        />
      </div>
    </div>

    <!-- Context & filter row -->
    <div class="rg-filters">
      <template v-if="mode === 'local'">
        <select v-model="selectedGroupId" style="font-size: 0.8rem; padding: 0.18rem 0.4rem;">
          <option value="">按地点查看全部人物</option>
          <option v-for="g in save.groupCards ?? []" :key="g.id" :value="g.id">
            仅看群体：{{ g.name }}（{{ GROUP_CLOUT_META[g.clout ?? 'steady'].label }}）
          </option>
        </select>
        <select
          v-if="!selectedGroupId"
          v-model="selectedLocationId"
          style="font-size: 0.8rem; padding: 0.18rem 0.4rem;"
        >
          <option v-for="loc in save.map.locations" :key="loc.id" :value="loc.id">
            地点：{{ loc.name }}
          </option>
        </select>
      </template>

      <label class="rg-check">
        <input v-model="showDeceased" type="checkbox" />
        显示已故
      </label>
      <label class="rg-check">
        <input v-model="deepOrConflictOnly" type="checkbox" />
        仅看深羁绊 / 恩怨
      </label>

      <div class="rg-cats">
        <button
          v-for="cat in ALL_RELATION_CATEGORIES"
          :key="cat"
          type="button"
          class="cat-pill"
          :class="{ off: !activeCategories.includes(cat) }"
          :title="RELATION_CATEGORY_META[cat].shortDesc"
          @click="toggleCategory(cat)"
        >
          <span class="cat-dot" :style="{ background: RELATION_CATEGORY_META[cat].color }"></span>
          {{ RELATION_CATEGORY_META[cat].label }}
        </button>
      </div>
    </div>

    <!-- Main split: SVG Graph + Dossier Card -->
    <div class="rg-body">
      <div class="rg-canvas-wrap">
        <svg
          class="rg-svg"
          :viewBox="`0 0 ${graph.width} ${graph.height}`"
          role="img"
          aria-label="人物关系网与跨世谱系图"
        >
          <defs>
            <marker
              v-for="cat in ALL_RELATION_CATEGORIES"
              :id="`arrow-${cat}`"
              :key="cat"
              viewBox="0 0 8 8"
              refX="6"
              refY="4"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" :fill="RELATION_CATEGORY_META[cat].color" />
            </marker>
          </defs>

          <!-- Theme-aware paper background -->
          <rect :width="graph.width" :height="graph.height" rx="8" style="fill: var(--bg-warm-banner)" />

          <!-- Mode guide backdrops -->
          <g v-if="mode === 'ego'" pointer-events="none">
            <circle
              :cx="graph.width / 2"
              :cy="graph.height / 2"
              r="112"
              fill="none"
              stroke="rgba(130, 110, 82, 0.24)"
              stroke-dasharray="4 4"
            />
            <circle
              :cx="graph.width / 2"
              :cy="graph.height / 2"
              r="194"
              fill="none"
              stroke="rgba(130, 110, 82, 0.18)"
              stroke-dasharray="4 4"
            />
            <text :x="graph.width / 2" :y="graph.height / 2 - 116" text-anchor="middle" class="ring-label">
              一跳直系 / 熟人
            </text>
            <text :x="graph.width / 2" :y="graph.height / 2 - 198" text-anchor="middle" class="ring-label">
              二跳延伸人脉
            </text>
          </g>

          <g v-else-if="mode === 'lineage' && graph.generationColumns" pointer-events="none">
            <g v-for="col in graph.generationColumns" :key="col.generation">
              <line
                :x1="col.x"
                y1="26"
                :x2="col.x"
                :y2="graph.height - 16"
                stroke="rgba(130, 110, 82, 0.18)"
                stroke-dasharray="4 4"
              />
              <text :x="col.x" y="20" text-anchor="middle" class="ring-label" style="font-weight: 700;">
                {{ col.label }}
              </text>
            </g>
          </g>

          <!-- Edges -->
          <g>
            <g
              v-for="edge in graph.edges"
              :key="edge.id"
              class="rg-edge"
              :style="{ opacity: isEdgeHighlighted(edge) ? 0.92 : 0.16 }"
              @mouseenter="hoveredEdgeId = edge.id"
              @mouseleave="hoveredEdgeId = null"
            >
              <!-- Wide transparent hit line for easy hovering -->
              <line
                :x1="edgeLineCoords(edge).x1"
                :y1="edgeLineCoords(edge).y1"
                :x2="edgeLineCoords(edge).x2"
                :y2="edgeLineCoords(edge).y2"
                stroke="transparent"
                stroke-width="10"
              />
              <line
                :x1="edgeLineCoords(edge).x1"
                :y1="edgeLineCoords(edge).y1"
                :x2="edgeLineCoords(edge).x2"
                :y2="edgeLineCoords(edge).y2"
                :stroke="edgeColor(edge)"
                :stroke-width="hoveredEdgeId === edge.id ? 3 : edge.isDirectToFocus ? 2.1 : 1.4"
                :stroke-dasharray="edgeDash(edge)"
                :marker-end="edge.directed ? `url(#arrow-${edge.category})` : undefined"
              />
              <text
                v-if="hoveredEdgeId === edge.id || (mode === 'ego' && edge.isDirectToFocus && graph.edges.length <= 14)"
                :x="edgeLineCoords(edge).mx"
                :y="edgeLineCoords(edge).my - 4"
                text-anchor="middle"
                class="edge-label"
                :fill="edgeColor(edge)"
              >
                {{ edge.type === 'parent' ? '血亲' : edge.type === 'mentor' ? '师徒' : edge.label }}
              </text>
            </g>
          </g>

          <!-- Nodes -->
          <g>
            <g
              v-for="node in graph.nodes"
              :key="node.id"
              class="rg-node"
              :class="{ selected: selectedId === node.id, matched: matchedSet.has(node.id) }"
              :transform="`translate(${node.x}, ${node.y})`"
              :style="{ opacity: isNodeDimmed(node.id) ? 0.22 : 1 }"
              @mouseenter="hoveredNodeId = node.id"
              @mouseleave="hoveredNodeId = null"
              @click="selectNode(node.id)"
              @dblclick="centerOnCharacter(node.id)"
            >
              <!-- Search / selection halo -->
              <circle
                v-if="selectedId === node.id || matchedSet.has(node.id)"
                :r="node.isFocus ? 26 : 21"
                fill="none"
                :stroke="matchedSet.has(node.id) ? '#2c7a4b' : '#c48b28'"
                stroke-width="2.2"
                stroke-dasharray="3 2"
              />
              <!-- Active PC golden outer ring -->
              <circle
                v-if="node.isActivePc"
                :r="node.isFocus ? 23 : 19"
                fill="none"
                stroke="#c48b28"
                stroke-width="2"
              />
              <!-- Main medallion -->
              <circle
                :r="node.isFocus ? 19 : 15"
                :style="{
                  fill:
                    node.status === 'dead'
                      ? 'var(--bg-input-disabled)'
                      : node.isActivePc
                        ? 'var(--bg-highlight)'
                        : node.protagonistGen
                          ? 'var(--badge-fail-bg)'
                          : 'var(--bg-card)',
                  stroke:
                    node.status === 'dead'
                      ? 'var(--ink-muted)'
                      : node.isActivePc
                        ? 'var(--gold)'
                        : node.protagonistGen
                          ? 'var(--crimson)'
                          : node.isKeyNpc
                            ? 'var(--slate)'
                            : 'var(--border-strong)',
                }"
                :stroke-width="node.isFocus || node.isActivePc ? 2.4 : 1.6"
                :stroke-dasharray="node.status === 'dead' ? '3 2' : undefined"
              />
              <!-- Surname / single char monogram -->
              <text
                y="4"
                text-anchor="middle"
                class="node-char"
                :style="{ fill: node.status === 'dead' ? 'var(--ink-muted)' : 'var(--ink-primary)' }"
              >
                {{ node.name.slice(0, 1) }}
              </text>

              <!-- Generation ink seal for past/current protagonists -->
              <g v-if="node.protagonistGen" :transform="`translate(${node.isFocus ? 15 : 12}, ${node.isFocus ? -14 : -12})`">
                <rect x="-11" y="-7" width="22" height="13" rx="3" fill="#8e2c26" />
                <text y="3" text-anchor="middle" class="seal-txt">{{ node.protagonistGen }}世</text>
              </g>
              <!-- Key NPC gold star -->
              <text
                v-else-if="node.isKeyNpc"
                :x="node.isFocus ? 14 : 11"
                :y="node.isFocus ? -11 : -9"
                class="star-txt"
              >
                ★
              </text>
              <!-- Deceased stamp -->
              <g v-if="node.status === 'dead'" :transform="`translate(${-(node.isFocus ? 15 : 12)}, ${node.isFocus ? -13 : -11})`">
                <circle r="6.5" fill="#6b6660" />
                <text y="3" text-anchor="middle" class="seal-txt">故</text>
              </g>

              <!-- Full name label -->
              <text
                :y="node.isFocus ? 32 : 27"
                text-anchor="middle"
                class="node-name"
                :style="{ fontWeight: node.isFocus || node.isActivePc ? '700' : '500' }"
              >
                {{ node.name }}
              </text>
            </g>
          </g>
        </svg>

        <div class="rg-status-line muted">
          <span v-if="hoveredEdge">{{ formatHoveredEdgeSummary(hoveredEdge) }}</span>
          <span v-else>
            单击节点查看档案，双击节点直接「以此人为中心」。当前显示 {{ graph.nodes.length }} 人 / {{ graph.edges.length }} 条关系{{
              graph.truncatedCount > 0 ? `（另有 ${graph.truncatedCount} 位低权重人物已省略）` : ''
            }}。
          </span>
        </div>
      </div>

      <!-- Right: Character Dossier Card -->
      <aside v-if="selectedDossier" class="rg-dossier">
        <div class="dossier-head">
          <div>
            <strong class="serif" style="font-size: 1.05rem;">{{ selectedDossier.char.name }}</strong>
            <span v-if="selectedDossier.char.id === save.activeCharacterId" class="badge crit_success" style="margin-left: 0.35rem;">当世主角</span>
            <span v-else-if="selectedDossier.char.retired && selectedDossier.char.status === 'alive'" class="badge crit_success" style="margin-left: 0.35rem;">前世归隐传奇</span>
            <span v-else-if="selectedDossier.char.generation" class="badge" style="margin-left: 0.35rem;">第 {{ selectedDossier.char.generation }} 世</span>
            <span v-if="selectedDossier.char.isKeyNpc" class="badge crit_success" style="margin-left: 0.3rem;">★ 关键人物</span>
            <span v-if="selectedDossier.char.status === 'dead'" class="badge crit_failure" style="margin-left: 0.3rem;">已故</span>
          </div>
          <div class="muted" style="font-size: 0.82rem; margin-top: 0.15rem;">
            {{
              selectedDossier.char.status === 'dead'
                ? `享年 ${selectedDossier.ageOrLifespan} 岁`
                : `今 ${selectedDossier.ageOrLifespan} 岁`
            }}
            · {{ SOCIAL_CLASS_LABELS[selectedDossier.char.socialClass] }}{{ selectedDossier.char.occupation }}
            · {{ selectedDossier.locName }}
          </div>
        </div>

        <div class="dossier-block">
          <div class="dossier-label">与主角渊源</div>
          <div style="font-size: 0.85rem; line-height: 1.45;">{{ selectedDossier.relationToPc }}</div>
        </div>

        <div v-if="selectedDossier.groupPills.length > 0" class="dossier-block">
          <div class="dossier-label">所属群体</div>
          <div class="pill-wrap">
            <span
              v-for="gp in selectedDossier.groupPills"
              :key="gp.id"
              class="badge"
              :class="gp.cloutClass"
            >
              {{ gp.name }} · {{ gp.cloutLabel }}
            </span>
          </div>
        </div>

        <div v-if="selectedDossier.char.traits.length > 0" class="dossier-block">
          <div class="dossier-label">性格特质</div>
          <div class="pill-wrap">
            <span v-for="tr in selectedDossier.char.traits" :key="tr" class="badge">{{ tr }}</span>
          </div>
        </div>

        <div v-if="selectedDossier.char.status === 'dead' && selectedDossier.char.deathInfo" class="dossier-block">
          <div class="dossier-label">身故记录</div>
          <div class="muted" style="font-size: 0.83rem;">
            {{ selectedDossier.char.deathInfo.year }}年 · {{ selectedDossier.char.deathInfo.cause }}
          </div>
        </div>

        <div class="dossier-block">
          <div class="dossier-label">直接关联（点击跳转）</div>
          <p v-if="selectedDossier.directConnections.length === 0" class="muted" style="margin: 0; font-size: 0.82rem;">
            暂无已记录的直接关系。
          </p>
          <div v-else class="conn-list">
            <button
              v-for="conn in selectedDossier.directConnections"
              :key="conn.id"
              type="button"
              class="conn-chip"
              @click="centerOnCharacter(conn.id)"
            >
              <span class="cat-dot" :style="{ background: RELATION_CATEGORY_META[conn.category].color }"></span>
              <span>{{ conn.name }}</span>
              <span class="muted">({{ conn.label }}{{ conn.syntheticKind ? '' : ` ${conn.affinity}` }})</span>
            </button>
          </div>
        </div>

        <div class="dossier-actions">
          <button
            v-if="focusId !== selectedDossier.char.id || mode !== 'ego'"
            type="button"
            class="primary"
            @click="centerOnCharacter(selectedDossier.char.id)"
          >
            以此人为中心查看关系网
          </button>
          <button
            v-if="focusId !== save.activeCharacterId"
            type="button"
            @click="backToPlayer"
          >
            回到主角
          </button>
          <template v-if="selectedDossier.canTalkLocally">
            <button
              v-if="selectedDossier.char.retired && selectedDossier.char.status === 'alive'"
              type="button"
              class="gold"
              :disabled="disabled || selectedDossier.retiredVisitedThisYear"
              :title="selectedDossier.retiredVisitedThisYear ? '今年已拜访过这位前辈，明年再来请教吧' : '拜访前辈、聆听往事或请教旧艺'"
              @click="emit('visit-retired-direct', selectedDossier.char.id)"
            >
              {{ selectedDossier.retiredVisitedThisYear ? '今年已拜访前辈' : '拜访前辈 / 请教旧艺' }}
            </button>
            <button
              type="button"
              class="primary"
              :disabled="disabled"
              @click="emit('talk-npc-direct', selectedDossier.char.id)"
            >
              立即攀谈
            </button>
            <button
              type="button"
              class="gold"
              :disabled="disabled || !aiReady"
              :title="aiReady ? '直接开启 2~3 轮角色扮演自由对话' : '请先启用 AI 接口后使用自由对话'"
              @click="emit('free-chat-direct', selectedDossier.char.id)"
            >
              自由对话
            </button>
            <button
              type="button"
              @click="emit('locate-local')"
            >
              前往局部地图
            </button>
          </template>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.rg-root {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.rg-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.rg-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.rg-modes button {
  padding: 0.24rem 0.6rem;
  font-size: 0.82rem;
}
.rg-search input {
  width: 220px;
  font-size: 0.82rem;
  padding: 0.26rem 0.5rem;
}
.rg-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.6rem;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 0.8rem;
}
.rg-check {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  cursor: pointer;
}
.rg-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin-left: auto;
}
.cat-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.28rem;
  padding: 0.14rem 0.48rem;
  font-size: 0.76rem;
  border-radius: 999px;
}
.cat-pill.off {
  opacity: 0.42;
}
.cat-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}
.rg-body {
  display: grid;
  grid-template-columns: 1fr 270px;
  gap: 0.75rem;
  align-items: start;
}
@media (max-width: 820px) {
  .rg-body {
    grid-template-columns: 1fr;
  }
}
.rg-canvas-wrap {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.rg-svg {
  width: 100%;
  height: auto;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  display: block;
  user-select: none;
}
.ring-label {
  font-size: 10px;
  fill: var(--ink-muted);
}
.edge-label {
  font-size: 10px;
  font-weight: 600;
  paint-order: stroke;
  stroke: var(--bg-warm-banner);
  stroke-width: 3px;
}
.rg-edge {
  cursor: pointer;
  transition: opacity 0.15s ease;
}
.rg-node {
  cursor: pointer;
  transition: opacity 0.15s ease;
}
.node-char {
  font-size: 12px;
  font-family: var(--font-serif, serif);
  font-weight: 700;
}
.node-name {
  font-size: 11px;
  fill: var(--ink-primary);
  paint-order: stroke;
  stroke: var(--bg-warm-banner);
  stroke-width: 3px;
}
.seal-txt {
  font-size: 8.5px;
  fill: #fff;
  font-weight: 700;
}
.star-txt {
  font-size: 12px;
  fill: #c48b28;
}
.rg-status-line {
  font-size: 0.78rem;
  min-height: 1.3em;
}
.rg-dossier {
  background: var(--bg-panel);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  padding: 0.7rem 0.8rem;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.dossier-head {
  padding-bottom: 0.45rem;
  border-bottom: 1px dashed var(--border);
}
.dossier-block {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
}
.dossier-label {
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--ink-muted);
}
.pill-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.conn-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.conn-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.15rem 0.42rem;
  font-size: 0.76rem;
  border-radius: 5px;
}
.dossier-actions {
  display: flex;
  flex-direction: column;
  gap: 0.38rem;
  padding-top: 0.4rem;
  border-top: 1px dashed var(--border);
}
.dossier-actions button {
  width: 100%;
  font-size: 0.82rem;
  padding: 0.3rem 0.55rem;
}
</style>
