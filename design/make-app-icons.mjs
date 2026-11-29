// Launcher icons for the installed app from the gateway-generated artwork `icon-app.png`
// (request: `app-icon-generation.json`). Writes apps/web/public/icons/app-*.png:
// 192/512 (purpose any), a 512 maskable copy and the 180 apple-touch icon.
// The maskable copy shrinks the emblem into Android's safe circle (80% of the side) and
// fills the margin with the artwork's edge colour, fading the artwork into it.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import sharp from '../apps/server/node_modules/sharp/lib/index.js';

const designDir = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(designDir, 'icon-app.png');
const out = path.join(designDir, '../apps/web/public/icons');
/** Emblem scale for the maskable icon: its farthest point (the pen cap) lands inside the safe circle. */
const MASKABLE_SCALE = 0.84;

for (const size of [192, 512, 180]) {
  await sharp(source)
    .resize(size, size, { kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toFile(path.join(out, `app-${size}.png`));
}
const inner = Math.round(1024 * MASKABLE_SCALE);
const offset = Math.round((1024 - inner) / 2);
// Margin colour: the mean of the artwork's outer 16-pixel band (its dark backdrop).
const band = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const sum = [0, 0, 0];
let count = 0;
for (let y = 0; y < band.info.height; y++)
  for (let x = 0; x < band.info.width; x++) {
    if (x >= 16 && y >= 16 && x < band.info.width - 16 && y < band.info.height - 16) continue;
    const i = (y * band.info.width + x) * 3;
    for (let c = 0; c < 3; c++) sum[c] += band.data[i + c];
    count++;
  }
const [r, g, b] = sum.map((value) => Math.round(value / count));
const backdrop = await sharp({
  create: { width: 1024, height: 1024, channels: 3, background: { r, g, b } },
})
  .png()
  .toBuffer();
// The shrunk artwork fades out radially (emblem reaches about 0.42 of the side) so no square seam shows.
const fade = Buffer.from(
  `<svg width="${inner}" height="${inner}"><defs><radialGradient id="f"><stop offset="0.86" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><rect width="${inner}" height="${inner}" fill="url(#f)"/></svg>`,
);
const emblem = await sharp(source)
  .resize(inner, inner)
  .ensureAlpha()
  .composite([{ input: fade, blend: 'dest-in' }])
  .png()
  .toBuffer();
const maskable = await sharp(backdrop)
  .composite([{ input: emblem, left: offset, top: offset }])
  .toBuffer();
// sharp resizes before compositing within one pipeline, so scale the composite separately.
await sharp(maskable)
  .resize(512, 512, { kernel: 'lanczos3' })
  .png({ compressionLevel: 9 })
  .toFile(path.join(out, 'app-maskable-512.png'));
console.log('Wrote app-192/512/180 and app-maskable-512 to apps/web/public/icons');
