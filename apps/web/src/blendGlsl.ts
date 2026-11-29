/** GLSL formulas. Inputs and outputs are premultiplied RGBA. */

export const BLEND_GLSL = `
// Blend formulas mirror blendReference.ts.

float ps_lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }

vec3 ps_clipColor(vec3 c) {
  float l = ps_lum(c);
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  if (n < 0.0 && l > n) c = l + ((c - l) * l) / (l - n);
  if (x > 1.0 && x > l) c = l + ((c - l) * (1.0 - l)) / (x - l);
  return c;
}

vec3 ps_setLum(vec3 c, float l) { return ps_clipColor(c + (l - ps_lum(c))); }

float ps_sat(vec3 c) { return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b); }

vec3 ps_setSat(vec3 c, float s) {
  float cmin = min(min(c.r, c.g), c.b);
  float cmax = max(max(c.r, c.g), c.b);
  float range = cmax - cmin;
  if (range <= 0.0) return vec3(0.0);
  return (c - vec3(cmin)) * (s / range);
}

// colorDodge: Cb == 0 -> 0; Cs >= 1 -> 1; else min(1, Cb / (1 - Cs)).
vec3 ps_colorDodge(vec3 cb, vec3 cs) {
  vec3 d = min(vec3(1.0), cb / max(1.0 - cs, vec3(1e-8)));
  d = mix(d, vec3(1.0), step(vec3(1.0), cs)); // Cs >= 1 -> 1
  d = mix(d, vec3(0.0), step(cb, vec3(0.0))); // Cb <= 0 -> 0 (overrides)
  return d;
}

// colorBurn: Cb >= 1 -> 1; Cs <= 0 -> 0; else 1 - min(1, (1 - Cb) / Cs).
vec3 ps_colorBurn(vec3 cb, vec3 cs) {
  vec3 d = vec3(1.0) - min(vec3(1.0), (1.0 - cb) / max(cs, vec3(1e-8)));
  d = mix(d, vec3(0.0), step(cs, vec3(0.0))); // Cs <= 0 -> 0
  d = mix(d, vec3(1.0), step(vec3(1.0), cb)); // Cb >= 1 -> 1 (overrides)
  return d;
}

// W3C soft-light (non-commutative). D() switches at Cb = 0.25; both branches = 0.5 there.
vec3 ps_softLight(vec3 cb, vec3 cs) {
  vec3 dark = cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb);
  vec3 d = mix(((16.0 * cb - 12.0) * cb + 4.0) * cb, sqrt(cb), step(vec3(0.25), cb));
  vec3 light = cb + (2.0 * cs - 1.0) * (d - cb);
  return mix(dark, light, step(vec3(0.5), cs));
}

// Photoshop Vivid Light: ColorBurn with 2*Cs below 0.5, ColorDodge with 2*Cs-1 above.
vec3 ps_vividLight(vec3 cb, vec3 cs) {
  return mix(ps_colorBurn(cb, 2.0 * cs), ps_colorDodge(cb, 2.0 * cs - 1.0), step(vec3(0.5), cs));
}

// Photoshop Divide: Cb / Cs clamped to 1; Cs <= 0 -> 1.
vec3 ps_divide(vec3 cb, vec3 cs) {
  vec3 isZero = step(cs, vec3(0.0));
  vec3 d = min(cb / (cs + isZero), vec3(1.0));
  return mix(d, vec3(1.0), isZero);
}

vec3 ps_blendColor(vec3 cb, vec3 cs, int mode) {
  if (mode == 1) return cb * cs;                                          // multiply
  if (mode == 2) return cb + cs - cb * cs;                                // screen
  if (mode == 3) return mix(2.0 * cb * cs, 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs), step(vec3(0.5), cb)); // overlay
  if (mode == 4) return min(cb, cs);                                      // darken
  if (mode == 5) return max(cb, cs);                                      // lighten
  if (mode == 6) return ps_colorDodge(cb, cs);                            // colorDodge
  if (mode == 7) return ps_colorBurn(cb, cs);                             // colorBurn
  if (mode == 8) return max(cb + cs - 1.0, 0.0);                          // linearBurn
  if (mode == 9) return min(cb + cs, 1.0);                                // linearDodge
  if (mode == 10) return (cs.r + cs.g + cs.b < cb.r + cb.g + cb.b) ? cs : cb; // darkerColor
  if (mode == 11) return (cs.r + cs.g + cs.b > cb.r + cb.g + cb.b) ? cs : cb; // lighterColor
  if (mode == 12) return mix(2.0 * cb * cs, 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs), step(vec3(0.5), cs)); // hardLight
  if (mode == 13) return ps_softLight(cb, cs);                            // softLight
  if (mode == 14) return ps_vividLight(cb, cs);                           // vividLight
  if (mode == 15) return clamp(cb + 2.0 * cs - 1.0, 0.0, 1.0);            // linearLight
  if (mode == 16) return mix(min(cb, 2.0 * cs), max(cb, 2.0 * cs - 1.0), step(vec3(0.5), cs)); // pinLight
  if (mode == 17) return step(1.0, cb + cs);                              // hardMix
  if (mode == 18) return abs(cb - cs);                                    // difference
  if (mode == 19) return cb + cs - 2.0 * cb * cs;                         // exclusion
  if (mode == 20) return max(cb - cs, 0.0);                               // subtract
  if (mode == 21) return ps_divide(cb, cs);                               // divide
  if (mode == 22) return ps_setLum(ps_setSat(cs, ps_sat(cb)), ps_lum(cb)); // hue
  if (mode == 23) return ps_setLum(ps_setSat(cb, ps_sat(cs)), ps_lum(cb)); // saturation
  if (mode == 24) return ps_setLum(cs, ps_lum(cb));                       // color
  if (mode == 25) return ps_setLum(cb, ps_lum(cs));                       // luminosity
  return cs; // mode 0 (normal) and any unknown mode
}

/**
 * Blends a premultiplied source over a premultiplied backdrop, premultiplied
 * out, using the W3C general formula + source-over:
 *   Co_pm = (1 - ba)*Cs_pm + sa*ba*B + (1 - sa)*Cb_pm ;  ao = sa + ba*(1 - sa)
 */
vec4 blendPremul(vec4 backdrop, vec4 source, int mode) {
  float ba = backdrop.a;
  float sa = source.a;
  if (sa <= 0.0) return backdrop;
  if (ba <= 0.0) return source;
  vec3 cb = backdrop.rgb / ba;
  vec3 cs = source.rgb / sa;
  vec3 b = ps_blendColor(cb, cs, mode);
  vec3 pm = (1.0 - ba) * source.rgb + sa * ba * b + (1.0 - sa) * backdrop.rgb;
  float ao = sa + ba * (1.0 - sa);
  return vec4(pm, ao);
}
`;
