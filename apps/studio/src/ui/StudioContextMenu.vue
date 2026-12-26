<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import type { MenuItem } from "./StudioMenu.vue";

/** A menu at the pointer, for right-click. Keys stay inside it; Esc or a click outside closes it. */
const props = defineProps<{ x: number; y: number; items: readonly MenuItem[] }>();
const emit = defineEmits<{ pick: [id: string]; close: [] }>();
const menu = ref<HTMLElement | null>(null);

function entries() {
  return [...(menu.value?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
}

function onKey(event: KeyboardEvent) {
  event.stopPropagation();
  const list = entries();
  const index = list.findIndex((entry) => entry === document.activeElement);
  const focus = (next: number) => {
    event.preventDefault();
    list[(next + list.length) % list.length]?.focus();
  };
  if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    emit("close");
  } else if (event.key === "ArrowDown") focus(index + 1);
  else if (event.key === "ArrowUp") focus(index - 1);
  else if (event.key === "Home") focus(0);
  else if (event.key === "End") focus(list.length - 1);
}

function onOutside(event: PointerEvent) {
  if (event.target instanceof Node && menu.value?.contains(event.target)) return;
  emit("close");
}

onMounted(async () => {
  await nextTick();
  // Keep the whole menu on screen.
  const box = menu.value?.getBoundingClientRect();
  if (menu.value && box) {
    menu.value.style.left = `${Math.min(props.x, window.innerWidth - box.width - 8)}px`;
    menu.value.style.top = `${Math.min(props.y, window.innerHeight - box.height - 8)}px`;
  }
  entries()[0]?.focus();
  window.addEventListener("pointerdown", onOutside, true);
});
onBeforeUnmount(() => window.removeEventListener("pointerdown", onOutside, true));
</script>

<template>
  <Teleport to="body">
    <div
      ref="menu"
      class="menu"
      role="menu"
      aria-label="Actions"
      :style="{ left: `${x}px`, top: `${y}px` }"
      @keydown="onKey"
      @contextmenu.prevent
    >
      <button
        v-for="item in items"
        :key="item.id"
        class="menu-item"
        role="menuitem"
        :title="item.hint"
        @click="emit('pick', item.id)"
      >
        <span class="menu-glyph" aria-hidden="true">{{ item.glyph ?? "" }}</span>
        <span>{{ item.label }}</span>
        <span class="menu-key">{{ item.key ?? "" }}</span>
      </button>
    </div>
  </Teleport>
</template>
