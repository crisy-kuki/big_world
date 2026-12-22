<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { BASELINE } from '@/engine/constants';
import { clientToCanvasPoint, hitTestWorldLocation } from '@/ui/canvas/mapHitTest';
import type { LocationNode, WorldSave } from '@/types/world';

const props = defineProps<{
  save: WorldSave;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'zoom-local'): void;
  (e: 'travel', destLocationId: string): void;
}>();

const LOGICAL_W = 480;
const LOGICAL_H = 280;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const hoveredLoc = ref<LocationNode | null>(null);
const selectedTravelTarget = ref<{ loc: LocationNode; days: number; cost: number; danger: number } | null>(null);

const pcLocId = computed(() => props.save.characters[props.save.activeCharacterId]?.locationId ?? '');

function findRoadTo(destId: string) {
  return props.save.map.roads.find(
    (r) =>
      (r.fromId === pcLocId.value && r.toId === destId) ||
      (r.toId === pcLocId.value && r.fromId === destId),
  );
}

function draw() {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  canvas.width = LOGICAL_W * dpr;
  canvas.height = LOGICAL_H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Parchment backdrop
  ctx.fillStyle = '#ece3d0';
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  // Subtle decorative border & grid
  ctx.strokeStyle = 'rgba(130, 110, 82, 0.16)';
  ctx.lineWidth = 1;
  for (let x = 40; x < LOGICAL_W; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, LOGICAL_H);
    ctx.stroke();
  }
  for (let y = 40; y < LOGICAL_H; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(LOGICAL_W, y);
    ctx.stroke();
  }

  // Draw roads
  for (const road of props.save.map.roads) {
    const a = props.save.map.locations.find((l) => l.id === road.fromId);
    const b = props.save.map.locations.find((l) => l.id === road.toId);
    if (!a || !b) continue;
    const isReachableFromPc = a.id === pcLocId.value || b.id === pcLocId.value;
    ctx.strokeStyle = isReachableFromPc ? '#7b5d3b' : '#b7a68c';
    ctx.lineWidth = isReachableFromPc ? 2.4 : 1.5;
    ctx.setLineDash(a.discovered && b.discovered ? [] : [5, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Road days label
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    ctx.fillStyle = '#6c5c49';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${road.days}日`, mx, my - 3);
  }

  // Draw locations
  for (const loc of props.save.map.locations) {
    const isHere = loc.id === pcLocId.value;
    const isHover = hoveredLoc.value?.id === loc.id;
    const hasTrace = props.save.traces.some((t) => t.locationId === loc.id);
    const radius = loc.kind === 'city' ? 12 : loc.kind === 'town' ? 9 : loc.kind === 'village' ? 7.5 : 7;

    if (isHere) {
      ctx.strokeStyle = '#8e2c26';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, radius + 6, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (!loc.discovered) {
      // Fog of war outline
      ctx.fillStyle = '#c9beaa';
      ctx.strokeStyle = '#8f816d';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle =
        loc.kind === 'city'
          ? '#3a2d22'
          : loc.kind === 'town'
            ? '#5c4632'
            : loc.kind === 'village'
              ? '#516c49'
              : '#7d6b52';
      ctx.strokeStyle = isHover ? '#8e2c26' : '#f7f1e3';
      ctx.lineWidth = isHover ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    if (hasTrace) {
      ctx.fillStyle = '#8e2c26';
      ctx.font = 'bold 10px serif';
      ctx.textAlign = 'left';
      ctx.fillText('墓', loc.x + radius + 2, loc.y - 4);
    }

    ctx.fillStyle = loc.discovered ? '#241f1a' : '#7b7062';
    ctx.font = isHere ? 'bold 12px serif' : '11px serif';
    ctx.textAlign = 'center';
    ctx.fillText(loc.discovered ? loc.name : '未知之地', loc.x, loc.y + radius + 14);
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
  hoveredLoc.value = hitTestWorldLocation(pt, props.save.map.locations, 18);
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
    selectedTravelTarget.value = null;
    return;
  }
  if (hit.id === pcLocId.value) {
    selectedTravelTarget.value = null;
    emit('zoom-local');
    return;
  }
  const road = findRoadTo(hit.id);
  if (road) {
    selectedTravelTarget.value = {
      loc: hit,
      days: road.days,
      cost: road.days * BASELINE.travelCostPerDay,
      danger: road.danger,
    };
  } else {
    selectedTravelTarget.value = null;
  }
}

function confirmTravel() {
  if (!selectedTravelTarget.value || props.disabled) return;
  const destId = selectedTravelTarget.value.loc.id;
  selectedTravelTarget.value = null;
  emit('travel', destId);
}

onMounted(draw);
watch(() => [props.save, hoveredLoc.value], draw, { deep: true });
</script>

<template>
  <div class="map-wrap">
    <canvas
      ref="canvasRef"
      class="map-canvas"
      @mousemove="handleMove"
      @mouseleave="hoveredLoc = null"
      @click="handleClick"
    ></canvas>

    <div class="map-hint muted">
      <template v-if="hoveredLoc">
        {{ hoveredLoc.discovered ? hoveredLoc.name : '未知之地' }}
        <span v-if="hoveredLoc.id === pcLocId">（点击放大进入局部地图）</span>
        <span v-else-if="findRoadTo(hoveredLoc.id)">（点击查看赶路行程）</span>
        <span v-else>（未直通，须先沿路行至邻地）</span>
      </template>
      <template v-else>
        点击红圈所在地可放大局部地图；点击相连地点可赶路出行。
      </template>
    </div>

    <div v-if="selectedTravelTarget" class="travel-confirm">
      <div>
        前往 <strong>{{ selectedTravelTarget.loc.discovered ? selectedTravelTarget.loc.name : '未知之地' }}</strong>：
        耗时 {{ selectedTravelTarget.days }} 日 · 盘缠 {{ selectedTravelTarget.cost }} 钱 · 凶险 {{ '★'.repeat(selectedTravelTarget.danger) }}
      </div>
      <div style="display: flex; gap: 0.4rem;">
        <button class="primary" :disabled="disabled" @click="confirmTravel">启程</button>
        <button @click="selectedTravelTarget = null">取消</button>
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
.travel-confirm {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.45rem 0.65rem;
  background: #fdf9ef;
  border: 1px solid var(--gold);
  border-radius: 6px;
  font-size: 0.85rem;
}
</style>
