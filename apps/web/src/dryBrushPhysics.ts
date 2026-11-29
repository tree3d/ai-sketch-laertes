import type { BrushPreset } from '@ai-sketch/shared';
import type { DynamicDab } from '@ai-sketch/engine';

export const DRY_INSTANCE_FLOATS = 25;

/** GLSL 2-D hash, shared by the dry and wet brush shaders. */
export const GLSL_HASH = `float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}`;
/** The hash plus smooth value noise built on it. */
export const GLSL_NOISE = `${GLSL_HASH}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
             mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
}`;

/** Watercolor/wet-edge presets retain their approved renderer even without wet metadata. */
export function usesPhysicalDry(preset: BrushPreset): boolean {
  return !preset.wet && preset.category !== 'Watercolor' && preset.accumulation !== 'wetEdges';
}

// These are material coefficients for a reduced contact/transfer model, not a
// particle simulation. Paper relief lives in document space, at native texel size.
export interface DryMaterial {
  kind: number; // 0 ink, 1 graphite, 2 charcoal, 3 bristles, 4 marker, 5 spray, 6 textured
  shape: number; // 0 elliptical contact, 1 worn rectangular contact
  aspect: number;
  tooth: number;
  friction: number;
  depletion: number;
  feed: number;
  gain: number;
  follow: boolean;
  continuous: boolean;
}

export function dryMaterial(preset: BrushPreset): DryMaterial {
  const tip = preset.tip.kind === 'image' ? preset.tip.textureId : '';
  const material: DryMaterial = {
    kind: 0,
    shape: 0,
    aspect: 1,
    tooth: 0.03,
    friction: 0.05,
    depletion: 0.015,
    feed: 0.3,
    gain: 4,
    follow: false,
    continuous: preset.jitter.scatter === 0 && preset.jitter.count === 1,
  };
  if (preset.category === 'Sketching') {
    Object.assign(material, {
      kind: tip === 'charcoal' || tip === 'flat' ? 2 : 1,
      shape: tip === 'charcoal' || tip === 'flat' ? 1 : 0,
      aspect: tip === 'charcoal' ? 0.64 : tip === 'flat' ? 0.38 : 0.72,
      tooth: tip === 'charcoal' ? 0.9 : 0.72,
      friction: 0.8,
      depletion: tip === 'charcoal' ? 0.13 : 0.04,
      feed: 0.035,
      gain: 3.8,
    });
  } else if (tip === 'bristle' || preset.category === 'Painting') {
    Object.assign(material, {
      kind: 3,
      shape: tip === 'bristle' ? 1 : 0,
      aspect: tip === 'bristle' ? 0.66 : 1,
      tooth: 0.65,
      friction: 0.7,
      depletion: 0.28,
      feed: 0.025,
      gain: 4.5,
      follow: tip === 'bristle',
    });
    if (preset.tip.kind === 'round') {
      // Round painting tips (Round Soft/Hard) are smooth paint with their soft/hard
      // profile. Bristle strands here were fixed to the document x axis, since the nib
      // does not follow the stroke, and showed as vertical hairlines (user report 2026-11-09).
      material.kind = 0;
      material.tooth = 0;
      material.depletion = 0.04;
    }
  } else if (preset.category === 'Markers') {
    Object.assign(material, {
      kind: 4,
      shape: 1,
      aspect: tip === 'flat' ? 0.34 : 1,
      tooth: 0.1,
      friction: 0.08,
      depletion: 0.025,
      feed: 0.2,
      gain: 3,
    });
  } else if (preset.category === 'Airbrush') {
    Object.assign(material, {
      kind: 5,
      tooth: 0.08,
      friction: 0,
      depletion: 0,
      feed: 1,
      gain: 1.5,
    });
  } else if (preset.category === 'Texture' || tip) {
    Object.assign(material, {
      kind: 6,
      tooth: 0.6,
      friction: 0.5,
      depletion: 0.05,
      feed: 0.04,
      gain: 3,
    });
  }
  return material;
}

type Contact = {
  dab: DynamicDab;
  radius: number;
  pressure: number;
  angle: number;
  aspect: number;
  load: number;
  distance: number;
  speed: number;
};
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const angularDelta = (from: number, to: number) =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** One lightweight spring/load update per input center; all pixel physics is GLSL. */
export class DryContactState {
  private previous?: Contact;
  private load = 1;
  private distance = 0;

  constructor(
    readonly material: DryMaterial,
    private readonly size: number,
  ) {}

  get previousDab(): DynamicDab | undefined {
    return this.previous?.dab;
  }

  write(dab: DynamicDab, data: Float32Array, offset: number): void {
    const prior = this.previous;
    const step = prior ? Math.hypot(dab.x - prior.dab.x, dab.y - prior.dab.y) : 0;
    const elapsed = prior ? Math.max(1, dab.time - prior.dab.time) : 16;
    const pressure = clamp(dab.pressure);
    const speed = clamp(step / elapsed / Math.max(1, this.size * 0.025), 0, 4);
    const sliding = Math.min(4, step / Math.max(1, this.size));
    // Friction consumes the load; capillary/binder feed recovers it over time.
    const spent = this.material.depletion * sliding * (0.25 + pressure) * this.material.friction;
    const refill = this.material.feed * Math.min(0.1, elapsed / 1000);
    this.load = clamp(this.load * Math.exp(-spent) + (1 - this.load) * refill, 0.12, 1);
    this.distance += step;
    let angle = dab.angle;
    if (this.material.follow && prior && step > 0.001) {
      const target = Math.atan2(dab.y - prior.dab.y, dab.x - prior.dab.x) + Math.PI / 2;
      // Overdamped bristle spring: displacement response is independent of batch size.
      const response = 1 - Math.exp(-step / Math.max(1, this.size * (0.08 + 0.16 * pressure)));
      angle = prior.angle + angularDelta(prior.angle, target) * response;
    } else if (this.material.kind === 1 && dab.altitude < 1.2) {
      angle += dab.azimuth;
    }
    const laydown = this.material.kind === 1 ? 0.72 + 0.28 * Math.cos(dab.altitude) : 1;
    const contact: Contact = {
      dab,
      radius: Math.max(0.5, dab.diameter / 2),
      pressure,
      angle,
      aspect: clamp(
        dab.roundness * this.material.aspect * laydown * (0.8 + 0.2 * pressure),
        0.02,
        1,
      ),
      load: this.load,
      distance: this.distance,
      speed,
    };
    const start = this.material.continuous && prior ? prior : contact;
    this.pack(start, contact, data, offset, this.material.continuous ? 0 : 1);
    this.previous = contact;
  }

  private pack(
    start: Contact,
    contact: Contact,
    data: Float32Array,
    offset: number,
    stationaryExposure: number,
  ): void {
    const dab = contact.dab;
    data.set(
      [
        start.dab.x,
        start.dab.y,
        dab.x,
        dab.y,
        start.radius,
        contact.radius,
        start.pressure,
        contact.pressure,
        start.angle,
        start.angle + angularDelta(start.angle, contact.angle),
        start.aspect,
        contact.aspect,
        start.dab.alpha,
        dab.alpha,
        start.load,
        contact.load,
        start.distance,
        contact.distance,
        start.speed,
        contact.speed,
        0,
        0,
        0,
        dab.grainDepth,
        stationaryExposure,
      ],
      offset,
    );
  }
}

export const dryVertexSource = `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
layout(location=1) in vec4 endpoints;
layout(location=2) in vec4 forces;
layout(location=3) in vec4 orientation;
layout(location=4) in vec4 transport;
layout(location=5) in vec4 path;
layout(location=6) in vec3 pigment;
layout(location=7) in float grainDepth;
layout(location=8) in float stationaryExposure;
uniform vec2 resolution;
out vec2 documentPoint;
flat out vec4 vEndpoints;
flat out vec4 vForces;
flat out vec4 vOrientation;
flat out vec4 vTransport;
flat out vec4 vPath;
flat out vec3 vPigment;
flat out float vGrain;
flat out float vStationaryExposure;
void main() {
  vec2 delta = endpoints.zw-endpoints.xy;
  float span = length(delta);
  if (span > 0.001) {
    vec2 tangent = delta/span;
    vec2 normal = vec2(-tangent.y,tangent.x);
    float extent = max(forces.x,forces.y)+2.0;
    // Conservative swept footprint: fragment geometry supplies the smooth caps
    // and force-varying contact, without triangle folds or shared miter edges.
    documentPoint = mix(endpoints.xy,endpoints.zw,corner.x*0.5+0.5)
      + tangent*corner.x*extent + normal*corner.y*extent;
  } else {
    documentPoint = endpoints.zw+corner*(forces.y+2.0);
  }
  vec2 clip = documentPoint / resolution * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vEndpoints = endpoints; vForces = forces; vOrientation = orientation;
  vTransport = transport; vPath = path; vPigment = pigment; vGrain = grainDepth;
  vStationaryExposure = stationaryExposure;
}`;

export const dryFragmentSource = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 documentPoint;
flat in vec4 vEndpoints;
flat in vec4 vForces;
flat in vec4 vOrientation;
flat in vec4 vTransport;
flat in vec4 vPath;
flat in vec3 vPigment;
flat in float vGrain;
flat in float vStationaryExposure;
uniform sampler2D grainAtlas;
uniform sampler2D tipAtlas;
uniform sampler2D selectionMask;
uniform int grainSlot;
uniform int tipSlot;
uniform int dualTipSlot;
uniform int hasSelection;
uniform int materialKind;
uniform int contactShape;
uniform float grainScale;
uniform float grainContrast;
uniform float hardness;
uniform float tooth;
uniform float friction;
uniform float transferGain;
uniform float strokeSeed;
uniform vec2 strokeOrigin;
out vec4 outColor;
float paper;
float fibers;
float relief;
vec2 pigmentSpace;
vec2 pigmentOffset;

${GLSL_NOISE}
float atlasValue(sampler2D atlas, int slot, vec2 uv) {
  ivec2 p = ivec2(clamp(floor(uv*64.0),0.0,63.0));
  return texelFetch(atlas,ivec2(slot*64+p.x,p.y),0).r;
}
void prepareSurface() {
  vec2 surface = documentPoint;
  if (materialKind == 1 || materialKind == 2) {
    // Broad irregularity breaks the little atlas's repeated paper pattern.
    vec2 warp = vec2(noise(surface*0.009),noise(surface*0.011+vec2(37.0,19.0)))-0.5;
    surface += warp*18.0;
  }
  vec2 paperUv = fract(surface/(64.0*max(0.1,grainScale)));
  paper = atlasValue(grainAtlas,max(0,grainSlot),paperUv);
  paper = clamp((paper-0.5)*grainContrast+0.5,0.0,1.0);
  fibers = noise(documentPoint*vec2(0.48,1.2));
  relief = clamp((1.0-paper)*1.5+fibers*0.32,0.0,1.0);
  pigmentSpace = documentPoint-strokeOrigin;
  pigmentOffset = vec2(strokeSeed*0.173,strokeSeed*0.317);
}
float tipValue(int slot, vec2 uv) {
  // Filter inside one atlas cell: enlarged tips must not expose 64px texel blocks.
  vec2 pixel = vec2(float(slot)*64.0,0.0)+clamp(uv*64.0,vec2(0.5),vec2(63.5));
  return texture(tipAtlas,pixel/vec2(textureSize(tipAtlas,0))).r;
}
vec2 nibPoint(vec2 point, float angle, float aspect) {
  float c=cos(angle), s=sin(angle);
  return vec2(point.x*c+point.y*s,(-point.x*s+point.y*c)/aspect);
}
vec2 axisInterval(float point, float direction, float extent) {
  if (abs(direction) < 0.00001)
    return abs(point) <= extent ? vec2(-1000000.0,1000000.0) : vec2(1.0,-1.0);
  vec2 interval = vec2(point-extent,point+extent)/direction;
  return vec2(min(interval.x,interval.y),max(interval.x,interval.y));
}
vec3 exposureInterval() {
  vec2 delta = vEndpoints.zw-vEndpoints.xy;
  float span = length(delta);
  float t = span > 0.001
    ? clamp(dot(documentPoint-vEndpoints.xy,delta)/(span*span),0.0,1.0) : 1.0;
  float angle = mix(vOrientation.x,vOrientation.y,t);
  float aspect = mix(vOrientation.z,vOrientation.w,t);
  float radius = mix(vForces.x,vForces.y,t);
  vec2 point = nibPoint(documentPoint-vEndpoints.xy,angle,aspect)/radius;
  vec2 direction = nibPoint(delta,angle,aspect)/radius;
  if (contactShape == 1) {
    float scale = sqrt(1.0+aspect*aspect);
    point *= scale; direction *= scale;
  }
  float support = 1.0+max(fwidth(point.x),fwidth(point.y));
  vec2 interval;
  float rate;
  if (contactShape == 1) {
    vec2 x = axisInterval(point.x,direction.x,support);
    vec2 y = axisInterval(point.y,direction.y,support);
    interval = vec2(max(x.x,y.x),min(x.y,y.y));
    rate = max(abs(direction.x),abs(direction.y))*0.5;
  } else {
    float len = length(direction);
    float center = dot(point,direction)/(len*len);
    vec2 lateral = point-direction*center;
    float halfChord = sqrt(max(0.0,support*support-dot(lateral,lateral)))/len;
    interval = vec2(center-halfChord,center+halfChord);
    rate = len*0.5;
  }
  // Integrate only the traveled part of this contact's support, not its entire
  // overlapping envelope. Repeated passes deposit again, adjacent samples do not.
  return vec3(max(0.0,interval.x),min(1.0,interval.y),rate);
}
float contactMass(float t) {
  float radius = mix(vForces.x,vForces.y,t);
  float pressure = mix(vForces.z,vForces.w,t);
  float rotation = mix(vOrientation.x,vOrientation.y,t);
  float aspect = mix(vOrientation.z,vOrientation.w,t);
  float load = mix(vTransport.z,vTransport.w,t);
  float flow = mix(vTransport.x,vTransport.y,t);
  float travel = mix(vPath.x,vPath.y,t);
  float speed = mix(vPath.z,vPath.w,t);
  vec2 point = documentPoint-mix(vEndpoints.xy,vEndpoints.zw,t);
  vec2 q = nibPoint(point,rotation,aspect)/radius;
  if (contactShape == 1) q *= sqrt(1.0+aspect*aspect);
  // Finite contact area: elastic round nib, or a worn solid/chisel/bristle edge.
  float metric = contactShape == 1 ? max(abs(q.x),abs(q.y)) : length(q);
  // Evaluate derivatives before discard, and cover both sides of the silhouette.
  float aa = max(fwidth(metric),1.0/max(radius,1.0));
  float edge = 1.0-smoothstep(1.0-aa,1.0+aa,metric);
  if (edge <= 0.0 || pressure <= 0.001) return 0.0;
  float normalForce = pressure * (contactShape == 1 ? 1.0 : sqrt(max(0.0,1.0-metric*metric)));
  float contact = edge;
  if (materialKind == 0 || materialKind == 3 || materialKind == 5) {
    float core = radius*hardness/(radius+1.0);
    contact *= 1.0-smoothstep(core,1.0,metric);
  }
  float roughness = tooth * (0.65+vGrain*0.7);
  float penetration = 0.1+normalForce*0.85;
  float toothContact = smoothstep(relief*roughness-0.06,relief*roughness+0.1,penetration);
  float deposit = contact * toothContact;
  if (materialKind == 1 || materialKind == 2) {
    // Shear abrasion releases particles; pressure reaches deeper paper pores.
    // Deposited grit belongs to this stroke. Smooth transport changes which
    // particles contact each patch of paper, including a return over earlier paint.
    float phase = travel/160.0;
    float epoch = floor(phase);
    float blend = smoothstep(0.0,1.0,fract(phase));
    vec2 grains = floor(pigmentSpace*1.3)+pigmentOffset;
    float particles = mix(hash(grains+vec2(epoch*17.0,epoch*29.0)),
      hash(grains+vec2((epoch+1.0)*17.0,(epoch+1.0)*29.0)),blend);
    vec2 local = nibPoint(point,rotation,1.0);
    float abrasion = noise(local*0.024+vec2(travel*0.013,travel*0.007)+pigmentOffset);
    // A little free dust settles in pores as passes build up, instead of leaving
    // permanently empty pixels in a canvas-fixed grain mask.
    deposit = contact*mix(toothContact,1.0,pressure*0.07);
    float transfer = smoothstep(0.06,0.88,particles+normalForce*0.5);
    deposit *= mix(transfer,1.0,pressure*0.3);
    if (materialKind == 2) {
      float chips = noise(pigmentSpace*0.075+pigmentOffset+vec2(travel*0.009,0.0));
      deposit *= smoothstep(-0.15,0.4,chips+pressure*0.2);
    }
    deposit *= 0.9+abrasion*0.2;
    deposit *= 0.45+normalForce*0.8+friction*0.12;
  } else if (materialKind == 3) {
    // Stable strand ids across the swept contact. Lateral spring deflection and
    // buckling depend on force and velocity; longitudinal load produces skipping.
    float lane = q.x*radius/max(0.8,1.0+radius*0.009);
    float bend = friction*speed*(1.0-pressure)*0.55;
    lane += bend*sin(travel/max(8.0,radius*0.65)+strokeSeed);
    float strand = floor(lane);
    float stiffness = hash(vec2(strand,strokeSeed));
    float phase = fract(lane+stiffness*0.42);
    float width = mix(0.18,0.48,pressure)*mix(0.55,1.1,stiffness);
    float strandAA = max(0.02,fwidth(lane)*0.65);
    float line = 1.0-smoothstep(width-strandAA,width+strandAA,abs(phase-0.5));
    float skip = noise(vec2(strand*0.71,travel/max(12.0,radius*0.8)+strokeSeed));
    float engaged = smoothstep(0.18-pressure*0.18,0.45-pressure*0.3,skip*load);
    deposit *= mix(0.04,line*engaged,0.92) * (0.4+normalForce*0.6);
    deposit *= mix(1.0,0.3+0.7*paper,tooth*vGrain);
  } else if (materialKind == 4) {
    // Porous felt contact and capillary feed; continuous edges and a saturated core.
    float felt = 0.82+0.18*fibers;
    deposit *= felt * (0.75+normalForce*0.25);
  } else if (materialKind == 5) {
    // Aerosol flux has a Gaussian cross-section and native-resolution particles.
    deposit = exp(-metric*metric*mix(5.5,1.8,hardness))*edge;
    if (tipSlot >= 0) deposit *= 0.35+0.65*hash(floor(documentPoint)+strokeSeed);
  } else if (materialKind == 6) {
    if (tipSlot >= 0) deposit *= tipValue(tipSlot,q*0.5+0.5);
    deposit *= 0.35+0.65*fibers;
  }
  if (dualTipSlot >= 0) deposit *= tipValue(dualTipSlot,q*0.5+0.5);
  float mass = deposit*flow*load*transferGain;
  return max(0.0,mass);
}
void main() {
  prepareSurface();
  float mass;
  if (vStationaryExposure > 0.0) {
    mass = contactMass(1.0)*vStationaryExposure;
  } else {
    if (length(vEndpoints.zw-vEndpoints.xy) < 0.001) discard;
    vec3 interval = exposureInterval();
    float halfSpan = max(0.0,interval.y-interval.x)*0.5;
    float middle = clamp((interval.x+interval.y)*0.5,0.0,1.0);
    // Two-point Gaussian quadrature of material transfer along the contact.
    float offset = halfSpan*0.57735026919;
    mass = halfSpan*interval.z*(contactMass(middle-offset)+contactMass(middle+offset));
  }
  float alpha = 1.0-exp(-mass);
  if (hasSelection == 1) alpha *= texelFetch(selectionMask,ivec2(documentPoint),0).a;
  if (alpha <= 0.0) discard;
  outColor = vec4(vPigment*alpha,alpha);
}`;
