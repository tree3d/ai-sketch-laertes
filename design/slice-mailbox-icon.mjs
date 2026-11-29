// Reproduce the transparent masks from the gateway-generated single-icon artwork
// (mailbox, textToImage, promptEnhance, promptRefine, imageEdit).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import sharp from '../apps/server/node_modules/sharp/lib/index.js';
const designDir = path.dirname(fileURLToPath(import.meta.url));
/** Toolbar glyphs built on a frame share its size and center, like the sheet icons. */
const FRAME_WIDTH = 150;
const FRAME_CENTER = { x: 110, y: 112 };
/**
 * `frame` is the glyph's main rectangle in the source (mailbox envelope, picture frame).
 * With it, that rectangle gets the shared width and center and any sparkle or wand
 * overhangs it; without it, the whole glyph is fitted into 184 pixels.
 */
async function slice(source, name, frame) {
  const { data, info } = await sharp(path.join(designDir, source))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let left = info.width,
    top = info.height,
    right = 0,
    bottom = 0;
  const rgba = Buffer.alloc(info.width * info.height * 4);
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels;
      const brightness = Math.max(data[i], data[i + 1], data[i + 2]);
      const j = (y * info.width + x) * 4;
      rgba[j] = rgba[j + 1] = rgba[j + 2] = 255;
      rgba[j + 3] = Math.round(Math.max(0, Math.min(255, ((brightness - 24) * 255) / 224)));
      if (brightness >= 96) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  const raw = { raw: { width: info.width, height: info.height, channels: 4 } };
  const output = path.join(designDir, `../apps/web/public/icons/${name}.png`);
  if (frame) {
    const scale = FRAME_WIDTH / frame.width;
    const width = Math.round(info.width * scale);
    const height = Math.round(info.height * scale);
    const scaled = await sharp(rgba, raw).resize(width, height).png().toBuffer();
    await sharp(scaled)
      .extract({
        left: Math.round((frame.left + frame.width / 2) * scale - FRAME_CENTER.x),
        top: Math.round((frame.top + frame.height / 2) * scale - FRAME_CENTER.y),
        width: 220,
        height: 220,
      })
      .png()
      .toFile(output);
    console.log(`Sliced ${name} icon`);
    return;
  }
  left -= 2;
  top -= 2;
  right += 2;
  bottom += 2;
  const crop = await sharp(rgba, raw)
    .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
    .resize(184, 184, { fit: 'inside' })
    .png()
    .toBuffer({ resolveWithObject: true });
  await sharp({
    create: { width: 220, height: 220, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      {
        input: crop.data,
        left: Math.floor((220 - crop.info.width) / 2),
        top: Math.floor((220 - crop.info.height) / 2),
      },
    ])
    .png()
    .toFile(output);
  console.log(`Sliced ${name} icon`);
}
(async () => {
  // Frames measured in the 1024-pixel sources (outer edges of the rectangle strokes).
  await slice('icon-mailbox.png', 'mailbox', { left: 256, top: 333, width: 512, height: 354 });
  await slice('icon-text-to-image.png', 'textToImage', {
    left: 259,
    top: 336,
    width: 484,
    height: 362,
  });
  await slice('icon-image-edit.png', 'imageEdit', { left: 257, top: 301, width: 492, height: 360 });
  // The assist row's icons stay fitted to their glyphs.
  await slice('icon-prompt-enhance.png', 'promptEnhance');
  await slice('icon-prompt-refine.png', 'promptRefine');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
