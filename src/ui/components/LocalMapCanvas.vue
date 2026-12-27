<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { BASELINE, LOCATION_STATUS_TAG_META, RELATIONSHIP_TYPE_LABELS } from '@/engine/constants';
import { npcSeasonStatus } from '@/engine/npcMemory';
import { canInviteCompanion, getEligibleBondOptions, isRetiredLegend } from '@/engine/sceneEngine';
import {
  clientToCanvasPoint,
  hitTestLocalMap,
  layoutLocalNpcTokens,
  type LocalMapHit,
} from '@/ui/canvas/mapHitTest';
import {
  buildingKindToSprite,
  getPixelSpriteCanvas,
  getSeasonalPalette,
  terrainToSprite,
} from '@/ui/canvas/pixelSprites';
import {
  createWeatherParticles,
  drawWeatherParticles,
  resolveWeatherParticleMode,
  stepWeatherParticles,
  weatherParticlesEnabled,
  type WeatherParticle,
} from '@/ui/canvas/weatherParticles';
import type { WorldSave } from '@/types/world';

const props = defineProps<{
  save: WorldSave;
  disabled?: boolean;
  aiReady?: boolean;
}>();

const emit = defineEmits<{
  (e: 'back-world'): void;
  (e: 'interact-building', buildingId: string): void;
  (e: 'talk-npc', npcId: string, intent: 'ask' | 'rumor' | 'gift' | 'trade' | 'quest' | 'intimidate' | 'persuade'): void;
  (e: 'free-chat-npc', npcId: string): void;
  (e: 'form-bond', npcId: string, bondKind: 'sworn' | 'marry' | 'apprentice'): void;
  (e: 'invite-companion', npcId: string, hire: boolean): void;
  (e: 'dismiss-companion'): void;
  (e: 'visit-retired', legendCharId: string): void;
  (e: 'interact-trace', traceId: string, verb: 'inspect' | 'bury' | 'loot'): void;
}>();

const LOGICAL_W = 480;
const LOGICAL_H = 280;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const hovered = ref<LocalMapHit | null>(null);
const selectedTarget = ref<{ kind: 'npc' | 'trace'; id: string } | null>(null);
const npcPage = ref(0);
const npcFilter = ref<'all' | 'key_known'>('all');
const particleMode = computed(() => resolveWeatherParticleMode(props.save));
let particles: WeatherParticle[] = [];

const currentLoc = computed(() => {
  const pc = props.save.characters[props.save.activeCharacterId];
  return props.save.map.locations.find((l) => l.id === pc?.locationId) ?? props.save.map.locations[0];
});

const currentLocStatusPills = computed(() =>
  (currentLoc.value.statusTags ?? [])
    .map((tag) => ({ tag, meta: LOCATION_STATUS_TAG_META[tag] }))
    .filter((x) => Boolean(x.meta)),
);

function getNpcRelationSummary(npcId: string): string {
  const pc = props.save.characters[props.save.activeCharacterId];
  const rel = pc?.relationships.find((r) => r.targetId === npcId);
  if (!rel) return '初识 · 好感 0';
  return `${RELATIONSHIP_TYPE_LABELS[rel.type] ?? rel.type} · 好感 ${rel.affinity}`;
}

const selectedBondOptions = computed(() => {
  if (selected.value?.kind !== 'npc') return [];
  return getEligibleBondOptions(props.save, selected.value.npc.id);
});

const selectedCompanionInfo = computed(() => {
  if (selected.value?.kind !== 'npc') return null;
  return canInviteCompanion(props.save, selected.value.npc.id);
});

const allLocalNpcs = computed(() => {
  const pc = props.save.characters[props.save.activeCharacterId];
  const relIds = new Set((pc?.relationships ?? []).map((r) => r.targetId));
  const famIds = new Set([
    ...(pc?.family.parentIds ?? []),
    ...(pc?.family.siblingIds ?? []),
    ...(pc?.family.childIds ?? []),
    ...(pc?.family.spouseId ? [pc.family.spouseId] : []),
  ]);
  const questGiverIds = new Set(
    props.save.activeQuests.filter((q) => q.status === 'active').map((q) => q.giverNpcId),
  );
  const rank = (c: { id: string; isKeyNpc?: boolean }) => {
    if (c.isKeyNpc) return 0;
    if (famIds.has(c.id)) return 1;
    if (questGiverIds.has(c.id)) return 2;
    if (relIds.has(c.id)) return 3;
    return 4;
  };
  return Object.values(props.save.characters)
    .filter((c) => c.status === 'alive' && !c.isPlayerControlled && c.locationId === currentLoc.value.id)
    .sort((a, b) => rank(a) - rank(b));
});

const keyOrKnownLocalNpcs = computed(() => {
  const pc = props.save.characters[props.save.activeCharacterId];
  const relIds = new Set((pc?.relationships ?? []).map((r) => r.targetId));
  const famIds = new Set([
    ...(pc?.family.parentIds ?? []),
    ...(pc?.family.siblingIds ?? []),
    ...(pc?.family.childIds ?? []),
    ...(pc?.family.spouseId ? [pc.family.spouseId] : []),
  ]);
  const questGiverIds = new Set(
    props.save.activeQuests.filter((q) => q.status === 'active').map((q) => q.giverNpcId),
  );
  return allLocalNpcs.value.filter(
    (c) =>
      c.isKeyNpc ||
      famIds.has(c.id) ||
      questGiverIds.has(c.id) ||
      relIds.has(c.id) ||
      props.save.companionNpcId === c.id,
  );
});

const displayedLocalNpcs = computed(() =>
  npcFilter.value === 'key_known' ? keyOrKnownLocalNpcs.value : allLocalNpcs.value,
);

const totalNpcPages = computed(() => Math.max(1, Math.ceil(displayedLocalNpcs.value.length / 12)));

const localNpcs = computed(() => {
  const safePage = Math.min(npcPage.value, totalNpcPages.value - 1);
  const slice = displayedLocalNpcs.value.slice(safePage * 12, safePage * 12 + 12);
  return layoutLocalNpcTokens(slice);
});

const localTraces = computed(() =>
  props.save.traces.filter((t) => t.locationId === currentLoc.value.id),
);

const selected = computed(() => {
  const target = selectedTarget.value;
  if (!target) return null;
  if (target.kind === 'npc') {
    const npc = displayedLocalNpcs.value.find((c) => c.id === target.id);
    return npc ? ({ kind: 'npc' as const, npc }) : null;
  }
  const trace = localTraces.value.find((t) => t.id === target.id);
  return trace ? ({ kind: 'trace' as const, trace }) : null;
});

const selectedVisits = computed(() => selected.value?.kind === 'npc'
  ? npcSeasonStatus(props.save, selected.value.npc.id) : undefined);

const selectedRetiredVisitedThisYear = computed(() => {
  if (selected.value?.kind !== 'npc' || !isRetiredLegend(selected.value.npc)) return false;
  const legendId = selected.value.npc.id;
  return props.save.eventLog.some(
    (e) =>
      e.type === 'visited_retired_legend' &&
      e.year === props.save.year &&
      e.actorId === props.save.activeCharacterId &&
      e.payload?.legendCharId === legendId,
  );
});

function buildingColor(kind: string): string {
  const map: Record<string, string> = {
    yamen: '#6c493b',
    market: '#a67b3c',
    inn: '#8c5d3c',
    clinic: '#3f765a',
    notice: '#52657a',
    home: '#7d6c55',
    shrine: '#7d4d52',
    camp: '#6a7352',
  };
  return map[kind] ?? '#7a6f60';
}

function draw() {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const season = props.save.season;
  const palette = getSeasonalPalette(season);

  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.round(LOGICAL_W * dpr);
  const targetH = Math.round(LOGICAL_H * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;

  // 16x16 tiled seasonal ground
  const baseTile = getPixelSpriteCanvas(
    currentLoc.value.kind === 'wilderness' ? 'tile_wild' : 'tile_earth',
    season,
  );
  if (baseTile) {
    for (let y = 0; y < LOGICAL_H; y += 16) {
      for (let x = 0; x < LOGICAL_W; x += 16) {
        ctx.drawImage(baseTile, x, y, 16, 16);
      }
    }
  } else {
    ctx.fillStyle = currentLoc.value.kind === 'wilderness' ? palette.wildGround : palette.ground;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
  }

  // Seasonal perimeter pixel terrain props (strictly along outer margins so hitboxes stay clean)
  const edgeSprite = getPixelSpriteCanvas(
    currentLoc.value.terrain === 'plain' ? 'tile_tree' : terrainToSprite(currentLoc.value.terrain),
    season,
  );
  if (edgeSprite) {
    const edgeCoords: Array<[number, number]> = [
      [8, 8],
      [448, 8],
      [8, 128],
      [448, 128],
      [412, 16],
      [448, 240],
      [8, 248],
    ];
    for (const [ex, ey] of edgeCoords) {
      ctx.drawImage(edgeSprite, ex, ey, 20, 20);
    }
  }

  // Buildings rendered inside exact (b.x, b.y, b.w, b.h) hitboxes with 16x16 pixel icons
  for (const b of currentLoc.value.buildings) {
    const isHot = hovered.value?.kind === 'building' && hovered.value.building.id === b.id;
    ctx.fillStyle = isHot ? '#f9f1dc' : 'rgba(247, 240, 224, 0.88)';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    // Subtle colored roof strip matching building kind
    ctx.fillStyle = buildingColor(b.kind);
    ctx.fillRect(b.x, b.y, b.w, 6);
    ctx.strokeStyle = isHot ? '#b8841e' : '#3a2e23';
    ctx.lineWidth = isHot ? 2.5 : 1.5;
    ctx.strokeRect(b.x, b.y, b.w, b.h);

    const bldSprite = getPixelSpriteCanvas(buildingKindToSprite(b.kind), season);
    if (bldSprite) {
      const iconS = Math.min(26, b.h - 18);
      ctx.drawImage(
        bldSprite,
        Math.round(b.x + (b.w - iconS) / 2),
        Math.round(b.y + 7),
        iconS,
        iconS,
      );
    }

    ctx.fillStyle = '#241f1a';
    ctx.font = 'bold 10px serif';
    ctx.textAlign = 'center';
    ctx.fillText(b.name, b.x + b.w / 2, b.y + b.h - 4);
  }

  // Traces (graves / corpses / relics) as 24x24 pixel sprites centered at (tr.x, tr.y)
  for (const tr of localTraces.value) {
    const isHot = hovered.value?.kind === 'trace' && hovered.value.trace.id === tr.id;
    if (isHot) {
      ctx.strokeStyle = '#d4a238';
      ctx.lineWidth = 2;
      ctx.strokeRect(tr.x - 14, tr.y - 14, 28, 28);
    }
    const trKey =
      tr.kind === 'grave' ? 'trace_grave' : tr.kind === 'corpse' ? 'trace_corpse' : 'trace_relic';
    const trSprite = getPixelSpriteCanvas(trKey, season);
    if (trSprite) {
      ctx.drawImage(trSprite, Math.round(tr.x - 12), Math.round(tr.y - 12), 24, 24);
    }
    ctx.fillStyle = tr.kind === 'corpse' ? '#8e2c26' : '#374151';
    ctx.font = 'bold 9px serif';
    ctx.textAlign = 'center';
    ctx.fillText(tr.ownerName.slice(0, 3), tr.x, tr.y + 21);
  }

  // NPCs as 24x24 pixel sprites centered at (npc.x, npc.y) matching hitTestLocalMap radius
  const pc = props.save.characters[props.save.activeCharacterId];
  const kinIds = new Set([
    ...(pc?.family.parentIds ?? []),
    ...(pc?.family.siblingIds ?? []),
    ...(pc?.family.childIds ?? []),
    ...(pc?.family.spouseId ? [pc.family.spouseId] : []),
    ...(pc?.relationships
      .filter((r) => ['sworn', 'apprentice', 'mentor'].includes(r.type))
      .map((r) => r.targetId) ?? []),
  ]);

  for (const npc of localNpcs.value) {
    const isHot = hovered.value?.kind === 'npc' && hovered.value.npc.npcId === npc.npcId;
    const isSelected = selectedTarget.value?.kind === 'npc' && selectedTarget.value.id === npc.npcId;
    const charObj = props.save.characters[npc.npcId];
    const retiredLegend = isRetiredLegend(charObj);
    const spriteKey = charObj?.isKeyNpc ? 'npc_key' : kinIds.has(npc.npcId) ? 'npc_kin' : 'npc_common';
    const npcSprite = getPixelSpriteCanvas(spriteKey, season);

    if (retiredLegend) {
      ctx.strokeStyle = '#c48b28';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(npc.x, npc.y, npc.radius + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (isSelected || isHot) {
      ctx.strokeStyle = isSelected ? '#8e2c26' : '#d4a238';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(npc.x, npc.y, npc.radius + 2, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (npcSprite) {
      ctx.drawImage(npcSprite, Math.round(npc.x - 12), Math.round(npc.y - 12), 24, 24);
    }

    ctx.fillStyle = '#241f1a';
    ctx.font = isSelected ? 'bold 10px sans-serif' : '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(npc.name, npc.x, npc.y + npc.radius + 10);
  }

  if (weatherParticlesEnabled.value && particleMode.value !== 'none') {
    drawWeatherParticles(ctx, particles, particleMode.value);
  }
}

function handleMove(event: MouseEvent) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const pt = clientToCanvasPoint(
    event.clientX,
    event.clientY,
    canvas.getBoundingClientRect(),
    LOGICAL_W,
    LOGICAL_H,
  );
  hovered.value = hitTestLocalMap(pt, currentLoc.value.buildings, localNpcs.value, localTraces.value);
}

function handleClick(event: MouseEvent) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const pt = clientToCanvasPoint(
    event.clientX,
    event.clientY,
    canvas.getBoundingClientRect(),
    LOGICAL_W,
    LOGICAL_H,
  );
  const hit = hitTestLocalMap(pt, currentLoc.value.buildings, localNpcs.value, localTraces.value);
  if (!hit) {
    selectedTarget.value = null;
    return;
  }
  if (hit.kind === 'building') {
    selectedTarget.value = null;
    if (!props.disabled) emit('interact-building', hit.building.id);
    return;
  }
  selectedTarget.value =
    hit.kind === 'npc' ? { kind: 'npc', id: hit.npc.npcId } : { kind: 'trace', id: hit.trace.id };
}

let rafId: number | null = null;
let particleRafId: number | null = null;
let lastParticleTs = 0;

function stopParticleLoop() {
  if (particleRafId !== null) {
    cancelAnimationFrame(particleRafId);
    particleRafId = null;
  }
}

function syncParticlesAndLoop() {
  stopParticleLoop();
  const mode = particleMode.value;
  if (!weatherParticlesEnabled.value || mode === 'none') {
    particles = [];
    scheduleDraw();
    return;
  }
  particles = createWeatherParticles(mode, LOGICAL_W, LOGICAL_H, 20);
  lastParticleTs = performance.now();
  const tick = (now: number) => {
    if (!weatherParticlesEnabled.value || particleMode.value === 'none') {
      particleRafId = null;
      return;
    }
    const dt = now - lastParticleTs;
    if (dt >= 42) {
      lastParticleTs = now;
      stepWeatherParticles(particles, particleMode.value, LOGICAL_W, LOGICAL_H, dt);
      draw();
    }
    particleRafId = requestAnimationFrame(tick);
  };
  particleRafId = requestAnimationFrame(tick);
}

function scheduleDraw() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    draw();
  });
}

onMounted(() => {
  draw();
  syncParticlesAndLoop();
});
onBeforeUnmount(() => {
  if (rafId !== null) cancelAnimationFrame(rafId);
  stopParticleLoop();
});
watch(() => [particleMode.value, weatherParticlesEnabled.value], syncParticlesAndLoop);
watch(totalNpcPages, (max) => {
  if (npcPage.value >= max) {
    npcPage.value = Math.max(0, max - 1);
  }
});
watch(
  () => [props.save.id, currentLoc.value.id],
  () => {
    selectedTarget.value = null;
    hovered.value = null;
    npcPage.value = 0;
    npcFilter.value = 'all';
  },
);
watch(displayedLocalNpcs, (list) => {
  if (selectedTarget.value?.kind === 'npc' && !list.some((c) => c.id === selectedTarget.value!.id)) {
    selectedTarget.value = null;
  }
});
const hoveredKey = computed<string | null>(() => {
  const h = hovered.value;
  if (!h) return null;
  if (h.kind === 'npc') return `npc:${h.npc.npcId}`;
  if (h.kind === 'building') return `bld:${h.building.id}`;
  return `tr:${h.trace.id}`;
});
watch(
  () => [
    props.save.season,
    currentLoc.value,
    localNpcs.value,
    localTraces.value,
    hoveredKey.value,
    selectedTarget.value,
    npcPage.value,
  ],
  scheduleDraw,
);
</script>

<template>
  <div class="local-wrap">
    <div class="local-bar">
      <strong class="serif">{{ currentLoc.name }} · 局部图</strong>
      <div style="display: flex; align-items: center; gap: 0.35rem; flex-wrap: wrap;">
        <button
          v-if="allLocalNpcs.length > 4 || npcFilter === 'key_known'"
          type="button"
          :class="{ primary: npcFilter === 'key_known' }"
          style="padding: 0.18rem 0.45rem; font-size: 0.76rem;"
          @click="npcFilter = npcFilter === 'all' ? 'key_known' : 'all'; npcPage = 0"
        >
          {{ npcFilter === 'key_known' ? `仅关键/熟人(${keyOrKnownLocalNpcs.length})` : `全部人物(${allLocalNpcs.length})` }}
        </button>
        <template v-if="totalNpcPages > 1">
          <button
            style="padding: 0.18rem 0.45rem; font-size: 0.78rem;"
            :disabled="npcPage <= 0"
            @click="npcPage = Math.max(0, npcPage - 1)"
          >
            上页人物
          </button>
          <span class="muted" style="font-size: 0.78rem;">{{ npcPage + 1 }}/{{ totalNpcPages }}</span>
          <button
            style="padding: 0.18rem 0.45rem; font-size: 0.78rem;"
            :disabled="npcPage >= totalNpcPages - 1"
            @click="npcPage = Math.min(totalNpcPages - 1, npcPage + 1)"
          >
            下页人物
          </button>
        </template>
        <button style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="emit('back-world')">
          返回世界地图
        </button>
      </div>
    </div>

    <div v-if="currentLocStatusPills.length > 0" class="loc-status-bar">
      <span class="muted" style="font-size: 0.78rem;">当地世态：</span>
      <span
        v-for="item in currentLocStatusPills"
        :key="item.tag"
        class="badge"
        :class="
          item.meta.tone === 'positive'
            ? 'crit_success'
            : item.meta.tone === 'negative'
              ? 'crit_failure'
              : ''
        "
        :title="item.meta.shortEffect"
      >
        {{ item.meta.label }} · {{ item.meta.shortEffect }}
      </span>
    </div>

    <canvas
      ref="canvasRef"
      class="local-canvas"
      @mousemove="handleMove"
      @mouseleave="hovered = null"
      @click="handleClick"
    ></canvas>

    <div class="muted" style="font-size: 0.82rem; min-height: 1.3em;">
      <template v-if="hovered?.kind === 'building'">建筑：{{ hovered.building.name }}（点击进入/互动）</template>
      <template v-else-if="hovered?.kind === 'npc'">人物：{{ hovered.npc.name }}（{{ hovered.npc.occupation }}，点击搭话）</template>
      <template v-else-if="hovered?.kind === 'trace'">前世留痕：{{ hovered.trace.ownerName }}（点击互动）</template>
      <template v-else>点击色块建筑、蓝点人物或暗红墓/骨标记直接互动。</template>
    </div>

    <div v-if="selected?.kind === 'npc'" class="context-bar">
      <div style="margin-bottom: 0.35rem; display: flex; justify-content: space-between; gap: 0.4rem; flex-wrap: wrap;">
        <span>
          <strong>{{ selected.npc.name }}</strong>
          <span v-if="isRetiredLegend(selected.npc)" class="badge crit_success" style="margin-left: 0.3rem;">前世归隐传奇</span>
          （{{ selected.npc.occupation }} · {{ save.year - selected.npc.birthYear }}岁）
        </span>
        <span class="muted" style="font-size: 0.8rem;">{{ getNpcRelationSummary(selected.npc.id) }}</span>
      </div>
      <div class="ctx-btns">
        <button
          v-if="isRetiredLegend(selected.npc)"
          class="gold"
          :disabled="disabled || selectedRetiredVisitedThisYear"
          :title="selectedRetiredVisitedThisYear ? '今年已拜访过这位前辈，明年再来请教吧' : '拜访前辈、聆听往事或请教旧艺'"
          @click="emit('visit-retired', selected.npc.id)"
        >
          {{ selectedRetiredVisitedThisYear ? '今年已拜访前辈' : '拜访前辈 / 请教旧艺' }}
        </button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.id, 'ask')">攀谈</button>
        <button
          :disabled="disabled || !aiReady"
          :title="aiReady ? '与该人物进行 2~3 轮自由角色扮演对话' : '请先在顶栏开启 AI 模式以使用自由搭话'"
          class="primary"
          @click="emit('free-chat-npc', selected.npc.id)"
        >
          自由搭话(AI)
        </button>
        <button
          :disabled="disabled || selectedVisits?.heard"
          title="每人每季可打听一次。也可向其他人打听。"
          @click="emit('talk-npc', selected.npc.id, 'rumor')"
        >
          {{ selectedVisits?.heard ? '本季已打听' : '打听消息' }}
        </button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.id, 'quest')">询问委托</button>
        <button
          :disabled="disabled || selectedVisits?.gifted"
          title="每人每季可送一次礼，行囊赠物也算在内。"
          @click="emit('talk-npc', selected.npc.id, 'gift')"
        >
          {{ selectedVisits?.gifted ? '本季已送礼' : `赠礼(${BASELINE.giftCost}钱)` }}
        </button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.id, 'trade')">购伤药(30钱)</button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.id, 'persuade')">劝说相助(对抗)</button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.id, 'intimidate')">威慑套话(对抗)</button>
        <button
          v-if="selectedCompanionInfo?.isCurrentCompanion"
          class="danger"
          :disabled="disabled"
          @click="emit('dismiss-companion')"
        >
          道别散伙
        </button>
        <button
          v-else-if="selectedCompanionInfo?.canBondInvite"
          class="jade"
          :disabled="disabled"
          @click="emit('invite-companion', selected.npc.id, false)"
        >
          结伴同行
        </button>
        <button
          v-else-if="selectedCompanionInfo?.canHire"
          class="gold"
          :disabled="disabled"
          @click="emit('invite-companion', selected.npc.id, true)"
        >
          雇为护卫({{ selectedCompanionInfo.hireCost }}钱)
        </button>
        <button @click="selectedTarget = null">关闭</button>
      </div>
      <div v-if="selectedBondOptions.length > 0" class="ctx-btns bond-row">
        <span class="muted" style="font-size: 0.78rem; align-self: center;">深交传承：</span>
        <button
          v-for="opt in selectedBondOptions"
          :key="opt.kind"
          class="gold"
          :disabled="disabled || !opt.available"
          :title="opt.reason ?? '缔结深交后将作为优先接替人选'"
          @click="emit('form-bond', selected.npc.id, opt.kind)"
        >
          {{ opt.label }}
        </button>
      </div>
    </div>

    <div v-else-if="selected?.kind === 'trace'" class="context-bar">
      <div style="margin-bottom: 0.35rem;">
        <strong>{{ selected.trace.ownerName }}之{{ selected.trace.kind === 'grave' ? '墓' : selected.trace.kind === 'relic' ? '遗物' : '遗骸' }}</strong>
      </div>
      <div class="ctx-btns">
        <button :disabled="disabled" @click="emit('interact-trace', selected.trace.id, 'inspect')">查看</button>
        <button
          v-if="selected.trace.kind === 'corpse'"
          :disabled="disabled"
          @click="emit('interact-trace', selected.trace.id, 'bury')"
        >
          安葬立坟
        </button>
        <button
          v-if="!selected.trace.looted && selected.trace.items.length > 0"
          :disabled="disabled"
          @click="emit('interact-trace', selected.trace.id, 'loot')"
        >
          拾取遗物({{ selected.trace.items.length }})
        </button>
        <button @click="selectedTarget = null">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.local-wrap {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.local-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.local-canvas {
  width: 100%;
  aspect-ratio: 480 / 280;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  cursor: pointer;
  display: block;
}
.context-bar {
  padding: 0.5rem 0.65rem;
  background: var(--bg-warm-banner);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 0.85rem;
}
.ctx-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.ctx-btns button {
  padding: 0.25rem 0.55rem;
  font-size: 0.8rem;
}
.loc-status-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.bond-row {
  margin-top: 0.4rem;
  padding-top: 0.4rem;
  border-top: 1px dashed var(--border);
}
</style>
