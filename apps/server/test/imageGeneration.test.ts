import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { close, listen } from './helpers.ts';

test('generation routes models, converts Krea masks, and rejects invalid inputs before inference', async () => {
  const png = await sharp({
    create: { width: 2, height: 2, channels: 4, background: '#eeccaa' },
  })
    .png()
    .toBuffer();
  const referenceImage = `data:image/png;base64,${png.toString('base64')}`;
  let gatewayRequest: unknown;
  let gatewayCalls = 0;
  const installedLoras = [
    'krea2\\detailers\\Detailer.safetensors',
    'krea2/styles/watercolor.safetensors',
  ];
  let catalogPayload: unknown = {
    supported: true,
    provider: 'comfyui',
    model: 'krea2-inpaint',
    modelFamily: 'krea2',
    loras: installedLoras,
  };
  let catalogStatus = 200;
  let catalogHtml = false;
  const catalogRequests: string[] = [];
  let generationError: string | undefined;
  let hostedResultUrl: string | undefined;
  let downloadError: string | undefined;
  const downloadedUrls: string[] = [];
  const gateway = createServer(async (req, res) => {
    if (req.method === 'GET') {
      catalogRequests.push(req.url!);
      if (catalogHtml) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><title>Old gateway fallback</title>');
        return;
      }
      res.writeHead(catalogStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(catalogPayload));
      return;
    }
    gatewayCalls++;
    let body = '';
    for await (const chunk of req) body += chunk;
    gatewayRequest = JSON.parse(body);
    res.writeHead(generationError ? 400 : 200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        generationError
          ? { error: generationError }
          : {
              images: [
                hostedResultUrl
                  ? { url: hostedResultUrl }
                  : { mimeType: 'image/png', base64: png.toString('base64') },
              ],
            },
      ),
    );
  });
  const gatewayPort = await listen(gateway);
  process.env.SKETCH_IMAGE_GATEWAY_URL = `http://127.0.0.1:${gatewayPort}`;
  const { registerImageGeneration } = await import('../dist/imageGeneration.js');
  const app = express();
  registerImageGeneration(app, {
    downloadImage: async (source, signal) => {
      signal.throwIfAborted();
      downloadedUrls.push(source);
      if (downloadError) throw new Error(downloadError);
      return { mimeType: 'image/png', base64: png.toString('base64') };
    },
  });
  const server = createServer(app);
  const port = await listen(server);
  try {
    const getCatalog = () => fetch(`http://127.0.0.1:${port}/api/images/loras`);
    const catalog = await getCatalog();
    assert.equal(catalog.status, 200);
    assert.equal(catalog.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await catalog.json(), catalogPayload);
    assert.deepEqual(catalogRequests, ['/v1/images/loras?provider=comfyui&model=krea2-inpaint']);
    catalogPayload = {
      supported: true,
      provider: 'comfyui',
      model: 'krea2-inpaint',
      modelFamily: 'krea2',
      loras: [],
    };
    assert.deepEqual(
      await (await getCatalog()).json(),
      catalogPayload,
      'empty family remains empty',
    );
    for (const invalidCatalog of [
      { supported: false, provider: 'comfyui', model: 'krea2-inpaint' },
      {
        supported: true,
        provider: 'comfyui',
        model: 'krea2-inpaint',
        modelFamily: 'krea2',
        loras: ['qwen/other.safetensors'],
      },
      {
        supported: true,
        provider: 'comfyui',
        model: 'krea2-inpaint',
        modelFamily: 'krea2',
        loras: [42],
      },
    ]) {
      catalogPayload = invalidCatalog;
      assert.equal((await getCatalog()).status, 502);
    }
    catalogStatus = 503;
    catalogPayload = { error: 'ComfyUI is unavailable' };
    const unavailable = await getCatalog();
    assert.equal(unavailable.status, 502);
    assert.deepEqual(await unavailable.json(), catalogPayload);
    assert.equal(gatewayCalls, 0, 'catalog discovery must never trigger generation');
    catalogHtml = true;
    const oldGateway = await getCatalog();
    assert.equal(oldGateway.status, 502);
    assert.match((await oldGateway.json()).error, /Restart the updated gateway/);
    const response = await fetch(`http://127.0.0.1:${port}/api/images/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'A blue sky', referenceImage }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.deepEqual(body, { image: referenceImage });
    assert.deepEqual(gatewayRequest, {
      provider: 'openai',
      model: 'gpt-image-2.5-sunburst',
      quality: 'medium',
      size: '816x816',
      prompt: 'A blue sky',
      n: 1,
      referenceImages: [referenceImage],
    });

    const maskPixels = Buffer.from([
      255, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    ]);
    const maskPng = await sharp(maskPixels, { raw: { width: 2, height: 2, channels: 4 } })
      .png()
      .toBuffer();
    const mask = `data:image/png;base64,${maskPng.toString('base64')}`;
    const postInput = (options: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${port}/api/images/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'A blue sky', referenceImage, ...options }),
      });
    const post = (mask: unknown) => postInput({ mask });
    const masked = await post(mask);
    assert.equal(masked.status, 200, JSON.stringify(await masked.json()));
    assert.deepEqual(gatewayRequest, {
      provider: 'openai',
      model: 'gpt-image-2.5-sunburst',
      quality: 'medium',
      size: '816x816',
      prompt: 'A blue sky',
      n: 1,
      referenceImages: [referenceImage],
      mask,
    });

    const fullKrea = await postInput({ mode: 'krea2-inpaint' });
    assert.equal(fullKrea.status, 200);
    assert.deepEqual(await fullKrea.json(), { image: referenceImage });
    assert.deepEqual(gatewayRequest, {
      provider: 'comfyui',
      model: 'krea2-inpaint',
      strength: 90,
      prompt: 'A blue sky',
      n: 1,
      referenceImages: [referenceImage],
    });

    // RGB intentionally doesn't encode coverage: alpha alone is authoritative.
    const partialMask = await sharp(
      Buffer.from([0, 0, 0, 0, 255, 255, 255, 128, 255, 255, 255, 255, 0, 0, 0, 255]),
      { raw: { width: 2, height: 2, channels: 4 } },
    )
      .png()
      .toBuffer();
    const maskedKrea = await postInput({
      mode: 'krea2-inpaint',
      strength: 35,
      mask: `data:image/png;base64,${partialMask.toString('base64')}`,
    });
    assert.equal(maskedKrea.status, 200, JSON.stringify(await maskedKrea.json()));
    const kreaRequest = gatewayRequest as Record<string, unknown> & { mask: string };
    const { mask: convertedMask, ...kreaOptions } = kreaRequest;
    assert.deepEqual(kreaOptions, {
      provider: 'comfyui',
      model: 'krea2-inpaint',
      strength: 35,
      prompt: 'A blue sky',
      n: 1,
      referenceImages: [referenceImage],
      maskChannel: 'alpha',
      feather: 0,
    });
    const converted = Buffer.from(convertedMask.split(',')[1]!, 'base64');
    const convertedMetadata = await sharp(converted).metadata();
    assert.equal(convertedMetadata.width, 2);
    assert.equal(convertedMetadata.height, 2);
    assert.equal(convertedMetadata.hasAlpha, true);
    assert.deepEqual(
      [...(await sharp(converted).extractChannel('alpha').raw().toBuffer())],
      [255, 127, 0, 0],
    );

    const allSelected = await sharp({
      create: { width: 2, height: 2, channels: 4, background: '#00000000' },
    })
      .png()
      .toBuffer();
    const fullyMaskedKrea = await postInput({
      mode: 'krea2-inpaint',
      strength: 1,
      mask: `data:image/png;base64,${allSelected.toString('base64')}`,
    });
    assert.equal(fullyMaskedKrea.status, 200);
    const allSelectedRequest = gatewayRequest as {
      mask: string;
      maskChannel: string;
      strength: number;
    };
    assert.equal(allSelectedRequest.strength, 1);
    assert.equal(allSelectedRequest.maskChannel, 'alpha');
    assert.deepEqual(
      [
        ...(await sharp(Buffer.from(allSelectedRequest.mask.split(',')[1]!, 'base64'))
          .extractChannel('alpha')
          .raw()
          .toBuffer()),
      ],
      [255, 255, 255, 255],
    );
    const maxStrength = await postInput({ mode: 'krea2-inpaint', strength: 100 });
    assert.equal(maxStrength.status, 200);
    assert.equal((gatewayRequest as { strength: number }).strength, 100);
    const explicitGpt = await postInput({ mode: 'gpt-image-2' });
    assert.equal(explicitGpt.status, 200);
    assert.equal((gatewayRequest as { model: string }).model, 'gpt-image-2.5-sunburst');
    const chosenGpt = await postInput({ mode: 'gpt-image-2', gptModel: 'gpt-image-2.6-flare' });
    assert.equal(chosenGpt.status, 200);
    assert.equal((gatewayRequest as { model: string }).model, 'gpt-image-2.6-flare');
    assert.equal((gatewayRequest as { quality: string }).quality, 'medium');
    const maxEffort = await postInput({
      mode: 'gpt-image-2',
      gptModel: 'gpt-image-2.5-flare',
      gptQuality: 'max',
    });
    assert.equal(maxEffort.status, 200);
    assert.equal((gatewayRequest as { quality: string }).quality, 'max');
    const highEffort = await postInput({
      mode: 'gpt-image-2',
      gptModel: 'gpt-image-2',
      gptQuality: 'high',
    });
    assert.equal(highEffort.status, 200);
    assert.equal((gatewayRequest as { quality: string }).quality, 'high');
    assert.equal(gatewayCalls, 10);
    for (const input of [
      { mode: 'unknown' },
      { mode: 'gpt-image-2', strength: 35 },
      { mode: 'gpt-image-2', gptModel: 'gpt-image-1' },
      { mode: 'gpt-image-2', gptModel: 'chatgpt-image-latest' },
      { mode: 'krea2-inpaint', gptModel: 'gpt-image-2' },
      { mode: 'flux-3', gptModel: 'gpt-image-2' },
      // Extra high and Max only exist for GPT Image 2.5/2.6 (the default model is 2.5).
      { mode: 'gpt-image-2', gptModel: 'gpt-image-2', gptQuality: 'xhigh' },
      { mode: 'gpt-image-2', gptModel: 'gpt-image-2-2026-04-21', gptQuality: 'max' },
      { mode: 'gpt-image-2', gptQuality: 'auto' },
      { mode: 'gpt-image-2', gptQuality: 'ultra' },
      { mode: 'krea2-inpaint', gptQuality: 'low' },
      ...[0, 101, 35.5, '35', null].map((strength) => ({ mode: 'krea2-inpaint', strength })),
    ]) {
      const rejected = await postInput(input);
      assert.equal(rejected.status, 400, JSON.stringify(await rejected.json()));
      assert.equal(gatewayCalls, 10, 'invalid modes/strength must never trigger inference');
    }
    const mismatched = await sharp({
      create: { width: 1, height: 2, channels: 4, background: '#ffffff00' },
    })
      .png()
      .toBuffer();
    const noAlpha = await sharp(png).removeAlpha().png().toBuffer();
    const invalidCases: [unknown, number, string][] = [
      ['data:text/plain;base64,AAAA', 400, 'valid canvas/mask'],
      [42, 400, 'valid canvas/mask'],
      ['data:image/png;base64,AAAA', 400, 'Invalid mask PNG'],
      [`data:image/png;base64,${mismatched.toString('base64')}`, 400, 'dimensions'],
      [`data:image/png;base64,${noAlpha.toString('base64')}`, 400, 'alpha channel'],
      [referenceImage, 400, 'no selected areas'],
      [
        `data:image/png;base64,${Buffer.alloc(25 * 1024 * 1024 + 1).toString('base64')}`,
        413,
        'too large',
      ],
    ];
    for (const [invalidMask, status, message] of invalidCases) {
      const rejected = await post(invalidMask);
      const body = await rejected.json();
      assert.equal(rejected.status, status, JSON.stringify(body));
      assert.ok(body.error.includes(message), JSON.stringify(body));
      const kreaRejected = await postInput({ mode: 'krea2-inpaint', mask: invalidMask });
      assert.equal(kreaRejected.status, status, JSON.stringify(await kreaRejected.json()));
      assert.equal(gatewayCalls, 10, 'invalid masks must never trigger inference');
    }

    const stack = [
      { name: installedLoras[0], strength: 0 },
      { name: installedLoras[1], strength: -0.375 },
    ];
    const stacked = await postInput({ mode: 'krea2-inpaint', strength: 35, mask, loras: stack });
    assert.equal(stacked.status, 200);
    assert.deepEqual(
      (gatewayRequest as { loras: unknown }).loras,
      stack,
      'preserve order, exact names, zero and negative/fractional weights',
    );
    const countAfterStack = gatewayCalls;
    for (const loras of [
      [{ name: installedLoras[0] }],
      [{ name: installedLoras[0], strength: '1' }],
      [{ name: installedLoras[0], strength: null }],
      ...[-101, 101].map((strength) => [{ name: installedLoras[0], strength }]),
      [{ name: installedLoras[0], strength: 1, on: true }],
      ...[
        '/krea2/file.safetensors',
        'C:\\krea2\\file.safetensors',
        'krea2/../file.safetensors',
        'krea2//file.safetensors',
        'krea2/./file.safetensors',
        'krea2/file\u0000.safetensors',
        'qwen/file.safetensors',
        'krea2/file.ckpt',
      ].map((name) => [{ name, strength: 1 }]),
      [
        { name: 'krea2/file.safetensors', strength: 1 },
        { name: 'krea2\\file.safetensors', strength: 0 },
      ],
      Array.from({ length: 17 }, (_, i) => ({ name: `krea2/${i}.safetensors`, strength: 1 })),
    ]) {
      const invalid = await postInput({ mode: 'krea2-inpaint', loras });
      assert.equal(invalid.status, 400, JSON.stringify(await invalid.json()));
      assert.equal(gatewayCalls, countAfterStack, 'invalid stacks must never trigger inference');
    }
    for (const loras of [[], stack]) {
      assert.equal(
        (await postInput({ mode: 'gpt-image-2', loras })).status,
        400,
        'GPT cannot accept local LoRAs',
      );
    }
    const emptyStack = await postInput({ mode: 'krea2-inpaint', loras: [] });
    assert.equal(emptyStack.status, 200);
    assert.deepEqual((gatewayRequest as { loras: unknown }).loras, []);
    const maxStack = Array.from({ length: 16 }, (_, i) => ({
      name: `krea2/${i}.safetensors`,
      strength: i === 0 ? -100 : i === 15 ? 100 : 0.375,
    }));
    assert.equal((await postInput({ mode: 'krea2-inpaint', loras: maxStack })).status, 200);
    assert.deepEqual((gatewayRequest as { loras: unknown }).loras, maxStack);
    generationError = 'LoRA "krea2/removed.safetensors" is not available; refresh the LoRA catalog';
    const stale = await postInput({
      mode: 'krea2-inpaint',
      loras: [{ name: 'krea2/removed.safetensors', strength: 0 }],
    });
    assert.equal(stale.status, 502);
    assert.deepEqual(
      await stale.json(),
      { error: generationError },
      'surface gateway freshness failures without fallback',
    );
    assert.equal(
      catalogRequests.length,
      7,
      'the gateway owns fresh generation-time catalog validation',
    );
    generationError = undefined;
    const fluxBoxes = [
      { id: 'box_1', from: null, src_bbox: null, tgt_bbox: [0, 0, 500, 500], desc: 'A red teapot' },
      {
        id: 'box_2',
        from: null,
        src_bbox: null,
        tgt_bbox: [250, 250, 1000, 1000],
        desc: 'A blue cup',
      },
    ];
    const flux = await postInput({ mode: 'flux-3', boundingBoxes: fluxBoxes });
    assert.equal(flux.status, 200, JSON.stringify(await flux.json()));
    assert.deepEqual(gatewayRequest, {
      provider: 'bfl',
      model: 'flux-3-image',
      resolution: '1k',
      aspectRatio: 'auto',
      grounding: false,
      safetyTolerance: 4,
      prompt: 'A blue sky',
      n: 1,
      referenceImages: [referenceImage],
      boundingBoxes: fluxBoxes,
    });
    const countBeforeInvalidFlux = gatewayCalls;
    for (const invalid of [
      { mask },
      { strength: 35 },
      { loras: [] },
      { boundingBoxes: [{ ...fluxBoxes[0], tgt_bbox: [0, 0, 0, 500] }] },
      { boundingBoxes: [{ ...fluxBoxes[0], tgt_bbox: [0, 500, 1000, 100] }] },
      ...[-1, 1001, 0.5].map((coordinate) => ({
        boundingBoxes: [{ ...fluxBoxes[0], tgt_bbox: [coordinate, 0, 500, 500] }],
      })),
      { boundingBoxes: [fluxBoxes[0], fluxBoxes[0]] },
      { boundingBoxes: [{ ...fluxBoxes[0], id: '0_bad' }] },
      { boundingBoxes: [{ ...fluxBoxes[0], desc: ' ' }] },
      { boundingBoxes: [{ id: 'box_1', bbox: [0, 0, 500, 500], desc: 'A red teapot' }] },
      { boundingBoxes: [{ ...fluxBoxes[0], from: 'ref_image_0', src_bbox: [0, 0, 500, 500] }] },
      {
        boundingBoxes: Array.from({ length: 65 }, (_, index) => ({
          ...fluxBoxes[0],
          id: `box_${index}`,
        })),
      },
    ]) {
      const invalidResponse = await postInput({ mode: 'flux-3', ...invalid });
      assert.equal(invalidResponse.status, 400, JSON.stringify(await invalidResponse.json()));
      assert.equal(
        gatewayCalls,
        countBeforeInvalidFlux,
        'invalid Flux inputs must never trigger billing',
      );
    }
    for (const mode of ['gpt-image-2', 'krea2-inpaint']) {
      assert.equal((await postInput({ mode, boundingBoxes: fluxBoxes })).status, 400);
    }
    const maxFluxBoxes = Array.from({ length: 64 }, (_, index) => ({
      ...fluxBoxes[0],
      id: `box_${index}`,
    }));
    assert.equal((await postInput({ mode: 'flux-3', boundingBoxes: maxFluxBoxes })).status, 200);
    assert.deepEqual((gatewayRequest as { boundingBoxes: unknown }).boundingBoxes, maxFluxBoxes);
    assert.equal((await postInput({ mode: 'flux-3' })).status, 200);
    assert.equal('boundingBoxes' in (gatewayRequest as object), false);
    hostedResultUrl = 'https://results.example.com/generated.png';
    const hosted = await postInput({ mode: 'flux-3', boundingBoxes: fluxBoxes });
    assert.equal(hosted.status, 200);
    assert.deepEqual(await hosted.json(), { image: referenceImage });
    assert.deepEqual(downloadedUrls, [hostedResultUrl]);
    assert.equal(
      (await postInput({ mode: 'gpt-image-2' })).status,
      502,
      'URL-only downloads are limited to Flux',
    );
    assert.equal(downloadedUrls.length, 1);
    downloadError = 'Hosted image download failed (403).';
    const failedDownload = await postInput({ mode: 'flux-3', boundingBoxes: fluxBoxes });
    assert.equal(failedDownload.status, 502);
    assert.deepEqual(await failedDownload.json(), { error: downloadError });
  } finally {
    close(server);
    close(gateway);
  }
});

test('GPT edits request the canvas aspect ratio within OpenAI limits', async () => {
  const { gptEditSize } = await import('../dist/imageGeneration.js');
  const ratios: [number, number, string][] = [
    [1600, 2560, '992x1584'],
    [2560, 1600, '1584x992'],
    [1024, 1024, '1024x1024'],
    [2, 2, '816x816'],
    [800, 600, '944x704'],
    [5000, 500, '2128x736'],
    [16384, 16384, '1248x1248'],
  ];
  for (const [width, height, expected] of ratios) {
    const size = gptEditSize(width, height);
    const [w, h] = size.split('x').map(Number) as [number, number];
    assert.ok(w % 16 === 0 && h % 16 === 0, size);
    assert.ok(w * h >= 655_360 && w * h <= 1536 * 1024 + 16 * 2200, size);
    assert.ok(w / h <= 3 && h / w <= 3 && Math.max(w, h) <= 3840, size);
    if (width / height <= 2.9 && height / width <= 2.9)
      assert.ok(Math.abs(w / h / (width / height) - 1) < 0.02, `${size} keeps ${width}x${height}`);
    assert.equal(size, expected, `${width}x${height}`);
  }
});
