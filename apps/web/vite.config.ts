import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { aiSketchPwa } from './vite.pwa';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { API_PORT, WEB_PORT } from '@ai-sketch/shared/ports';
const cert = resolve('../../certs/lan.pem');
const key = resolve('../../certs/lan-key.pem');
const hasCertificate = existsSync(cert) && existsSync(key);
export default defineConfig({
  plugins: [vue(), aiSketchPwa()],
  server: {
    host: '0.0.0.0',
    port: WEB_PORT,
    strictPort: true,
    https: hasCertificate ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined,
    proxy: {
      '/api': {
        target: `${hasCertificate ? 'https' : 'http'}://127.0.0.1:${API_PORT}`,
        secure: false,
      },
    },
  },
});
