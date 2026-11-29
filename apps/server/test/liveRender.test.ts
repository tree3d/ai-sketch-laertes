import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { close, listen, ndjson, sseDone } from './helpers.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('live render streams local SDXL inpaint previews and validates before inference', async () => {
  const png = (width: number, height: number, alpha = 1) =>
    sharp({ create: { width, height, channels: 4, background: { r: 200, g: 100, b: 50, alpha } } })
      .png()
      .toBuffer()
      .then((bytes) => `data:image/png;base64,${bytes.toString('base64')}`);
  const referenceImage = await png(4, 2);
  const preview = Buffer.from('preview').toString('base64');
  const final = (await png(4, 2)).split(',')[1]!;

  let gatewayRequest: Record<string, unknown> | undefined;
  let gatewayCalls = 0;
  let gatewayPath = '';
  let mode: 'ok' | 'error' | 'hang' = 'ok';
  let hangClosed = false;
  const catalogRequests: string[] = [];
  let catalog: { status: number; type: string; body: string } = {
    status: 200,
    type: 'application/json',
    body: JSON.stringify({
      supported: true,
      provider: 'comfyui',
      model: 'sdxl-inpaint',
      modelFamily: 'sdxl',
      checkpoints: ['anima_turboV11.safetensors', 'bananaSplitzXL_vee8PointOh.safetensors'],
    }),
  };
  const gateway = createServer(async (req, res) => {
    if (req.method === 'GET') {
      catalogRequests.push(req.url!);
      res.writeHead(catalog.status, { 'content-type': catalog.type });
      res.end(catalog.body);
      return;
    }
    gatewayCalls++;
    gatewayPath = req.url!;
    let body = '';
    for await (const chunk of req) body += chunk;
    gatewayRequest = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: start\ndata: {}\n\n');
    if (mode === 'hang') {
      res.on('close', () => (hangClosed = true));
      return;
    }
    // Split one record across writes to exercise SSE buffering.
    res.write('event: partial\ndata: {"index":0,"partialIndex":0,');
    res.write(`"mimeType":"image/jpeg","base64":"${preview}"}\n\n`);
    if (mode === 'error') res.end('event: error\ndata: ComfyUI is offline\n\n');
    else res.end(sseDone(final));
  });
  const gatewayPort = await listen(gateway);
  process.env.SKETCH_IMAGE_GATEWAY_URL = `http://127.0.0.1:${gatewayPort}`;
  const { registerLiveRender } = await import('../dist/liveRender.js');
  const app = express();
  registerLiveRender(app);
  const server = createServer(app);
  const port = await listen(server);
  const post = (body: unknown, signal?: AbortSignal) =>
    fetch(`http://127.0.0.1:${port}/api/live/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  const valid = { prompt: ' clean lineart ', referenceImage, strength: 45, seed: 1234 };

  try {
    const response = await post(valid);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type')!, /application\/x-ndjson/);
    const events = await ndjson(response);
    assert.deepEqual(events, [
      { type: 'partial', image: `data:image/jpeg;base64,${preview}` },
      { type: 'done', image: `data:image/png;base64,${final}` },
    ]);
    assert.equal(gatewayPath, '/v1/images/generate/stream');
    assert.deepEqual(gatewayRequest, {
      provider: 'comfyui',
      model: 'sdxl-inpaint',
      prompt: 'clean lineart',
      n: 1,
      strength: 45,
      seed: 1234,
      referenceImages: [referenceImage],
    });

    // A chosen checkpoint is forwarded unchanged; the gateway validates it against its catalog.
    await (await post({ ...valid, checkpoint: 'waiIllustriousSDXL_v170.safetensors' })).text();
    assert.equal(gatewayRequest!.checkpoint, 'waiIllustriousSDXL_v170.safetensors');

    // The checkpoint list is a read-only proxy of the gateway catalog.
    const list = async () => {
      const response = await fetch(`http://127.0.0.1:${port}/api/live/checkpoints`);
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const listed = await list();
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.checkpoints, [
      'anima_turboV11.safetensors',
      'bananaSplitzXL_vee8PointOh.safetensors',
    ]);
    assert.equal(
      catalogRequests.at(-1),
      '/v1/images/checkpoints?provider=comfyui&model=sdxl-inpaint',
    );
    catalog = {
      status: 200,
      type: 'application/json',
      body: JSON.stringify({
        supported: true,
        provider: 'comfyui',
        model: 'sdxl-inpaint',
        modelFamily: 'sdxl',
        checkpoints: [],
      }),
    };
    assert.deepEqual((await list()).body.checkpoints, [], 'an empty catalog is a valid answer');
    for (const failure of [
      { status: 200, type: 'text/html', body: '<!doctype html>' },
      { status: 502, type: 'application/json', body: '{"error":"ComfyUI is unreachable"}' },
      {
        status: 200,
        type: 'application/json',
        body: JSON.stringify({
          supported: true,
          provider: 'comfyui',
          model: 'krea2',
          modelFamily: 'krea2',
          checkpoints: [],
        }),
      },
      {
        status: 200,
        type: 'application/json',
        body: JSON.stringify({
          supported: true,
          provider: 'comfyui',
          model: 'sdxl-inpaint',
          modelFamily: 'sdxl',
          checkpoints: ['../evil.safetensors'],
        }),
      },
    ]) {
      catalog = failure;
      const result = await list();
      assert.equal(result.status, 502);
      assert.ok(result.body.error);
    }
    catalog = { status: 502, type: 'application/json', body: '{"error":"ComfyUI is unreachable"}' };
    assert.equal((await list()).body.error, 'ComfyUI is unreachable');

    // A transparent-to-edit browser mask becomes opaque-selects alpha, unfeathered.
    const mask = await png(4, 2, 0);
    await (await post({ ...valid, mask })).text();
    assert.equal(gatewayRequest!.maskChannel, 'alpha');
    assert.equal(gatewayRequest!.feather, 0);
    const alpha = await sharp(Buffer.from(String(gatewayRequest!.mask).split(',')[1]!, 'base64'))
      .extractChannel('alpha')
      .raw()
      .toBuffer();
    assert.ok(alpha.every((value) => value === 255));

    mode = 'error';
    const failed = (await (await post(valid)).text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(failed.at(-1), { type: 'error', error: 'ComfyUI is offline' });

    const calls = gatewayCalls;
    for (const body of [
      { ...valid, prompt: '  ' },
      { ...valid, strength: 0 },
      { ...valid, strength: 101 },
      { ...valid, strength: 50.5 },
      { ...valid, seed: -1 },
      { ...valid, referenceImage: 'data:image/jpeg;base64,AAAA' },
      { ...valid, loras: [] },
      { ...valid, checkpoint: '' },
      { ...valid, checkpoint: '../models/x.safetensors' },
      { ...valid, checkpoint: 'C:/models/x.safetensors' },
      { ...valid, checkpoint: 'model.ckpt' },
      { ...valid, checkpoint: 'sdxl//x.safetensors' },
      { ...valid, mask: await png(2, 2, 0) },
      { ...valid, mask: await png(4, 2, 1) },
      { ...valid, referenceImage: await png(1600, 1600) },
    ]) {
      const rejected = await post(body);
      assert.ok(
        [400, 413].includes(rejected.status),
        `expected rejection for ${JSON.stringify(Object.keys(body))}`,
      );
      assert.ok(((await rejected.json()) as { error?: string }).error);
    }
    assert.equal(gatewayCalls, calls, 'invalid input must not reach the gateway');

    // Closing the browser request closes the gateway stream.
    mode = 'hang';
    const abort = new AbortController();
    const hanging = await post(valid, abort.signal);
    assert.equal(hanging.status, 200);
    abort.abort();
    for (let i = 0; i < 50 && !hangClosed; i++) await sleep(20);
    assert.ok(hangClosed, 'gateway stream should close after the browser aborts');
  } finally {
    close(server);
    close(gateway);
  }
});
