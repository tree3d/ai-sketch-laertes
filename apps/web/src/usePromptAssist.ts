import { computed, reactive, ref, watch, type Ref } from 'vue';
import { passcodeHeader } from './gatewayClient';
import { isText, loadSaved, persist, pick } from './persisted';

/** What the prompt is for: picks the style of the enhanced prompt. */
export type AssistTarget =
  | 'gpt-image-2'
  | 'krea2-inpaint'
  | 'flux-3'
  | 'live'
  | 't2i-krea2'
  | 't2i-moss'
  | 't2i-qwen21'
  | 't2i-gpt'
  | 'edit-qwen21'
  | 'edit-klein';
export interface AssistSettings {
  model: string;
  think: boolean;
  extraSystemPrompt: string;
}
export interface AssistModel {
  name: string;
  parameterSize: string | null;
  quantization: string | null;
  thinking: boolean;
  vision: boolean;
  loaded: boolean;
}
/** The gateway's local Ollama container. */
export interface AssistDocker {
  status: 'idle' | 'starting' | 'ready' | 'error';
  message: string | null;
  /** The model a start in progress is downloading or loading. */
  model: string | null;
  /** Why the last start failed, until the next one. */
  lastError: string | null;
}
export class AssistError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const DOCKER_POLL_MS = 4000;
/** Faster while a start reports download/load progress. */
const DOCKER_STARTING_POLL_MS = 1500;

let passcode: Ref<string> = ref('');
const headers = (json = false): Record<string, string> => ({
  ...(json ? { 'content-type': 'application/json' } : {}),
  ...passcodeHeader(passcode.value),
});
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...init });
  const payload = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
  };
  if (!response.ok)
    throw new AssistError(payload.error ?? `Request failed (${response.status})`, payload.code);
  return payload;
}

// One shared state: the container, its models and the settings are the same for every prompt box.
const settings = reactive<AssistSettings>({ model: '', think: false, extraSystemPrompt: '' });
const settingsLoaded = ref(false);
const settingsSaving = ref(false);
const settingsError = ref('');
const docker = ref<AssistDocker | null>(null);
const dockerLoaded = ref(false);
const dockerError = ref('');
const models = ref<AssistModel[]>([]);
const modelsUp = ref(false);
const modelsLoaded = ref(false);
const modelsLoading = ref(false);
const modelsError = ref('');
const powerBusy = ref(false);
const powerError = ref('');
/** One chat at a time: the GPU runs one model. */
const running = ref(false);

const selectedInfo = computed(() => models.value.find(({ name }) => name === settings.model));

async function loadSettings() {
  try {
    Object.assign(
      settings,
      await request<AssistSettings>('/api/assist/settings', { headers: headers() }),
    );
    settingsLoaded.value = true;
    settingsError.value = '';
  } catch (error) {
    settingsError.value = error instanceof Error ? error.message : String(error);
  }
}
let saveTimer = 0;
async function flushSettings() {
  settingsSaving.value = true;
  try {
    await request('/api/assist/settings', {
      method: 'PUT',
      headers: headers(true),
      body: JSON.stringify({ ...settings }),
    });
    settingsError.value = '';
  } catch (error) {
    settingsError.value = error instanceof Error ? error.message : String(error);
  } finally {
    settingsSaving.value = false;
  }
}
/** Debounced save; settings live on the server so every device shares them. */
function saveSettings(delay = 600) {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushSettings, delay);
}

async function refreshDocker() {
  try {
    const previous = docker.value?.status;
    docker.value = await request<AssistDocker>('/api/assist/docker', { headers: headers() });
    dockerError.value = '';
    // Models appear when Ollama is ready (a start may have downloaded one) and vanish on stop.
    const status = docker.value.status;
    if (status !== previous && (status === 'ready' || previous === 'ready')) void refreshModels();
  } catch (error) {
    dockerError.value = error instanceof Error ? error.message : String(error);
  } finally {
    dockerLoaded.value = true;
  }
}
async function refreshModels() {
  if (modelsLoading.value) return;
  modelsLoading.value = true;
  try {
    const catalog = await request<{
      up: boolean;
      error: string | null;
      models: AssistModel[];
    }>('/api/assist/models', { headers: headers() });
    models.value = catalog.models;
    modelsUp.value = catalog.up;
    modelsError.value = catalog.error ?? '';
    modelsLoaded.value = true;
  } catch (error) {
    modelsError.value = error instanceof Error ? error.message : String(error);
  } finally {
    modelsLoading.value = false;
  }
}
/** Start downloads and loads the chosen model; Stop stops the container. */
async function power(action: 'start' | 'stop') {
  if (powerBusy.value) return;
  powerBusy.value = true;
  powerError.value = '';
  try {
    // The server starts the saved model, so save a pending edit first.
    if (action === 'start') {
      window.clearTimeout(saveTimer);
      await flushSettings();
    }
    docker.value = await request<AssistDocker>(`/api/assist/${action}`, {
      method: 'POST',
      headers: headers(),
    });
    if (action === 'stop') void refreshModels();
    void dockerLoop();
  } catch (error) {
    powerError.value = error instanceof Error ? error.message : String(error);
  } finally {
    powerBusy.value = false;
  }
}

// Poll only while some assist UI is visible, and pause in background tabs.
let dockerViewers = 0;
let dockerTimer = 0;
async function dockerLoop() {
  window.clearTimeout(dockerTimer);
  if (!dockerViewers) return;
  if (document.visibilityState === 'visible') await refreshDocker();
  // Another call may have scheduled itself while this one waited.
  window.clearTimeout(dockerTimer);
  if (!dockerViewers) return;
  dockerTimer = window.setTimeout(
    dockerLoop,
    docker.value?.status === 'starting' ? DOCKER_STARTING_POLL_MS : DOCKER_POLL_MS,
  );
}

async function chat(
  kind: 'enhance' | 'refine',
  body: {
    prompt: string;
    target: AssistTarget;
    checkpoint?: string;
    instructions?: string;
    image?: string;
  },
): Promise<string> {
  if (running.value) throw new AssistError('The prompt assistant is busy. Wait for it to finish.');
  running.value = true;
  try {
    const result = await request<{ prompt: string }>(`/api/assist/${kind}`, {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify(body),
    });
    // A chat can load a model or change what is loaded.
    if (!models.value.length || !selectedInfo.value?.loaded) void refreshModels();
    return result.prompt;
  } finally {
    running.value = false;
  }
}

/**
 * Each prompt box's assist job lives here, not in its row component, so closing the
 * panel neither cancels nor loses it: the answer goes straight into that panel's
 * prompt (bound once by the app), and busy/error/undo show again when it reopens.
 */
export type AssistPanel = 'image' | 'live' | 't2i' | 'edit';
export const assistPanel = (target: AssistTarget): AssistPanel =>
  target === 'live'
    ? 'live'
    : target.startsWith('t2i-')
      ? 't2i'
      : target.startsWith('edit-')
        ? 'edit'
        : 'image';
interface PanelAssist {
  busy: 'enhance' | 'refine' | null;
  error: string;
  errorCode: string;
  refineOpen: boolean;
  /** Refine's "What should change?" text, kept in this browser. */
  instructions: string;
  /** The prompt before the last change, until it is edited again. */
  undo: { before: string; after: string } | null;
}
const INSTRUCTIONS_KEY = 'ai-sketch:refine-instructions:v1';
const savedInstructions = loadSaved(INSTRUCTIONS_KEY);
const panels = reactive(
  Object.fromEntries(
    (['image', 'live', 't2i', 'edit'] as const).map((panel) => [
      panel,
      {
        busy: null,
        error: '',
        errorCode: '',
        refineOpen: false,
        instructions: pick(savedInstructions[panel], isText(), ''),
        undo: null,
      },
    ]),
  ) as Record<AssistPanel, PanelAssist>,
);
persist(INSTRUCTIONS_KEY, () =>
  Object.fromEntries(Object.entries(panels).map(([panel, state]) => [panel, state.instructions])),
);
const prompts: Partial<Record<AssistPanel, Ref<string>>> = {};

/** Connects a panel to its prompt for as long as the app runs. */
function bindPrompt(panel: AssistPanel, prompt: Ref<string>) {
  prompts[panel] = prompt;
  watch(prompt, (value) => {
    const { undo } = panels[panel];
    if (undo && value !== undo.after) panels[panel].undo = null;
  });
}

async function runAssist(
  panel: AssistPanel,
  kind: 'enhance' | 'refine',
  body: Parameters<typeof chat>[1],
) {
  const state = panels[panel];
  const prompt = prompts[panel];
  if (!prompt || state.busy || running.value) return;
  const before = body.prompt;
  state.busy = kind;
  state.error = '';
  state.errorCode = '';
  try {
    const result = await chat(kind, body);
    if (prompt.value !== before) {
      state.error =
        'The prompt changed while the assistant was working, so its answer was dropped.';
      return;
    }
    prompt.value = result;
    state.undo = { before, after: result };
    if (kind === 'refine') {
      state.refineOpen = false;
      state.instructions = '';
    }
  } catch (failure) {
    state.error = failure instanceof Error ? failure.message : String(failure);
    state.errorCode = failure instanceof AssistError ? (failure.code ?? '') : '';
  } finally {
    state.busy = null;
  }
}

let initialized = false;
export function usePromptAssist(options?: { passcode: Ref<string> }) {
  if (options) passcode = options.passcode;
  if (!initialized) {
    initialized = true;
    void loadSettings();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && dockerViewers) void dockerLoop();
    });
  }
  return {
    settings,
    settingsLoaded,
    settingsSaving,
    settingsError,
    saveSettings,
    docker,
    dockerLoaded,
    dockerError,
    models,
    modelsUp,
    modelsLoaded,
    modelsLoading,
    modelsError,
    refreshModels,
    powerBusy,
    powerError,
    power,
    running,
    selectedInfo,
    panels,
    bindPrompt,
    run: runAssist,
    /** Load the model list once (for vision/thinking flags) without polling. */
    ensureModels() {
      if (!modelsLoaded.value) void refreshModels();
    },
    /** Poll the container while a view is shown; returns the matching stop. */
    watchDocker() {
      if (!dockerViewers++) {
        if (!modelsLoaded.value) void refreshModels();
        void dockerLoop();
      }
      return () => {
        if (!--dockerViewers) window.clearTimeout(dockerTimer);
      };
    },
  };
}
export type PromptAssist = ReturnType<typeof usePromptAssist>;
