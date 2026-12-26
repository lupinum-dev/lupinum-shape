<script setup lang="ts">
import { confidentProposals, type Proposal } from "@lupinum/shape/export";
import type { EntityId } from "@lupinum/shape/model";
import { computed } from "vue";
import { formatNumber } from "../core/geometry";
import type { Studio } from "../state/studio";
import StudioIcon from "./StudioIcon.vue";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;

type Row = {
  key: string;
  /** Safe rules go with the main button; the rest need a look first. */
  safe: boolean;
  title: string;
  off: string;
  loose: boolean;
  ids: string[];
  members: readonly EntityId[];
};

/** How far the drawing is from the rule today, in words a designer reads at a glance. */
function offBy(proposal: Proposal) {
  if (proposal.tier === "exact" || proposal.deviation < 1e-9) return "exact already; keeps it";
  const angle = proposal.kind === "axis" || proposal.kind === "parallel";
  return angle
    ? `off by ${formatNumber((proposal.deviation * 180) / Math.PI)}°`
    : `off by ${formatNumber(proposal.deviation)}`;
}

/** Curves are many and alike, so they group; every other rule is its own row. */
const rows = computed<Row[]>(() => {
  const list = studio.proposals.value;
  const safe = new Set(confidentProposals(list));
  const result: Row[] = [];
  const curveKinds: ("arc" | "line")[] = ["arc", "line"];
  for (const kind of curveKinds) {
    const curves = list.filter((proposal) => proposal.kind === kind);
    if (!curves.length) continue;
    const radii = [
      ...new Set(curves.map((proposal) => proposal.title.match(/r ([\d.]+)/)?.[1] ?? "")),
    ].filter(Boolean);
    const worst = curves.reduce((a, b) => (b.deviation > a.deviation ? b : a));
    result.push({
      key: kind,
      safe: curves.every((proposal) => safe.has(proposal.id)),
      title:
        kind === "arc"
          ? `${curves.length} ${curves.length === 1 ? "curve is an arc" : "curves are arcs"}${radii.length && radii.length <= 3 ? ` (r ${radii.join(", r ")})` : ""}`
          : `${curves.length} ${curves.length === 1 ? "curve is a straight line" : "curves are straight lines"}`,
      off: offBy(worst),
      loose: curves.some((proposal) => proposal.tier === "loose"),
      ids: curves.map((proposal) => proposal.id),
      members: curves.flatMap((proposal) => proposal.members),
    });
  }
  for (const proposal of list) {
    if (proposal.kind === "arc" || proposal.kind === "line") continue;
    result.push({
      key: proposal.id,
      safe: safe.has(proposal.id),
      title: proposal.title,
      off: offBy(proposal),
      loose: proposal.tier === "loose",
      ids: [proposal.id],
      members: proposal.members,
    });
  }
  return result;
});

/** A value stays with its unit at a line end: "r 30", "gap = 10". */
function keepTogether(text: string) {
  return text.replace(/(\br|=) (?=[\d.])/g, "$1\u00a0");
}

function emphasize(row: Row | null) {
  studio.emphasis.value = row ? row.members : [];
}

const safeRows = computed(() => rows.value.filter((row) => row.safe));
const lookRows = computed(() => rows.value.filter((row) => !row.safe));
const safeCount = computed(() => confidentProposals(studio.proposals.value).length);

/** Every safe rule, until none is left; loose rules may be meant, so each waits for its own click. */
function acceptAll() {
  studio.acceptProposals();
  emphasize(null);
}
</script>

<template>
  <section v-if="rows.length" class="section">
    <h2 class="section-title">
      Found rules <span class="count">{{ studio.proposals.value.length }}</span>
    </h2>
    <p class="empty-note">
      The drawing nearly follows these rules. Make them exact, and Studio keeps them when you edit.
    </p>
    <button v-if="safeCount" class="btn primary all" @click="acceptAll">
      <StudioIcon name="check" :size="15" />
      Make {{ safeCount }} safe {{ safeCount === 1 ? "rule" : "rules" }} exact
    </button>
    <template v-for="group in [safeRows, lookRows]" :key="group === safeRows ? 'safe' : 'look'">
      <template v-if="group.length">
        <p v-if="group === lookRows" class="look-note">
          <b>Need a look.</b> These are further off; each could change the mark. Point at one to see
          it, then decide.
        </p>
        <ul class="list">
          <li
            v-for="row in group"
            :key="row.key"
            class="found-row"
            @pointerenter="emphasize(row)"
            @pointerleave="emphasize(null)"
          >
            <span class="what">
              <b>{{ keepTogether(row.title) }}</b>
              <span class="off" :class="{ loose: row.loose }">{{ row.off }}</span>
            </span>
            <span class="actions">
              <button
                class="btn ghost icon"
                :aria-label="`Make exact: ${row.title}`"
                title="Make exact"
                @click="studio.acceptProposals(row.ids)"
              >
                <StudioIcon name="check" :size="15" />
              </button>
              <button
                class="btn ghost icon"
                :aria-label="`Ignore: ${row.title}`"
                title="Ignore this rule"
                @click="studio.ignoreProposals(row.ids)"
              >
                <StudioIcon name="close" :size="14" />
              </button>
            </span>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>

<style scoped>
.all {
  justify-self: start;
  margin: 8px 0 6px;
}

.found-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 4px;
  padding: 5px 2px 5px 6px;
  border-radius: var(--radius-md);
}

.actions {
  display: flex;
  gap: 2px;
}

.found-row:hover {
  background: var(--hover);
}

.what {
  display: grid;
  gap: 1px;
  color: var(--text);
  font-size: var(--text-body);
  line-height: 1.35;
}

.what b {
  font-weight: 600;
}

.off {
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* Loose rules may be intended irregularities; the words say so, the colour only repeats it. */
.look-note {
  margin: 10px 0 4px;
  color: var(--text-2);
  font-size: var(--text-body);
  line-height: 1.45;
}

.look-note b {
  color: var(--text);
  font-weight: 600;
}

.off.loose {
  color: var(--warn);
}
</style>
