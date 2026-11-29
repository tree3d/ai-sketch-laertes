import { z } from 'zod';
import { PIXEL_BLEND_MODES, type BlendMode } from './blendModes';
import { dynamicSources, dynamicTargets } from './brushPresetData';
export {
  dynamicSources,
  dynamicTargets,
  DEFAULT_DYNAMICS,
  migrateBrushParams,
} from './brushPresetData';

const unit = z.number().finite().min(0).max(1);
const positive = z.number().finite().positive();
const blend = z.enum(PIXEL_BLEND_MODES as [BlendMode, ...BlendMode[]]);

export type { DynamicSource, DynamicTarget } from './brushPresetData';

export const curvePointsSchema = z
  .array(z.tuple([unit, unit]))
  .min(2)
  .max(16)
  .superRefine((points, ctx) => {
    if (points[0]?.[0] !== 0 || points.at(-1)?.[0] !== 1) {
      ctx.addIssue({ code: 'custom', message: 'Curve must span 0 to 1' });
    }
    for (let i = 1; i < points.length; i++) {
      if (points[i]![0] <= points[i - 1]![0] || points[i]![1] < points[i - 1]![1]) {
        ctx.addIssue({ code: 'custom', message: 'Curve points must be monotone' });
        break;
      }
    }
  });
export type CurvePoints = z.infer<typeof curvePointsSchema>;

const tipSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('round'),
    hardness: unit,
    roundness: unit,
    angle: z.number().finite(),
  }),
  z.object({
    kind: z.literal('image'),
    textureId: z.string().min(1),
    invert: z.boolean().optional(),
  }),
]);
export const brushPresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  version: z.literal(1),
  tip: tipSchema,
  grain: z
    .object({
      textureId: z.string().min(1),
      mode: z.enum(['moving', 'texturized']),
      scale: positive,
      depth: unit,
      contrast: z.number().finite().min(0).max(4).default(1),
      blend,
    })
    .optional(),
  dualTip: tipSchema.optional(),
  spacing: positive,
  size: z
    .object({ min: positive, max: positive, default: positive })
    .refine((s) => s.min <= s.default && s.default <= s.max),
  opacity: unit,
  flow: unit,
  accumulation: z.enum(['buildup', 'glaze', 'wetEdges']),
  dynamics: z.partialRecord(
    z.enum(dynamicTargets),
    z.object({
      source: z.enum(dynamicSources),
      curve: curvePointsSchema,
      amount: z.number().finite().min(-1).max(1),
    }),
  ),
  jitter: z.object({
    scatter: unit,
    count: z.number().int().min(1).max(64),
    angle: unit,
    hue: unit,
    sat: unit,
    val: unit,
    perStroke: z.boolean(),
  }),
  taper: z.object({ start: unit, end: unit, pressureTaper: z.boolean() }),
  stabilization: z.object({ streamline: unit, stabilizer: unit, motionFilter: unit }),
  wet: z.object({ charge: unit, dilution: unit, pull: unit, wetness: unit }).optional(),
  blendMode: blend,
  smudge: z.boolean().optional(),
  textures: z.record(z.string(), z.string()).optional(),
});
export type BrushPreset = z.infer<typeof brushPresetSchema>;
