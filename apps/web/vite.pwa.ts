import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** Public files the installed shell needs besides the build output. */
const PUBLIC_SHELL = [
  'manifest.webmanifest',
  'icons/app-192.png',
  'icons/app-512.png',
  'icons/app-maskable-512.png',
  'icons/app-180.png',
];

/**
 * Writes a versioned `sw.js` from `public/sw.js` for a build:
 * caching on, a version hashed from the output, and the shell file list. The dev server
 * serves the template as is, which caches nothing.
 */
export function aiSketchPwa(): Plugin {
  let publicDir = '';
  let worker = '';
  return {
    name: 'ai-sketch-pwa',
    enforce: 'post',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir;
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const files = Object.keys(bundle)
          .filter((file) => !file.endsWith('-smoke.html'))
          .sort();
        if (!files.includes('index.html')) this.error('The PWA shell needs the built index.html');
        const template = readFileSync(join(publicDir, 'sw.js'), 'utf8');
        const hash = createHash('sha256').update(template);
        for (const file of files) {
          const output = bundle[file]!;
          hash.update(file).update(output.type === 'chunk' ? output.code : output.source);
        }
        for (const file of PUBLIC_SHELL)
          hash.update(file).update(readFileSync(join(publicDir, file)));
        const version = hash.digest('hex').slice(0, 16);
        const precache = [...files, ...PUBLIC_SHELL].map((file) => `/${file}`);
        let source = template;
        for (const [marker, value] of [
          ['const CACHE_ENABLED = false', 'const CACHE_ENABLED = true'],
          ["const CACHE_VERSION = 'development'", `const CACHE_VERSION = '${version}'`],
          ['const CACHE_FILES = []', `const CACHE_FILES = ${JSON.stringify(precache)}`],
        ] as const) {
          if (!source.includes(marker)) this.error(`Missing service worker marker: ${marker}`);
          source = source.replace(marker, value);
        }
        worker = source;
      },
    },
    // Vite copies public/ (the template) into the output, so the filled worker is written after it.
    writeBundle(options) {
      writeFileSync(join(options.dir!, 'sw.js'), worker);
    },
  };
}
