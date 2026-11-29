/**
 * CPU blend formulas. Everything is un-premultiplied
 * 0–1 except {@link compositePremul}, which uses premultiplied RGBA8.
 *
 * The separable modes and the non-separable HSL modes follow the W3C
 * "Compositing and Blending Level 1" specification:
 *   https://www.w3.org/TR/compositing-1/#blending
 * The Photoshop-only modes (linearBurn, linearDodge, darkerColor, lighterColor,
 * vividLight, linearLight, pinLight, hardMix, subtract, divide) follow the
 * standard Photoshop definitions, documented inline.
 */

import type { BlendMode } from '@ai-sketch/shared/blend-modes';
type Rgba8 = readonly [number, number, number, number];

/** A separable (per-channel) blend mode: every pixel mode except the whole-colour
 * and non-separable ones. */
export type SeparableBlendMode = Exclude<
  BlendMode,
  'darkerColor' | 'lighterColor' | 'hue' | 'saturation' | 'color' | 'luminosity' | 'passThrough'
>;

/** An un-premultiplied RGB colour, 0–1 per channel. */
type Rgb = readonly [number, number, number];

// ---------------------------------------------------------------------------
// Non-separable (HSL) helpers — W3C compositing-1, § "Non-separable blend modes".
// ---------------------------------------------------------------------------

/** Luminance: 0.3·R + 0.59·G + 0.11·B (W3C). */
export function lum(c: Rgb): number {
  return 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
}

/**
 * Clamps each channel back into [0,1] while keeping luminance constant.
 * `l > n` / `x > l` guard the degenerate all-equal channel case so the
 * divisions by (L − n) and (x − L) never produce 0/0.
 */
export function clipColor(c: Rgb): Rgb {
  const l = lum(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let [r, g, b] = c;
  if (n < 0 && l > n) {
    r = l + ((r - l) * l) / (l - n);
    g = l + ((g - l) * l) / (l - n);
    b = l + ((b - l) * l) / (l - n);
  }
  if (x > 1 && x > l) {
    r = l + ((r - l) * (1 - l)) / (x - l);
    g = l + ((g - l) * (1 - l)) / (x - l);
    b = l + ((b - l) * (1 - l)) / (x - l);
  }
  return [r, g, b];
}

/** Sets the luminance to `l` without changing hue/saturation. */
export function setLum(c: Rgb, l: number): Rgb {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
}

/** Saturation: max − min of the channels. */
export function sat(c: Rgb): number {
  return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
}

/**
 * Sets the saturation to `s`. W3C's named-min/mid/max pseudocode is the linear
 * map (c − min)·s/(max − min); a zero range (grey) yields zero saturation (black).
 */
export function setSat(c: Rgb, s: number): Rgb {
  const cmin = Math.min(c[0], c[1], c[2]);
  const cmax = Math.max(c[0], c[1], c[2]);
  const range = cmax - cmin;
  if (range <= 0) return [0, 0, 0];
  return [((c[0] - cmin) * s) / range, ((c[1] - cmin) * s) / range, ((c[2] - cmin) * s) / range];
}

// ---------------------------------------------------------------------------
// Separable blend modes (per channel).
// ---------------------------------------------------------------------------

/**
 * Blends one channel for a separable mode. `cb` is the backdrop, `cs` the
 * source, both 0–1. For the non-separable/whole-colour modes use {@link blendColor}.
 */
export function blendChannel(mode: SeparableBlendMode, cb: number, cs: number): number {
  switch (mode) {
    case 'normal':
      return cs;
    case 'multiply':
      return cb * cs;
    case 'screen':
      return cb + cs - cb * cs;
    case 'overlay':
      // HardLight with the arguments swapped (W3C): threshold on the backdrop.
      return cb <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'darken':
      return Math.min(cb, cs);
    case 'lighten':
      return Math.max(cb, cs);
    case 'colorDodge':
      // W3C: Cb == 0 → 0; Cs == 1 → 1; else min(1, Cb / (1 − Cs)).
      if (cb <= 0) return 0;
      if (cs >= 1) return 1;
      return Math.min(1, cb / (1 - cs));
    case 'colorBurn':
      // W3C: Cb == 1 → 1; Cs == 0 → 0; else 1 − min(1, (1 − Cb) / Cs).
      if (cb >= 1) return 1;
      if (cs <= 0) return 0;
      return 1 - Math.min(1, (1 - cb) / cs);
    case 'linearBurn':
      // Photoshop Linear Burn: Cb + Cs − 1, floored at 0.
      return Math.max(cb + cs - 1, 0);
    case 'linearDodge':
      // Photoshop Linear Dodge (Add): Cb + Cs, capped at 1.
      return Math.min(cb + cs, 1);
    case 'hardLight':
      // W3C: Multiply if Cs ≤ 0.5, Screen otherwise.
      return cs <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'softLight':
      // W3C soft-light (not the Photoshop variant). Non-commutative.
      if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
      {
        const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
        return cb + (2 * cs - 1) * (d - cb);
      }
    case 'vividLight':
      // Photoshop Vivid Light: ColorBurn with 2·Cs below 0.5, ColorDodge with 2·Cs−1 above.
      return cs <= 0.5
        ? blendChannel('colorBurn', cb, 2 * cs)
        : blendChannel('colorDodge', cb, 2 * (cs - 0.5));
    case 'linearLight':
      // Photoshop Linear Light: Cb + 2·Cs − 1, clamped (burn below 0.5, dodge above).
      return Math.min(Math.max(cb + 2 * cs - 1, 0), 1);
    case 'pinLight':
      // Photoshop Pin Light: Darken with 2·Cs below 0.5, Lighten with 2·Cs−1 above.
      return cs <= 0.5 ? Math.min(cb, 2 * cs) : Math.max(cb, 2 * cs - 1);
    case 'hardMix':
      // Photoshop Hard Mix: 1 if Cb + Cs ≥ 1, else 0.
      return cb + cs < 1 ? 0 : 1;
    case 'difference':
      return Math.abs(cb - cs);
    case 'exclusion':
      return cb + cs - 2 * cb * cs;
    case 'subtract':
      // Photoshop Subtract: Cb − Cs, floored at 0.
      return Math.max(cb - cs, 0);
    case 'divide':
      // Photoshop Divide: Cb / Cs clamped to 1; Cs == 0 clamps to 1 (white).
      return cs <= 0 ? 1 : Math.min(cb / cs, 1);
    default: {
      // Unreachable for a well-typed caller; guards against a stray cast.
      const _exhaustive: never = mode;
      throw new Error(`blendChannel: mode "${String(_exhaustive)}" is not separable`);
    }
  }
}

// ---------------------------------------------------------------------------
// Whole-colour and non-separable dispatch.
// ---------------------------------------------------------------------------

/** The full-colour blend result, un-premultiplied 0–1, for any pixel mode. */
export function blendColor(mode: BlendMode, cb: Rgb, cs: Rgb): Rgb {
  switch (mode) {
    case 'darkerColor':
      // Photoshop Darker Color: the whole colour with the lower channel sum.
      return cs[0] + cs[1] + cs[2] < cb[0] + cb[1] + cb[2] ? cs : cb;
    case 'lighterColor':
      // Photoshop Lighter Color: the whole colour with the higher channel sum.
      return cs[0] + cs[1] + cs[2] > cb[0] + cb[1] + cb[2] ? cs : cb;
    case 'hue':
      // W3C: SetLum(SetSat(Cs, Sat(Cb)), Lum(Cb)).
      return setLum(setSat(cs, sat(cb)), lum(cb));
    case 'saturation':
      // W3C: SetLum(SetSat(Cb, Sat(Cs)), Lum(Cb)).
      return setLum(setSat(cb, sat(cs)), lum(cb));
    case 'color':
      // W3C: SetLum(Cs, Lum(Cb)).
      return setLum(cs, lum(cb));
    case 'luminosity':
      // W3C: SetLum(Cb, Lum(Cs)).
      return setLum(cb, lum(cs));
    case 'passThrough':
      // Groups-only: there is no pixel blend for pass-through.
      throw new Error('blendColor: passThrough has no pixel blend');
    default:
      return [
        blendChannel(mode, cb[0], cs[0]),
        blendChannel(mode, cb[1], cs[1]),
        blendChannel(mode, cb[2], cs[2]),
      ];
  }
}

// ---------------------------------------------------------------------------
// Premultiplied RGBA8 composition.
// ---------------------------------------------------------------------------

/**
 * Blends and composites a premultiplied RGBA8 source over a premultiplied RGBA8
 * backdrop using the W3C general blending formula, then source-over:
 *
 *   B = B(Cb, Cs)                       (the mode's blend, un-premultiplied)
 *   Cs' = (1 − αb)·Cs + αb·B            (general blending)
 *   Co_pm = αs·Cs' + (1 − αs)·Cb_pm     (source-over, premultiplied)
 *   αo = αs + αb·(1 − αs)
 *
 * Edge cases:
 *   - αs = 0 (source fully transparent) → the backdrop is unchanged.
 *   - αb = 0 (backdrop fully transparent) → the source is returned (Cb is
 *     undefined, but the formula reduces to Cs' = Cs).
 *   - `sourceOpacity` scales the source's premultiplied colour *and* its alpha
 *     (the un-premultiplied source colour is unaffected, as it must be).
 *   - Division-by-zero in colorDodge/colorBurn/divide is handled by the mode
 *     formulas above (guarded before the division).
 *
 * Inputs must be valid premultiplied RGBA8 (RGB ≤ A). The result is rounded to
 * the nearest premultiplied RGBA8 byte, matching the GPU's 8-bit write.
 */
export function compositePremul(
  mode: BlendMode,
  backdrop: Rgba8,
  source: Rgba8,
  sourceOpacity = 1,
): Rgba8 {
  const ab = backdrop[3] / 255;
  const as = (source[3] / 255) * sourceOpacity;

  // Fully transparent source: nothing to blend — backdrop is unchanged.
  if (as <= 0) return [backdrop[0], backdrop[1], backdrop[2], backdrop[3]];

  // Premultiplied colours in 0–1 (source scaled by layer opacity).
  const bp: Rgb = [backdrop[0] / 255, backdrop[1] / 255, backdrop[2] / 255];
  const sp: Rgb = [
    (source[0] / 255) * sourceOpacity,
    (source[1] / 255) * sourceOpacity,
    (source[2] / 255) * sourceOpacity,
  ];

  // Un-premultiply. When αb = 0 the backdrop colour is unused (the general
  // formula reduces to Cs' = Cs), so a zero fallback is safe.
  const cb: Rgb = ab > 0 ? [bp[0] / ab, bp[1] / ab, bp[2] / ab] : [0, 0, 0];
  const cs: Rgb = as > 0 ? [sp[0] / as, sp[1] / as, sp[2] / as] : [0, 0, 0];

  const b = blendColor(mode, cb, cs);

  // W3C general formula + source-over, computed directly in premultiplied space:
  //   Co_pm = (1 − αb)·Cs_pm + αs·αb·B + (1 − αs)·Cb_pm
  const out: Rgb = [
    (1 - ab) * sp[0] + as * ab * b[0] + (1 - as) * bp[0],
    (1 - ab) * sp[1] + as * ab * b[1] + (1 - as) * bp[1],
    (1 - ab) * sp[2] + as * ab * b[2] + (1 - as) * bp[2],
  ];
  const ao = as + ab * (1 - as);

  return [
    Math.round(out[0] * 255),
    Math.round(out[1] * 255),
    Math.round(out[2] * 255),
    Math.round(ao * 255),
  ];
}
