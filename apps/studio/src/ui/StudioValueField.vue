<script setup lang="ts">
import { ref } from "vue";

/**
 * One editable value: a number, a formula (`gap * 2`) or `name = value`.
 * Enter or leaving the field commits, Escape cancels, ↑/↓ nudge by 1
 * (Shift 10, Alt 0.1) and apply at once, like Figma's number fields.
 */
const props = defineProps<{
  value: string;
  label: string;
  readonly?: boolean;
  placeholder?: string;
  unit?: string;
}>();
const emit = defineEmits<{ commit: [text: string]; nudge: [step: number] }>();

const draft = ref<string | null>(null);

function onKey(event: KeyboardEvent) {
  event.stopPropagation();
  const input = event.target as HTMLInputElement;
  if (event.key === "Enter") {
    event.preventDefault();
    input.blur();
  } else if (event.key === "Escape") {
    event.preventDefault();
    draft.value = null;
    input.blur();
  } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !props.readonly) {
    event.preventDefault();
    const size = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
    draft.value = null;
    emit("nudge", event.key === "ArrowUp" ? size : -size);
  }
}

function onBlur() {
  const text = draft.value;
  draft.value = null;
  if (text !== null && text.trim() !== "" && text.trim() !== props.value) emit("commit", text);
}
</script>

<template>
  <span class="value-field" :class="{ readonly }">
    <input
      class="mono"
      :value="draft ?? value"
      :readonly="readonly"
      :placeholder="placeholder"
      :aria-label="label"
      :title="
        readonly
          ? 'Reference value: other rules define it'
          : 'Type a value, a formula (gap * 2) or name = value · ↑↓ to nudge'
      "
      spellcheck="false"
      @focus="($event.target as HTMLInputElement).select()"
      @input="draft = ($event.target as HTMLInputElement).value"
      @keydown="onKey"
      @blur="onBlur"
      @click.stop
    />
    <span v-if="unit" class="unit">{{ unit }}</span>
  </span>
</template>

<style scoped>
.value-field {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

input {
  width: 100%;
  min-width: 0;
  height: 26px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--panel-2);
  text-align: right;
  font-size: var(--text-body);
  transition:
    border-color 120ms,
    background 120ms;
}

input:hover {
  border-color: var(--line-strong);
}

input:focus {
  outline: none;
  border-color: var(--focus);
  background: var(--canvas);
  text-align: left;
}

input::placeholder {
  color: var(--text-3);
}

.readonly input {
  color: var(--text-2);
  font-style: italic;
}

.readonly input:hover {
  border-color: transparent;
}

.unit {
  color: var(--text-3);
  font-size: var(--text-label);
}
</style>
