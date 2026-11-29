import { BLEND_MODE_IDS, type BlendMode } from '@ai-sketch/shared/blend-modes';
import { BLEND_GLSL } from './blendGlsl';
import { blendColor } from './blendReference';
import type { DirtyRect } from './strokeBounds';

const nativeModes: Partial<Record<BlendMode, GlobalCompositeOperation>> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  colorDodge: 'color-dodge',
  colorBurn: 'color-burn',
  hardLight: 'hard-light',
  softLight: 'soft-light',
  difference: 'difference',
  exclusion: 'exclusion',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
};

const vertexSource = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;
const fragmentSource = `#version 300 es
precision highp float;
uniform sampler2D u_backdrop;
uniform sampler2D u_source;
uniform int u_mode;
uniform float u_opacity;
out vec4 outColor;
${BLEND_GLSL}
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 b = texelFetch(u_backdrop, pixel, 0);
  vec4 s = texelFetch(u_source, pixel, 0);
  vec4 result = blendPremul(vec4(b.rgb * b.a, b.a), vec4(s.rgb * s.a * u_opacity, s.a * u_opacity), u_mode);
  outColor = vec4(result.rgb / max(result.a, 0.00001), result.a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(shader) ?? 'Blend shader failed');
  return shader;
}

class GpuBlend {
  private readonly canvas = document.createElement('canvas');
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly backdrop: WebGLTexture;
  private readonly source: WebGLTexture;
  private readonly pixels = new Uint8Array(256 * 256 * 4);

  constructor() {
    this.canvas.width = this.canvas.height = 256;
    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    const program = gl.createProgram()!;
    const vs = compile(gl, gl.VERTEX_SHADER, vertexSource);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) ?? 'Blend program failed');
    this.program = program;
    this.backdrop = this.createTexture();
    this.source = this.createTexture();
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'u_backdrop'), 0);
    gl.uniform1i(gl.getUniformLocation(program, 'u_source'), 1);
    gl.bindVertexArray(gl.createVertexArray());
  }

  private createTexture(): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  blend(backdrop: ImageData, source: ImageData, mode: BlendMode, opacity: number): ImageData {
    const gl = this.gl;
    const { width, height } = backdrop;
    this.canvas.width = width;
    this.canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.program);
    const upload = (unit: number, texture: WebGLTexture, image: ImageData) => {
      gl.activeTexture(unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        width,
        height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        image.data,
      );
    };
    upload(gl.TEXTURE0, this.backdrop, backdrop);
    upload(gl.TEXTURE1, this.source, source);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_mode'), BLEND_MODE_IDS[mode]);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_opacity'), opacity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const result = new ImageData(width, height);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    result.data.set(this.pixels.subarray(0, width * height * 4));
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Blend graphics error');
    return result;
  }
}

let gpu: GpuBlend | null | undefined;
export function blendBackend(): 'gpu' | 'cpu' | 'uninitialized' {
  return gpu ? 'gpu' : gpu === null ? 'cpu' : 'uninitialized';
}
function cpuBlend(
  backdrop: ImageData,
  source: ImageData,
  mode: BlendMode,
  opacity: number,
): ImageData {
  const out = new ImageData(backdrop.width, backdrop.height);
  const b = backdrop.data;
  const s = source.data;
  const d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const ba = b[i + 3]! / 255;
    const sa = (s[i + 3]! / 255) * opacity;
    if (!sa) {
      d.set(b.subarray(i, i + 4), i);
      continue;
    }
    const cb = [b[i]! / 255, b[i + 1]! / 255, b[i + 2]! / 255] as const;
    const cs = [s[i]! / 255, s[i + 1]! / 255, s[i + 2]! / 255] as const;
    const blend = blendColor(mode, cb, cs);
    const ao = sa + ba * (1 - sa);
    for (let c = 0; c < 3; c++)
      d[i + c] = Math.round(
        (255 * ((1 - ba) * sa * cs[c]! + ba * sa * blend[c]! + (1 - sa) * ba * cb[c]!)) / ao,
      );
    d[i + 3] = Math.round(ao * 255);
  }
  return out;
}

/** Blend one layer into an opaque document canvas, updating only its dirty tiles. */
export function compositeLayer(
  destination: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  mode: BlendMode,
  opacity: number,
  region: DirtyRect,
): void {
  const native = nativeModes[mode];
  if (native) {
    destination.globalCompositeOperation = native;
    destination.globalAlpha = opacity;
    destination.drawImage(source, 0, 0);
    destination.globalCompositeOperation = 'source-over';
    destination.globalAlpha = 1;
    return;
  }
  if (gpu === undefined) {
    try {
      gpu = new GpuBlend();
    } catch {
      gpu = null;
    }
  }
  const sourceContext = source.getContext('2d');
  const scratch = sourceContext ? null : document.createElement('canvas');
  const endX = Math.min(destination.canvas.width, region.x + region.width);
  const endY = Math.min(destination.canvas.height, region.y + region.height);
  for (let y = Math.max(0, Math.floor(region.y)); y < endY; y += 256)
    for (let x = Math.max(0, Math.floor(region.x)); x < endX; x += 256) {
      const width = Math.min(256, Math.ceil(endX) - x);
      const height = Math.min(256, Math.ceil(endY) - y);
      const below = destination.getImageData(x, y, width, height);
      let above: ImageData;
      if (sourceContext) above = sourceContext.getImageData(x, y, width, height);
      else {
        scratch!.width = width;
        scratch!.height = height;
        const scratchContext = scratch!.getContext('2d')!;
        scratchContext.drawImage(source, x, y, width, height, 0, 0, width, height);
        above = scratchContext.getImageData(0, 0, width, height);
      }
      let result: ImageData;
      try {
        result = gpu
          ? gpu.blend(below, above, mode, opacity)
          : cpuBlend(below, above, mode, opacity);
      } catch {
        gpu = null;
        result = cpuBlend(below, above, mode, opacity);
      }
      destination.putImageData(result, x, y);
    }
}
