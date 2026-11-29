import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import sharp from 'sharp';
import { close, listen, ndjson, sseDone } from './helpers.ts';

test('Krea 2 Inpaint streams step previews and validates before inference', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#eeccaa' } })
    .png()
    .toBuffer();
  const referenceImage = `data:image/png;base64,${png.toString('base64')}`;
  const preview = Buffer.from('preview').toString('base64');
  const final = Buffer.from('final').toString('base64');
  let mode: 'ok' | 'error' | 'hang' | 'json' = 'ok';
  let gatewayRequest: Record<string, unknown> | undefined;
  let gatewayPath = '';
  let gatewayCalls = 0;
  let hangClosed = false;
  const gateway = createServer(async (req, res) => {
    gatewayCalls++;
    gatewayPath = req.url!;
    let body = '';
    for await (const chunk of req) body += chunk;
    gatewayRequest = JSON.parse(body);
    if (mode === 'json') {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":"Unknown LoRA krea2/missing.safetensors"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: start\ndata: {}\n\n');
    if (mode === 'hang') {
      res.on('close', () => (hangClosed = true));
      return;
    }
    res.write('event: partial\ndata: {"index":0,"partialIndex":0,');
    res.write(`"mimeType":"image/jpeg","base64":"${preview}"}\n\n`);
    if (mode === 'error') res.end('event: error\ndata: ComfyUI is offline\n\n');
    else res.end(sseDone(final));
  });
  const gatewayPort = await listen(gateway);
  process.env.SKETCH_IMAGE_GATEWAY_URL = `http://127.0.0.1:${gatewayPort}`;
  const { registerImageGeneration } = await import('../dist/imageGeneration.js');
  const app = express();
  registerImageGeneration(app);
  const server = createServer(app);
  const port = await listen(server);
  const post = (options: Record<string, unknown>, signal?: AbortSignal) =>
    fetch(`http://127.0.0.1:${port}/api/images/generate/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: ' A blue sky ', referenceImage, ...options }),
      signal,
    });
  const krea = { mode: 'krea2-inpaint' };

  try {
    const response = await post({ ...krea, strength: 35 });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type')!, /application\/x-ndjson/);
    assert.deepEqual(await ndjson(response), [
      { type: 'partial', image: `data:image/jpeg;base64,${preview}` },
      { type: 'done', image: `data:image/png;base64,${final}` },
    ]);
    assert.equal(gatewayPath, '/v1/images/generate/stream');
    assert.deepEqual(gatewayRequest, {
      provider: 'comfyui',
      model: 'krea2-inpaint',
      strength: 35,
      prompt: 'A blue sky',
      n: 1,
      referenceImages: [referenceImage],
    });

    // Same request as the JSON route: default strength, ordered LoRAs, inverted alpha mask.
    const maskPng = await sharp(
      Buffer.from([0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]),
      { raw: { width: 2, height: 2, channels: 4 } },
    )
      .png()
      .toBuffer();
    const loras = [{ name: 'krea2/detail.safetensors', strength: -0.5 }];
    await (
      await post({ ...krea, loras, mask: `data:image/png;base64,${maskPng.toString('base64')}` })
    ).text();
    const { mask, ...options } = gatewayRequest as Record<string, unknown> & { mask: string };
    assert.deepEqual(options, {
      provider: 'comfyui',
      model: 'krea2-inpaint',
      strength: 90,
      loras,
      prompt: 'A blue sky',
      n: 1,
      referenceImages: [referenceImage],
      maskChannel: 'alpha',
      feather: 0,
    });
    assert.deepEqual(
      [
        ...(await sharp(Buffer.from(mask.split(',')[1]!, 'base64'))
          .extractChannel('alpha')
          .raw()
          .toBuffer()),
      ],
      [255, 0, 0, 0],
    );

    // Gateway failures: an error event, or a JSON refusal before the stream.
    mode = 'error';
    assert.deepEqual((await ndjson(await post(krea))).at(-1), {
      type: 'error',
      error: 'ComfyUI is offline',
    });
    mode = 'json';
    const refused = await post(krea);
    assert.equal(refused.status, 502);
    assert.deepEqual(await refused.json(), {
      error: 'Unknown LoRA krea2/missing.safetensors',
    });

    // Other models and invalid input never reach the gateway.
    const before = gatewayCalls;
    for (const body of [
      {},
      { mode: 'gpt-image-2' },
      { mode: 'flux-3' },
      { ...krea, prompt: '  ' },
      { ...krea, strength: 0 },
      { ...krea, referenceImage: 'data:image/png;base64,AAAA' },
      { ...krea, loras: [{ name: 'moss/x.safetensors', strength: 1 }] },
      { ...krea, boundingBoxes: [] },
    ]) {
      const rejected = await post(body);
      assert.equal(rejected.status, 400, JSON.stringify(body));
      assert.ok(((await rejected.json()) as { error?: string }).error);
    }
    assert.equal(gatewayCalls, before);

    // Closing the browser request closes the gateway stream (the gateway cancels the job).
    mode = 'hang';
    const abort = new AbortController();
    const hanging = await post(krea, abort.signal);
    assert.equal(hanging.status, 200);
    abort.abort();
    for (let i = 0; i < 50 && !hangClosed; i++) await sleep(20);
    assert.ok(hangClosed, 'gateway stream should close after the browser aborts');
  } finally {
    close(server);
    close(gateway);
  }
});
