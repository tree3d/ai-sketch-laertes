import type { BrushPreset } from '@ai-sketch/shared';
import type { DynamicDab } from '@ai-sketch/engine';
import { GLSL_HASH, GLSL_NOISE } from './dryBrushPhysics';

/**
 * Loaded-brush paint (gouache, oil) as a continuous bristle contact, after the
 * bidirectional transfer model of Baxter et al. (IMPaSTo, 2004) and the per-bristle
 * pickup maps of Chu et al. (2010), reduced to a 1-D reservoir across the brush:
 *
 * - Each bristle column carries its own paint colour and load (an RGBA16F texel).
 * - Moving the brush, every column deposits its paint and loses load, and picks up
 *   wet paint already on the layer, so colours drag and mix along the stroke.
 * - Deposit is integrated over the swept nib (like the dry brushes), so there are
 *   no dab stamps and the result does not depend on spacing or frame batching.
 * - Bristle streaks run along the stroke because the nib follows its direction;
 *   as the load runs out, strands skip and the stroke breaks into dry brush.
 * - Thick (oil) paint gets a baked furrow/ridge shading; there is no height map.
 */
export const BRISTLE_COLUMNS = 64;

/** Loaded-brush presets: wet, but not watercolor washes or smudge blenders. */
export function usesWetPaint(preset: BrushPreset): boolean {
  return (
    !!preset.wet &&
    !preset.smudge &&
    preset.category !== 'Watercolor' &&
    preset.accumulation !== 'wetEdges' &&
    !(preset.textures && Object.keys(preset.textures).length)
  );
}

export interface WetPaintMaterial {
  shape: number; // 0 round (elliptical) ferrule, 1 flat ferrule
  aspect: number; // nib thickness / width
  hardness: number;
  covering: number; // optical density of one full pass of a loaded brush
  depletion: number; // load spent per nib thickness traveled
  pickup: number; // wet paint picked up per nib thickness traveled
  fluidity: number; // paint flowing between the bristles while loaded
  ridge: number; // impasto furrow/ridge shading of thick paint
  charge: number;
}

export function wetPaintMaterial(preset: BrushPreset): WetPaintMaterial {
  const wet = preset.wet!;
  const flat = preset.tip.kind === 'image' && preset.tip.textureId === 'flat';
  // Paint body: a full, undiluted charge is thick (oil); thinner paint lies flat (gouache).
  const body = wet.charge * (1 - wet.dilution);
  return {
    shape: flat ? 1 : 0,
    aspect: flat ? 0.3 : preset.tip.kind === 'round' ? Math.max(0.2, preset.tip.roundness) : 1,
    hardness: preset.tip.kind === 'round' ? preset.tip.hardness : 0.85,
    // Body colour (gouache, oil) covers in one loaded pass; dilution makes it translucent.
    covering: 2 + 5 * (1 - wet.dilution),
    depletion: 0.003 + 0.03 * (1 - wet.charge),
    // Layer paint is a thin film next to a loaded brush: it tints the load gradually.
    pickup: wet.pull * 0.15,
    // Fluid paint flows between bristles, and thick paint closes the gaps too; only a
    // drying brush opens them. Thick paint shows its streaks as ridges instead.
    fluidity: 0.55 + 0.45 * Math.max(wet.wetness, body),
    ridge: body * 0.12,
    charge: wet.charge,
  };
}

export type Nib = { halfWidth: number; halfThickness: number };

/**
 * The ferrule fixes a flat brush's width: light pressure narrows the contact a little
 * (only the tips touch), but never to the pressure-scaled point of a round dab.
 */
export function nibFor(dab: DynamicDab, material: WetPaintMaterial, ferrule: number): Nib {
  const pressure = Math.max(0, Math.min(1, dab.pressure));
  const radius = Math.max(0.5, dab.diameter / 2, ferrule * (0.6 + 0.4 * pressure));
  // Pressing splays the bristles: wider and, more so, longer contact.
  const halfWidth = radius * (0.72 + 0.28 * pressure);
  const halfThickness = Math.max(
    0.75,
    material.shape === 1
      ? radius * material.aspect * (0.55 + 0.6 * pressure)
      : halfWidth * material.aspect,
  );
  return { halfWidth, halfThickness };
}

/** Shortest turn for a nib that is symmetric under a half rotation. */
export const halfTurn = (from: number, to: number) => {
  const d = to - from;
  return Math.atan2(Math.sin(2 * d), Math.cos(2 * d)) / 2;
};

const fullScreenVertex = `#version 300 es
void main() {
  vec2 positions[3] = vec2[3](vec2(-1.0,-1.0),vec2(3.0,-1.0),vec2(-1.0,3.0));
  gl_Position = vec4(positions[gl_VertexID], 0.0, 1.0);
}`;
export const reservoirVertexSource = fullScreenVertex;

/** One texel per bristle column: deposit spends load, pickup mixes in the layer's wet paint. */
export const reservoirFragmentSource = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D reservoir;
uniform sampler2D underpaint;
uniform vec2 center;
uniform vec2 across;
uniform vec2 along;
uniform float halfWidth;
uniform float halfThickness;
uniform float travelStep;
uniform float pressure;
uniform int initialize;
uniform vec3 ink;
uniform float charge;
uniform float depletion;
uniform float pickup;
uniform float ridge;
uniform float seed;
out vec4 nextPaint;
${GLSL_HASH}
vec4 layerPaint(vec2 p) {
  ivec2 size = textureSize(underpaint, 0);
  ivec2 q = ivec2(clamp(floor(p), vec2(0.0), vec2(size) - 1.0));
  return texelFetch(underpaint, ivec2(q.x, size.y - 1 - q.y), 0);
}
void main() {
  float column = floor(gl_FragCoord.x);
  float s = column / ${BRISTLE_COLUMNS - 1}.0 * 2.0 - 1.0;
  vec2 p = center + across * s * halfWidth;
  vec4 under = (layerPaint(p) + layerPaint(p + along * halfThickness * 0.6)
    + layerPaint(p - along * halfThickness * 0.6)) / 3.0;
  vec4 brush;
  if (initialize == 1) {
    // A freshly loaded brush: slightly uneven paint between bristle groups.
    float tint = 1.0 + (hash(vec2(column, seed)) - 0.5) * ridge * 0.6;
    brush = vec4(clamp(ink * tint, 0.0, 1.0),
      (0.75 + 0.25 * charge) * (0.92 + 0.08 * hash(vec2(seed, column))));
  } else {
    brush = texelFetch(reservoir, ivec2(int(column), 0), 0);
  }
  float contact = min(1.0, pressure * 2.0);
  float load = brush.a * exp(-depletion * travelStep * (0.4 + 0.6 * pressure));
  float taken = (1.0 - exp(-pickup * travelStep)) * under.a * contact;
  vec3 picked = under.a > 0.0 ? under.rgb / under.a : brush.rgb;
  float total = load + taken;
  vec3 color = total > 0.0001 ? (brush.rgb * load + picked * taken) / total : brush.rgb;
  nextPaint = vec4(color, min(1.0, total));
}`;

export const depositVertexSource = `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
uniform vec2 resolution;
uniform vec4 segment;
uniform vec4 nibStart;
uniform vec4 nibEnd;
out vec2 documentPoint;
void main() {
  vec2 delta = segment.zw - segment.xy;
  float span = length(delta);
  float extent = max(max(nibStart.x, nibStart.y), max(nibEnd.x, nibEnd.y)) + 2.0;
  if (span > 0.001) {
    vec2 tangent = delta / span;
    vec2 normal = vec2(-tangent.y, tangent.x);
    documentPoint = mix(segment.xy, segment.zw, corner.x * 0.5 + 0.5)
      + tangent * corner.x * extent + normal * corner.y * extent;
  } else {
    documentPoint = segment.zw + corner * extent;
  }
  vec2 clip = documentPoint / resolution * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

/** Paint laid by the swept nib over one segment, mixed into the layer (premultiplied lerp). */
export const depositFragmentSource = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 documentPoint;
uniform vec4 segment;
uniform vec4 nibStart; // half width, half thickness, angle, pressure
uniform vec4 nibEnd;
uniform vec2 travel;
uniform float flow;
uniform int stationary;
uniform sampler2D reservoir;
uniform sampler2D grainAtlas;
uniform sampler2D selectionMask;
uniform int hasSelection;
uniform int shape;
uniform float covering;
uniform float fluidity;
uniform float ridge;
uniform float hardness;
uniform float opacity;
uniform float seed;
out vec4 outColor;
${GLSL_NOISE}
vec2 nibPoint(vec2 p, float angle, vec2 halfSize) {
  float c = cos(angle), s = sin(angle);
  return vec2(p.x*c + p.y*s, -p.x*s + p.y*c) / halfSize;
}
vec2 axisInterval(float point, float direction, float extent) {
  if (abs(direction) < 0.00001)
    return abs(point) <= extent ? vec2(-1000000.0, 1000000.0) : vec2(1.0, -1.0);
  vec2 interval = vec2(point - extent, point + extent) / direction;
  return vec2(min(interval.x, interval.y), max(interval.x, interval.y));
}
void main() {
  vec2 delta = segment.zw - segment.xy;
  float span = length(delta);
  float along = span > 0.001
    ? clamp(dot(documentPoint - segment.xy, delta) / (span*span), 0.0, 1.0) : 1.0;
  vec4 nib = stationary == 1 ? nibEnd : mix(nibStart, nibEnd, along);
  vec2 point = nibPoint(documentPoint - (stationary == 1 ? segment.zw : segment.xy), nib.z, nib.xy);
  float support = 1.0 + max(fwidth(point.x), fwidth(point.y));
  vec2 rel;
  float exposure;
  float t = 1.0;
  if (stationary == 1) {
    if (max(abs(point.x), abs(point.y)) > support || (shape == 0 && length(point) > support)) discard;
    rel = point;
    exposure = 1.0;
  } else {
    vec2 direction = nibPoint(delta, nib.z, nib.xy);
    vec2 interval;
    float rate;
    if (shape == 1) {
      vec2 x = axisInterval(point.x, direction.x, support);
      vec2 y = axisInterval(point.y, direction.y, support);
      interval = vec2(max(x.x, y.x), min(x.y, y.y));
      rate = max(abs(direction.x), abs(direction.y)) * 0.5;
    } else {
      float len = length(direction);
      float middle = dot(point, direction) / (len*len);
      vec2 lateral = point - direction * middle;
      float halfChord = sqrt(max(0.0, support*support - dot(lateral, lateral))) / len;
      interval = vec2(middle - halfChord, middle + halfChord);
      rate = len * 0.5;
    }
    // Only the traveled part of this segment: adjacent segments never deposit twice.
    float t0 = max(0.0, interval.x), t1 = min(1.0, interval.y);
    if (t1 <= t0) discard;
    t = (t0 + t1) * 0.5;
    exposure = (t1 - t0) * rate;
    rel = point - direction * t;
  }
  float pressure = stationary == 1 ? nibEnd.w : mix(nibStart.w, nibEnd.w, t);
  float halfWidth = nib.x;
  float travelled = mix(travel.x, travel.y, t);

  // Bristle strands across the ferrule; the nib follows the stroke, so they streak along it.
  float widthPx = 2.0 * halfWidth;
  float strandPx = clamp(widthPx / 24.0, 1.4, 10.0);
  float lane = (rel.x * 0.5 + 0.5) * widthPx / strandPx;
  float strand = floor(lane);
  float stiffness = hash(vec2(strand, seed));
  float spread = hash(vec2(strand + 17.0, seed * 1.37));
  float phase = fract(lane) - 0.5;
  float laneAA = max(0.02, fwidth(lane) * 0.7);
  float strandWidth = mix(0.28, 0.46, pressure) * mix(0.7, 1.1, stiffness);
  float line = 1.0 - smoothstep(strandWidth - laneAA, strandWidth + laneAA, abs(phase));

  vec4 brush = texture(reservoir, vec2((0.5 + (rel.x*0.5 + 0.5) * ${BRISTLE_COLUMNS - 1}.0) / ${BRISTLE_COLUMNS}.0, 0.5));
  float load = brush.a;

  // Outer bristles splay unevenly instead of a cut edge.
  float edgeAA = max(0.01, fwidth(rel.x));
  float side = 1.0 - smoothstep(0.8 + 0.15*spread - edgeAA, 1.0 + edgeAA, abs(rel.x));
  if (shape == 0) {
    float core = hardness * halfWidth / (halfWidth + 1.0);
    side *= 1.0 - smoothstep(core, 1.0, length(rel));
  } else if (stationary == 1) {
    float vAA = max(0.01, fwidth(rel.y));
    side *= 1.0 - smoothstep(1.0 - vAA, 1.0 + vAA, abs(rel.y));
  }

  // Dry brush: as a strand's paint runs out it skips, catching the paper tooth first.
  // Paper tooth at two scales; kept weak so gaps follow the strands, not salt-like pores.
  float paper = 0.5 * texelFetch(grainAtlas, ivec2(fract(documentPoint / 64.0) * 64.0), 0).r
    + 0.5 * (0.65 + 0.35 * noise(documentPoint * 0.45));
  float skip = noise(vec2(strand * 0.613 + seed, travelled / max(6.0, 2.4 * nib.y)));
  float dryness = 1.0 - load;
  float threshold = dryness * dryness * 1.15 - 0.15 + (1.0 - pressure) * 0.1;
  float engaged = smoothstep(threshold - 0.08, threshold + 0.08,
    skip * 0.7 + spread * 0.3 + (paper - 0.82) * 0.6);
  float fill = fluidity * smoothstep(0.2, 0.75, load);
  float coverage = engaged * mix(line, 1.0, fill) * side;
  float mass = covering * exposure * flow * coverage * (0.35 + 0.65 * load)
    * smoothstep(0.0, 0.08, pressure);
  float alpha = (1.0 - exp(-mass)) * opacity;
  if (hasSelection == 1) alpha *= texelFetch(selectionMask, ivec2(documentPoint), 0).a;
  if (alpha <= 0.0) discard;

  // Thick paint: strand-to-strand value variation, furrows, and light from the upper left.
  // Paint clumps several strands into one ridge, of uneven height.
  // Ridges vary in width across the brush and swell or fade along the stroke.
  float ridgeLane = lane / 2.7 + noise(vec2(lane * 0.12, seed)) * 1.4;
  float ridgePhase = fract(ridgeLane) - 0.5;
  float ridgeId = floor(ridgeLane);
  float relief = ridge * (0.4 + 0.6 * load) * mix(0.4, 1.25, hash(vec2(ridgeId, seed + 3.0)))
    * (0.45 + 0.75 * noise(vec2(ridgeId * 1.7 + seed, travelled / max(8.0, nib.y * 7.0))));
  float bump = 0.5 + 0.5 * cos(6.2831853 * ridgePhase);
  vec2 acrossDoc = vec2(cos(nib.z), sin(nib.z));
  float lit = sin(6.2831853 * ridgePhase) * dot(acrossDoc, normalize(vec2(-0.6, -0.8)));
  vec3 color = brush.rgb * (1.0 + (stiffness - 0.5) * relief * 0.5);
  color = color * (1.0 - relief * 0.5 * (1.0 - bump)) + relief * 0.6 * lit;
  color = clamp(color, 0.0, 1.0);
  outColor = vec4(color * alpha, alpha);
}`;
