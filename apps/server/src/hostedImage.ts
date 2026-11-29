import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import sharp from 'sharp';

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** Only public addresses: hosted provider results must never reach LAN services. */
export function isPublicImageAddress(address: string): boolean {
  if (isIP(address) === 6)
    return /^[23]/.test(address) && !address.toLowerCase().startsWith('2001:db8:');
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function hostedUrl(source: string): URL {
  const url = new URL(source);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    (isIP(url.hostname.replace(/^\[|\]$/g, '')) &&
      !isPublicImageAddress(url.hostname.replace(/^\[|\]$/g, '')))
  )
    throw new Error('Image gateway returned an invalid hosted image URL.');
  return url;
}

// Resolve and validate inside the socket lookup, pinning the actual connection.
// This also prevents redirects and changing DNS answers from reaching private IPs.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  void lookup(hostname, { all: true })
    .then((addresses) => {
      if (!addresses.length || addresses.some((row) => !isPublicImageAddress(row.address)))
        throw new Error('Hosted image address is not public.');
      const eligible = options.family
        ? addresses.filter((row) => row.family === options.family)
        : addresses;
      if (!eligible.length) throw new Error('Hosted image address is unavailable.');
      if (options.all) callback(null, eligible);
      else callback(null, eligible[0].address, eligible[0].family);
    })
    .catch((error) =>
      callback(error instanceof Error ? error : new Error('Hosted image lookup failed.'), ''),
    );
};

async function download(source: string, signal: AbortSignal, redirects = 0): Promise<Buffer> {
  const url = hostedUrl(source);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = get(url, { signal, lookup: publicLookup, agent: false }, (response) => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.resume();
        if (!response.headers.location || redirects >= 3) {
          reject(new Error('Hosted image returned too many or invalid redirects.'));
          return;
        }
        try {
          void download(new URL(response.headers.location, url).href, signal, redirects + 1).then(
            resolve,
            reject,
          );
        } catch (error) {
          reject(error);
        }
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error(`Hosted image download failed (${status}).`));
        return;
      }
      if (Number(response.headers['content-length']) > MAX_IMAGE_BYTES) {
        response.destroy();
        reject(new Error('Hosted image is too large.'));
        return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      response.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > MAX_IMAGE_BYTES) {
          response.destroy();
          reject(new Error('Hosted image is too large.'));
        } else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('Hosted image download was interrupted.')));
      response.on('end', () => resolve(Buffer.concat(chunks)));
    });
    request.on('error', reject);
  });
}

export async function downloadHostedImage(source: string, parentSignal: AbortSignal) {
  const bytes = await download(
    source,
    AbortSignal.any([parentSignal, AbortSignal.timeout(60_000)]),
  );
  const metadata = await sharp(bytes).metadata();
  const mimeTypes: Record<string, string> = {
    png: 'image/png',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
  };
  const mimeType = metadata.format && mimeTypes[metadata.format];
  if (!mimeType || !metadata.width || !metadata.height)
    throw new Error('Hosted result is not a usable PNG, JPEG or WebP image.');
  return { mimeType, base64: bytes.toString('base64') };
}
