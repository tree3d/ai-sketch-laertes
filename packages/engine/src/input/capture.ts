import { classifyPointer, pointerKind } from './classification';
import { StrokePipeline } from './incremental';
import type { PipelineConfig } from './pipeline';
import type { SmoothingConfig } from './pipeline';
import type {
  Dab,
  InputState,
  LastStroke,
  PointerEventLike,
  PointerKind,
  RawSample,
  StrokeEvent,
} from './types';

export interface StrokeInputOptions extends PipelineConfig {
  /** Converts a CSS client position to document space via the current view. */
  toDoc: (clientX: number, clientY: number) => { x: number; y: number };
  penOnly?: boolean;
  onEvent?: (event: StrokeEvent) => void;
  /** Reports input/stroke-processing time (ms) for the engine's frame stats. */
  onProcessingTime?: (ms: number) => void;
}

interface ActiveStroke {
  pointerType: PointerKind;
  eraser: boolean;
  rawSamples: RawSample[];
  dabs: Dab[];
  pipeline: StrokePipeline;
}

/**
 * Owns the committed-stroke state: pointer capture → classification → pipeline.
 * `pointerDown/Move/Up/Cancel` are fed by the DOM pointer listeners. Each raw
 * sample is processed once by a stateful `StrokePipeline`; a dab, once emitted
 * in a `strokeUpdate.newDabs`, is final and never revised. The not-yet-final
 * tail and predicted samples become a throwaway `previewDabs`.
 */
export class StrokeInput {
  private readonly toDoc: (clientX: number, clientY: number) => { x: number; y: number };
  private readonly onEvent: (event: StrokeEvent) => void;
  private readonly onProcessingTime: (ms: number) => void;
  private readonly config: PipelineConfig;
  private penOnly: boolean;
  private penSeen = false;
  private hover: { x: number; y: number } | null = null;
  private readonly activeTouches = new Set<number>();
  private readonly strokes = new Map<number, ActiveStroke>();
  private lastStroke: LastStroke | null = null;

  constructor(options: StrokeInputOptions) {
    this.toDoc = options.toDoc;
    this.onEvent = options.onEvent ?? (() => {});
    this.onProcessingTime = options.onProcessingTime ?? (() => {});
    this.penOnly = options.penOnly ?? true;
    this.config = StrokeInput.pipelineConfig(options);
  }

  private static pipelineConfig(options: StrokeInputOptions): PipelineConfig {
    const config: PipelineConfig = {};
    if (options.pressureCurve !== undefined) config.pressureCurve = options.pressureCurve;
    if (options.startFilter !== undefined) config.startFilter = options.startFilter;
    if (options.smoothing !== undefined) config.smoothing = options.smoothing;
    if (options.spacing !== undefined) config.spacing = options.spacing;
    return config;
  }

  setPenOnly(value: boolean): void {
    this.penOnly = value;
  }

  /** Sets the resampling spacing used by strokes started from now on. */
  setSpacing(spacing: number): void {
    this.config.spacing = spacing;
  }
  setSmoothing(smoothing: SmoothingConfig): void {
    this.config.smoothing = smoothing;
  }

  getInputState(): InputState {
    return { penSeen: this.penSeen, penOnly: this.penOnly, hover: this.hover };
  }

  getLastStroke(): LastStroke | null {
    return this.lastStroke;
  }

  pointerDown(event: PointerEventLike): void {
    const t0 = performance.now();
    this.note(event);
    const action = classifyPointer(event, {
      penSeen: this.penSeen,
      penOnly: this.penOnly,
      activeTouchCount: this.activeTouches.size,
    });

    if (pointerKind(event.pointerType) === 'touch' && action.kind !== 'ignore') {
      this.activeTouches.add(event.pointerId);
    }

    if (action.kind === 'stroke') {
      const pipeline = new StrokePipeline(this.config);
      const stroke: ActiveStroke = {
        pointerType: action.pointerType,
        eraser: action.eraser,
        rawSamples: [],
        dabs: [],
        pipeline,
      };
      const raw = this.toRawSample(event);
      stroke.rawSamples.push(raw);
      pipeline.pushInto(raw, stroke.dabs);
      this.strokes.set(event.pointerId, stroke);
      this.onProcessingTime(performance.now() - t0);
      this.onEvent({
        type: 'strokeStart',
        pointerType: action.pointerType,
        eraser: action.eraser,
      });
      return;
    }

    if (action.kind === 'gesture') {
      // A second finger took over: cancel the single-finger stroke it began as.
      for (const [id, stroke] of this.strokes) {
        if (stroke.pointerType === 'touch') {
          this.strokes.delete(id);
          this.onEvent({ type: 'strokeCancel' });
        }
      }
      return;
    }

    if (action.kind === 'hover') {
      this.hover = this.toDoc(event.clientX, event.clientY);
    }
  }

  pointerMove(event: PointerEventLike): void {
    const t0 = performance.now();
    this.note(event);
    const stroke = this.strokes.get(event.pointerId);
    if (stroke) {
      const newDabs: Dab[] = [];
      for (const sample of this.coalesced(event)) {
        const raw = this.toRawSample(sample);
        stroke.rawSamples.push(raw);
        stroke.pipeline.pushInto(raw, newDabs);
      }
      stroke.dabs.push(...newDabs);
      const predicted = event.getPredictedEvents();
      const previewDabs = stroke.pipeline.preview(predicted.map((p) => this.toRawSample(p)));
      this.onProcessingTime(performance.now() - t0);
      this.onEvent({ type: 'strokeUpdate', newDabs, previewDabs });
      return;
    }
    if (pointerKind(event.pointerType) !== 'touch' && event.buttons === 0) {
      this.hover = this.toDoc(event.clientX, event.clientY);
    }
  }

  pointerUp(event: PointerEventLike): void {
    const t0 = performance.now();
    this.note(event);
    if (pointerKind(event.pointerType) === 'touch') this.activeTouches.delete(event.pointerId);
    const stroke = this.strokes.get(event.pointerId);
    if (!stroke) return;
    this.strokes.delete(event.pointerId);
    const finalDabs = stroke.pipeline.flush();
    stroke.dabs.push(...finalDabs);
    this.lastStroke = {
      pointerType: stroke.pointerType,
      eraser: stroke.eraser,
      rawSamples: stroke.rawSamples,
      dabs: stroke.dabs,
    };
    this.onProcessingTime(performance.now() - t0);
    this.onEvent({ type: 'strokeEnd' });
  }

  pointerCancel(event: PointerEventLike): void {
    const t0 = performance.now();
    this.note(event);
    if (pointerKind(event.pointerType) === 'touch') this.activeTouches.delete(event.pointerId);
    if (this.strokes.has(event.pointerId)) {
      this.strokes.delete(event.pointerId);
      this.onProcessingTime(performance.now() - t0);
      this.onEvent({ type: 'strokeCancel' });
    }
  }

  /**
   * Drops every in-progress stroke without emitting events. Used on context loss,
   * where the engine has already notified listeners of the cancellation and just
   * needs the input state reset so a stale stroke can't merge later.
   */
  cancelAll(): void {
    this.strokes.clear();
    this.activeTouches.clear();
  }

  private note(event: PointerEventLike): void {
    if (pointerKind(event.pointerType) === 'pen') this.penSeen = true;
  }

  private coalesced(event: PointerEventLike): PointerEventLike[] {
    const events = event.getCoalescedEvents();
    return events.length > 0 ? events : [event];
  }

  private toRawSample(event: PointerEventLike): RawSample {
    const doc = this.toDoc(event.clientX, event.clientY);
    return {
      x: doc.x,
      y: doc.y,
      pressure: event.pressure,
      tiltX: event.tiltX,
      tiltY: event.tiltY,
      twist: event.twist,
      time: event.timeStamp,
      pointerType: pointerKind(event.pointerType),
    };
  }
}
