import { generateTextureAtlas, textureIndex } from '@ai-sketch/brushes';
import {
  jitterColor,
  resolveDynamicDabs,
  seededRandom,
  type Dab,
  type DynamicDab,
  type DynamicStrokeState,
} from '@ai-sketch/engine';
import type { BrushPreset } from '@ai-sketch/shared';
import { strokeBounds, type DirtyRect } from './strokeBounds';
import {
  DRY_INSTANCE_FLOATS,
  DryContactState,
  dryMaterial,
  dryVertexSource,
  dryFragmentSource,
  usesPhysicalDry,
} from './dryBrushPhysics';
import {
  BRISTLE_COLUMNS,
  depositFragmentSource,
  depositVertexSource,
  halfTurn,
  nibFor,
  reservoirFragmentSource,
  reservoirVertexSource,
  usesWetPaint,
  wetPaintMaterial,
  type Nib,
  type WetPaintMaterial,
} from './wetBrushPhysics';

const dryProgramCache = new WeakMap<WebGL2RenderingContext, WebGLProgram>();
const wetPaintProgramCache = new WeakMap<
  WebGL2RenderingContext,
  { deposit: WebGLProgram; reservoir: WebGLProgram }
>();

function wetPaintPrograms(
  gl: WebGL2RenderingContext,
): { deposit: WebGLProgram; reservoir: WebGLProgram } | null {
  const cached = wetPaintProgramCache.get(gl);
  if (cached && gl.isProgram(cached.deposit) && gl.isProgram(cached.reservoir)) return cached;
  // Per-bristle loads change by fractions of a percent per step: 8-bit storage would stall.
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float'))
    return null;
  const deposit = createProgram(gl, depositVertexSource, depositFragmentSource);
  const reservoir = createProgram(gl, reservoirVertexSource, reservoirFragmentSource);
  if (!deposit || !reservoir) return null;
  const programs = { deposit, reservoir };
  wetPaintProgramCache.set(gl, programs);
  return programs;
}
const dryAtlasCache = new WeakMap<
  WebGL2RenderingContext,
  { tip: WebGLTexture; grain: WebGLTexture }
>();

const vertexSource = `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
layout(location=1) in vec2 center;
layout(location=2) in float diameter;
layout(location=3) in float angle;
layout(location=4) in float roundness;
layout(location=5) in float dabAlpha;
layout(location=6) in vec3 pigment;
layout(location=7) in float grainDepth;
uniform vec2 resolution;
out vec2 localPoint;
out vec2 documentPoint;
out float radius;
out float rotation;
out float oval;
out float alpha;
out vec3 color;
out float grain;
void main() {
  radius = max(0.5, diameter * 0.5);
  documentPoint = center + corner * radius;
  vec2 clip = documentPoint / resolution * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  localPoint = corner;
  rotation = angle;
  oval = max(0.02, roundness);
  alpha = dabAlpha;
  color = pigment;
  grain = grainDepth;
}`;

const fragmentSource = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 localPoint;
in vec2 documentPoint;
in float radius;
in float rotation;
in float oval;
in float alpha;
in vec3 color;
in float grain;
uniform sampler2D tipAtlas;
uniform sampler2D grainAtlas;
uniform int tipSlot;
uniform int dualTipSlot;
uniform int grainSlot;
uniform int grainMode;
uniform int grainBlend;
uniform float grainScale;
uniform float grainContrast;
uniform float hardness;
uniform int wetEdges;
uniform int wetMode;
uniform float wetOpacity;
uniform sampler2D carriedPaint;
uniform sampler2D selectionMask;
uniform int hasSelection;
out vec4 outColor;
float atlasValue(sampler2D atlas, int slot, vec2 uv) {
  ivec2 pixel = ivec2(clamp(floor(uv * 64.0), 0.0, 63.0));
  return texelFetch(atlas, ivec2(slot * 64 + pixel.x, pixel.y), 0).r;
}
void main() {
  float c = cos(rotation);
  float s = sin(rotation);
  vec2 rotated = vec2(localPoint.x*c + localPoint.y*s,
                      -localPoint.x*s + localPoint.y*c);
  rotated.y /= oval;
  float distance = length(rotated);
  if (distance >= 1.0) discard;
  float core = radius * hardness / (radius + 1.0);
  float coverage = 1.0 - smoothstep(core, 1.0, distance);
  vec2 uv = rotated * 0.5 + 0.5;
  if (tipSlot >= 0) coverage *= atlasValue(tipAtlas, tipSlot, uv);
  if (dualTipSlot >= 0) coverage *= atlasValue(tipAtlas, dualTipSlot, uv);
  if (grainSlot >= 0) {
    vec2 grainUv = grainMode == 1
      ? fract(documentPoint / (64.0 * grainScale))
      : fract(uv / grainScale);
    float value = clamp((atlasValue(grainAtlas, grainSlot, grainUv) - 0.5)
      * grainContrast + 0.5, 0.0, 1.0);
    float blended = grainBlend == 1
      ? 1.0 - (1.0 - coverage) * (1.0 - value)
      : coverage * value;
    coverage = min(coverage, mix(coverage, blended, grain));
  }
  if (wetEdges == 1) coverage *= 1.0 + 0.35 * max(0.0, distance - 0.6);
  vec3 pigment = color;
  float a = coverage * alpha;
  if (hasSelection == 1) a *= texelFetch(selectionMask, ivec2(documentPoint), 0).a;
  if (wetMode == 1) {
    vec4 carried = texelFetch(carriedPaint, ivec2(0), 0);
    pigment = carried.rgb;
    a *= carried.a * wetOpacity;
  }
  a = clamp(a, 0.0, 1.0);
  if (a <= 0.0) discard;
  outColor = vec4(pigment * a, a);
}`;

const carryVertexSource = `#version 300 es
void main() {
  vec2 positions[3] = vec2[3](vec2(-1.0,-1.0),vec2(3.0,-1.0),vec2(-1.0,3.0));
  gl_Position = vec4(positions[gl_VertexID], 0.0, 1.0);
}`;

const carryFragmentSource = `#version 300 es
precision highp float;
uniform sampler2D centerPixel;
uniform sampler2D previousCarry;
uniform vec4 ink;
uniform vec3 wetMix;
out vec4 nextCarry;
void main() {
  vec4 center = texelFetch(centerPixel, ivec2(0), 0);
  if (center.a > 0.0) center.rgb /= center.a;
  vec4 carried = texelFetch(previousCarry, ivec2(0), 0);
  if (carried.a <= 0.0) carried = center;
  vec4 picked = mix(center, carried, wetMix.z);
  float charge = wetMix.x * (1.0 - wetMix.y);
  nextCarry = mix(picked, ink, charge);
}`;

function compile(gl: WebGL2RenderingContext, kind: number, source: string): WebGLShader | null {
  const shader = gl.createShader(kind);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  console.warn('Brush shader compile failed', gl.getShaderInfoLog(shader));
  gl.deleteShader(shader);
  return null;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!vertex || !fragment) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.warn('Brush shader link failed', gl.getProgramInfoLog(program));
  gl.deleteProgram(program);
  return null;
}

function uploadAtlas(
  gl: WebGL2RenderingContext,
  kind: 'tip' | 'grain',
  linear = false,
): WebGLTexture {
  const atlas = generateTextureAtlas(kind);
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.R8,
    atlas.width,
    atlas.height,
    0,
    gl.RED,
    gl.UNSIGNED_BYTE,
    atlas.data,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

type WetParams = NonNullable<BrushPreset['wet']>;
type WetGpuState = {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  centerPixel: WebGLTexture;
  carryTextures: [WebGLTexture, WebGLTexture];
  carryFramebuffers: [WebGLFramebuffer, WebGLFramebuffer];
  carryProgram: WebGLProgram;
  carryIndex: number;
  inkLocation: WebGLUniformLocation | null;
};

type WetPaintGpuState = {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  underpaint: WebGLTexture;
  reservoirs: [WebGLTexture, WebGLTexture];
  reservoirFramebuffers: [WebGLFramebuffer, WebGLFramebuffer];
  current: number;
  reservoirProgram: WebGLProgram;
  material: WetPaintMaterial;
  reservoirUniforms: Record<string, WebGLUniformLocation | null>;
  depositUniforms: Record<string, WebGLUniformLocation | null>;
  last?: DynamicDab;
  lastNib?: Nib;
  pending?: DynamicDab;
  angle: number;
  travel: number;
  moved: boolean;
  loaded: boolean;
};

function pixelTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return texture;
}

/** Physical dry contact coverage, eraser dabs, and GPU carried wet paint/smudge. */
export class GpuBrushStrokeRenderer {
  readonly writesLayer: boolean;
  readonly commitsLayerCanvas: boolean;
  lastDirty: DirtyRect | null = null;
  private readonly state: DynamicStrokeState = { distance: 0 };
  private readonly random = seededRandom((Math.random() * 0xffffffff) | 0);
  private readonly instances: WebGLBuffer;
  private readonly corners: WebGLBuffer;
  private readonly vao: WebGLVertexArrayObject;
  private readonly tipTexture: WebGLTexture;
  private readonly grainTexture: WebGLTexture;
  private readonly selectionTexture: WebGLTexture | null;
  private readonly baseColor: [number, number, number, number];
  private readonly wetState: WetGpuState | null;
  private readonly wetPaint: WetPaintGpuState | null;
  private readonly dryContact: DryContactState | null;
  private dryOriginSet = false;
  private dryHasMotion = false;
  private dryHasPreview = false;
  readonly physicalDry: boolean;

  get wetPaintActive(): boolean {
    return !!this.wetPaint;
  }

  get contextLost(): boolean {
    return this.gl.isContextLost();
  }

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly program: WebGLProgram,
    private readonly preset: BrushPreset,
    private readonly size: number,
    color: string,
    mode: 'brush' | 'eraser' | 'smudge',
    layer: HTMLCanvasElement,
    opacity: number,
    selection: HTMLCanvasElement | undefined,
    wetPaintReservoir: WebGLProgram | null,
  ) {
    const wet =
      mode === 'smudge'
        ? {
            charge: 0,
            dilution: preset.wet?.dilution ?? 0,
            pull: preset.wet?.pull ?? 0.85,
            wetness: preset.wet?.wetness ?? 0.85,
          }
        : mode === 'brush'
          ? preset.wet
          : undefined;
    this.writesLayer = !!wet;
    this.commitsLayerCanvas = !!wet;
    this.physicalDry = mode === 'brush' && usesPhysicalDry(preset);
    this.dryContact = this.physicalDry ? new DryContactState(dryMaterial(preset), size) : null;
    const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1] ?? '1b1b1f';
    this.baseColor = [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      255,
    ];
    const vao = gl.createVertexArray()!;
    this.corners = gl.createBuffer()!;
    this.instances = gl.createBuffer()!;
    this.vao = vao;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    const stride = (this.physicalDry ? DRY_INSTANCE_FLOATS : 10) * 4;
    // Wet paint draws one swept segment per call from uniforms; no instance attributes.
    const attributes: readonly [number, number, number][] = wetPaintReservoir
      ? []
      : this.physicalDry
        ? [
            [1, 4, 0],
            [2, 4, 4],
            [3, 4, 8],
            [4, 4, 12],
            [5, 4, 16],
            [6, 3, 20],
            [7, 1, 23],
            [8, 1, 24],
          ]
        : [
            [1, 2, 0],
            [2, 1, 2],
            [3, 1, 3],
            [4, 1, 4],
            [5, 1, 5],
            [6, 3, 6],
            [7, 1, 9],
          ];
    for (const [location, components, offset] of attributes) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, components, gl.FLOAT, false, stride, offset * 4);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.useProgram(program);
    const int = (name: string, value: number) =>
      gl.uniform1i(gl.getUniformLocation(program, name), value);
    const float = (name: string, value: number) =>
      gl.uniform1f(gl.getUniformLocation(program, name), value);
    gl.uniform2f(gl.getUniformLocation(program, 'resolution'), gl.canvas.width, gl.canvas.height);
    int('tipSlot', preset.tip.kind === 'image' ? textureIndex(preset.tip.textureId, 'tip') : -1);
    int(
      'dualTipSlot',
      preset.dualTip?.kind === 'image' ? textureIndex(preset.dualTip.textureId, 'tip') : -1,
    );
    int('grainSlot', preset.grain ? textureIndex(preset.grain.textureId, 'grain') : -1);
    int('grainMode', preset.grain?.mode === 'texturized' ? 1 : 0);
    int('grainBlend', preset.grain?.blend === 'screen' ? 1 : 0);
    int('wetEdges', preset.accumulation === 'wetEdges' ? 1 : 0);
    int('wetMode', wet ? 1 : 0);
    float('wetOpacity', wet ? wet.wetness * opacity : 1);
    int('carriedPaint', 2);
    float('grainScale', preset.grain?.scale ?? 1);
    float('grainContrast', preset.grain?.contrast ?? 1);
    float('hardness', preset.tip.kind === 'round' ? preset.tip.hardness : 0.7);
    if (this.dryContact) {
      const material = this.dryContact.material;
      int('materialKind', material.kind);
      int('contactShape', material.shape);
      float('tooth', material.tooth);
      float('friction', material.friction);
      float('transferGain', material.gain);
      float('strokeSeed', Math.random() * 1024);
    }
    const cachedAtlas = this.physicalDry ? dryAtlasCache.get(gl) : undefined;
    const reuseAtlas =
      cachedAtlas && gl.isTexture(cachedAtlas.tip) && gl.isTexture(cachedAtlas.grain);
    gl.activeTexture(gl.TEXTURE0);
    this.tipTexture = reuseAtlas ? cachedAtlas.tip : uploadAtlas(gl, 'tip', this.physicalDry);
    gl.bindTexture(gl.TEXTURE_2D, this.tipTexture);
    int('tipAtlas', 0);
    gl.activeTexture(gl.TEXTURE1);
    this.grainTexture = reuseAtlas ? cachedAtlas.grain : uploadAtlas(gl, 'grain');
    gl.bindTexture(gl.TEXTURE_2D, this.grainTexture);
    int('grainAtlas', 1);
    if (this.physicalDry && !reuseAtlas)
      dryAtlasCache.set(gl, { tip: this.tipTexture, grain: this.grainTexture });
    int('hasSelection', selection ? 1 : 0);
    int('selectionMask', 6);
    this.selectionTexture = selection ? gl.createTexture()! : null;
    if (this.selectionTexture) {
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, this.selectionTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, selection!);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.wetPaint = wetPaintReservoir
      ? this.setupWetPaint(wetPaintReservoir, layer, opacity, !!selection)
      : null;
    this.wetState = wet && !wetPaintReservoir ? this.setupWet(wet, layer) : null;
  }

  /** Uploads the layer as the live wet surface (premultiplied, bottom-up rows). */
  private uploadSurface(layer: HTMLCanvasElement): {
    texture: WebGLTexture;
    framebuffer: WebGLFramebuffer;
  } {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, layer);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error('Wet brush framebuffer is incomplete');
    return { texture, framebuffer };
  }

  private showSurface(framebuffer: WebGLFramebuffer, dirty?: DirtyRect | null): void {
    const gl = this.gl;
    const x = dirty?.x ?? 0;
    const width = dirty?.width ?? gl.canvas.width;
    const bottom = dirty ? gl.canvas.height - dirty.y - dirty.height : 0;
    const top = dirty ? gl.canvas.height - dirty.y : gl.canvas.height;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(
      x,
      bottom,
      x + width,
      top,
      x,
      bottom,
      x + width,
      top,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST,
    );
  }

  private setupWetPaint(
    reservoirProgram: WebGLProgram,
    layer: HTMLCanvasElement,
    opacity: number,
    hasSelection: boolean,
  ): WetPaintGpuState {
    const gl = this.gl;
    const material = wetPaintMaterial(this.preset);
    const { texture, framebuffer } = this.uploadSurface(layer);
    // Pickup reads the paint that was on the layer before this stroke, never the stroke's
    // own fresh paint, which would otherwise refill the brush as fast as it empties.
    const underpaint = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, underpaint);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 0, 0, gl.canvas.width, gl.canvas.height, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const reservoirs: WebGLTexture[] = [];
    const reservoirFramebuffers: WebGLFramebuffer[] = [];
    let complete = true;
    gl.activeTexture(gl.TEXTURE4);
    for (let i = 0; i < 2; i++) {
      const reservoir = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, reservoir);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA16F,
        BRISTLE_COLUMNS,
        1,
        0,
        gl.RGBA,
        gl.HALF_FLOAT,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const target = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, reservoir, 0);
      reservoirs.push(reservoir);
      reservoirFramebuffers.push(target);
      complete &&= gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }
    const state: WetPaintGpuState = {
      texture,
      framebuffer,
      underpaint,
      reservoirs: reservoirs as [WebGLTexture, WebGLTexture],
      reservoirFramebuffers: reservoirFramebuffers as [WebGLFramebuffer, WebGLFramebuffer],
      current: 0,
      reservoirProgram,
      material,
      reservoirUniforms: {},
      depositUniforms: {},
      angle: 0,
      travel: 0,
      moved: false,
      loaded: false,
    };
    if (!complete) {
      this.disposeWetPaint(state);
      throw new Error('Wet paint reservoir cannot be rendered');
    }
    const seed = Math.random() * 1024;
    for (const name of [
      'reservoir',
      'underpaint',
      'center',
      'across',
      'along',
      'halfWidth',
      'halfThickness',
      'travelStep',
      'pressure',
      'initialize',
      'ink',
      'charge',
      'depletion',
      'pickup',
      'ridge',
      'seed',
    ])
      state.reservoirUniforms[name] = gl.getUniformLocation(reservoirProgram, name);
    for (const name of ['segment', 'nibStart', 'nibEnd', 'travel', 'flow', 'stationary'])
      state.depositUniforms[name] = gl.getUniformLocation(this.program, name);
    const r = state.reservoirUniforms;
    gl.useProgram(reservoirProgram);
    gl.uniform1i(r.reservoir!, 4);
    gl.uniform1i(r.underpaint!, 7);
    gl.uniform3f(r.ink!, this.baseColor[0] / 255, this.baseColor[1] / 255, this.baseColor[2] / 255);
    gl.uniform1f(r.charge!, material.charge);
    gl.uniform1f(r.depletion!, material.depletion);
    gl.uniform1f(r.pickup!, material.pickup);
    gl.uniform1f(r.ridge!, material.ridge);
    gl.uniform1f(r.seed!, seed);
    const program = this.program;
    gl.useProgram(program);
    const location = (name: string) => gl.getUniformLocation(program, name);
    gl.uniform2f(location('resolution'), gl.canvas.width, gl.canvas.height);
    gl.uniform1i(location('reservoir'), 4);
    gl.uniform1i(location('grainAtlas'), 1);
    gl.uniform1i(location('selectionMask'), 6);
    gl.uniform1i(location('hasSelection'), hasSelection ? 1 : 0);
    gl.uniform1i(location('shape'), material.shape);
    gl.uniform1f(location('covering'), material.covering);
    gl.uniform1f(location('fluidity'), material.fluidity);
    gl.uniform1f(location('ridge'), material.ridge);
    gl.uniform1f(location('hardness'), material.hardness);
    gl.uniform1f(location('opacity'), opacity);
    gl.uniform1f(location('seed'), seed);
    this.showSurface(framebuffer);
    return state;
  }

  private disposeWetPaint(state: WetPaintGpuState): void {
    const gl = this.gl;
    gl.deleteTexture(state.texture);
    gl.deleteTexture(state.underpaint);
    state.reservoirs.forEach((texture) => gl.deleteTexture(texture));
    gl.deleteFramebuffer(state.framebuffer);
    state.reservoirFramebuffers.forEach((framebuffer) => gl.deleteFramebuffer(framebuffer));
  }

  private setupWet(params: WetParams, layer: HTMLCanvasElement): WetGpuState {
    const gl = this.gl;
    const { texture: stateTexture, framebuffer } = this.uploadSurface(layer);
    gl.activeTexture(gl.TEXTURE3);
    const centerPixel = pixelTexture(gl);
    const carryTextures: [WebGLTexture, WebGLTexture] = [pixelTexture(gl), pixelTexture(gl)];
    const carryFramebuffers: [WebGLFramebuffer, WebGLFramebuffer] = [
      gl.createFramebuffer()!,
      gl.createFramebuffer()!,
    ];
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, carryFramebuffers[i]!);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        carryTextures[i]!,
        0,
      );
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw new Error('Wet brush carry framebuffer is incomplete');
    }
    const carryProgram = createProgram(gl, carryVertexSource, carryFragmentSource);
    if (!carryProgram) throw new Error('Wet brush carry shader is unavailable');
    gl.useProgram(carryProgram);
    gl.uniform1i(gl.getUniformLocation(carryProgram, 'centerPixel'), 3);
    gl.uniform1i(gl.getUniformLocation(carryProgram, 'previousCarry'), 4);
    gl.uniform3f(
      gl.getUniformLocation(carryProgram, 'wetMix'),
      params.charge,
      params.dilution,
      params.pull,
    );
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(
      0,
      0,
      gl.canvas.width,
      gl.canvas.height,
      0,
      0,
      gl.canvas.width,
      gl.canvas.height,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST,
    );
    return {
      texture: stateTexture,
      framebuffer,
      centerPixel,
      carryTextures,
      carryFramebuffers,
      carryProgram,
      carryIndex: 0,
      inkLocation: gl.getUniformLocation(carryProgram, 'ink'),
    };
  }

  static tryCreate(
    canvas: HTMLCanvasElement,
    preset: BrushPreset,
    size: number,
    color: string,
    mode: 'brush' | 'eraser' | 'smudge',
    layer: HTMLCanvasElement,
    opacity: number,
    selection?: HTMLCanvasElement,
  ): GpuBrushStrokeRenderer | null {
    if (preset.textures && Object.keys(preset.textures).length) return null;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      antialias: false,
      desynchronized: false,
    });
    if (!gl) return null;
    if (gl.isContextLost()) return null;
    const paint = mode === 'brush' && usesWetPaint(preset) ? wetPaintPrograms(gl) : null;
    if (paint) {
      try {
        return new GpuBrushStrokeRenderer(
          gl,
          paint.deposit,
          preset,
          size,
          color,
          mode,
          layer,
          opacity,
          selection,
          paint.reservoir,
        );
      } catch (error) {
        // Without renderable float reservoirs, keep the earlier carried-paint dabs.
        console.warn('Wet paint setup failed', error);
      }
    }
    const physicalDry = mode === 'brush' && usesPhysicalDry(preset);
    const cached = physicalDry ? dryProgramCache.get(gl) : undefined;
    const program =
      cached && gl.isProgram(cached)
        ? cached
        : physicalDry
          ? createProgram(gl, dryVertexSource, dryFragmentSource)
          : createProgram(gl, vertexSource, fragmentSource);
    if (!program) return null;
    if (physicalDry) dryProgramCache.set(gl, program);
    try {
      return new GpuBrushStrokeRenderer(
        gl,
        program,
        preset,
        size,
        color,
        mode,
        layer,
        opacity,
        selection,
        null,
      );
    } catch (error) {
      console.warn('Brush GPU setup failed', error);
      return null;
    }
  }

  paint(dabs: readonly Dab[], final = false): void {
    if (!dabs.length || this.gl.isContextLost()) return;
    this.state.final = final;
    const resolved = resolveDynamicDabs(dabs, this.preset, this.random, this.state, this.size);
    if (!resolved.length) return;
    if (this.wetPaint) {
      this.paintWetPaint(resolved, final);
      return;
    }
    if (this.dryContact) {
      this.paintDry(resolved);
      return;
    }
    this.lastDirty = strokeBounds(resolved, this.gl.canvas.width, this.gl.canvas.height);
    const data = new Float32Array(resolved.length * 10);
    for (let i = 0; i < resolved.length; i++) {
      const dab = resolved[i]!;
      const pigment = jitterColor(this.baseColor, dab);
      const base = i * 10;
      data[base] = dab.x;
      data[base + 1] = dab.y;
      data[base + 2] = dab.diameter;
      data[base + 3] = dab.angle;
      data[base + 4] = dab.roundness;
      data[base + 5] = dab.alpha;
      data[base + 6] = pigment[0] / 255;
      data[base + 7] = pigment[1] / 255;
      data[base + 8] = pigment[2] / 255;
      data[base + 9] = dab.grainDepth;
    }
    const gl = this.gl;
    if (this.wetState) {
      for (let i = 0; i < resolved.length; i++)
        this.paintWetDab(resolved[i]!, data.subarray(i * 10, i * 10 + 10));
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.wetState.framebuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      const dirty = this.lastDirty;
      if (dirty) {
        const bottom = gl.canvas.height - dirty.y - dirty.height;
        const top = gl.canvas.height - dirty.y;
        gl.blitFramebuffer(
          dirty.x,
          bottom,
          dirty.x + dirty.width,
          top,
          dirty.x,
          bottom,
          dirty.x + dirty.width,
          top,
          gl.COLOR_BUFFER_BIT,
          gl.NEAREST,
        );
      }
      gl.flush();
      return;
    }
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, resolved.length);
    gl.flush();
  }

  dispose(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    gl.deleteBuffer(this.instances);
    gl.deleteBuffer(this.corners);
    gl.deleteVertexArray(this.vao);
    if (!this.physicalDry) {
      gl.deleteTexture(this.tipTexture);
      gl.deleteTexture(this.grainTexture);
    }
    if (this.selectionTexture) gl.deleteTexture(this.selectionTexture);
    // Physical dry and wet paint programs are cached per context.
    if (!this.physicalDry && !this.wetPaint) gl.deleteProgram(this.program);
    if (this.wetPaint) this.disposeWetPaint(this.wetPaint);
    const wet = this.wetState;
    if (wet) {
      gl.deleteTexture(wet.texture);
      gl.deleteTexture(wet.centerPixel);
      wet.carryTextures.forEach((texture) => gl.deleteTexture(texture));
      gl.deleteFramebuffer(wet.framebuffer);
      wet.carryFramebuffers.forEach((framebuffer) => gl.deleteFramebuffer(framebuffer));
      gl.deleteProgram(wet.carryProgram);
    }
  }

  private paintDry(dabs: readonly DynamicDab[]): void {
    const contact = this.dryContact!;
    const previous = contact.material.continuous ? contact.previousDab : undefined;
    if (contact.material.continuous) {
      let last = previous ?? dabs[0]!;
      for (const dab of dabs) {
        if (Math.hypot(dab.x - last.x, dab.y - last.y) > 0.001) this.dryHasMotion = true;
        last = dab;
      }
    }
    const stationary = contact.material.continuous && !this.dryHasMotion;
    let previewIndex = -1;
    if (stationary) {
      for (let i = 0; i < dabs.length; i++) if (dabs[i]!.pressure > 0.001) previewIndex = i;
      // Pen-up reports zero pressure. Keep the tap already drawn instead of erasing it.
      if (previewIndex < 0) {
        this.lastDirty = null;
        return;
      }
    }
    this.lastDirty = strokeBounds(
      previous ? [previous, ...dabs] : dabs,
      this.gl.canvas.width,
      this.gl.canvas.height,
    );
    const data = new Float32Array(dabs.length * DRY_INSTANCE_FLOATS);
    for (let i = 0; i < dabs.length; i++) {
      const dab = dabs[i]!;
      const offset = i * DRY_INSTANCE_FLOATS;
      contact.write(dab, data, offset);
      const pigment = jitterColor(this.baseColor, dab);
      data[offset + 20] = pigment[0] / 255;
      data[offset + 21] = pigment[1] / 255;
      data[offset + 22] = pigment[2] / 255;
    }
    const gl = this.gl;
    gl.useProgram(this.program);
    if (!this.dryOriginSet) {
      const first = dabs[0]!;
      gl.uniform2f(gl.getUniformLocation(this.program, 'strokeOrigin'), first.x, first.y);
      this.dryOriginSet = true;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // The pointer-down imprint previews a tap. Replace it once movement begins;
    // integrating the actual path supplies its own ends without rectangular stamps.
    if (this.dryHasPreview) gl.clear(gl.COLOR_BUFFER_BIT);
    let instances = data;
    if (stationary) {
      const offset = previewIndex * DRY_INSTANCE_FLOATS;
      instances = data.subarray(offset, offset + DRY_INSTANCE_FLOATS);
      instances[0] = instances[2]!;
      instances[1] = instances[3]!;
      instances[24] = 1;
      this.dryHasPreview = true;
    } else if (this.dryHasMotion) this.dryHasPreview = false;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instances.length / DRY_INSTANCE_FLOATS);
    gl.flush();
  }

  private paintWetPaint(dabs: readonly DynamicDab[], final: boolean): void {
    const state = this.wetPaint!;
    const gl = this.gl;
    const touched = state.last ? [state.last, ...dabs] : [...dabs];
    for (const dab of dabs) this.wetPaintStep(dab);
    if (final && state.pending) {
      // Finish at the pen-up point even when the last move was shorter than a step.
      const pending = state.pending;
      state.pending = undefined;
      this.wetPaintStep(pending, 0.25);
    }
    if (final && !state.moved && state.last) {
      // A tap: press the loaded brush down once.
      this.wetPaintSegment(
        state.last,
        state.last,
        nibFor(state.last, state.material, this.size / 2),
        true,
      );
      state.moved = true;
    }
    // The ferrule can be wider than a light-pressure dab: bound by the full brush size.
    this.lastDirty = strokeBounds(
      touched.map((dab) => ({ ...dab, diameter: Math.max(dab.diameter, this.size) })),
      gl.canvas.width,
      gl.canvas.height,
    );
    if (this.lastDirty) this.showSurface(state.framebuffer, this.lastDirty);
    gl.flush();
  }

  private wetPaintStep(dab: DynamicDab, minimum?: number): void {
    const state = this.wetPaint!;
    const nib = nibFor(dab, state.material, this.size / 2);
    if (!state.last || !state.lastNib) {
      state.last = dab;
      state.lastNib = nib;
      state.angle = this.preset.tip.kind === 'round' ? this.preset.tip.angle : 0;
      return;
    }
    const step = Math.hypot(dab.x - state.last.x, dab.y - state.last.y);
    // Steps shorter than half the contact add nothing but draw calls.
    if (
      step <
      (minimum ?? Math.max(0.5, Math.min(nib.halfThickness, state.lastNib.halfThickness) * 0.5))
    ) {
      state.pending = dab;
      return;
    }
    state.pending = undefined;
    // In tight turns, split the move so the ferrule rotates in small increments; one long
    // rotating segment leaves a sawtooth along the outside of the curve.
    const target = Math.atan2(dab.y - state.last.y, dab.x - state.last.x) + Math.PI / 2;
    const turn = state.moved
      ? Math.abs(halfTurn(state.angle, target)) *
        (1 - Math.exp(-step / Math.max(1, this.size * 0.35)))
      : 0;
    const pieces = Math.min(16, Math.max(1, Math.ceil(turn / 0.05)));
    const start = state.last;
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces;
      const lerp = (a: number, b: number) => a + (b - a) * t;
      const to: DynamicDab =
        k === pieces
          ? dab
          : {
              ...dab,
              x: lerp(start.x, dab.x),
              y: lerp(start.y, dab.y),
              pressure: lerp(start.pressure, dab.pressure),
              diameter: lerp(start.diameter, dab.diameter),
              alpha: lerp(start.alpha, dab.alpha),
              time: lerp(start.time, dab.time),
            };
      const from = state.last!;
      const toNib = k === pieces ? nib : nibFor(to, state.material, this.size / 2);
      this.wetPaintSegment(from, to, toNib, false, Math.hypot(to.x - from.x, to.y - from.y));
    }
  }

  private wetPaintSegment(
    from: DynamicDab,
    to: DynamicDab,
    nib: Nib,
    stationary: boolean,
    step = 0,
  ): void {
    const state = this.wetPaint!;
    const gl = this.gl;
    const startNib = state.lastNib ?? nib;
    let startAngle = state.angle;
    let angle = state.angle;
    if (!stationary) {
      // The ferrule trails the stroke: its wide edge turns across the motion with a
      // little lag, so strands always streak along the path.
      const target = Math.atan2(to.y - from.y, to.x - from.x) + Math.PI / 2;
      if (!state.moved) startAngle = target;
      const response = state.moved ? 1 - Math.exp(-step / Math.max(1, this.size * 0.35)) : 1;
      angle = startAngle + halfTurn(startAngle, target) * response;
    }
    const pressure = Math.max(0, Math.min(1, to.pressure));
    // 1. Reservoir: bristles deposit, deplete, and pick up the layer's wet paint here.
    const r = state.reservoirUniforms;
    const next = 1 - state.current;
    gl.bindFramebuffer(gl.FRAMEBUFFER, state.reservoirFramebuffers[next]!);
    gl.viewport(0, 0, BRISTLE_COLUMNS, 1);
    gl.disable(gl.BLEND);
    gl.useProgram(state.reservoirProgram);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, state.reservoirs[state.current]!);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, state.underpaint);
    gl.uniform2f(r.center!, to.x, to.y);
    gl.uniform2f(r.across!, Math.cos(angle), Math.sin(angle));
    gl.uniform2f(
      r.along!,
      step > 0 ? (to.x - from.x) / step : -Math.sin(angle),
      step > 0 ? (to.y - from.y) / step : Math.cos(angle),
    );
    gl.uniform1f(r.halfWidth!, nib.halfWidth);
    gl.uniform1f(r.halfThickness!, nib.halfThickness);
    gl.uniform1f(r.travelStep!, step / Math.max(1, 2 * nib.halfThickness));
    gl.uniform1f(r.pressure!, pressure);
    gl.uniform1i(r.initialize!, state.loaded ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    state.current = next;
    state.loaded = true;
    // 2. Deposit: the swept nib lays the updated paint into the layer.
    const d = state.depositUniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.enable(gl.BLEND);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, state.reservoirs[next]!);
    gl.uniform4f(d.segment!, from.x, from.y, to.x, to.y);
    gl.uniform4f(
      d.nibStart!,
      startNib.halfWidth,
      startNib.halfThickness,
      startAngle,
      Math.max(0, Math.min(1, from.pressure)),
    );
    gl.uniform4f(d.nibEnd!, nib.halfWidth, nib.halfThickness, angle, pressure);
    gl.uniform2f(d.travel!, state.travel, state.travel + step);
    gl.uniform1f(d.flow!, to.alpha);
    gl.uniform1i(d.stationary!, stationary ? 1 : 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    state.travel += step;
    state.angle = angle;
    if (!stationary) state.moved = true;
    state.last = to;
    state.lastNib = nib;
  }

  private paintWetDab(dab: DynamicDab, instance: Float32Array): void {
    const wet = this.wetState!;
    const gl = this.gl;
    const x = Math.floor(dab.x),
      y = Math.floor(dab.y);
    if (x < 0 || y < 0 || x >= gl.canvas.width || y >= gl.canvas.height) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, wet.framebuffer);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, wet.centerPixel);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x, gl.canvas.height - y - 1, 1, 1);

    const next = 1 - wet.carryIndex;
    gl.bindFramebuffer(gl.FRAMEBUFFER, wet.carryFramebuffers[next]!);
    gl.viewport(0, 0, 1, 1);
    gl.disable(gl.BLEND);
    gl.useProgram(wet.carryProgram);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, wet.carryTextures[wet.carryIndex]!);
    gl.uniform4f(wet.inkLocation, instance[6]!, instance[7]!, instance[8]!, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    wet.carryIndex = next;

    gl.bindFramebuffer(gl.FRAMEBUFFER, wet.framebuffer);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.enable(gl.BLEND);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, wet.carryTextures[next]!);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, instance, gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
  }
}
