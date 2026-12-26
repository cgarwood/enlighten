<script setup lang="ts">
/** The setup's background: a dark stage, with one more light up for each step that is done. */
defineProps<{ lit: number }>();

const WARM = 'color-mix(in srgb, var(--color-pending) 55%, white)';
/** Beams from lamps above the page, in the order they come up. Units of the viewBox. */
const BEAMS = [
  { lamp: 330, floor: 480, color: 'var(--color-accent)' },
  { lamp: 870, floor: 720, color: WARM },
  { lamp: 90, floor: 250, color: WARM },
  { lamp: 1110, floor: 950, color: 'var(--color-accent)' },
];
const LENGTH = 780;
const beam = ({ lamp, floor }: (typeof BEAMS)[number]) =>
  `M${lamp - 14} -30 L${lamp + 14} -30 L${floor + 190} ${LENGTH} L${floor - 190} ${LENGTH} Z`;
</script>

<template>
  <div
    class="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-ink-950"
    aria-hidden="true"
  >
    <svg class="h-full w-full" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMin slice">
      <defs>
        <filter id="setup-soft" x="-30%" y="-10%" width="160%" height="120%">
          <feGaussianBlur stdDeviation="16" />
        </filter>
        <linearGradient
          v-for="(b, i) in BEAMS"
          :id="`setup-beam-${i}`"
          :key="i"
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="-30"
          x2="0"
          :y2="LENGTH"
        >
          <stop offset="0" :stop-color="b.color" stop-opacity="0.4" />
          <stop offset="0.35" :stop-color="b.color" stop-opacity="0.15" />
          <stop offset="1" :stop-color="b.color" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path
        v-for="(b, i) in BEAMS"
        :key="i"
        :d="beam(b)"
        :fill="`url(#setup-beam-${i})`"
        filter="url(#setup-soft)"
        class="transition-opacity duration-1000 ease-out motion-reduce:transition-none"
        :class="i < lit ? 'opacity-100' : 'opacity-15'"
      />
    </svg>
  </div>
</template>
