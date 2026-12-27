<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { LOCATION_STATUS_TAG_META } from '@/engine/constants';
import { planMultiHopTravel, type MultiHopTravelPlan } from '@/engine/sceneEngine';
import { playTravelHooves } from '@/ui/audio/soundEffects';
import { clientToCanvasPoint, hitTestWorldLocation } from '@/ui/canvas/mapHitTest';
import {
  getPixelSpriteCanvas,
  getSeasonalPalette,
  locationKindToSprite,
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
import type { LocationNode, LocationStatusTag, WorldSave } from '@/types/world';
import type { ActiveQuestSummary } from '@/types/scene';

const props = defineProps<{
  save: WorldSave;
  quests?: ActiveQuestSummary[];
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'zoom-local'): void;
  (e: 'travel', destLocationId: string, multiHop: boolean): void;
}>();

const LOGICAL_W = 480;
const LOGICAL_H = 280;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const hoveredLocId = ref<string | null>(null);
const selectedDestId = ref<string | null>(null);

const hoveredLoc = computed<LocationNode | null>(() =>
  hoveredLocId.value
    ? props.save.map.locations.find((l) => l.id === hoveredLocId.value) ?? null
    : null,
);
const selectedTravelPlan = computed<MultiHopTravelPlan | null>(() =>
  selectedDestId.value && selectedDestId.value !== pcLocId.value
    ? planMultiHopTravel(props.save, selectedDestId.value)
    : null,
);

const pcLocId = computed(() => props.save.characters[props.save.activeCharacterId]?.locationId ?? '');
const activeQuests = computed(() => props.quests ?? []);
const activeQuest = computed(
  () =>
    activeQuests.value.find((q) => q.isTracked) ??
    activeQuests.value[0] ??
    null,
);
const questTargetLocId = computed(() => activeQuest.value?.targetLocationId ?? '');
const searchTarget = computed(() => {
  const pc = props.save.characters[props.save.activeCharacterId];
  const search = pc?.wish?.search;
  if (props.save.pendingWishChoices?.length || !search || pc.wish?.completed) return;
  return search.stage === 'archive' ? search.archiveId : search.refugeId;
});
const otherQuestTargetIds = computed(
  () =>
    new Set(
      activeQuests.value
        .filter((q) => q.id !== activeQuest.value?.id)
        .map((q) => q.targetLocationId),
    ),
);
const questTargetName = computed(
  () => props.save.map.locations.find((l) => l.id === questTargetLocId.value)?.name ?? '',
);
const hoveredLocNpcCount = computed(() => {
  if (!hoveredLoc.value) return 0;
  return Object.values(props.save.characters).filter(
    (c) => c.status === 'alive' && !c.isPlayerControlled && c.locationId === hoveredLoc.value!.id,
  ).length;
});
const hoveredLocKeyNames = computed(() => {
  if (!hoveredLoc.value) return [] as string[];
  return Object.values(props.save.characters)
    .filter(
      (c) =>
        c.status === 'alive' &&
        !c.isPlayerControlled &&
        c.locationId === hoveredLoc.value!.id &&
        (c.isKeyNpc || c.retired),
    )
    .slice(0, 2)
    .map((c) => c.name);
});
const particleMode = computed(() => resolveWeatherParticleMode(props.save));
let particles: WeatherParticle[] = [];

function formatLocTags(loc: LocationNode): string {
  const tags = loc.statusTags ?? [];
  if (tags.length === 0) return '';
  return tags
    .map((t: LocationStatusTag) => {
      const m = LOCATION_STATUS_TAG_META[t];
      return m ? `${m.label}` : t;
    })
    .join('、');
}

const hoveredPlan = computed(() =>
  hoveredLoc.value && hoveredLoc.value.id !== pcLocId.value
    ? planMultiHopTravel(props.save, hoveredLoc.value.id)
    : null,
);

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

  // Seasonal parchment & subtle 16px pixel map grid
  ctx.fillStyle = palette.worldPaper;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  ctx.strokeStyle = palette.worldGrid;
  ctx.lineWidth = 1;
  for (let x = 32; x < LOGICAL_W; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, LOGICAL_H);
    ctx.stroke();
  }
  for (let y = 32; y < LOGICAL_H; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(LOGICAL_W, y);
    ctx.stroke();
  }

  // Subtle seasonal terrain pixel accents near each location
  for (let idx = 0; idx < props.save.map.locations.length; idx++) {
    const loc = props.save.map.locations[idx];
    if (loc.terrain === 'plain') continue;
    const terrainSprite = getPixelSpriteCanvas(terrainToSprite(loc.terrain), season);
    if (!terrainSprite) continue;
    const dx = idx % 2 === 0 ? -28 : 16;
    const dy = idx % 3 === 0 ? -22 : -18;
    ctx.save();
    ctx.globalAlpha = loc.discovered ? 0.58 : 0.25;
    ctx.drawImage(terrainSprite, Math.round(loc.x + dx), Math.round(loc.y + dy), 16, 16);
    ctx.restore();
  }

  // Draw pixel-styled roads
  for (const road of props.save.map.roads) {
    const a = props.save.map.locations.find((l) => l.id === road.fromId);
    const b = props.save.map.locations.find((l) => l.id === road.toId);
    if (!a || !b) continue;
    const isReachableFromPc = a.id === pcLocId.value || b.id === pcLocId.value;
    ctx.strokeStyle = isReachableFromPc ? '#7b5d3b' : '#b7a68c';
    ctx.lineWidth = isReachableFromPc ? 2.4 : 1.5;
    ctx.setLineDash(a.discovered && b.discovered ? [4, 2] : [3, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Road days label
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    ctx.fillStyle = '#5c4e3d';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${road.days}日`, mx, my - 3);
  }

  // Draw locations with 16x16 procedural pixel sprites
  const graveSprite = getPixelSpriteCanvas('trace_grave', season);
  for (const loc of props.save.map.locations) {
    const isHere = loc.id === pcLocId.value;
    const isQuestTarget = Boolean(questTargetLocId.value && loc.id === questTargetLocId.value);
    const isOtherQuestTarget = !isQuestTarget && otherQuestTargetIds.value.has(loc.id);
    const isHover = hoveredLoc.value?.id === loc.id;
    const hasTrace = props.save.traces.some((t) => t.locationId === loc.id);
    const iconSize = loc.kind === 'city' ? 28 : loc.kind === 'town' ? 24 : 22;
    const radius = Math.round(iconSize / 2);

    if (isQuestTarget || isOtherQuestTarget) {
      // Golden target halo & badge for tracked or other active side quests
      ctx.save();
      ctx.fillStyle = isQuestTarget ? 'rgba(204, 148, 32, 0.18)' : 'rgba(184, 132, 30, 0.11)';
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, radius + 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isQuestTarget ? '#b8841e' : '#8b6f3d';
      ctx.lineWidth = isQuestTarget ? 2 : 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, radius + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#9b6b0e';
      ctx.font = 'bold 10px serif';
      ctx.textAlign = 'right';
      ctx.fillText(isQuestTarget ? '◆委' : '◆支', loc.x - radius - 4, loc.y - 4);
      ctx.restore();
    }

    if (loc.id === searchTarget.value) {
      ctx.save();
      ctx.fillStyle = '#28644d';
      ctx.font = 'bold 11px serif';
      ctx.textAlign = 'center';
      ctx.fillText('◆寻亲', loc.x, loc.y - radius - 9);
      ctx.restore();
    }
    if (isHere) {
      ctx.strokeStyle = '#8e2c26';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, radius + 4, 0, Math.PI * 2);
      ctx.stroke();
    } else if (isHover) {
      ctx.strokeStyle = '#8e2c26';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, radius + 3, 0, Math.PI * 2);
      ctx.stroke();
    }

    const locSprite = getPixelSpriteCanvas(locationKindToSprite(loc.kind, loc.discovered), season);
    if (locSprite) {
      ctx.drawImage(
        locSprite,
        Math.round(loc.x - iconSize / 2),
        Math.round(loc.y - iconSize / 2),
        iconSize,
        iconSize,
      );
    }

    if (hasTrace) {
      if (graveSprite) {
        ctx.drawImage(graveSprite, Math.round(loc.x + radius + 1), Math.round(loc.y - radius - 2), 12, 12);
      } else {
        ctx.fillStyle = '#8e2c26';
        ctx.font = 'bold 10px serif';
        ctx.textAlign = 'left';
        ctx.fillText('墓', loc.x + radius + 2, loc.y - 4);
      }
    }

    if (loc.discovered && loc.statusTags && loc.statusTags.length > 0) {
      const topMeta = LOCATION_STATUS_TAG_META[loc.statusTags[loc.statusTags.length - 1]];
      ctx.fillStyle =
        topMeta?.tone === 'positive'
          ? '#2c7a4b'
          : topMeta?.tone === 'negative'
            ? '#9e2a20'
            : '#a17014';
      ctx.fillRect(Math.round(loc.x + radius + 2), Math.round(loc.y + 2), 6, 6);
    }

    ctx.fillStyle = loc.discovered ? '#241f1a' : '#7b7062';
    ctx.font = isHere ? 'bold 12px serif' : '11px serif';
    ctx.textAlign = 'center';
    ctx.fillText(loc.discovered ? loc.name : `${loc.name}·未至`, loc.x, loc.y + radius + 12);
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
  hoveredLocId.value = hitTestWorldLocation(pt, props.save.map.locations, 18)?.id ?? null;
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
  const hit = hitTestWorldLocation(pt, props.save.map.locations, 18);
  if (!hit) {
    selectedDestId.value = null;
    return;
  }
  if (hit.id === pcLocId.value) {
    selectedDestId.value = null;
    emit('zoom-local');
    return;
  }
  selectedDestId.value = planMultiHopTravel(props.save, hit.id) ? hit.id : null;
}

function confirmTravel() {
  if (!selectedTravelPlan.value || props.disabled) return;
  const plan = selectedTravelPlan.value;
  selectedDestId.value = null;
  playTravelHooves();
  emit('travel', plan.destLoc.id, !plan.isDirect);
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
  particles = createWeatherParticles(mode, LOGICAL_W, LOGICAL_H, 22);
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
watch(
  () => [props.save.id, pcLocId.value],
  () => {
    selectedDestId.value = null;
    hoveredLocId.value = null;
  },
);
watch(
  () => [props.save.season, props.save.map, props.save.traces, pcLocId.value, props.quests, searchTarget.value, hoveredLocId.value],
  scheduleDraw,
);
</script>

<template>
  <div class="map-wrap">
    <canvas
      ref="canvasRef"
      class="map-canvas"
      @mousemove="handleMove"
      @mouseleave="hoveredLocId = null"
      @click="handleClick"
    ></canvas>

    <div class="map-hint muted">
      <template v-if="hoveredLoc">
        {{ hoveredLoc.name }}{{ hoveredLoc.discovered ? '' : '（未踏足）' }}
        <span v-if="hoveredLocNpcCount > 0" class="muted">
          · 人物 {{ hoveredLocNpcCount }} 位<template v-if="hoveredLocKeyNames.length > 0">（{{ hoveredLocKeyNames.join('、') }}）</template>
        </span>
        <span
          v-if="hoveredLoc.discovered && hoveredLoc.statusTags && hoveredLoc.statusTags.length > 0"
          class="loc-status-hint"
        >
          [世态：{{ formatLocTags(hoveredLoc) }}]
        </span>
        <span v-if="hoveredLoc.id === questTargetLocId && activeQuest" class="quest-target-hint">
          【追踪支线：{{ activeQuest.title }}】
        </span>
        <span v-else-if="otherQuestTargetIds.has(hoveredLoc.id)" class="quest-target-hint">
          【有进行中支线】
        </span>
        <span v-if="hoveredLoc.id === pcLocId">（点击放大进入局部地图）</span>
        <span v-else-if="hoveredPlan?.isDirect">（点击查看直达行程：{{ hoveredPlan.totalDays }}日）</span>
        <span v-else-if="hoveredPlan">（点击规划 {{ hoveredPlan.hops }} 段直达：{{ hoveredPlan.totalDays }}日 · {{ hoveredPlan.totalCost }}钱）</span>
        <span v-else>（未踏足且未直通，先往邻地或打听探路）</span>
      </template>
      <template v-else-if="activeQuest && questTargetName">
        红圈为当前所在；<span class="quest-target-hint">金色靶标为当前委托目标地【{{ questTargetName }}】</span>。点击任意已发现地点可一键规划直达。
      </template>
      <template v-else>
        点击红圈放大局部地图（按 M）；点击相邻或已发现远方地点可规划直达行程。
      </template>
    </div>

    <div v-if="selectedTravelPlan" class="travel-confirm">
      <div>
        前往 <strong>{{ selectedTravelPlan.destLoc.name }}</strong>
        <span v-if="selectedTravelPlan.viaNames.length > 0" class="muted">
          （途经 {{ selectedTravelPlan.viaNames.join(' → ') }}）
        </span>：
        共 {{ selectedTravelPlan.totalDays }} 日 · 盘缠 {{ selectedTravelPlan.totalCost }} 钱 · 最高凶险 {{ '★'.repeat(selectedTravelPlan.maxDanger) }}
        <span v-if="!selectedTravelPlan.isDirect" class="muted">（中途遇变自动停步）</span>
      </div>
      <div style="display: flex; gap: 0.4rem;">
        <button class="primary" :disabled="disabled" @click="confirmTravel">启程</button>
        <button @click="selectedDestId = null">取消</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.map-wrap {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.map-canvas {
  width: 100%;
  aspect-ratio: 480 / 280;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  cursor: pointer;
  display: block;
}
.map-hint {
  font-size: 0.82rem;
  min-height: 1.3em;
}
.quest-target-hint {
  color: var(--gold);
  font-weight: 600;
}
.loc-status-hint {
  color: var(--slate);
  font-weight: 600;
  margin-left: 0.25rem;
}
.travel-confirm {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.45rem 0.65rem;
  background: var(--bg-warm-banner);
  border: 1px solid var(--gold);
  border-radius: 6px;
  font-size: 0.85rem;
}
</style>
