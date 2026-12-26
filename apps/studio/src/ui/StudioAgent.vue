<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import type { Studio } from "../state/studio";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;
const bridge = studio.agentBridge;
const status = bridge.status;

const button = ref<HTMLButtonElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const pasted = shallowRef("");
const place = shallowRef({ top: "0px", right: "0px" });
const copied = shallowRef(false);

/** The agent may only talk to this exact page, so the command names its origin. */
const command = computed(
  () => `npx -y @lupinum/shape-mcp --mode studio --allow-origin ${window.location.origin}`,
);

const label = computed(
  () =>
    ({
      idle: "Agent",
      pairing: "Pairing…",
      connected: "Agent on",
      error: "Agent",
    })[status.value.state],
);

/** Newest first. */
const steps = computed(() => [...bridge.activity.value].reverse());

function onToggle(event: ToggleEvent) {
  if (event.newState !== "open") return;
  const rect = button.value?.getBoundingClientRect();
  if (rect)
    place.value = {
      top: `${rect.bottom + 6}px`,
      right: `${window.innerWidth - rect.right}px`,
    };
}

async function pair(text: string) {
  if (!text.trim()) return;
  await bridge.connect(text.trim());
  if (status.value.state === "connected") pasted.value = "";
}

async function pairFromFile(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) await pair(await file.text());
}

async function copyCommand() {
  try {
    await navigator.clipboard.writeText(command.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1600);
  } catch {
    studio.say("Copy failed; select the command and copy it by hand", "warn");
  }
}

function time(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

watch(
  () => status.value.state,
  (state, before) => {
    if (state === "connected")
      studio.say(`${status.value.message}. Its steps show as "Agent: …" in history.`, "success");
    else if (state === "error") studio.say(status.value.message, "error");
    else if (state === "idle" && before === "connected") studio.say("Agent disconnected", "info");
  },
);
</script>

<template>
  <button
    ref="button"
    class="btn ghost agent-button"
    :data-state="status.state"
    data-testid="agent-status"
    :data-status="status.state"
    popovertarget="studio-agent"
    :title="
      status.state === 'connected'
        ? `${status.message}. Click for its activity.`
        : 'Let an AI agent work in this file with you'
    "
  >
    <span class="dot" aria-hidden="true" />
    <span class="label">{{ label }}</span>
  </button>

  <section
    id="studio-agent"
    popover="auto"
    class="agent"
    aria-labelledby="studio-agent-title"
    :style="place"
    @toggle="onToggle"
    @keydown.stop
  >
    <template v-if="status.state === 'connected'">
      <h2 id="studio-agent-title">{{ status.message }}</h2>
      <p class="lead">
        The agent edits this file with the same tools you use. Each change is one step in history,
        named "Agent: …", and one Undo reverts it.
      </p>
      <ol v-if="steps.length" class="steps" aria-label="Agent activity">
        <li v-for="entry in steps" :key="entry.at + entry.label" :data-outcome="entry.outcome">
          <span class="what">{{ entry.label }}</span>
          <span class="when">{{ time(entry.at) }}</span>
        </li>
      </ol>
      <p v-else class="empty">No changes yet.</p>
      <div class="actions">
        <button class="btn" type="button" @click="bridge.disconnect()">Disconnect</button>
      </div>
    </template>

    <template v-else>
      <h2 id="studio-agent-title">Work with an agent</h2>
      <p class="lead">
        An agent (Claude, Codex or any MCP client) can draw, make rules exact and build the slides
        in this file while you watch. You can undo each of its steps.
      </p>
      <ol class="setup">
        <li>
          <span>Add this MCP server to your agent:</span>
          <span class="command">
            <code
              ><template v-for="(part, index) in command.split(' ')" :key="index"
                ><span class="token">{{ part }}</span>{{ " " }}</template
              ></code
            >
            <button class="btn ghost small" type="button" @click="copyCommand">
              {{ copied ? "Copied" : "Copy" }}
            </button>
          </span>
        </li>
        <li>
          <span>
            When it starts, it copies pairing details to your clipboard. Press
            <kbd>⌘V</kbd> on the canvas, or paste them here:
          </span>
          <form class="paste" @submit.prevent="pair(pasted)">
            <textarea
              v-model="pasted"
              rows="3"
              spellcheck="false"
              aria-label="Pairing details"
              placeholder='{"endpoint": "ws://…", "credential": "…"}'
            />
            <div class="actions">
              <button
                class="btn ghost"
                type="button"
                data-testid="agent-pairing-choose"
                @click="fileInput?.click()"
              >
                Choose file…
              </button>
              <button
                class="btn primary"
                type="submit"
                data-testid="agent-pairing-submit"
                :disabled="!pasted.trim() || status.state === 'pairing'"
              >
                {{ status.state === "pairing" ? "Pairing…" : "Pair" }}
              </button>
            </div>
          </form>
          <input
            ref="fileInput"
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="agent-pairing-file"
            @change="pairFromFile"
          />
        </li>
      </ol>
      <p v-if="status.state === 'error'" class="error" role="alert">{{ status.message }}</p>
    </template>
  </section>
</template>

<style scoped>
.agent-button {
  gap: 7px;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-3);
  box-shadow: 0 0 0 2px var(--panel);
}

.agent-button[data-state="pairing"] .dot {
  background: var(--warn);
}

.agent-button[data-state="connected"] .dot {
  background: var(--success);
}

.agent-button[data-state="error"] .dot {
  background: var(--conflict);
}

.agent {
  position: fixed;
  inset: auto;
  width: min(380px, calc(100vw - 24px));
  max-height: min(560px, calc(100vh - 80px));
  overflow: auto;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--panel);
  color: var(--text);
  box-shadow: var(--shadow);
  font-size: var(--text-lead);
}

h2 {
  margin: 0 0 4px;
  font-size: var(--text-title);
  font-weight: 600;
}

.lead {
  margin: 0 0 12px;
  color: var(--text-2);
  line-height: 1.45;
}

.setup {
  display: grid;
  gap: 12px;
  margin: 0;
  padding-left: 18px;
  color: var(--text-2);
}

.setup li {
  display: grid;
  gap: 6px;
}

.command {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 6px 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--panel-2);
}

code {
  flex: 1;
  min-width: 0;
  overflow-wrap: break-word;
  color: var(--text);
  font: var(--text-body)/1.4 var(--font-mono);
}

/* Break the command only between arguments, never inside "--mode". */
.token {
  white-space: nowrap;
}

kbd {
  padding: 0 4px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  font: inherit;
  font-size: var(--text-body);
}

.paste {
  display: grid;
  gap: 8px;
}

textarea {
  width: 100%;
  resize: vertical;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--bg);
  color: var(--text);
  font: var(--text-body)/1.4 var(--font-mono);
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.small {
  height: 24px;
  padding: 0 8px;
  font-size: var(--text-body);
}

.steps {
  display: grid;
  gap: 1px;
  margin: 0 0 8px;
  padding: 0;
  list-style: none;
}

.steps li {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 5px 6px;
  border-radius: var(--radius-md);
}

.steps li[data-outcome="refused"] .what {
  color: var(--conflict);
}

.what {
  min-width: 0;
  overflow-wrap: anywhere;
}

.when {
  flex: none;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.empty {
  margin: 0 0 8px;
  color: var(--text-3);
}

.error {
  margin: 12px 0 0;
  color: var(--conflict);
}

@media (max-width: 1100px) {
  .agent-button .label {
    display: none;
  }
}
</style>
