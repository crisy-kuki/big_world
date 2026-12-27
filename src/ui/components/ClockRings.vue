<script setup lang="ts">
import type { ProgressClock } from '@/types/world';

const props = defineProps<{
  clocks: ProgressClock[];
}>();

function clockColor(kind: ProgressClock['kind']): string {
  switch (kind) {
    case 'trouble':
      return '#b84235';
    case 'wanted':
      return '#c27b20';
    case 'opportunity':
      return '#2e7d5d';
    case 'rumor':
    default:
      return '#3f6a8a';
  }
}

function segmentPath(index: number, total: number, cx = 20, cy = 20, rOuter = 16, rInner = 8.5): string {
  const gap = 0.08; // radians gap between segments
  const step = (Math.PI * 2) / total;
  const startAngle = -Math.PI / 2 + index * step + gap / 2;
  const endAngle = -Math.PI / 2 + (index + 1) * step - gap / 2;

  const x1 = cx + rOuter * Math.cos(startAngle);
  const y1 = cy + rOuter * Math.sin(startAngle);
  const x2 = cx + rOuter * Math.cos(endAngle);
  const y2 = cy + rOuter * Math.sin(endAngle);
  const x3 = cx + rInner * Math.cos(endAngle);
  const y3 = cy + rInner * Math.sin(endAngle);
  const x4 = cx + rInner * Math.cos(startAngle);
  const y4 = cy + rInner * Math.sin(startAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;

  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ');
}
</script>

<template>
  <div v-if="props.clocks.length > 0" class="clocks-card card">
    <div class="clocks-head">
      <span class="muted" style="font-size: 0.78rem; font-weight: 600;">局势进度钟</span>
      <span class="muted" style="font-size: 0.72rem;">悬停查看后果</span>
    </div>
    <div class="clocks-row">
      <div
        v-for="clk in props.clocks.slice(0, 3)"
        :key="clk.id"
        class="clock-item"
        :title="`${clk.label}（${clk.filled}/${clk.segments}）：${clk.consequence || '满格时局势推进'}`"
      >
        <svg viewBox="0 0 40 40" class="clock-svg" aria-hidden="true">
          <path
            v-for="i in clk.segments"
            :key="i"
            :d="segmentPath(i - 1, clk.segments)"
            :fill="i <= clk.filled ? clockColor(clk.kind) : 'var(--bg-accent)'"
            stroke="var(--bg-card)"
            stroke-width="0.9"
          />
          <text
            x="20"
            y="22.5"
            text-anchor="middle"
            class="clock-num"
          >
            {{ clk.filled }}/{{ clk.segments }}
          </text>
        </svg>
        <span class="clock-label">{{ clk.label }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.clocks-card {
  padding: 0.55rem 0.8rem;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.clocks-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.clocks-row {
  display: flex;
  align-items: center;
  gap: 0.85rem;
  flex-wrap: wrap;
}
.clock-item {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  cursor: help;
}
.clock-svg {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
}
.clock-num {
  font-size: 7.5px;
  font-weight: 700;
  fill: var(--ink-primary);
}
.clock-label {
  font-size: 0.8rem;
  color: var(--ink-secondary);
  font-weight: 600;
}
</style>
