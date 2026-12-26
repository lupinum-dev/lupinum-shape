<script setup lang="ts">
import { computed } from "vue";
import { relationInfo } from "../core/relations";
import { RelationTool } from "../core/tools/pickTools";
import {
  currentMode,
  groupTitles,
  operations,
  runOperation,
  shortcutLabel,
  tooltip,
  type Operation,
  type RelationOperation,
  type ToolGroup,
} from "../state/operations";
import type { Studio } from "../state/studio";
import StudioIcon from "./StudioIcon.vue";
import StudioMenu from "./StudioMenu.vue";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;

const mode = computed(() => currentMode(studio));

/** Toolbar groups in the order a mark is made; relations go in their own menu. */
const groups = computed(() => {
  const order: ToolGroup[] = [
    "select",
    "construct",
    "draw",
    "modify",
    "rules",
    "finish",
    "annotate",
  ];
  return order.flatMap((group) => {
    const members = operations.filter(
      (operation) =>
        operation.kind !== "relation" &&
        operation.group === group &&
        operation.modes.includes(mode.value),
    );
    return members.length || (group === "rules" && mode.value === "build")
      ? [{ group, members, title: groupTitles[group] }]
      : [];
  });
});

const relations = operations.filter(
  (operation): operation is RelationOperation => operation.kind === "relation",
);

const activeTool = computed(() => studio.tool.value.id);
const activeRelation = computed(() => {
  const tool = studio.tool.value;
  return tool instanceof RelationTool ? tool.kind : null;
});

function isActive(operation: Operation) {
  if (operation.kind === "tool") return activeTool.value === operation.tool;
  return false;
}

function isOn(operation: Operation) {
  return operation.kind === "toggle" && operation.on(studio);
}

const relationItems = computed(() =>
  relations.map((item) => ({
    active: activeRelation.value === item.relation,
    glyph: relationInfo[item.relation].glyph,
    hint: item.help,
    id: item.id,
    label: item.label,
    ...(item.key ? { key: shortcutLabel(item.key) } : {}),
  })),
);

function pickRelation(id: string) {
  const operation = relations.find((item) => item.id === id);
  if (operation) runOperation(studio, operation);
}

const relationsLabel = computed(() =>
  activeRelation.value ? relationInfo[activeRelation.value].label : "Relations",
);
</script>

<template>
  <nav
    v-if="mode === 'build' || (mode === 'present' && studio.sheetOpen.value)"
    class="tools"
    aria-label="Tools"
  >
    <div v-for="entry in groups" :key="entry.group" class="group">
      <div class="row">
        <template v-for="operation in entry.members" :key="operation.id">
          <button
            v-if="operation.kind !== 'relation'"
            class="tool"
            :class="{ active: isActive(operation), on: isOn(operation) }"
            :title="tooltip(operation)"
            :aria-keyshortcuts="operation.key ? shortcutLabel(operation.key) : undefined"
            :aria-pressed="operation.kind === 'toggle' ? isOn(operation) : undefined"
            @click="runOperation(studio, operation)"
          >
            <StudioIcon v-if="operation.icon" :name="operation.icon" :size="21" />
            <span>{{ operation.label }}</span>
          </button>
          <StudioMenu
            v-if="operation.id === 'dimension'"
            :items="relationItems"
            label="Relations"
            button-class="tool"
            :active="activeRelation !== null"
            title="Relations — rules between edges: horizontal (H), vertical (V), equal (E), tangent and more"
            footnote="With a selection, the relation applies to it. Without one, pick the items in turn."
            @pick="pickRelation"
          >
            <StudioIcon name="relations" :size="21" />
            <span>{{ relationsLabel }} ▾</span>
          </StudioMenu>
        </template>
      </div>
      <div class="caption">{{ entry.title }}</div>
    </div>
  </nav>
</template>

<style scoped>
.tools {
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 4px 8px 2px;
  overflow-x: auto;
  overflow-y: hidden;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  scrollbar-width: none;
}

.group {
  display: flex;
  flex-direction: column;
  padding: 0 4px;
  border-right: 1px solid var(--line);
}

.group:last-child {
  border-right: 0;
}

.row {
  display: flex;
  align-items: center;
  gap: 1px;
  flex: 1;
}

.caption {
  padding: 1px 0 2px;
  text-align: center;
  font-size: var(--text-micro);
  font-weight: 550;
  letter-spacing: 0.03em;
  color: var(--text-3);
}

.row :deep(.tool) {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 44px;
  height: 50px;
  padding: 4px 4px 3px;
  border: 0;
  border-radius: var(--radius-lg);
  background: transparent;
  cursor: pointer;
  color: var(--text-2);
}

.row :deep(.tool span) {
  font-size: var(--text-label);
  line-height: 1;
  white-space: nowrap;
}

.row :deep(.tool:hover) {
  background: var(--hover);
  color: var(--text);
}

.row :deep(.tool.active) {
  background: var(--active-bg);
  color: var(--active-fg);
}

.row :deep(.tool.on) {
  background: var(--panel-2);
  color: var(--text);
  box-shadow: inset 0 0 0 1px var(--line-strong);
}
/* Narrow windows: icons with tooltips, captions keep the groups readable. */
@media (max-width: 1360px) {
  .row :deep(.tool) {
    min-width: 34px;
    height: 36px;
  }

  .row :deep(.tool span) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}
</style>
