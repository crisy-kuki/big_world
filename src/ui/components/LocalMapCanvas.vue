<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  clientToCanvasPoint,
  hitTestLocalMap,
  layoutLocalNpcTokens,
  type LocalMapHit,
} from '@/ui/canvas/mapHitTest';
import type { WorldSave } from '@/types/world';

const props = defineProps<{
  save: WorldSave;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'back-world'): void;
  (e: 'interact-building', buildingId: string): void;
  (e: 'talk-npc', npcId: string, intent: 'ask' | 'rumor' | 'gift' | 'trade' | 'quest' | 'intimidate'): void;
  (e: 'interact-trace', traceId: string, verb: 'inspect' | 'bury' | 'loot'): void;
}>();

const LOGICAL_W = 480;
const LOGICAL_H = 280;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const hovered = ref<LocalMapHit | null>(null);
const selected = ref<LocalMapHit | null>(null);

const currentLoc = computed(() => {
  const pc = props.save.characters[props.save.activeCharacterId];
  return props.save.map.locations.find((l) => l.id === pc?.locationId) ?? props.save.map.locations[0];
});

const localNpcs = computed(() => {
  const list = Object.values(props.save.characters).filter(
    (c) => c.status === 'alive' && !c.isPlayerControlled && c.locationId === currentLoc.value.id,
  );
  return layoutLocalNpcTokens(list);
});

const localTraces = computed(() =>
  props.save.traces.filter((t) => t.locationId === currentLoc.value.id),
);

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

  const dpr = window.devicePixelRatio || 1;
  canvas.width = LOGICAL_W * dpr;
  canvas.height = LOGICAL_H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Pixel-grid ground
  ctx.fillStyle = currentLoc.value.kind === 'wilderness' ? '#dfe3d1' : '#e8dec9';
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  ctx.strokeStyle = 'rgba(60, 50, 35, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= LOGICAL_W; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, LOGICAL_H);
    ctx.stroke();
  }
  for (let y = 0; y <= LOGICAL_H; y += 16) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(LOGICAL_W, y);
    ctx.stroke();
  }

  // Buildings
  for (const b of currentLoc.value.buildings) {
    const isHot = hovered.value?.kind === 'building' && hovered.value.building.id === b.id;
    ctx.fillStyle = buildingColor(b.kind);
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = isHot ? '#fff3c4' : '#2f261e';
    ctx.lineWidth = isHot ? 2.5 : 1.5;
    ctx.strokeRect(b.x, b.y, b.w, b.h);

    ctx.fillStyle = '#fbf7ef';
    ctx.font = 'bold 11px serif';
    ctx.textAlign = 'center';
    ctx.fillText(b.name, b.x + b.w / 2, b.y + b.h / 2 + 4);
  }

  // Traces (graves / corpses / relics)
  for (const tr of localTraces.value) {
    const isHot = hovered.value?.kind === 'trace' && hovered.value.trace.id === tr.id;
    ctx.fillStyle = tr.kind === 'grave' ? '#4a5568' : '#8e2c26';
    ctx.strokeStyle = isHot ? '#ffe89c' : '#fdf9f0';
    ctx.lineWidth = 2;
    ctx.fillRect(tr.x - 12, tr.y - 12, 24, 24);
    ctx.strokeRect(tr.x - 12, tr.y - 12, 24, 24);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px serif';
    ctx.textAlign = 'center';
    ctx.fillText(tr.kind === 'grave' ? '墓' : '骨', tr.x, tr.y + 4);
  }

  // NPCs
  for (const npc of localNpcs.value) {
    const isHot = hovered.value?.kind === 'npc' && hovered.value.npc.npcId === npc.npcId;
    ctx.fillStyle = '#2f4f6b';
    ctx.strokeStyle = isHot ? '#f5d27a' : '#f7f2e6';
    ctx.lineWidth = isHot ? 2.5 : 1.5;
    ctx.beginPath();
    ctx.arc(npc.x, npc.y, npc.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fff';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(npc.name.slice(0, 1), npc.x, npc.y + 3);

    ctx.fillStyle = '#241f1a';
    ctx.font = '10px sans-serif';
    ctx.fillText(npc.name, npc.x, npc.y + npc.radius + 11);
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
    selected.value = null;
    return;
  }
  if (hit.kind === 'building') {
    selected.value = null;
    if (!props.disabled) emit('interact-building', hit.building.id);
    return;
  }
  selected.value = hit;
}

onMounted(draw);
watch(() => [props.save, hovered.value], draw, { deep: true });
</script>

<template>
  <div class="local-wrap">
    <div class="local-bar">
      <strong class="serif">{{ currentLoc.name }} · 局部图</strong>
      <button style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="emit('back-world')">
        返回世界地图
      </button>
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
      <div style="margin-bottom: 0.35rem;">
        <strong>{{ selected.npc.name }}</strong>（{{ selected.npc.occupation }}）
      </div>
      <div class="ctx-btns">
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.npcId, 'ask')">攀谈</button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.npcId, 'rumor')">打听消息</button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.npcId, 'quest')">询问委托</button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.npcId, 'gift')">赠礼(30钱)</button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.npcId, 'trade')">购伤药(30钱)</button>
        <button :disabled="disabled" @click="emit('talk-npc', selected.npc.npcId, 'intimidate')">威慑套话</button>
        <button @click="selected = null">关闭</button>
      </div>
    </div>

    <div v-else-if="selected?.kind === 'trace'" class="context-bar">
      <div style="margin-bottom: 0.35rem;">
        <strong>{{ selected.trace.ownerName }}之{{ selected.trace.kind === 'grave' ? '墓' : '遗骸' }}</strong>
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
        <button @click="selected = null">关闭</button>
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
  background: #fdf9ef;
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
</style>
