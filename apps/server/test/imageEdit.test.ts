import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import sharp from 'sharp';
import { close, listen, ndjson, sseDone } from './helpers.ts';

test('Qwen 2.1 Edit and Flux 3 Klein stream edits and validate before inference', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#eeccaa' } })
    .png()
    .toBuffer();
  const referenceImage = `data:image/png;base64,${png.toString('base64')}`;
  const jpeg = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#123456' } })
    .jpeg()
    .toBuffer();
  const secondImage = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  const preview = Buffer.from('preview').toString('base64');
  const final = Buffer.from('final').toString('base64');
  let mode: 'ok' | 'error' | 'hang' | 'json' = 'ok';
  let gatewayRequest: Record<string, unknown> | undefined;
  let gatewayPath = '';
  let gatewayCalls = 0;
  let hangClosed = false;
  let catalog: unknown;
  const gateway = createServer(async (req, res) => {
    gatewayCalls++;
    gatewayPath = req.url!;
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(catalog));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    gatewayRequest = JSON.parse(body);
    if (mode === 'json') {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":"Checkpoint is not installed"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: start\ndata: {}\n\n');
    if (mode === 'hang') {
      res.on('close', () => (hangClosed = true));
      return;
    }
    res.write(
      `event: partial\ndata: {"index":0,"partialIndex":0,"mimeType":"image/jpeg","base64":"${preview}"}\n\n`,
    );
    if (mode === 'error') res.end('event: error\ndata: ComfyUI is offline\n\n');
    else res.end(sseDone(final));
  });
  const gatewayPort = await listen(gateway);
  process.env.SKETCH_IMAGE_GATEWAY_URL = `http://127.0.0.1:${gatewayPort}`;
  const { registerImageEdit } = await import('../dist/imageEdit.js');
  const app = express();
  registerImageEdit(app);
  const server = createServer(app);
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const post = (options: Record<string, unknown>, signal?: AbortSignal) =>
    fetch(`${base}/api/edit/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: ' Make it night ', referenceImage, seed: 7, ...options }),
      signal,
    });
  const qwen = { model: 'qwen21-edit' };
  const klein = { model: 'flux3-klein-edit' };

  try {
    // Whole-canvas Qwen edit: no mask fields, previews then the result.
    const response = await post(qwen);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type')!, /application\/x-ndjson/);
    assert.deepEqual(await ndjson(response), [
      { type: 'partial', image: `data:image/jpeg;base64,${preview}` },
      { type: 'done', image: `data:image/png;base64,${final}` },
    ]);
    assert.equal(gatewayPath, '/v1/images/generate/stream');
    assert.deepEqual(gatewayRequest, {
      provider: 'comfyui',
      model: 'qwen21-edit',
      n: 1,
      prompt: 'Make it night',
      seed: 7,
      referenceImages: [referenceImage],
    });

    // Klein with a selection, second reference, checkpoint and ordered LoRAs.
    const maskPng = await sharp(
      Buffer.from([0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 128, 255, 255, 255, 255]),
      { raw: { width: 2, height: 2, channels: 4 } },
    )
      .png()
      .toBuffer();
    const loras = [
      { name: 'klein/style/ink.safetensors', strength: 0 },
      { name: 'klein\\detail.safetensors', strength: -1.5 },
    ];
    await (
      await post({
        ...klein,
        secondImage,
        checkpoint: 'flux3Klein_klein_bf16.safetensors',
        loras,
        mask: `data:image/png;base64,${maskPng.toString('base64')}`,
      })
    ).text();
    const { mask, ...options } = gatewayRequest as Record<string, unknown> & { mask: string };
    assert.deepEqual(options, {
      provider: 'comfyui',
      model: 'flux3-klein-edit',
      n: 1,
      prompt: 'Make it night',
      seed: 7,
      checkpoint: 'flux3Klein_klein_bf16.safetensors',
      referenceImages: [referenceImage, secondImage],
      loras,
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
      [255, 0, 127, 0],
    );

    // Gateway failures: an error event, or a JSON refusal before the stream.
    mode = 'error';
    assert.deepEqual((await ndjson(await post(klein))).at(-1), {
      type: 'error',
      error: 'ComfyUI is offline',
    });
    mode = 'json';
    const refused = await post(qwen);
    assert.equal(refused.status, 502);
    assert.deepEqual(await refused.json(), { error: 'Checkpoint is not installed' });

    // Invalid input never reaches the gateway.
    const before = gatewayCalls;
    for (const body of [
      { model: 'krea2-inpaint' },
      { ...qwen, prompt: '  ' },
      { ...qwen, seed: undefined },
      { ...qwen, seed: -1 },
      { ...qwen, referenceImage: 'data:image/png;base64,AAAA' },
      { ...qwen, secondImage: 'data:image/gif;base64,R0lGOD' },
      { ...qwen, secondImage: 'data:image/jpeg;base64,AAAA' },
      { ...qwen, checkpoint: '../x.safetensors' },
      { ...qwen, loras: [{ name: 'klein/x.safetensors', strength: 1 }] },
      { ...klein, loras: [{ name: 'qwen21/x.safetensors', strength: 1 }] },
      { ...klein, loras: [{ name: 'klein/edit/lenovo_flux_klein9b.safetensors', strength: 1 }] },
      { ...qwen, strength: 50 },
      { ...qwen, mask: referenceImage },
    ]) {
      const rejected = await post(body);
      assert.equal(rejected.status, 400, JSON.stringify(body));
      assert.ok(((await rejected.json()) as { error?: string }).error);
    }
    assert.equal(gatewayCalls, before);

    // Catalogs: Klein's built-in adapters are hidden; unknown models and wrong families fail.
    catalog = {
      supported: true,
      provider: 'comfyui',
      model: 'flux3-klein-edit',
      modelFamily: 'klein',
      loras: [
        'klein\\edit\\Flux2-Klein-9B-consistency-V2.safetensors',
        'klein\\edit\\lenovo_flux_klein9b.safetensors',
        'klein\\style\\ink.safetensors',
      ],
    };
    const loraList = await fetch(`${base}/api/edit/loras?model=flux3-klein-edit`);
    assert.equal(loraList.status, 200);
    assert.equal(loraList.headers.get('cache-control'), 'no-store');
    assert.deepEqual(((await loraList.json()) as { loras: string[] }).loras, [
      'klein\\style\\ink.safetensors',
    ]);
    assert.equal(gatewayPath, '/v1/images/loras?provider=comfyui&model=flux3-klein-edit');
    catalog = {
      supported: true,
      provider: 'comfyui',
      model: 'qwen21-edit',
      modelFamily: 'qwen21',
      checkpoints: ['qwenImage21_bf16.safetensors', 'q21.gguf'],
    };
    const checkpoints = await fetch(`${base}/api/edit/checkpoints?model=qwen21-edit`);
    assert.deepEqual(((await checkpoints.json()) as { checkpoints: string[] }).checkpoints, [
      'qwenImage21_bf16.safetensors',
      'q21.gguf',
    ]);
    assert.equal(gatewayPath, '/v1/images/checkpoints?provider=comfyui&model=qwen21-edit');
    // A catalog for another model is invalid.
    assert.equal((await fetch(`${base}/api/edit/checkpoints?model=flux3-klein-edit`)).status, 502);
    assert.equal((await fetch(`${base}/api/edit/loras?model=krea2`)).status, 400);

    // Closing the browser request closes the gateway stream (the gateway cancels the job).
    mode = 'hang';
    const abort = new AbortController();
    const hanging = await post(qwen, abort.signal);
    assert.equal(hanging.status, 200);
    abort.abort();
    for (let i = 0; i < 50 && !hangClosed; i++) await sleep(20);
    assert.ok(hangClosed, 'gateway stream should close after the browser aborts');
  } finally {
    close(server);
    close(gateway);
  }
});
