<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { DEFAULT_BRUSH_PRESETS, BRUSH_CATEGORIES } from '@ai-sketch/brushes';
import { StrokePipeline, resolveSpacing, type Dab, type RawSample } from '@ai-sketch/engine';
import type { BrushPreset } from '@ai-sketch/shared';
import Icon from './Icon.vue';
import BrushPreview from './components/BrushPreview.vue';
import SelectionControls from './components/SelectionControls.vue';
import SelectionOverlay from './components/SelectionOverlay.vue';
import SelectionFill from './components/SelectionFill.vue';
import BoundingBoxControls from './components/BoundingBoxControls.vue';
import BoundingBoxOverlay from './components/BoundingBoxOverlay.vue';
import { useBoundingBoxes } from './useBoundingBoxes';
import { cloneBoxes, type BoundingBox } from './boundingBoxes';
import KreaLoraControls from './components/KreaLoraControls.vue';
import FluxBoxControls from './components/FluxBoxControls.vue';
import GptEffortSlider from './components/GptEffortSlider.vue';
import MailboxPanel from './components/MailboxPanel.vue';
import TextToImagePanel from './components/TextToImagePanel.vue';
import ImageEditPanel from './components/ImageEditPanel.vue';
import CheckpointPicker from './components/CheckpointPicker.vue';
import PromptFocus from './components/PromptFocus.vue';
import PromptAssist from './components/PromptAssist.vue';
import AssistSettings from './components/AssistSettings.vue';
import { usePromptAssist } from './usePromptAssist';
import ColorPicker from './components/ColorPicker.vue';
import { useMailbox, type MailboxImage } from './useMailbox';
import { captureFluxBoxes, fluxGenerationPrompt } from './generationBoxes';
import { validLoraStack, type LoraSelection } from './loras';
import { useSelection } from './useSelection';
import { useLiveRender } from './useLiveRender';
import { SERVER_STATE_LABELS, useServerSync } from './useServerSync';
import { nearestAspect, useTextToImage, TEXT_TO_IMAGE_MODELS } from './useTextToImage';
import { IMAGE_EDIT_MODELS, useImageEdit } from './useImageEdit';
import { captureGenerationSelection, qwenEditArea, type CanvasArea } from './generationSelection';
import {
  DEFAULT_GPT_IMAGE_EFFORT,
  DEFAULT_GPT_IMAGE_MODEL,
  GPT_IMAGE_EFFORT_IDS,
  GPT_IMAGE_MODEL_IDS,
  GPT_IMAGE_MODELS,
  gptEffortFor,
  type GptImageEffort,
  type GptImageModel,
} from '@ai-sketch/shared/gateway';
import { passcodeHeader, streamImage } from './gatewayClient';
import {
  isBoolean,
  isInteger,
  isOneOf,
  isText,
  loadSaved,
  loraStack,
  persist,
  pick,
} from './persisted';
import type { SelectionShape } from './selection';
import { BrushStrokeRenderer } from './brushStroke';
import { GpuBrushStrokeRenderer } from './gpuBrushStroke';
import {
  BLEND_GROUPS,
  BLEND_MODE_NAMES,
  BLEND_MODES,
  type BlendMode,
} from '@ai-sketch/shared/blend-modes';
import { compositeLayer } from './blendComposite';
import { floodRegion } from './floodFill';
import { useLayerDrag } from './useLayerDrag';
import { loadBrushPreferences, saveBrushPreferences, MAX_BRUSH_SIZE } from './brushPreferences';
import { installPwa, pwaCanInstall, pwaInstalled, pwaSecure } from './pwa';
import type { DirtyRect } from './strokeBounds';
import {
  canvasBlob,
  flatten,
  MAX_LAYERS,
  mergeVisibleLayers,
  newDocument,
  newLayer,
  nextLayerName,
  restore,
  snapshot,
  type Layer,
  type SketchDocument,
} from './document';
import {
  deleteDocument,
  getDocument,
  listDocuments,
  saveDocument,
  type SavedDocument,
} from './storage';

type Panel =
  | 'brushes'
  | 'layers'
  | 'color'
  | 'settings'
  | 'actions'
  | 'prompt'
  | 'text'
  | 'edit'
  | 'mailbox'
  | 'live'
  | null;
type Tool =
  'brush' | 'smudge' | 'eraser' | 'fill' | 'pan' | 'eyedropper' | 'selection' | 'boundingBoxes';
type PaintTool = 'brush' | 'smudge' | 'eraser';
const screen = ref<'gallery' | 'canvas'>('gallery');
const documents = ref<SavedDocument[]>([]);
const previewUrls = ref<Record<string, string>>({});
const doc = ref<SketchDocument | null>(null);
const panel = ref<Panel>(null);
const panelElement = ref<HTMLElement | null>(null);
const selectionToolbarOpen = ref(false);
const selectionToolbarElement = ref<HTMLElement | null>(null);
const boxToolbarOpen = ref(false);
const boxToolbarElement = ref<HTMLElement | null>(null);
const tool = ref<Tool>('brush');
const brushPreferences = loadBrushPreferences();
const selectedBrush = ref<BrushPreset>(
  DEFAULT_BRUSH_PRESETS.find((preset) => preset.id === brushPreferences.presetId)!,
);
const category = ref(selectedBrush.value.category);
const color = ref('#1b1b1f');
const size = ref(brushPreferences.size);
const opacity = ref(brushPreferences.opacity);
watch(
  [() => selectedBrush.value.id, size, opacity],
  ([presetId, size, opacity]) => saveBrushPreferences({ presetId, size, opacity }),
  { flush: 'sync' },
);
const GENERATE_KEY = 'ai-sketch:generate-image:v1';
const PEN_ONLY_KEY = 'ai-sketch:pen-only:v1';
const penOnly = ref(pick(loadSaved(PEN_ONLY_KEY).penOnly, isBoolean, true));
persist(PEN_ONLY_KEY, () => ({ penOnly: penOnly.value }));
const serverPasscode = ref(localStorage.getItem('sketch-passcode') ?? '');
function storePasscode() {
  localStorage.setItem('sketch-passcode', serverPasscode.value);
}
const penSeen = ref(false);
const status = ref('');
const generateSaved = loadSaved(GENERATE_KEY);
const imagePrompt = ref(pick(generateSaved.prompt, isText(), ''));
const generationMode = ref(
  pick(
    generateSaved.mode,
    isOneOf(['gpt-image-2', 'krea2-inpaint', 'flux-3'] as const),
    'gpt-image-2',
  ),
);
const gptModel = ref<GptImageModel>(
  pick(generateSaved.gptModel, isOneOf(GPT_IMAGE_MODEL_IDS), DEFAULT_GPT_IMAGE_MODEL),
);
const gptEffort = ref<GptImageEffort>(
  pick(generateSaved.gptEffort, isOneOf(GPT_IMAGE_EFFORT_IDS), DEFAULT_GPT_IMAGE_EFFORT),
);
const refineStrength = ref(pick(generateSaved.strength, isInteger(1, 100), 90));
const kreaLoras = ref<LoraSelection[]>(loraStack(generateSaved.loras));
persist(GENERATE_KEY, () => ({
  prompt: imagePrompt.value,
  mode: generationMode.value,
  gptModel: gptModel.value,
  gptEffort: gptEffort.value,
  strength: refineStrength.value,
  loras: kreaLoras.value,
}));
const kreaLorasValid = computed(() => validLoraStack(kreaLoras.value));
const fluxInputError = computed(() => {
  if (!doc.value || generationMode.value !== 'flux-3') return '';
  try {
    const rows = captureFluxBoxes(doc.value.boundingBoxes, doc.value.width, doc.value.height);
    fluxGenerationPrompt(imagePrompt.value, rows);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid bounding boxes.';
  }
});
const generatingImage = ref(false);
const saveState = ref<'saved' | 'saving' | 'unsaved'>('saved');
const stage = ref<HTMLDivElement | null>(null);
const display = ref<HTMLCanvasElement | null>(null);
const zoom = ref(1);
const rotation = ref(0);
const pan = ref({ x: 0, y: 0 });
const selection = useSelection({
  dimensions: () => doc.value,
  point: docPoint,
  zoom: () => zoom.value,
});
const {
  mask: selectionMask,
  preview: selectionPreview,
  shape: selectionShape,
  operation: selectionOperation,
  feather: selectionFeather,
} = selection;
const bounding = useBoundingBoxes({
  document: () => doc.value,
  point: docPoint,
  zoom: () => zoom.value,
  commit: (before, after) => {
    undoStack.push({ kind: 'boxes', before, after });
    if (undoStack.length > 8) undoStack.shift();
    redoStack.length = 0;
    scheduleSave();
  },
});
const {
  mode: boxMode,
  selectedId: selectedBoxId,
  selected: selectedBox,
  color: boxColor,
  boxes: boundingBoxes,
  draft: boxDraft,
} = bounding;
watch(tool, () => {
  selection.cancel();
  bounding.cancel();
  if (tool.value !== 'selection') selectionToolbarOpen.value = false;
  if (tool.value !== 'boundingBoxes') boxToolbarOpen.value = false;
});
type ScrubKind = 'size' | 'opacity';
const scrub = ref<{
  kind: ScrubKind;
  pointerId: number;
  startX: number;
  startValue: number;
} | null>(null);
const brushPreviewStyle = computed(() => {
  const diameter = Math.max(6, size.value * zoom.value);
  return {
    width: `${diameter}px`,
    height: `${diameter}px`,
    left: `calc(50% + ${pan.value.x}px)`,
    top: `calc(50% + ${pan.value.y}px)`,
    '--preview-color': color.value,
    '--preview-opacity': `${opacity.value / 100}`,
  };
});
const activeLayer = computed(() =>
  doc.value?.layers.find((l) => l.id === doc.value?.activeLayerId),
);
const activeLayerIndex = computed(
  () => doc.value?.layers.findIndex((layer) => layer.id === doc.value?.activeLayerId) ?? -1,
);
const visibleBrushes = computed(() =>
  DEFAULT_BRUSH_PRESETS.filter((b) => b.category === category.value),
);
const canvasStyle = computed(() => ({
  width: `${doc.value?.width ?? 1}px`,
  height: `${doc.value?.height ?? 1}px`,
  transform: `translate(-50%, -50%) translate(${pan.value.x}px, ${pan.value.y}px) rotate(${rotation.value}deg) scale(${zoom.value})`,
}));
let strokeCanvas: HTMLCanvasElement | null = null;
let gpuCanvasCache: HTMLCanvasElement | null = null;
let eraserPreview: HTMLCanvasElement | null = null;
let blendPreview: HTMLCanvasElement | null = null;
let pipeline: StrokePipeline | null = null;
let strokeRenderer: BrushStrokeRenderer | GpuBrushStrokeRenderer | null = null;
let pointerId: number | null = null;
let pendingDabs: Dab[] = [];
let finalStrokeBatch = false;
let frame = 0;
let saveTimer = 0;
let currentUndo: HTMLCanvasElement | null = null;
/** False while every dab of the stroke lies off the document: such a stroke (a tap on the
 * empty stage) changes no pixels, so it adds no undo step and no save. */
let strokeTouchedDocument = false;
type HistoryStep =
  | { kind: 'pixels'; layerId: string; before: HTMLCanvasElement; after: HTMLCanvasElement }
  | { kind: 'blend'; layerId: string; before: BlendMode; after: BlendMode }
  | { kind: 'boxes'; before: BoundingBox[]; after: BoundingBox[] }
  | {
      kind: 'layers';
      before: Layer[];
      after: Layer[];
      activeBefore: string;
      activeAfter: string;
    };
const undoStack = reactive<HistoryStep[]>([]);
const redoStack = reactive<HistoryStep[]>([]);
const touches = new Map<number, { x: number; y: number }>();
const textToImage = useTextToImage({ passcode: serverPasscode });
const imageEdit = useImageEdit({ passcode: serverPasscode });
const imageEditGenerating = imageEdit.generating;
const promptAssist = usePromptAssist({ passcode: serverPasscode });
/** The visible canvas for vision-capable prompt assistant models (at most 1024 px). */
function canvasForAssist(): string | undefined {
  const current = doc.value;
  if (!current) return undefined;
  const flat = flatten(current);
  const scale = Math.min(1, 1024 / Math.max(flat.width, flat.height));
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(flat.width * scale));
  small.height = Math.max(1, Math.round(flat.height * scale));
  const ctx = small.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(flat, 0, 0, small.width, small.height);
  return small.toDataURL('image/jpeg', 0.85);
}
const textToImageGenerating = textToImage.generating;
const textToImageAspect = computed(() =>
  doc.value ? nearestAspect(doc.value.width, doc.value.height) : '1:1',
);
const mailbox = useMailbox({
  passcode: serverPasscode,
  canOpen: () =>
    pointerId === null &&
    !generatingImage.value &&
    !textToImageGenerating.value &&
    !imageEditGenerating.value &&
    !mailbox.sending.value &&
    !scrub.value &&
    !touches.size &&
    !selection.preview.value &&
    !bounding.draft.value &&
    !(
      document.activeElement instanceof HTMLElement &&
      document.activeElement.matches('input,textarea,[contenteditable="true"]')
    ),
  open: openMailboxImage,
  canvas: async () => {
    const current = doc.value;
    if (!current || pointerId !== null) throw new Error('Finish drawing before sending.');
    return { blob: await canvasBlob(flatten(current)), title: current.title };
  },
});
const mailboxOpening = mailbox.opening;
const liveOverlay = ref<HTMLCanvasElement | null>(null);
/** Krea 2 Inpaint's streamed step previews, shown over the canvas until the layer lands. */
const generationOverlay = ref<HTMLCanvasElement | null>(null);
const generationPreviewShown = ref(false);
let generationPreviewToken = 0;
let generationPreviewRequested = 0;
let generationPreviewDrawn = 0;
// The preview belongs to the canvas that was sent; another canvas never shows it.
watch(() => doc.value?.id, hideGenerationPreview);
const live = useLiveRender({
  document: () => doc.value,
  selection: () => selectionMask.value,
  feathered: () => selection.feathered(),
  passcode: serverPasscode,
  drawing: () => pointerId !== null,
  overlay: () => liveOverlay.value,
});
const {
  enabled: liveEnabled,
  prompt: livePrompt,
  strength: liveStrength,
  seed: liveSeed,
  checkpoint: liveCheckpoint,
  checkpoints: liveCheckpoints,
  checkpointsLoaded: liveCheckpointsLoaded,
  checkpointsLoading: liveCheckpointsLoading,
  checkpointsError: liveCheckpointsError,
  rendering: liveRendering,
  shown: liveShown,
  error: liveError,
} = live;
watch(
  () => doc.value?.id,
  () => live.stop(),
);
// Enhance/Refine answers reach these prompts even when their panel was closed meanwhile.
const ASSIST_PANELS = { image: 'prompt', live: 'live', t2i: 'text', edit: 'edit' } as const;
promptAssist.bindPrompt('image', imagePrompt);
promptAssist.bindPrompt('live', livePrompt);
promptAssist.bindPrompt('t2i', textToImage.prompt);
promptAssist.bindPrompt('edit', imageEdit.prompt);
for (const key of Object.keys(ASSIST_PANELS) as (keyof typeof ASSIST_PANELS)[]) {
  const state = promptAssist.panels[key];
  watch(
    () => state.busy,
    (busy, was) => {
      if (busy || !was || panel.value === ASSIST_PANELS[key]) return;
      const name = {
        image: 'Generate image',
        live: 'Live render',
        t2i: 'Text to image',
        edit: 'Edit image',
      }[key];
      const action = was === 'enhance' ? 'Enhance' : 'Refine';
      status.value = state.error
        ? `${action} failed (${name}): ${state.error}`
        : `${name} prompt ${was === 'enhance' ? 'enhanced' : 'refined'}`;
    },
  );
}
// A feathered selection changes the live edit area and stitch.
watch(selectionFeather, () => {
  if (selectionMask.value) live.settingsChanged();
});
let gesture: {
  distance: number;
  angle: number;
  center: { x: number; y: number };
  zoom: number;
  rotation: number;
  pan: { x: number; y: number };
} | null = null;

function copyCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const copy = document.createElement('canvas');
  copy.width = source.width;
  copy.height = source.height;
  copy.getContext('2d')!.drawImage(source, 0, 0);
  return copy;
}
function refresh(dirty?: DirtyRect) {
  const d = doc.value,
    canvas = display.value;
  if (!d || !canvas) return;
  if (canvas.width !== d.width || canvas.height !== d.height) {
    canvas.width = d.width;
    canvas.height = d.height;
  }
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const region = dirty ?? { x: 0, y: 0, width: d.width, height: d.height };
  ctx.save();
  ctx.beginPath();
  ctx.rect(region.x, region.y, region.width, region.height);
  ctx.clip();
  ctx.fillStyle = '#fff';
  ctx.fillRect(region.x, region.y, region.width, region.height);
  for (const layer of d.layers) {
    if (!layer.visible) continue;
    let source = layer.canvas;
    if (layer.id === d.activeLayerId && strokeCanvas && tool.value === 'eraser' && eraserPreview) {
      const preview = eraserPreview.getContext('2d')!;
      preview.save();
      preview.beginPath();
      preview.rect(region.x, region.y, region.width, region.height);
      preview.clip();
      preview.clearRect(region.x, region.y, region.width, region.height);
      preview.drawImage(layer.canvas, 0, 0);
      preview.globalCompositeOperation = 'destination-out';
      preview.globalAlpha = opacity.value / 100;
      preview.drawImage(strokeCanvas, 0, 0);
      preview.restore();
      source = eraserPreview;
    } else if (layer.id === d.activeLayerId && strokeRenderer?.commitsLayerCanvas && strokeCanvas)
      source = strokeCanvas;
    else if (
      layer.id === d.activeLayerId &&
      strokeCanvas &&
      layer.blendMode !== 'normal' &&
      !strokeRenderer?.writesLayer
    ) {
      if (!blendPreview) {
        blendPreview = document.createElement('canvas');
        blendPreview.width = d.width;
        blendPreview.height = d.height;
      }
      const preview = blendPreview.getContext('2d')!;
      preview.save();
      preview.beginPath();
      preview.rect(region.x, region.y, region.width, region.height);
      preview.clip();
      preview.clearRect(region.x, region.y, region.width, region.height);
      preview.drawImage(layer.canvas, 0, 0);
      preview.globalAlpha = opacity.value / 100;
      preview.drawImage(strokeCanvas, 0, 0);
      preview.restore();
      source = blendPreview;
    }
    compositeLayer(ctx, source, layer.blendMode, layer.opacity, region);
    if (
      layer.id === d.activeLayerId &&
      strokeCanvas &&
      tool.value !== 'eraser' &&
      !strokeRenderer?.writesLayer &&
      !strokeRenderer?.commitsLayerCanvas &&
      layer.blendMode === 'normal' &&
      !strokeCanvas.classList.contains('stroke-overlay')
    ) {
      ctx.globalAlpha = (opacity.value / 100) * layer.opacity;
      ctx.drawImage(strokeCanvas, 0, 0);
    }
  }
  ctx.restore();
}
function fitCanvas() {
  if (!stage.value || !doc.value) return;
  const rect = stage.value.getBoundingClientRect();
  zoom.value = Math.min(
    (rect.width - 40) / doc.value.width,
    (rect.height - 40) / doc.value.height,
    1,
  );
  pan.value = { x: 0, y: 0 };
  stopRotationSnap();
  rotation.value = 0;
}
function docPoint(clientX: number, clientY: number) {
  const d = doc.value!,
    rect = stage.value!.getBoundingClientRect();
  const x = clientX - rect.left - rect.width / 2 - pan.value.x;
  const y = clientY - rect.top - rect.height / 2 - pan.value.y;
  const a = (-rotation.value * Math.PI) / 180;
  return {
    x: (x * Math.cos(a) - y * Math.sin(a)) / zoom.value + d.width / 2,
    y: (x * Math.sin(a) + y * Math.cos(a)) / zoom.value + d.height / 2,
  };
}
function raw(event: PointerEvent): RawSample {
  const p = docPoint(event.clientX, event.clientY);
  return {
    ...p,
    pressure: event.pressure || (event.pointerType === 'mouse' ? 0.5 : 0),
    tiltX: event.tiltX,
    tiltY: event.tiltY,
    twist: event.twist,
    time: event.timeStamp,
    pointerType:
      event.pointerType === 'pen' ? 'pen' : event.pointerType === 'touch' ? 'touch' : 'mouse',
  };
}
function paintDabs() {
  frame = 0;
  if (!strokeRenderer || !pendingDabs.length) return;
  const d = doc.value;
  // Generous margin (the full brush size) for scatter and jitter around each center.
  if (!strokeTouchedDocument && d) {
    const margin = size.value;
    strokeTouchedDocument = pendingDabs.some(
      ({ x, y }) => x > -margin && y > -margin && x < d.width + margin && y < d.height + margin,
    );
  }
  strokeRenderer.paint(pendingDabs.splice(0), finalStrokeBatch);
  finalStrokeBatch = false;
  if ((strokeRenderer.writesLayer || tool.value === 'eraser') && strokeRenderer.lastDirty)
    refresh(strokeRenderer.lastDirty);
  else if (activeLayer.value?.blendMode !== 'normal' && strokeRenderer.lastDirty)
    refresh(strokeRenderer.lastDirty);
}
function queueDabs(dabs: Dab[]) {
  pendingDabs.push(...dabs);
  if (!frame) frame = requestAnimationFrame(paintDabs);
}
function beginStroke(event: PointerEvent) {
  if (!doc.value || !activeLayer.value || !activeLayer.value.visible || pointerId !== null) return;
  if (selectionMask.value && !selectionMask.value.hasPixels) return;
  pointerId = event.pointerId;
  strokeTouchedDocument = false;
  live.strokeStarted();
  currentUndo = copyCanvas(activeLayer.value.canvas);
  const candidate = gpuCanvasCache ?? document.createElement('canvas');
  if (candidate.width !== doc.value.width) candidate.width = doc.value.width;
  if (candidate.height !== doc.value.height) candidate.height = doc.value.height;
  const mode = tool.value === 'smudge' ? 'smudge' : tool.value === 'eraser' ? 'eraser' : 'brush';
  const gpu = GpuBrushStrokeRenderer.tryCreate(
    candidate,
    selectedBrush.value,
    size.value,
    color.value,
    mode,
    activeLayer.value.canvas,
    opacity.value / 100,
    selectionMask.value?.canvas,
  );
  gpuCanvasCache = gpu ? candidate : null;
  strokeCanvas = gpu ? candidate : document.createElement('canvas');
  if (!gpu) {
    strokeCanvas.width = doc.value.width;
    strokeCanvas.height = doc.value.height;
  }
  strokeRenderer =
    gpu ??
    new BrushStrokeRenderer(
      strokeCanvas,
      activeLayer.value.canvas,
      selectedBrush.value,
      size.value,
      color.value,
      mode,
      opacity.value / 100,
      selectionMask.value?.coverage,
    );
  if (mode === 'brush' && !strokeRenderer.writesLayer && activeLayer.value.blendMode === 'normal') {
    strokeCanvas.className = 'stroke-overlay';
    Object.assign(strokeCanvas.style, canvasStyle.value);
    strokeCanvas.style.opacity = `${(opacity.value / 100) * activeLayer.value.opacity}`;
    stage.value!.appendChild(strokeCanvas);
  }
  if (mode === 'eraser') {
    eraserPreview = document.createElement('canvas');
    eraserPreview.width = doc.value.width;
    eraserPreview.height = doc.value.height;
  }
  pendingDabs = [];
  finalStrokeBatch = false;
  const stabilization = selectedBrush.value.stabilization;
  const smoothing =
    stabilization.streamline > 0.01
      ? { kind: 'streamLine' as const, params: { radius: 2 + stabilization.streamline * 40 } }
      : stabilization.stabilizer > 0.01
        ? { kind: 'stabilizer' as const, params: { windowMs: 5 + stabilization.stabilizer * 90 } }
        : {
            kind: 'oneEuro' as const,
            params: {
              minCutoff: 1 + (1 - stabilization.motionFilter) * 2,
              beta: 0.12 + (1 - stabilization.motionFilter) * 0.2,
              dCutoff: 1,
            },
          };
  pipeline = new StrokePipeline({
    spacing: resolveSpacing({ size: size.value, spacing: selectedBrush.value.spacing }),
    smoothing,
  });
  queueDabs(pipeline.push(raw(event)));
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function touchGesture() {
  if (touches.size > 1) {
    selection.cancel();
    bounding.cancel();
  }
  if (touches.size !== 2) {
    gesture = null;
    return;
  }
  const [a, b] = [...touches.values()];
  const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  if (!gesture) {
    stopRotationSnap();
    gesture = {
      distance,
      angle,
      center,
      zoom: zoom.value,
      rotation: rotation.value,
      pan: { ...pan.value },
    };
  } else {
    zoom.value = Math.max(0.04, Math.min(4, (gesture.zoom * distance) / gesture.distance));
    rotation.value = gesture.rotation + ((angle - gesture.angle) * 180) / Math.PI;
    pan.value = {
      x: gesture.pan.x + center.x - gesture.center.x,
      y: gesture.pan.y + center.y - gesture.center.y,
    };
  }
}
let toolBeforePan: Tool = 'brush';
/** After picking a colour the eyedropper returns to Fill if that was in use, else the brush. */
let afterEyedropper: Tool = 'brush';
function pickEyedropper() {
  if (tool.value !== 'eyedropper') afterEyedropper = tool.value === 'fill' ? 'fill' : 'brush';
  tool.value = 'eyedropper';
}
function togglePanTool() {
  if (tool.value === 'pan') tool.value = toolBeforePan;
  else {
    toolBeforePan = tool.value === 'eyedropper' ? 'brush' : tool.value;
    tool.value = 'pan';
    panel.value = null;
  }
}
/** Mouse/pen drag with the pan tool, or the middle button with any tool. */
let panDrag: { pointerId: number; x: number; y: number; pan: { x: number; y: number } } | null =
  null;
const panning = ref(false);
function startPan(event: PointerEvent) {
  panDrag = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    pan: { ...pan.value },
  };
  panning.value = true;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function endPan(pointerId: number) {
  if (panDrag?.pointerId !== pointerId) return false;
  panDrag = null;
  panning.value = false;
  return true;
}
/**
 * A double tap (or double click) on the empty stage around the canvas turns the view to the
 * nearest upright or sideways angle (a multiple of 90°), keeping zoom and position. The second
 * press is swallowed, so it never starts a stroke, fill or selection.
 */
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_SLOP = 40;
const TAP_MS = 300;
const TAP_SLOP = 12;
let outsidePress: { pointerId: number; x: number; y: number; time: number } | null = null;
let lastOutsideTap: { x: number; y: number; time: number } | null = null;
let rotationFrame = 0;
function outsideDocument(clientX: number, clientY: number) {
  const d = doc.value;
  if (!d || !stage.value) return false;
  const point = docPoint(clientX, clientY);
  return point.x < 0 || point.y < 0 || point.x >= d.width || point.y >= d.height;
}
function stopRotationSnap() {
  cancelAnimationFrame(rotationFrame);
  rotationFrame = 0;
}
function snapRotation() {
  stopRotationSnap();
  const from = rotation.value;
  const to = Math.round(from / 90) * 90;
  if (Math.abs(to - from) < 0.01 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    rotation.value = to;
    return;
  }
  const start = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / 180);
    rotation.value = from + (to - from) * (1 - (1 - t) ** 3);
    rotationFrame = t < 1 ? requestAnimationFrame(step) : 0;
  };
  rotationFrame = requestAnimationFrame(step);
}
/** True when this press is the second tap of a double tap outside the canvas (handled). */
function doubleTapOutside(event: PointerEvent) {
  outsidePress = null;
  if (!event.isPrimary) {
    // A second finger: this is a pinch, not a tap.
    lastOutsideTap = null;
    return false;
  }
  if (event.pointerType === 'mouse' && event.button !== 0) return false;
  if (!outsideDocument(event.clientX, event.clientY)) {
    lastOutsideTap = null;
    return false;
  }
  const tap = lastOutsideTap;
  if (
    tap &&
    event.timeStamp - tap.time <= DOUBLE_TAP_MS &&
    Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= DOUBLE_TAP_SLOP
  ) {
    lastOutsideTap = null;
    event.preventDefault();
    snapRotation();
    return true;
  }
  outsidePress = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    time: event.timeStamp,
  };
  return false;
}
/** On release, remembers a short, still press outside the canvas as the first tap. */
function recordOutsideTap(event: PointerEvent) {
  const press = outsidePress;
  if (press?.pointerId !== event.pointerId) return;
  outsidePress = null;
  lastOutsideTap =
    event.timeStamp - press.time <= TAP_MS &&
    Math.hypot(event.clientX - press.x, event.clientY - press.y) <= TAP_SLOP
      ? { x: press.x, y: press.y, time: event.timeStamp }
      : null;
}
/** Wheel zoom that keeps the point under the cursor in place. */
function wheelZoom(event: WheelEvent) {
  if (!stage.value || !doc.value) return;
  const rect = stage.value.getBoundingClientRect();
  const step = event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015);
  const next = Math.max(0.04, Math.min(4, zoom.value * Math.exp(-step)));
  const ratio = next / zoom.value;
  const x = event.clientX - rect.left - rect.width / 2;
  const y = event.clientY - rect.top - rect.height / 2;
  pan.value = { x: x - (x - pan.value.x) * ratio, y: y - (y - pan.value.y) * ratio };
  zoom.value = next;
}
function pointerDown(event: PointerEvent) {
  if (mailbox.opening.value) return;
  if (event.button === 1 && event.pointerType === 'mouse' && pointerId === null) {
    event.preventDefault();
    startPan(event);
    return;
  }
  if (doubleTapOutside(event)) return;
  // Commit label typing before starting a new guide gesture in the same press.
  if (
    document.activeElement instanceof HTMLInputElement &&
    document.activeElement.closest('.box-label')
  )
    document.activeElement.blur();
  if (tool.value === 'eyedropper' && doc.value) {
    // Off the canvas there is no colour (it read as transparent black).
    if (outsideDocument(event.clientX, event.clientY)) return;
    const point = docPoint(event.clientX, event.clientY);
    const image = flatten(doc.value)
      .getContext('2d')!
      .getImageData(Math.floor(point.x), Math.floor(point.y), 1, 1).data;
    color.value = `#${Array.from(image.slice(0, 3), (part) => part.toString(16).padStart(2, '0')).join('')}`;
    tool.value = afterEyedropper;
    return;
  }
  if (event.pointerType === 'pen') penSeen.value = true;
  if (event.pointerType === 'touch') {
    if (event.width > 45 || event.height > 45) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    touchGesture();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    if (penOnly.value && penSeen.value) return;
  }
  if (touches.size > 1) {
    if (panDrag) endPan(panDrag.pointerId);
    fillPress = null;
    return;
  }
  if (tool.value === 'pan') {
    startPan(event);
    return;
  }
  if (tool.value === 'fill') {
    // Fill on release, so the first finger of a pinch or a drag never fills.
    if (fillPress === null)
      fillPress = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    return;
  }
  if (tool.value === 'selection') {
    panel.value = null;
    selection.start(event);
    return;
  }
  if (tool.value === 'boundingBoxes') {
    panel.value = null;
    bounding.start(event);
    return;
  }
  beginStroke(event);
}
function pointerMove(event: PointerEvent) {
  if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    touchGesture();
  }
  if (panDrag?.pointerId === event.pointerId) {
    pan.value = {
      x: panDrag.pan.x + event.clientX - panDrag.x,
      y: panDrag.pan.y + event.clientY - panDrag.y,
    };
    return;
  }
  selection.move(event);
  bounding.move(event);
  if (event.pointerId !== pointerId || !pipeline) return;
  const batch = event.getCoalescedEvents?.() ?? [event];
  for (const sample of batch) pipeline.pushInto(raw(sample), pendingDabs);
  if (!frame) frame = requestAnimationFrame(paintDabs);
}
function pointerUp(event: PointerEvent) {
  recordOutsideTap(event);
  if (touches.has(event.pointerId)) {
    touches.delete(event.pointerId);
    touchGesture();
  }
  if (endPan(event.pointerId)) return;
  if (fillPress?.pointerId === event.pointerId) {
    const press = fillPress;
    fillPress = null;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 12)
      bucketFill(press.x, press.y);
    return;
  }
  if (selection.finish(event)) return;
  if (bounding.finish(event)) return;
  if (event.pointerId !== pointerId || !pipeline || !strokeCanvas || !activeLayer.value) return;
  pipeline.pushInto(raw(event), pendingDabs);
  queueDabs(pipeline.flush());
  finalStrokeBatch = true;
  if (frame) {
    cancelAnimationFrame(frame);
    paintDabs();
  }
  const layer = activeLayer.value;
  const ctx = layer.canvas.getContext('2d')!;
  const gpuLost = strokeRenderer instanceof GpuBrushStrokeRenderer && strokeRenderer.contextLost;
  if (gpuLost && currentUndo) {
    ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    ctx.drawImage(currentUndo, 0, 0);
    gpuCanvasCache = null;
  } else if (strokeRenderer?.commitsLayerCanvas) {
    ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    ctx.drawImage(strokeCanvas, 0, 0);
  } else if (!strokeRenderer?.writesLayer) {
    ctx.globalCompositeOperation = tool.value === 'eraser' ? 'destination-out' : 'source-over';
    ctx.globalAlpha = opacity.value / 100;
    ctx.drawImage(strokeCanvas, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  const changed = strokeTouchedDocument;
  if (currentUndo && !gpuLost && changed) pushPixelUndo(layer, currentUndo);
  if (strokeRenderer instanceof GpuBrushStrokeRenderer) strokeRenderer.dispose();
  pointerId = null;
  pipeline = null;
  strokeRenderer = null;
  strokeCanvas.remove();
  strokeCanvas = null;
  eraserPreview = null;
  blendPreview = null;
  currentUndo = null;
  refresh();
  if (gpuLost) status.value = 'Graphics reset. Please redraw the last stroke.';
  else if (changed) scheduleSave();
  live.canvasChanged();
}
function pushPixelUndo(
  layer: { id: string; canvas: HTMLCanvasElement },
  before: HTMLCanvasElement,
) {
  undoStack.push({ kind: 'pixels', layerId: layer.id, before, after: copyCanvas(layer.canvas) });
  if (undoStack.length > 8) undoStack.shift();
  redoStack.length = 0;
}
/** Pointer press of the fill tool, filled on release if it did not move. */
let fillPress: { pointerId: number; x: number; y: number } | null = null;
/**
 * Paint bucket: fills the contiguous area of similar colour around the tapped point, as seen
 * on the visible canvas, into the active layer with the brush colour and opacity. A selection
 * limits the fill to its coverage; a tap outside it fills nothing.
 */
function bucketFill(clientX: number, clientY: number) {
  const d = doc.value;
  const layer = activeLayer.value;
  if (!d || !layer || pointerId !== null) return;
  if (!layer.visible) {
    status.value = 'The active layer is hidden. Show it to fill.';
    return;
  }
  const point = docPoint(clientX, clientY);
  const x = Math.floor(point.x);
  const y = Math.floor(point.y);
  if (x < 0 || y < 0 || x >= d.width || y >= d.height) return;
  const mask = selectionMask.value;
  if (mask && !mask.coverage[y * d.width + x]) return;
  const pixels = flatten(d).getContext('2d')!.getImageData(0, 0, d.width, d.height).data;
  const region = floodRegion(pixels, d.width, d.height, x, y);
  if (!region) return;
  const width = region.right - region.left + 1;
  const height = region.bottom - region.top + 1;
  const paint = new ImageData(width, height);
  const hex = /^#([0-9a-f]{6})$/i.exec(color.value)?.[1] ?? '000000';
  const [r, g, b] = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  for (let row = 0; row < height; row++)
    for (let column = 0; column < width; column++) {
      const index = (region.top + row) * d.width + region.left + column;
      const alpha = mask
        ? (region.mask[index]! * mask.coverage[index]!) / 255
        : region.mask[index]!;
      if (!alpha) continue;
      const out = (row * width + column) * 4;
      paint.data[out] = r!;
      paint.data[out + 1] = g!;
      paint.data[out + 2] = b!;
      paint.data[out + 3] = alpha;
    }
  const patch = document.createElement('canvas');
  patch.width = width;
  patch.height = height;
  patch.getContext('2d')!.putImageData(paint, 0, 0);
  live.strokeStarted();
  const before = copyCanvas(layer.canvas);
  const ctx = layer.canvas.getContext('2d')!;
  ctx.globalAlpha = opacity.value / 100;
  ctx.drawImage(patch, region.left, region.top);
  ctx.globalAlpha = 1;
  pushPixelUndo(layer, before);
  refresh();
  scheduleSave();
  live.canvasChanged();
}
function cancelStroke(event: PointerEvent) {
  if (fillPress?.pointerId === event.pointerId) fillPress = null;
  if (outsidePress?.pointerId === event.pointerId) outsidePress = null;
  endPan(event.pointerId);
  selection.cancel(event.pointerId);
  bounding.cancel(event.pointerId);
  touches.delete(event.pointerId);
  touchGesture();
  if (event.pointerId === pointerId) {
    if (strokeRenderer?.writesLayer && currentUndo && activeLayer.value) {
      const ctx = activeLayer.value.canvas.getContext('2d')!;
      ctx.clearRect(0, 0, currentUndo.width, currentUndo.height);
      ctx.drawImage(currentUndo, 0, 0);
    }
    if (strokeRenderer instanceof GpuBrushStrokeRenderer) strokeRenderer.dispose();
    pointerId = null;
    pipeline = null;
    strokeRenderer = null;
    strokeCanvas?.remove();
    strokeCanvas = null;
    eraserPreview = null;
    blendPreview = null;
    currentUndo = null;
    pendingDabs = [];
    finalStrokeBatch = false;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    refresh();
    live.canvasChanged();
  }
}
function applyHistory(
  source: typeof undoStack,
  destination: typeof undoStack,
  side: 'before' | 'after',
) {
  bounding.cancel();
  const step = source.pop();
  if (!step || !doc.value) return;
  if (step.kind === 'boxes') {
    doc.value.boundingBoxes = cloneBoxes(step[side]);
    if (!doc.value.boundingBoxes.some((box) => box.id === selectedBoxId.value))
      bounding.select(null);
    destination.push(step);
    scheduleSave();
    return;
  }
  if (step.kind === 'layers') {
    doc.value.layers = [...step[side]];
    doc.value.activeLayerId = side === 'before' ? step.activeBefore : step.activeAfter;
    destination.push(step);
    refresh();
    scheduleSave();
    return;
  }
  const layer = doc.value.layers.find((l) => l.id === step.layerId);
  if (!layer) return;
  if (step.kind === 'blend') layer.blendMode = step[side];
  else {
    const ctx = layer.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, doc.value.width, doc.value.height);
    ctx.drawImage(step[side], 0, 0);
  }
  destination.push(step);
  refresh();
  scheduleSave();
  if (step.kind === 'pixels') live.canvasChanged();
}
function chooseBrush(brush: BrushPreset) {
  const next: PaintTool = tool.value === 'smudge' || tool.value === 'eraser' ? tool.value : 'brush';
  if (tool.value !== next) selectPaintTool(next);
  selectedBrush.value = brush;
  panel.value = null;
}
function selectPaintTool(next: PaintTool) {
  tool.value = next;
}
function toggleSelection() {
  boxToolbarOpen.value = false;
  tool.value = 'selection';
  panel.value = null;
  selectionToolbarOpen.value = !selectionToolbarOpen.value;
}
function toggleBoundingBoxes() {
  selectionToolbarOpen.value = false;
  tool.value = 'boundingBoxes';
  panel.value = null;
  boxToolbarOpen.value = !boxToolbarOpen.value;
  if (doc.value && !doc.value.boundingBoxesVisible) {
    doc.value.boundingBoxesVisible = true;
    scheduleSave();
  }
}
function toggleBoxVisibility() {
  if (!doc.value) return;
  bounding.cancel();
  doc.value.boundingBoxesVisible = !doc.value.boundingBoxesVisible;
  scheduleSave();
}
function chooseSelectionShape(shape: SelectionShape) {
  selectionShape.value = shape;
}
function dismissExpandedControls(event: PointerEvent) {
  if (!(event.target instanceof Element)) return;
  if (
    boxToolbarOpen.value &&
    !boxToolbarElement.value?.contains(event.target) &&
    !event.target.closest('[aria-label="Bounding boxes"]')
  )
    boxToolbarOpen.value = false;
  if (
    selectionToolbarOpen.value &&
    !selectionToolbarElement.value?.contains(event.target) &&
    !event.target.closest('[aria-label="Selection"]')
  ) {
    selectionToolbarOpen.value = false;
  }
  if (!panel.value) return;
  if (panelElement.value?.contains(event.target) || event.target.closest('[data-panel-toggle]'))
    return;
  panel.value = null;
  if (stage.value?.contains(event.target)) {
    // The dismissal tap must not leave a brush mark on the canvas.
    event.preventDefault();
    event.stopPropagation();
  }
}
const PANEL_TITLES: Record<Exclude<Panel, null>, string> = {
  brushes: 'Brushes',
  layers: 'Layers',
  color: 'Color',
  settings: 'Settings',
  actions: 'Canvas',
  prompt: 'Generate image',
  text: 'Text to image',
  edit: 'Edit image',
  mailbox: 'Mailbox',
  live: 'Live render',
};
const panelTitle = computed(() => (panel.value ? PANEL_TITLES[panel.value] : ''));
// Phone sheets can be swiped down from their heading to close.
const sheetDrag = ref<{ pointerId: number; startY: number; dy: number } | null>(null);
function startSheetDrag(event: PointerEvent) {
  if (event.pointerType === 'mouse' || !matchMedia('(max-width: 680px)').matches) return;
  if (event.target instanceof Element && event.target.closest('button, input, select, textarea'))
    return;
  sheetDrag.value = { pointerId: event.pointerId, startY: event.clientY, dy: 0 };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function moveSheetDrag(event: PointerEvent) {
  if (sheetDrag.value?.pointerId !== event.pointerId) return;
  sheetDrag.value.dy = Math.max(0, event.clientY - sheetDrag.value.startY);
}
function endSheetDrag(event: PointerEvent) {
  if (sheetDrag.value?.pointerId !== event.pointerId) return;
  if (sheetDrag.value.dy > 72) panel.value = null;
  sheetDrag.value = null;
}
watch(panel, () => (sheetDrag.value = null));
function togglePanel(name: Panel) {
  selectionToolbarOpen.value = false;
  boxToolbarOpen.value = false;
  bounding.cancel();
  panel.value = panel.value === name ? null : name;
}
function toggleLive() {
  if (liveEnabled.value) {
    live.stop();
    return;
  }
  live.start();
  // Rendering needs a prompt: open the menu to ask for one.
  if (!livePrompt.value.trim() && panel.value !== 'live') {
    togglePanel('live');
    void nextTick(() => document.getElementById('live-prompt')?.focus());
  }
}
function submitLivePrompt(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (liveEnabled.value) live.renderNow();
  else live.start();
}
/** Keep the shown live result: as a new layer, or merged into the active layer. */
function bakeLiveResult(target: 'new' | 'active') {
  const current = doc.value,
    overlay = liveOverlay.value;
  if (!current || !overlay || !liveShown.value || pointerId !== null) return;
  if (target === 'new') {
    if (current.layers.length >= MAX_LAYERS) {
      status.value = `Layer limit reached (${MAX_LAYERS})`;
      return;
    }
    const layer = newLayer(
      current.width,
      current.height,
      `Live · ${livePrompt.value.trim().slice(0, 36)}`,
    );
    layer.canvas.getContext('2d')!.drawImage(overlay, 0, 0);
    current.layers.push(layer);
    current.activeLayerId = layer.id;
    status.value = 'Live render baked to a new layer';
  } else {
    const layer = activeLayer.value;
    if (!layer) return;
    const before = copyCanvas(layer.canvas);
    layer.canvas.getContext('2d')!.drawImage(overlay, 0, 0);
    undoStack.push({ kind: 'pixels', layerId: layer.id, before, after: copyCanvas(layer.canvas) });
    if (undoStack.length > 8) undoStack.shift();
    redoStack.length = 0;
    status.value = `Live render merged into ${layer.name}`;
  }
  live.discard();
  refresh();
  scheduleSave();
}
function startScrub(kind: ScrubKind, event: PointerEvent) {
  if (scrub.value) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  panel.value = null;
  scrub.value = {
    kind,
    pointerId: event.pointerId,
    startX: event.clientX,
    startValue: kind === 'size' ? size.value : opacity.value,
  };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  window.addEventListener('pointermove', moveScrub);
  window.addEventListener('pointerup', endScrub);
  window.addEventListener('pointercancel', cancelScrub);
}
function removeScrubListeners() {
  window.removeEventListener('pointermove', moveScrub);
  window.removeEventListener('pointerup', endScrub);
  window.removeEventListener('pointercancel', cancelScrub);
}
function moveScrub(event: PointerEvent) {
  const current = scrub.value;
  if (!current || event.pointerId !== current.pointerId) return;
  const dx = event.clientX - current.startX;
  if (current.kind === 'size') {
    size.value = Math.max(
      1,
      Math.min(MAX_BRUSH_SIZE, Math.round(current.startValue * 2 ** (dx / 72))),
    );
  } else {
    opacity.value = Math.max(1, Math.min(100, Math.round(current.startValue + dx / 2)));
  }
}
function endScrub(event: PointerEvent) {
  if (scrub.value?.pointerId !== event.pointerId) return;
  moveScrub(event);
  scrub.value = null;
  removeScrubListeners();
}
function cancelScrub(event: PointerEvent) {
  const current = scrub.value;
  if (!current || current.pointerId !== event.pointerId) return;
  if (current.kind === 'size') size.value = current.startValue;
  else opacity.value = current.startValue;
  scrub.value = null;
  removeScrubListeners();
}
function keyScrub(kind: ScrubKind, event: KeyboardEvent) {
  const direction =
    event.key === 'ArrowRight' || event.key === 'ArrowUp'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
        ? -1
        : 0;
  if (!direction) return;
  event.preventDefault();
  if (kind === 'size') {
    const step = size.value < 20 ? 1 : size.value < 100 ? 5 : size.value < 500 ? 25 : 100;
    size.value = Math.max(1, Math.min(MAX_BRUSH_SIZE, size.value + direction * step));
  } else opacity.value = Math.max(1, Math.min(100, opacity.value + direction));
}
async function loadGallery() {
  for (const url of Object.values(previewUrls.value)) URL.revokeObjectURL(url);
  documents.value = await listDocuments();
  previewUrls.value = Object.fromEntries(
    documents.value.flatMap((item) => {
      const image = item.thumbnail ?? item.layers.at(-1)?.image;
      return image ? [[item.id, URL.createObjectURL(image)]] : [];
    }),
  );
  void serverSync.refresh();
}
async function openDoc(id: string) {
  if (mailbox.opening.value) return;
  const saved = await getDocument(id);
  if (!saved) return;
  selection.clear();
  bounding.reset();
  boxToolbarOpen.value = false;
  selectionToolbarOpen.value = false;
  undoStack.length = 0;
  redoStack.length = 0;
  doc.value = await restore(saved);
  screen.value = 'canvas';
  panel.value = null;
  await nextTick();
  fitCanvas();
  refresh();
}
async function createDoc(width = 1600, height = 2560) {
  if (mailbox.opening.value) return;
  selection.clear();
  bounding.reset();
  boxToolbarOpen.value = false;
  selectionToolbarOpen.value = false;
  undoStack.length = 0;
  redoStack.length = 0;
  doc.value = newDocument(width, height);
  screen.value = 'canvas';
  panel.value = null;
  await nextTick();
  fitCanvas();
  refresh();
  scheduleSave();
}
/** Every edit goes through here; it also marks the server copy as behind. */
let edits = 0;
function scheduleSave() {
  edits++;
  if (doc.value?.server) doc.value.server.modified = true;
  saveState.value = 'unsaved';
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveNow(), 350);
}
// Local saves run one at a time, so an older snapshot never lands after a newer one.
let saveRunning: Promise<void> = Promise.resolve();
let saveQueued: Promise<void> | null = null;
function saveNow(): Promise<void> {
  if (saveQueued) return saveQueued;
  const run = saveRunning.then(async () => {
    saveQueued = null;
    if (!doc.value) return;
    saveState.value = 'saving';
    try {
      await saveDocument(await snapshot(doc.value));
      saveState.value = 'saved';
    } catch (error) {
      saveState.value = 'unsaved';
      status.value = `Save failed: ${String(error)}`;
    }
  });
  saveQueued = run;
  saveRunning = run;
  return run;
}
async function saveOnDevice() {
  clearTimeout(saveTimer);
  await saveNow();
  if (saveState.value === 'saved') {
    status.value = 'Saved on this device';
    panel.value = null;
  }
}
async function gallery() {
  if (mailbox.opening.value) return;
  bounding.cancel();
  await saveNow();
  bounding.reset();
  boxToolbarOpen.value = false;
  selection.clear();
  selectionToolbarOpen.value = false;
  screen.value = 'gallery';
  panel.value = null;
  await loadGallery();
}
async function openMailboxImage(image: MailboxImage, blob: Blob) {
  await openImageAsCanvas(blob, image.title, `From ${image.sender}`);
  status.value = `Received image from ${image.sender}`;
}
/** Opens an image as a new one-layer canvas, saving the current one first. */
async function openImageAsCanvas(blob: Blob, title: string, layerName = 'Image') {
  const bitmap = await createImageBitmap(blob);
  try {
    const incoming = newDocument(bitmap.width, bitmap.height, title.slice(0, 120) || 'Image');
    incoming.layers[0]!.name = layerName;
    incoming.layers[0]!.canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    clearTimeout(saveTimer);
    // Preserve the current canvas before replacing the visible document.
    if (doc.value) await saveDocument(await snapshot(doc.value));
    await saveDocument(await snapshot(incoming));
    selection.clear();
    bounding.reset();
    selectionToolbarOpen.value = false;
    boxToolbarOpen.value = false;
    undoStack.length = 0;
    redoStack.length = 0;
    doc.value = incoming;
    screen.value = 'canvas';
    panel.value = null;
    saveState.value = 'saved';
    await nextTick();
    fitCanvas();
    refresh();
  } finally {
    bitmap.close();
  }
}
function addLayer() {
  if (!doc.value || doc.value.layers.length >= MAX_LAYERS) return;
  const layer = newLayer(doc.value.width, doc.value.height, nextLayerName(doc.value.layers));
  doc.value.layers.push(layer);
  doc.value.activeLayerId = layer.id;
  refresh();
  scheduleSave();
}
async function generateImage() {
  if (
    document.activeElement instanceof HTMLInputElement &&
    document.activeElement.closest('.flux-box-row')
  )
    document.activeElement.blur();
  const current = doc.value;
  const prompt = imagePrompt.value.trim();
  const mode = generationMode.value;
  const strength = refineStrength.value;
  const openaiModel = gptModel.value;
  const openaiQuality = gptEffortFor(openaiModel, gptEffort.value);
  if (
    !current ||
    !prompt ||
    generatingImage.value ||
    imageEditGenerating.value ||
    current.layers.length >= MAX_LAYERS
  )
    return;
  if (mode === 'krea2-inpaint' && !kreaLorasValid.value) {
    status.value = 'Choose distinct LoRAs with strengths between -100 and 100.';
    return;
  }
  if (mode === 'flux-3' && fluxInputError.value) {
    status.value = fluxInputError.value;
    return;
  }
  const loras = kreaLoras.value.map(({ name, strength }) => ({ name, strength }));
  if (selectionMask.value && !selectionMask.value.hasPixels) {
    status.value = 'Selection is empty. Add an area or deselect before generating.';
    return;
  }
  generatingImage.value = true;
  status.value = 'Generating image from canvas…';
  try {
    const fluxBoxes =
      mode === 'flux-3'
        ? captureFluxBoxes(current.boundingBoxes, current.width, current.height)
        : undefined;
    const requestPrompt = fluxBoxes ? fluxGenerationPrompt(prompt, fluxBoxes) : prompt;
    const referenceImage = flatten(current).toDataURL('image/png');
    const feathered = selection.feathered();
    const editSelection = feathered ? captureGenerationSelection(feathered) : undefined;
    const body = {
      prompt: requestPrompt,
      referenceImage,
      mode,
      ...(mode === 'gpt-image-2' ? { gptModel: openaiModel, gptQuality: openaiQuality } : {}),
      ...(mode === 'krea2-inpaint' ? { strength, ...(loras.length ? { loras } : {}) } : {}),
      ...(mode === 'flux-3' && fluxBoxes?.length ? { boundingBoxes: fluxBoxes } : {}),
      ...(editSelection && mode !== 'flux-3' ? { mask: editSelection.mask } : {}),
    };
    let image: string;
    if (mode === 'krea2-inpaint') {
      let steps = 0;
      image = await streamImage('/api/images/generate/stream', body, {
        passcode: serverPasscode.value,
        label: 'Generation',
        onPreview: (preview) => {
          status.value = `Krea 2 rendering on the canvas (step ${++steps})…`;
          // A preview that fails to decode is skipped; the job continues.
          showGenerationPreview(preview, current, editSelection?.coverage).catch(() => {});
        },
      });
    } else {
      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...passcodeHeader(serverPasscode.value) },
        body: JSON.stringify(body),
      });
      const result: { image?: string; error?: string } = await response.json();
      if (!response.ok || !result.image) throw new Error(result.error ?? 'Generation failed');
      image = result.image;
    }
    // Cover, never stretch: GPT is asked for the canvas's aspect ratio, so only the rounding
    // to 16 pixels (or a beyond-3:1 canvas) is cropped.
    const name = `AI · ${prompt.slice(0, 36)}`;
    if (!(await addResultLayer(current, image, name, 'cover', editSelection?.coverage))) {
      status.value = 'Image finished after this canvas was closed';
      return;
    }
    panel.value = 'layers';
    status.value = 'Generated image added as a new layer';
  } catch (error) {
    status.value = `Generation failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    hideGenerationPreview();
    generatingImage.value = false;
  }
}
/**
 * Draws one step preview over the canvas. Krea 2 Inpaint and Flux 3 Klein sample the
 * whole frame padded right/bottom to multiples of 16, so the preview is cropped back
 * to the canvas; Qwen 2.1 Edit samples one window (`area`), stretched back into place.
 * It is clipped to the request-time selection like the result.
 */
async function showGenerationPreview(
  image: string,
  target: SketchDocument,
  coverage?: HTMLCanvasElement,
  area?: CanvasArea,
) {
  const token = generationPreviewToken;
  const sequence = ++generationPreviewRequested;
  const bitmap = await createImageBitmap(await (await fetch(image)).blob());
  try {
    const overlay = generationOverlay.value;
    // Decodes can finish out of order: never replace a newer step with an older one.
    if (
      !overlay ||
      token !== generationPreviewToken ||
      sequence < generationPreviewDrawn ||
      doc.value?.id !== target.id
    )
      return;
    generationPreviewDrawn = sequence;
    const { width, height } = target;
    if (overlay.width !== width) overlay.width = width;
    if (overlay.height !== height) overlay.height = height;
    const ctx = overlay.getContext('2d')!;
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    if (area) ctx.drawImage(bitmap, area.left, area.top, area.width, area.height);
    else
      ctx.drawImage(
        bitmap,
        0,
        0,
        (bitmap.width * width) / (Math.ceil(width / 16) * 16),
        (bitmap.height * height) / (Math.ceil(height / 16) * 16),
        0,
        0,
        width,
        height,
      );
    if (coverage) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(coverage, 0, 0);
      ctx.restore();
    }
    generationPreviewShown.value = true;
  } finally {
    bitmap.close();
  }
}
function hideGenerationPreview() {
  generationPreviewToken++;
  generationPreviewShown.value = false;
  const overlay = generationOverlay.value;
  overlay?.getContext('2d')?.clearRect(0, 0, overlay.width, overlay.height);
}
/**
 * Adds a model result to `current` as a new active layer and saves: scaled uniformly to cover
 * the canvas (centered, edges may crop) or stretched to it, then clipped to the request-time
 * selection coverage. Resolves false, adding nothing, when that canvas was closed meanwhile.
 */
async function addResultLayer(
  current: SketchDocument,
  image: string,
  name: string,
  fit: 'cover' | 'stretch',
  clip?: HTMLCanvasElement,
): Promise<boolean> {
  const bitmap = await createImageBitmap(await (await fetch(image)).blob());
  try {
    if (doc.value?.id !== current.id) return false;
    if (current.layers.length >= MAX_LAYERS) throw new Error('Layer limit reached');
    const layer = newLayer(current.width, current.height, name);
    const ctx = layer.canvas.getContext('2d')!;
    if (fit === 'stretch') ctx.drawImage(bitmap, 0, 0, current.width, current.height);
    else {
      const scale = Math.max(current.width / bitmap.width, current.height / bitmap.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        bitmap,
        (current.width - bitmap.width * scale) / 2,
        (current.height - bitmap.height * scale) / 2,
        bitmap.width * scale,
        bitmap.height * scale,
      );
    }
    if (clip) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(clip, 0, 0);
      ctx.restore();
    }
    current.layers.push(layer);
    current.activeLayerId = layer.id;
    refresh();
    scheduleSave();
    return true;
  } finally {
    bitmap.close();
  }
}
/**
 * Local instruction edit (Qwen 2.1 Edit or Flux 3 Klein) of the visible canvas, or of the
 * selected area, into a new layer. Step previews draw on the canvas; the result is
 * clipped to the request-time selection coverage, so unselected pixels stay untouched.
 */
async function generateImageEdit() {
  const current = doc.value;
  if (!current || current.layers.length >= MAX_LAYERS || generatingImage.value) return;
  if (selectionMask.value && !selectionMask.value.hasPixels) {
    status.value = 'Selection is empty. Add an area or deselect before editing.';
    return;
  }
  const feathered = selection.feathered();
  const editSelection = feathered ? captureGenerationSelection(feathered) : undefined;
  const area =
    imageEdit.model.value === 'qwen21-edit'
      ? qwenEditArea(current.width, current.height, feathered?.region)
      : undefined;
  const label = IMAGE_EDIT_MODELS.find(({ id }) => id === imageEdit.model.value)!.label;
  status.value = `Editing the canvas with ${label}…`;
  const result = await imageEdit.generate(
    {
      referenceImage: flatten(current).toDataURL('image/png'),
      ...(editSelection ? { mask: editSelection.mask } : {}),
    },
    (image, step) => {
      status.value = `${label} editing on the canvas (step ${step})…`;
      // A preview that fails to decode is skipped; the job continues.
      showGenerationPreview(image, current, editSelection?.coverage, area).catch(() => {});
    },
  );
  try {
    if (!result) {
      if (imageEdit.error.value) status.value = `Edit failed: ${imageEdit.error.value}`;
      else if (imageEdit.cancelled.value) status.value = 'Edit cancelled';
      return;
    }
    const model = IMAGE_EDIT_MODELS.find(({ id }) => id === result.request.model)!.layer;
    const name = `${model} · ${result.request.prompt.slice(0, 36)}`;
    if (!(await addResultLayer(current, result.image, name, 'stretch', editSelection?.coverage))) {
      status.value = 'Edit finished after this canvas was closed';
      return;
    }
    status.value = `Edited image added as a new layer (seed ${result.request.seed})`;
  } catch (error) {
    status.value = `Edit failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    hideGenerationPreview();
  }
}
/** Local text-to-image into a new layer, scaled to cover the canvas (centered). */
async function generateTextToImage() {
  const current = doc.value;
  if (!current || current.layers.length >= MAX_LAYERS) return;
  status.value = 'Generating image from text…';
  const result = await textToImage.generate(textToImageAspect.value);
  if (!result) {
    if (textToImage.error.value) status.value = `Generation failed: ${textToImage.error.value}`;
    else if (textToImage.cancelled.value) status.value = 'Text to image cancelled';
    return;
  }
  try {
    const label = TEXT_TO_IMAGE_MODELS.find(({ id }) => id === result.request.model)!.label;
    const name = `${label} · ${result.request.prompt.slice(0, 36)}`;
    if (!(await addResultLayer(current, result.image, name, 'cover'))) {
      status.value = 'Image finished after this canvas was closed';
      return;
    }
    status.value =
      result.request.seed === undefined
        ? 'Generated image added as a new layer'
        : `Generated image added as a new layer (seed ${result.request.seed})`;
  } catch (error) {
    status.value = `Generation failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}
const layerFull = computed(() => (doc.value?.layers.length ?? 0) >= MAX_LAYERS);
const visibleLayerCount = computed(() => doc.value?.layers.filter((l) => l.visible).length ?? 0);
/** Merge every visible layer into one; a single undo step restores the originals. */
function mergeVisible() {
  const current = doc.value;
  if (!current || pointerId !== null) return;
  const result = mergeVisibleLayers(current);
  if (!result) return;
  undoStack.push({
    kind: 'layers',
    before: [...current.layers],
    after: result.layers,
    activeBefore: current.activeLayerId,
    activeAfter: result.merged.id,
  });
  if (undoStack.length > 8) undoStack.shift();
  redoStack.length = 0;
  current.layers = result.layers;
  current.activeLayerId = result.merged.id;
  refresh();
  scheduleSave();
}
function removeLayer(id: string) {
  if (!doc.value || doc.value.layers.length < 2) return;
  doc.value.layers = doc.value.layers.filter((l) => l.id !== id);
  doc.value.activeLayerId = doc.value.layers.at(-1)!.id;
  refresh();
  scheduleSave();
}
/** Layers list reordering by drag and drop (pen, finger, mouse); rows are listed top first. */
const layerList = ref<HTMLElement | null>(null);
const layerDrag = useLayerDrag(layerList, (fromRow, toRow) => {
  if (!doc.value) return;
  const last = doc.value.layers.length - 1;
  const [layer] = doc.value.layers.splice(last - fromRow, 1);
  doc.value.layers.splice(last - toRow, 0, layer!);
  doc.value.activeLayerId = layer!.id;
  refresh();
  scheduleSave();
});
function moveLayer(index: number, direction: number) {
  if (!doc.value) return;
  const next = index + direction;
  if (next < 0 || next >= doc.value.layers.length) return;
  const [layer] = doc.value.layers.splice(index, 1);
  doc.value.layers.splice(next, 0, layer);
  refresh();
  scheduleSave();
}
function setLayerBlendMode(mode: BlendMode) {
  if (!activeLayer.value || mode === 'passThrough' || pointerId !== null) return;
  if (activeLayer.value.blendMode === mode) return;
  undoStack.push({
    kind: 'blend',
    layerId: activeLayer.value.id,
    before: activeLayer.value.blendMode,
    after: mode,
  });
  if (undoStack.length > 8) undoStack.shift();
  redoStack.length = 0;
  activeLayer.value.blendMode = mode;
  refresh();
  scheduleSave();
}
async function downloadPng() {
  if (!doc.value) return;
  const blob = await canvasBlob(flatten(doc.value));
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${doc.value.title}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  panel.value = null;
}
const serverSync = useServerSync({
  passcode: serverPasscode,
  localDocuments: documents,
  doc,
  saveLocal: saveNow,
  edits: () => edits,
  openLocal: openDoc,
  importImage: (blob, title) => openImageAsCanvas(blob, title),
});
const serverStatus = computed(() => {
  const sync = doc.value?.server;
  if (!sync) return 'Not on the server yet. Saves all layers.';
  const when = new Date(sync.savedAt).toLocaleString([], {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  return sync.modified ? `Changed since the server save (${when})` : `Up to date · saved ${when}`;
});
async function saveToServer(force = false) {
  if (await serverSync.save(force)) {
    status.value = 'Saved to the server with all layers';
    panel.value = null;
  }
}
async function removeDoc(id: string) {
  await deleteDocument(id);
  await loadGallery();
}
function handleVisibility() {
  if (document.visibilityState === 'hidden' && saveState.value !== 'saved') void saveNow();
}
function handleKey(event: KeyboardEvent) {
  if (screen.value !== 'canvas') return;
  if (
    event.target instanceof Element &&
    event.target.closest('input, textarea, select, [contenteditable="true"]')
  )
    return;
  if (event.key === 'Escape' && panel.value) {
    panel.value = null;
    return;
  }
  if (event.key === 'Escape' && selectionToolbarOpen.value) {
    selectionToolbarOpen.value = false;
    return;
  }
  if (event.key === 'Escape' && boxToolbarOpen.value) {
    boxToolbarOpen.value = false;
    bounding.cancel();
    return;
  }
  if (tool.value === 'boundingBoxes' && event.key === 'Escape') {
    bounding.reset();
    return;
  }
  if (tool.value === 'boundingBoxes' && (event.key === 'Delete' || event.key === 'Backspace')) {
    event.preventDefault();
    bounding.remove();
    return;
  }
  if (event.key === 'Escape') {
    selection.clear();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
    event.preventDefault();
    selection.clear();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    applyHistory(
      event.shiftKey ? redoStack : undoStack,
      event.shiftKey ? undoStack : redoStack,
      event.shiftKey ? 'after' : 'before',
    );
  }
}
onMounted(async () => {
  await loadGallery();
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('keydown', handleKey);
});
onUnmounted(() => {
  if (strokeRenderer instanceof GpuBrushStrokeRenderer) strokeRenderer.dispose();
  gpuCanvasCache = null;
  removeScrubListeners();
  document.removeEventListener('visibilitychange', handleVisibility);
  window.removeEventListener('keydown', handleKey);
  clearTimeout(saveTimer);
  for (const url of Object.values(previewUrls.value)) URL.revokeObjectURL(url);
});
</script>

<template>
  <main v-if="screen === 'gallery'" class="gallery">
    <header class="gallery-header">
      <div>
        <span class="eyebrow">YOUR WORKSPACE</span>
        <h1>AI Sketch</h1>
        <p>Draw freely. Canvases save on this device; Save to server shares them.</p>
      </div>
      <button class="primary" @click="createDoc()">New canvas</button>
    </header>
    <section class="presets">
      <span>START WITH</span><button @click="createDoc(1600, 2560)">Portrait · 1600 × 2560</button
      ><button @click="createDoc(2560, 1600)">Landscape · 2560 × 1600</button
      ><button @click="createDoc(2048, 2048)">Square · 2048 × 2048</button>
    </section>
    <section class="gallery-section">
      <h2>
        On this device <small>{{ documents.length }}</small>
      </h2>
      <div v-if="documents.length" class="grid">
        <article v-for="item in documents" :key="item.id" class="document-card">
          <button class="card-open" @click="openDoc(item.id)">
            <div class="card-preview">
              <img v-if="previewUrls[item.id]" :src="previewUrls[item.id]" alt="Canvas preview" />
            </div>
            <strong>{{ item.title }}</strong
            ><span
              >{{ item.width }} × {{ item.height }} ·
              {{ new Date(item.updatedAt).toLocaleDateString() }}</span
            ><span v-if="item.server" class="card-sync">{{
              item.server.modified ? 'Changed since the server save' : 'Saved on the server'
            }}</span></button
          ><button
            class="delete"
            title="Delete canvas from this device"
            aria-label="Delete canvas from this device"
            @click="removeDoc(item.id)"
          >
            <Icon name="delete" />
          </button>
        </article>
      </div>
      <div v-else class="empty">
        <Icon name="gallery" />
        <h3>Nothing on the canvas yet</h3>
        <p>Create a canvas and put down the first mark.</p>
      </div>
    </section>
    <section class="gallery-section server-section">
      <h2>
        On the server <small>{{ serverSync.documents.value.length }}</small>
        <button
          class="section-action"
          :disabled="serverSync.loading.value"
          @click="serverSync.refresh()"
        >
          {{ serverSync.loading.value ? 'Loading…' : 'Refresh' }}
        </button>
      </h2>
      <p v-if="serverSync.error.value" class="server-error" role="alert">
        {{ serverSync.error.value }}
      </p>
      <div v-if="serverSync.pendingChoice.value" class="server-conflict" role="alert">
        <p>
          “{{ serverSync.pendingChoice.value.title }}” was changed on this device and saved from
          another device. Which version do you want to open?
        </p>
        <div class="server-conflict-actions">
          <button @click="serverSync.open(serverSync.pendingChoice.value, 'server')">
            Server version
          </button>
          <button @click="serverSync.open(serverSync.pendingChoice.value, 'device')">
            This device's version
          </button>
          <button @click="serverSync.pendingChoice.value = null">Cancel</button>
        </div>
        <small>Opening the server version keeps this device's changes as a separate canvas.</small>
      </div>
      <div v-if="serverSync.documents.value.length" class="grid">
        <article
          v-for="item in serverSync.documents.value"
          :key="item.id"
          class="document-card"
          :class="{ busy: serverSync.busy.value === item.id }"
        >
          <button
            class="card-open"
            :disabled="!!serverSync.busy.value"
            @click="serverSync.open(item)"
          >
            <div class="card-preview">
              <img
                v-if="serverSync.thumbs.value[`doc:${item.id}:${item.revision}`]"
                :src="serverSync.thumbs.value[`doc:${item.id}:${item.revision}`]"
                alt="Canvas preview"
              />
            </div>
            <strong>{{ item.title }}</strong
            ><span
              >{{ item.width }} × {{ item.height }} · {{ item.layers }}
              {{ item.layers === 1 ? 'layer' : 'layers' }} ·
              {{ new Date(item.savedAt).toLocaleDateString() }}</span
            ><span class="card-sync" :class="serverSync.state(item)">{{
              serverSync.busy.value === item.id
                ? 'Opening…'
                : SERVER_STATE_LABELS[serverSync.state(item)]
            }}</span></button
          ><button
            class="delete"
            title="Delete canvas from the server"
            aria-label="Delete canvas from the server"
            :disabled="!!serverSync.busy.value"
            @click="serverSync.remove('documents', item.id)"
          >
            <Icon name="delete" />
          </button>
        </article>
      </div>
      <p v-else-if="serverSync.loaded.value" class="server-empty">
        No canvases on the server yet. Open a canvas and choose Save to server in its menu.
      </p>
      <template v-if="serverSync.images.value.length">
        <h3 class="server-subhead">
          Images <small>Earlier flat uploads; each opens as a new one-layer canvas</small>
        </h3>
        <div class="grid">
          <article
            v-for="item in serverSync.images.value"
            :key="item.id"
            class="document-card"
            :class="{ busy: serverSync.busy.value === item.id }"
          >
            <button
              class="card-open"
              :disabled="!!serverSync.busy.value"
              @click="serverSync.openImage(item)"
            >
              <div class="card-preview">
                <img
                  v-if="serverSync.thumbs.value[`img:${item.id}`]"
                  :src="serverSync.thumbs.value[`img:${item.id}`]"
                  alt="Image preview"
                />
              </div>
              <strong>{{ item.title }}</strong
              ><span
                >{{ item.width }} × {{ item.height }} ·
                {{ new Date(item.updated_at).toLocaleDateString() }}</span
              ></button
            ><button
              class="delete"
              title="Delete image from the server"
              aria-label="Delete image from the server"
              :disabled="!!serverSync.busy.value"
              @click="serverSync.remove('gallery', item.id)"
            >
              <Icon name="delete" />
            </button>
          </article>
        </div>
      </template>
    </section>
  </main>
  <main v-else class="workspace" @pointerdown.capture="dismissExpandedControls">
    <header class="topbar">
      <div class="bar-group">
        <button title="Gallery" aria-label="Gallery" @click="gallery">
          <Icon name="gallery" /></button
        ><button
          title="Actions"
          aria-label="Canvas actions"
          data-panel-toggle
          :class="{ selected: panel === 'actions' }"
          @click="togglePanel('actions')"
        >
          <Icon name="actions" /></button
        ><button
          title="Settings"
          aria-label="Settings"
          data-panel-toggle
          :class="{ selected: panel === 'settings' }"
          @click="togglePanel('settings')"
        >
          <Icon name="adjustments" /></button
        ><button
          title="Generate image"
          aria-label="Generate image"
          data-panel-toggle
          :class="{ selected: panel === 'prompt' }"
          @click="togglePanel('prompt')"
        >
          <Icon name="aiRefine" /></button
        ><button
          title="Edit image (Qwen 2.1 Edit, Flux 3 Klein)"
          aria-label="Edit image"
          data-panel-toggle
          :aria-expanded="panel === 'edit'"
          :class="{ selected: panel === 'edit', rendering: imageEditGenerating }"
          @click="togglePanel('edit')"
        >
          <Icon name="imageEdit" /></button
        ><button
          title="Text to image"
          aria-label="Text to image"
          data-panel-toggle
          :aria-expanded="panel === 'text'"
          :class="{ selected: panel === 'text', rendering: textToImageGenerating }"
          @click="togglePanel('text')"
        >
          <Icon name="textToImage" /></button
        ><button
          title="Live render after each stroke"
          aria-label="Live render"
          class="live-toggle"
          :aria-pressed="liveEnabled"
          :class="{ selected: liveEnabled, rendering: liveRendering }"
          @click="toggleLive"
        >
          <Icon name="sync" /></button
        ><button
          title="Live render options"
          aria-label="Live render options"
          data-panel-toggle
          class="split-chevron"
          :aria-expanded="panel === 'live'"
          @click="togglePanel('live')"
        >
          <Icon name="chevron" /></button
        ><button
          title="Send or receive images"
          aria-label="Mailbox"
          data-panel-toggle
          :aria-expanded="panel === 'mailbox'"
          :class="{ selected: panel === 'mailbox' }"
          @click="togglePanel('mailbox')"
        >
          <Icon name="mailbox" /></button
        ><button
          title="Selection"
          aria-label="Selection"
          :aria-pressed="tool === 'selection'"
          :aria-expanded="selectionToolbarOpen"
          aria-controls="selection-toolbar"
          :class="{ selected: tool === 'selection' }"
          @click="toggleSelection"
        >
          <Icon name="selection" /></button
        ><button
          title="Bounding boxes"
          aria-label="Bounding boxes"
          :aria-pressed="tool === 'boundingBoxes'"
          :aria-expanded="boxToolbarOpen"
          aria-controls="bounding-box-toolbar"
          :class="{ selected: tool === 'boundingBoxes' }"
          @click="toggleBoundingBoxes"
        >
          <Icon name="transform" /></button
        ><span class="divider"></span
        ><button
          title="Undo"
          aria-label="Undo"
          :disabled="!undoStack.length"
          @click="applyHistory(undoStack, redoStack, 'before')"
        >
          <Icon name="undo" /></button
        ><button
          title="Redo"
          aria-label="Redo"
          :disabled="!redoStack.length"
          @click="applyHistory(redoStack, undoStack, 'after')"
        >
          <Icon name="redo" />
        </button>
      </div>
      <div class="bar-group center-group">
        <button
          class="value-button"
          :class="{ selected: scrub?.kind === 'size' }"
          role="slider"
          aria-label="Brush size. Drag horizontally to adjust."
          aria-valuemin="1"
          :aria-valuemax="MAX_BRUSH_SIZE"
          :aria-valuenow="size"
          @pointerdown="startScrub('size', $event)"
          @keydown="keyScrub('size', $event)"
        >
          <Icon name="brushSize" /><b>{{ size }} px</b>
        </button>
        <button
          class="value-button"
          :class="{ selected: scrub?.kind === 'opacity' }"
          role="slider"
          aria-label="Opacity. Drag horizontally to adjust."
          aria-valuemin="1"
          aria-valuemax="100"
          :aria-valuenow="opacity"
          @pointerdown="startScrub('opacity', $event)"
          @keydown="keyScrub('opacity', $event)"
        >
          <Icon name="opacity" /><b>{{ opacity }}%</b>
        </button>
        <button
          title="Eyedropper"
          aria-label="Eyedropper"
          :class="{ selected: tool === 'eyedropper' }"
          @click="pickEyedropper"
        >
          <Icon name="eyedropper" />
        </button>
        <button
          title="Fill"
          aria-label="Fill"
          :class="{ selected: tool === 'fill' }"
          @click="tool = 'fill'"
        >
          <Icon name="fill" />
        </button>
      </div>
      <div class="bar-group">
        <button
          title="Brush"
          aria-label="Brush"
          :class="{ selected: tool === 'brush' }"
          @click="selectPaintTool('brush')"
        >
          <Icon name="brush" /></button
        ><button
          title="Choose brush"
          aria-label="Choose brush"
          data-panel-toggle
          class="split-chevron"
          @click="togglePanel('brushes')"
        >
          <Icon name="chevron" /></button
        ><button
          title="Smudge"
          aria-label="Smudge"
          :class="{ selected: tool === 'smudge' }"
          @click="selectPaintTool('smudge')"
        >
          <Icon name="smudge" /></button
        ><button
          title="Eraser"
          aria-label="Eraser"
          :class="{ selected: tool === 'eraser' }"
          @click="selectPaintTool('eraser')"
        >
          <Icon name="eraser" /></button
        ><button
          title="Layers"
          aria-label="Layers"
          data-panel-toggle
          :class="{ selected: panel === 'layers' }"
          @click="togglePanel('layers')"
        >
          <Icon name="layers" /></button
        ><button
          title="Color"
          aria-label="Color"
          data-panel-toggle
          class="color-button"
          :class="{ selected: panel === 'color' }"
          @click="togglePanel('color')"
        >
          <Icon name="color" :paint-color="color" />
        </button>
      </div>
    </header>
    <div
      v-if="selectionToolbarOpen"
      id="selection-toolbar"
      ref="selectionToolbarElement"
      class="selection-toolbar"
    >
      <SelectionControls
        :shape="selectionShape"
        :operation="selectionOperation"
        :selected="!!selectionMask"
        :feather="selectionFeather"
        @feather="selectionFeather = $event"
        @shape="chooseSelectionShape"
        @operation="selectionOperation = $event"
        @invert="selection.invert()"
        @clear="selection.clear()"
      />
    </div>
    <div
      v-if="boxToolbarOpen && doc"
      id="bounding-box-toolbar"
      ref="boxToolbarElement"
      class="selection-toolbar"
    >
      <BoundingBoxControls
        :mode="boxMode"
        :color="boxColor"
        :selected="!!selectedBox"
        :count="doc.boundingBoxes.length"
        :visible="doc.boundingBoxesVisible"
        @mode="boxMode = $event"
        @color="bounding.setColor"
        @delete="bounding.remove()"
        @clear="bounding.clear()"
        @duplicate="bounding.duplicate()"
        @next="
          boxMode = 'select';
          bounding.next();
        "
        @visibility="toggleBoxVisibility"
      />
    </div>
    <div
      ref="stage"
      class="stage"
      :class="{ 'pan-tool': tool === 'pan', 'fill-tool': tool === 'fill', panning }"
      @wheel.prevent="wheelZoom"
      @pointerdown="pointerDown"
      @pointermove="pointerMove"
      @pointerup="pointerUp"
      @pointercancel="cancelStroke"
      @lostpointercapture="cancelStroke"
      @contextmenu.prevent
    >
      <canvas ref="display" class="artboard" :style="canvasStyle"></canvas>
      <canvas
        v-show="liveEnabled && liveShown"
        ref="liveOverlay"
        class="live-overlay"
        :style="canvasStyle"
      ></canvas>
      <canvas
        v-show="generationPreviewShown && (generatingImage || imageEditGenerating)"
        ref="generationOverlay"
        class="live-overlay"
        :style="canvasStyle"
      ></canvas>
      <SelectionFill
        v-if="doc && selectionMask?.hasPixels"
        :mask="selectionMask"
        :revision="selectionMask.revision"
        :feather="selectionFeather"
        :style="canvasStyle"
      />
      <SelectionOverlay
        v-if="doc && (selectionMask || selectionPreview)"
        :width="doc.width"
        :height="doc.height"
        :outline="selectionMask?.outline ?? ''"
        :draft="selectionPreview"
        :style="canvasStyle"
      />
      <BoundingBoxOverlay
        v-if="doc && doc.boundingBoxesVisible && boundingBoxes.length"
        :boxes="boundingBoxes"
        :selected-id="selectedBoxId"
        :active="tool === 'boundingBoxes'"
        :mode="boxMode"
        :zoom="zoom"
        :draft-id="boxDraft?.box.id"
        :style="canvasStyle"
        @select="bounding.select"
        @label="(id, label) => bounding.update(id, { label })"
      />
      <div v-if="scrub" class="brush-size-preview" :style="brushPreviewStyle">
        <span class="brush-size-preview-fill"></span>
      </div>
      <div v-if="scrub" class="brush-size-readout">{{ size }} px <span>·</span> {{ opacity }}%</div>
    </div>
    <aside
      v-if="panel"
      ref="panelElement"
      class="panel"
      :class="`panel-${panel}`"
      role="dialog"
      :aria-label="panelTitle"
      :style="
        sheetDrag ? { transform: `translateY(${sheetDrag.dy}px)`, transition: 'none' } : undefined
      "
    >
      <div
        class="panel-heading"
        @pointerdown="startSheetDrag"
        @pointermove="moveSheetDrag"
        @pointerup="endSheetDrag"
        @pointercancel="sheetDrag = null"
      >
        <h2>{{ panelTitle }}</h2>
        <template v-if="panel === 'layers'">
          <span class="panel-count">{{ doc?.layers.length }}/{{ MAX_LAYERS }}</span>
          <button
            class="icon-button"
            title="Add layer"
            aria-label="Add layer"
            :disabled="layerFull"
            @click="addLayer"
          >
            <Icon name="addLayer" />
          </button>
        </template>
      </div>
      <div v-if="panel === 'mailbox'" class="panel-body">
        <MailboxPanel
          :mailbox="mailbox"
          :has-canvas="!!doc"
          :busy="generatingImage || textToImageGenerating || imageEditGenerating || mailboxOpening"
        />
      </div>
      <TextToImagePanel
        v-else-if="panel === 'text'"
        :t2i="textToImage"
        :aspect="textToImageAspect"
        :layer-full="layerFull"
        :passcode="serverPasscode"
        @generate="generateTextToImage"
      />
      <ImageEditPanel
        v-else-if="panel === 'edit'"
        :edit="imageEdit"
        :selection="!selectionMask ? 'none' : !selectionMask.hasPixels ? 'empty' : selectionFeather"
        :layer-full="layerFull"
        :busy="generatingImage"
        :passcode="serverPasscode"
        :canvas="canvasForAssist"
        @generate="generateImageEdit"
      />
      <div v-else-if="panel === 'live'" class="panel-body panel-stack">
        <div class="list-group">
          <label class="list-row">
            <span class="list-text"
              >Live rendering
              <small :class="{ 'live-error': liveError }">{{
                liveError ||
                (liveRendering
                  ? 'Rendering…'
                  : liveEnabled
                    ? 'Renders 2 s after each stroke.'
                    : 'Off. Turn on to render after each stroke.')
              }}</small></span
            >
            <input
              class="switch"
              type="checkbox"
              role="switch"
              :checked="liveEnabled"
              @change="toggleLive"
            />
          </label>
        </div>
        <CheckpointPicker
          id="live-checkpoint"
          v-model="liveCheckpoint"
          :names="liveCheckpoints"
          :loaded="liveCheckpointsLoaded"
          :loading="liveCheckpointsLoading"
          :error="liveCheckpointsError"
          @refresh="live.loadCheckpoints()"
          @change="live.settingsChanged()"
        />
        <PromptFocus>
          <div class="composer">
            <textarea
              id="live-prompt"
              v-model="livePrompt"
              rows="3"
              maxlength="4000"
              aria-label="Live prompt"
              placeholder="Describe the finished image…"
              @keydown.enter="submitLivePrompt"
            ></textarea>
            <div class="composer-footer">
              <small>Enter renders · Shift+Enter new line</small>
              <button
                class="primary"
                type="button"
                :disabled="!livePrompt.trim()"
                @click="liveEnabled ? live.renderNow() : live.start()"
              >
                <Icon name="sync" />Render
              </button>
            </div>
          </div>
          <PromptAssist
            v-model="livePrompt"
            target="live"
            :checkpoint="liveCheckpoint"
            :canvas="canvasForAssist"
          />
        </PromptFocus>
        <div>
          <div class="panel-label panel-label-row">
            <label for="live-strength">Inpaint strength</label>
            <output for="live-strength">{{ liveStrength }}%</output>
          </div>
          <input
            id="live-strength"
            v-model.number="liveStrength"
            type="range"
            min="1"
            max="100"
            step="1"
            :style="{ '--fill': `${((liveStrength - 1) / 99) * 100}%` }"
            aria-describedby="live-strength-hint"
            @change="live.settingsChanged()"
          />
          <div id="live-strength-hint" class="slider-ends">
            <span>Keep more of the sketch</span><span>Change more</span>
          </div>
        </div>
        <div class="live-seed">
          <span class="panel-label"
            >Seed <output>{{ liveSeed }}</output></span
          >
          <button
            type="button"
            class="live-seed-button"
            @click="
              live.shuffleSeed();
              live.settingsChanged();
            "
          >
            New seed
          </button>
        </div>
        <div class="list-group">
          <button
            class="list-row"
            :disabled="!liveShown || layerFull"
            @click="bakeLiveResult('new')"
          >
            <Icon name="addLayer" /> Bake to new layer
          </button>
          <button
            class="list-row"
            :disabled="!liveShown || !activeLayer"
            @click="bakeLiveResult('active')"
          >
            <Icon name="mergeDown" /> Merge into active layer
          </button>
          <button class="list-row" :disabled="!liveShown" @click="live.discard()">
            <Icon name="delete" /> Discard result
          </button>
        </div>
      </div>
      <form
        v-else-if="panel === 'prompt'"
        class="panel-body panel-stack"
        @submit.prevent="generateImage"
      >
        <div class="segmented" role="group" aria-label="Generation model">
          <button
            type="button"
            :aria-pressed="generationMode === 'gpt-image-2'"
            :disabled="generatingImage"
            @click="generationMode = 'gpt-image-2'"
          >
            GPT Image 2
          </button>
          <button
            type="button"
            :aria-pressed="generationMode === 'krea2-inpaint'"
            :disabled="generatingImage"
            @click="generationMode = 'krea2-inpaint'"
          >
            Krea 2 Inpaint
          </button>
          <button
            type="button"
            title="Flux 3 with bounding boxes"
            :aria-pressed="generationMode === 'flux-3'"
            :disabled="generatingImage"
            @click="generationMode = 'flux-3'"
          >
            Flux 3
          </button>
        </div>
        <div v-if="generationMode === 'gpt-image-2'">
          <label class="panel-label" for="gpt-model">Model</label>
          <select id="gpt-model" v-model="gptModel" :disabled="generatingImage">
            <option v-for="item in GPT_IMAGE_MODELS" :key="item.id" :value="item.id">
              {{ item.label }}
            </option>
          </select>
        </div>
        <p class="panel-hint">
          {{
            selectionMask && !selectionMask.hasPixels
              ? 'Selection is empty. Add an area or deselect before generating.'
              : generationMode === 'flux-3'
                ? selectionMask
                  ? 'Uses the canvas and labeled boxes as guidance. The result is clipped to your selection here; Flux does not receive a mask.'
                  : 'Uses the canvas and labeled boxes as guidance for placing new elements.'
                : selectionMask
                  ? selectionFeather
                    ? `Changes the selected areas and blends ${selectionFeather} px past their edge. Everything else stays untouched.`
                    : 'Changes only the selected areas. Everything else stays untouched.'
                  : generationMode === 'krea2-inpaint'
                    ? 'Refines the whole canvas. Select an area to limit the change.'
                    : 'Uses the visible canvas as a reference.'
          }}
        </p>
        <PromptFocus>
          <div class="composer">
            <textarea
              id="image-prompt"
              v-model="imagePrompt"
              rows="4"
              maxlength="4000"
              aria-label="Prompt"
              placeholder="Describe the image you want…"
              :disabled="generatingImage"
            ></textarea>
            <div class="composer-footer">
              <small>{{
                layerFull ? `Layer limit reached (${MAX_LAYERS})` : 'Adds a new layer'
              }}</small>
              <button
                class="primary"
                type="submit"
                :disabled="
                  generatingImage ||
                  imageEditGenerating ||
                  (generationMode === 'krea2-inpaint' && !kreaLorasValid) ||
                  (generationMode === 'flux-3' && !!fluxInputError) ||
                  !imagePrompt.trim() ||
                  layerFull ||
                  (!!selectionMask && !selectionMask.hasPixels)
                "
              >
                <Icon name="aiRefine" />{{ generatingImage ? 'Generating…' : 'Generate' }}
              </button>
            </div>
          </div>
          <PromptAssist
            v-model="imagePrompt"
            :target="generationMode"
            :canvas="canvasForAssist"
            :disabled="generatingImage"
          />
        </PromptFocus>
        <GptEffortSlider
          v-if="generationMode === 'gpt-image-2'"
          id="gpt-effort"
          v-model="gptEffort"
          :model="gptModel"
          :disabled="generatingImage"
        />
        <FluxBoxControls
          v-if="generationMode === 'flux-3' && doc"
          :boxes="doc.boundingBoxes"
          :disabled="generatingImage"
          @label="(id, label) => bounding.update(id, { label })"
          @edit="
            boxMode = 'draw';
            toggleBoundingBoxes();
          "
        />
        <p v-if="generationMode === 'flux-3' && fluxInputError" class="panel-error" role="alert">
          {{ fluxInputError }}
        </p>
        <div v-if="generationMode === 'krea2-inpaint'">
          <div class="panel-label panel-label-row">
            <label for="refine-strength">Refine strength</label>
            <output for="refine-strength">{{ refineStrength }}%</output>
          </div>
          <input
            id="refine-strength"
            v-model.number="refineStrength"
            type="range"
            min="1"
            max="100"
            step="1"
            :style="{ '--fill': `${((refineStrength - 1) / 99) * 100}%` }"
            :disabled="generatingImage"
            aria-describedby="refine-strength-hint"
          />
          <div id="refine-strength-hint" class="slider-ends">
            <span>Keep more of the sketch</span><span>Change more</span>
          </div>
        </div>
        <KreaLoraControls
          v-if="generationMode === 'krea2-inpaint'"
          v-model="kreaLoras"
          :disabled="generatingImage"
          :passcode="serverPasscode"
        />
      </form>
      <template v-else-if="panel === 'brushes'"
        ><div class="category-list" role="group" aria-label="Brush category">
          <button
            v-for="item in BRUSH_CATEGORIES"
            :key="item"
            :class="{ active: category === item }"
            :aria-pressed="category === item"
            @click="category = item"
          >
            {{ item }}
          </button>
        </div>
        <div class="panel-body brush-list">
          <button
            v-for="brush in visibleBrushes"
            :key="brush.id"
            :class="{ active: selectedBrush.id === brush.id }"
            :aria-pressed="selectedBrush.id === brush.id"
            @click="chooseBrush(brush)"
          >
            <span class="brush-name"
              >{{ brush.name }}<small>{{ brush.size.default }} px</small></span
            ><BrushPreview :preset="brush" />
          </button></div
      ></template>
      <template v-else-if="panel === 'layers'">
        <div
          ref="layerList"
          class="panel-body layer-list"
          :class="{
            'layer-dragging': layerDrag.state.from >= 0,
            settling: layerDrag.state.settling,
          }"
          @click.capture="layerDrag.click"
          @contextmenu.prevent
        >
          <div
            v-for="(layer, row) in [...(doc?.layers ?? [])].reverse()"
            :key="layer.id"
            class="layer-row"
            :class="{
              active: doc?.activeLayerId === layer.id,
              'hidden-layer': !layer.visible,
              dragged: layerDrag.state.from === row,
            }"
            :style="layerDrag.rowStyle(row)"
            @pointerdown="layerDrag.pointerDown($event, row)"
          >
            <button
              class="layer-visibility"
              :title="layer.visible ? 'Hide layer' : 'Show layer'"
              :aria-label="`${layer.visible ? 'Hide' : 'Show'} ${layer.name}`"
              @click.stop="
                layer.visible = !layer.visible;
                refresh();
                scheduleSave();
              "
            >
              <Icon :name="layer.visible ? 'visible' : 'hidden'" />
            </button>
            <button
              class="layer-select"
              :aria-pressed="doc?.activeLayerId === layer.id"
              @click="
                doc!.activeLayerId = layer.id;
                refresh();
              "
            >
              <span class="layer-thumb"></span>
              <span class="layer-detail">
                <strong>{{ layer.name }}</strong
                ><small
                  >{{ BLEND_MODE_NAMES[layer.blendMode] }} ·
                  {{ Math.round(layer.opacity * 100) }}%</small
                >
              </span>
            </button>
          </div>
        </div>
        <div class="layer-properties">
          <div>
            <label class="panel-label" for="layer-blend">Blend</label>
            <select
              id="layer-blend"
              :value="activeLayer?.blendMode"
              :disabled="pointerId !== null"
              @change="setLayerBlendMode(($event.target as HTMLSelectElement).value as BlendMode)"
            >
              <optgroup
                v-for="group in BLEND_GROUPS"
                :key="group"
                :label="group.charAt(0).toUpperCase() + group.slice(1)"
              >
                <option
                  v-for="definition in BLEND_MODES.filter((item) => item.group === group)"
                  :key="definition.mode"
                  :value="definition.mode"
                >
                  {{ definition.name }}
                </option>
              </optgroup>
            </select>
          </div>
          <div>
            <div class="panel-label panel-label-row">
              <label for="layer-opacity">Opacity</label>
              <output for="layer-opacity"
                >{{ Math.round((activeLayer?.opacity ?? 1) * 100) }}%</output
              >
            </div>
            <input
              id="layer-opacity"
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="activeLayer?.opacity"
              :style="{ '--fill': `${(activeLayer?.opacity ?? 1) * 100}%` }"
              @input="
                activeLayer!.opacity = Number(($event.target as HTMLInputElement).value);
                refresh();
                scheduleSave();
              "
            />
          </div>
          <div class="layer-actions">
            <button
              class="icon-button move-up"
              title="Move layer up"
              aria-label="Move layer up"
              :disabled="activeLayerIndex < 0 || activeLayerIndex >= (doc?.layers.length ?? 0) - 1"
              @click="moveLayer(activeLayerIndex, 1)"
            >
              <Icon name="chevron" />
            </button>
            <button
              class="icon-button"
              title="Move layer down"
              aria-label="Move layer down"
              :disabled="activeLayerIndex <= 0"
              @click="moveLayer(activeLayerIndex, -1)"
            >
              <Icon name="chevron" />
            </button>
            <button
              class="icon-button"
              title="Merge visible layers"
              aria-label="Merge visible layers"
              :disabled="visibleLayerCount < 2"
              @click="mergeVisible"
            >
              <Icon name="mergeDown" />
            </button>
            <button
              class="icon-button danger delete-layer"
              title="Delete active layer"
              aria-label="Delete active layer"
              :disabled="(doc?.layers.length ?? 0) < 2"
              @click="activeLayer && removeLayer(activeLayer.id)"
            >
              <Icon name="delete" />
            </button>
          </div>
        </div>
      </template>
      <div v-else-if="panel === 'color'" class="panel-body">
        <ColorPicker v-model="color" />
      </div>
      <div v-else-if="panel === 'settings'" class="panel-body panel-stack">
        <div class="list-group">
          <label class="list-row">
            <span class="list-text"
              >Pen-only drawing
              <small
                >After stylus use, touch pinches, rotates, and pans. Mouse drawing stays
                available.</small
              ></span
            >
            <input v-model="penOnly" class="switch" type="checkbox" role="switch" />
          </label>
        </div>
        <div>
          <label class="panel-label" for="server-passcode">Server passcode</label>
          <input
            id="server-passcode"
            v-model="serverPasscode"
            type="password"
            autocomplete="off"
            placeholder="Not set"
            @change="storePasscode"
          />
        </div>
        <div class="list-group">
          <button class="list-row" @click="fitCanvas">Fit canvas to screen</button>
          <button v-if="pwaCanInstall" class="list-row" @click="installPwa">
            <span class="list-text"
              >Install app<small
                >Opens AI Sketch in its own window from the home screen.</small
              ></span
            >
          </button>
          <div v-else-if="!pwaInstalled && !pwaSecure" class="list-row">
            <span class="list-text"
              >Install app<small
                >Needs https: run pnpm cert on the PC, restart, and open the https address.</small
              ></span
            >
          </div>
        </div>
        <div>
          <h3 class="panel-label">Prompt assistant · local LLM</h3>
          <AssistSettings />
        </div>
      </div>
      <div v-else class="panel-body panel-stack">
        <div>
          <label class="panel-label" for="canvas-title">Title</label>
          <input
            id="canvas-title"
            :value="doc?.title"
            @change="
              doc!.title = ($event.target as HTMLInputElement).value || 'Untitled canvas';
              scheduleSave();
            "
          />
        </div>
        <div class="list-group">
          <button class="list-row" @click="downloadPng"><Icon name="export" /> Export PNG</button>
          <button class="list-row" :disabled="serverSync.saving.value" @click="saveToServer()">
            <Icon name="sync" />
            <span class="list-text"
              >{{ serverSync.saving.value ? 'Saving to server…' : 'Save to server' }}
              <small>{{ serverStatus }}</small></span
            >
          </button>
          <button class="list-row" @click="saveOnDevice">
            <Icon name="gallery" />
            <span class="list-text"
              >Save on device <small>Canvases also save automatically as you draw.</small></span
            >
          </button>
        </div>
        <div v-if="serverSync.conflict.value" class="server-conflict" role="alert">
          <p>
            {{ serverSync.conflict.value.message
            }}{{
              serverSync.conflict.value.savedAt
                ? ` (${new Date(serverSync.conflict.value.savedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })})`
                : ''
            }}. Replace it with this canvas?
          </p>
          <div class="server-conflict-actions">
            <button class="danger-chip" @click="saveToServer(true)">Replace</button>
            <button @click="serverSync.conflict.value = null">Cancel</button>
          </div>
        </div>
        <p v-if="serverSync.saveError.value" class="server-error" role="alert">
          Server save failed: {{ serverSync.saveError.value }}
        </p>
        <div class="list-group">
          <label class="list-row">
            <span class="list-text"
              >Pan with mouse
              <small
                >Drag to move the canvas. The wheel zooms; the middle button pans with any
                tool.</small
              ></span
            >
            <input
              class="switch"
              type="checkbox"
              role="switch"
              :checked="tool === 'pan'"
              @change="togglePanTool"
            />
          </label>
        </div>
      </div>
    </aside>
    <div v-if="status" class="toast" role="status">
      <span>{{ status }}</span>
      <button class="icon-button" aria-label="Dismiss" @click="status = ''">
        <Icon name="close" />
      </button>
    </div>
  </main>
</template>
