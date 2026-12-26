<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";

export type MenuItem = {
  readonly id: string;
  readonly label: string;
  readonly glyph?: string;
  readonly key?: string;
  readonly hint?: string;
  readonly active?: boolean;
};

const props = defineProps<{
  readonly items: readonly MenuItem[];
  readonly label: string;
  readonly buttonClass: string;
  readonly title?: string;
  readonly active?: boolean;
  readonly footnote?: string;
  readonly align?: "start" | "end";
}>();
const emit = defineEmits<{ pick: [id: string] }>();

const open = ref(false);
/** Fixed position under the button, so no scrolling toolbar can clip the menu. */
const place = ref<{ top: string; left?: string; right?: string }>({ top: "0px" });
const button = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);

function entries() {
  return [...(menu.value?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
}

async function show() {
  const rect = button.value?.getBoundingClientRect();
  if (rect)
    place.value =
      props.align === "end"
        ? { right: `${window.innerWidth - rect.right}px`, top: `${rect.bottom + 4}px` }
        : { left: `${rect.left}px`, top: `${rect.bottom + 4}px` };
  open.value = true;
  await nextTick();
  entries()[0]?.focus();
  window.addEventListener("pointerdown", onOutside, true);
}

function hide(focusButton = true) {
  open.value = false;
  window.removeEventListener("pointerdown", onOutside, true);
  if (focusButton) button.value?.focus();
}

function onOutside(event: PointerEvent) {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (!menu.value?.contains(target) && !button.value?.contains(target)) hide(false);
}

function onKey(event: KeyboardEvent) {
  // Keys inside the menu never reach the canvas shortcuts.
  event.stopPropagation();
  const list = entries();
  const index = list.findIndex((entry) => entry === document.activeElement);
  const focus = (next: number) => {
    event.preventDefault();
    list[(next + list.length) % list.length]?.focus();
  };
  if (event.key === "Escape") {
    event.preventDefault();
    hide();
  } else if (event.key === "ArrowDown") focus(index + 1);
  else if (event.key === "ArrowUp") focus(index - 1);
  else if (event.key === "Home") focus(0);
  else if (event.key === "End") focus(list.length - 1);
  else if (event.key === "Tab") hide(false);
}

function pick(id: string) {
  hide(false);
  emit("pick", id);
}

onBeforeUnmount(() => window.removeEventListener("pointerdown", onOutside, true));

defineExpose({ show });
</script>

<template>
  <div class="menu-anchor">
    <button
      ref="button"
      :class="[buttonClass, { active }]"
      aria-haspopup="menu"
      :aria-expanded="open"
      :title="title"
      @click="open ? hide() : show()"
    >
      <slot />
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        ref="menu"
        class="menu"
        :style="place"
        role="menu"
        :aria-label="label"
        @keydown="onKey"
      >
        <button
          v-for="item in items"
          :key="item.id"
          class="menu-item"
          :class="{ active: item.active }"
          role="menuitem"
          :title="item.hint"
          @click="pick(item.id)"
        >
          <span class="menu-glyph" aria-hidden="true">{{ item.glyph ?? "" }}</span>
          <span>{{ item.label }}</span>
          <span class="menu-key">{{ item.key ?? "" }}</span>
        </button>
        <p v-if="footnote" class="menu-hint">{{ footnote }}</p>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.menu-anchor {
  position: relative;
  display: flex;
}
</style>
