/**
 * Default listening ports, read by the Vite dev server (and its API proxy) and by Express.
 * Express runs this file directly, so it stays free of imports and non-erasable TypeScript.
 */

/** Vite dev server. */
export const WEB_PORT = 47320;
/** Express API, which also serves the built app. `PORT` overrides it. */
export const API_PORT = 47321;
/** The image gateway Express calls. `SKETCH_IMAGE_GATEWAY_URL` overrides it. */
export const GATEWAY_URL = 'http://127.0.0.1:3780';
