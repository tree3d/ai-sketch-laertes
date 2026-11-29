import type { Server } from 'node:http';

/** Starts `server` on an OS-assigned local port. */
export function listen(server: Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );
}

export function close(server: Server): void {
  server.closeAllConnections();
  server.close();
}

/** The events of one of this server's NDJSON image streams. */
export async function ndjson(response: Response): Promise<unknown[]> {
  return (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

/** A stub gateway's final SSE record: one ComfyUI PNG result. */
export const sseDone = (base64: string) =>
  `event: done\ndata: ${JSON.stringify({ images: [{ provider: 'comfyui', mimeType: 'image/png', base64 }] })}\n\n`;
