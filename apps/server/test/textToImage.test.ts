import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import { close, listen, ndjson, sseDone } from './helpers.ts';

test('text-to-image streams local Krea2/MOSS/Qwen results and validates before inference', async () => {
  const preview = Buffer.from('preview').toString('base64');
  const final = Buffer.from('final').toString('base64');
  let gatewayRequest: Record<string, unknown> | undefined;
  let gatewayCalls = 0;
  let gatewayPath = '';
  const catalogRequests: string[] = [];
  let catalogOverride: { status: number; type: string; body: string } | undefined;
  const gateway = createServer(async (req, res) => {
    if (req.method === 'GET') {
      catalogRequests.push(req.url!);
      if (catalogOverride) {
        res.writeHead(catalogOverride.status, { 'content-type': catalogOverride.type });
        res.end(catalogOverride.body);
        return;
      }
      const url = new URL(req.url!, 'http://gateway');
      const model = url.searchParams.get('model')!;
      const base = { supported: true, provider: 'comfyui', model, modelFamily: model };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          url.pathname.endsWith('/checkpoints')
            ? {
                ...base,
                checkpoints:
                  model === 'krea2'
                    ? ['krea2Turbo.safetensors', 'krea2Realism.gguf']
                    : ['mossImage_sft_bf16.safetensors'],
              }
            : { ...base, loras: [`${model}\\detail.safetensors`] },
        ),
      );
      return;
    }
    gatewayCalls++;
    gatewayPath = req.url!;
    let body = '';
    for await (const chunk of req) body += chunk;
    gatewayRequest = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: start\ndata: {}\n\n');
    res.write(`event: partial\ndata: {"index":0,"partialIndex":0,"mimeType":"image/jpeg",`);
    res.write(`"base64":"${preview}"}\n\n`);
    res.end(sseDone(final));
  });
  const gatewayPort = await listen(gateway);
  process.env.SKETCH_IMAGE_GATEWAY_URL = `http://127.0.0.1:${gatewayPort}`;
  const { registerTextToImage } = await import('../dist/textToImage.js');
  const app = express();
  registerTextToImage(app);
  const server = createServer(app);
  const port = await listen(server);
  const post = (body: unknown) =>
    fetch(`http://127.0.0.1:${port}/api/t2i/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const krea = {
    model: 'krea2',
    prompt: ' a teapot ',
    seed: 7,
    resolution: '1K',
    aspectRatio: '3:4',
  };

  try {
    const response = await post(krea);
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
      model: 'krea2',
      n: 1,
      prompt: 'a teapot',
      seed: 7,
      resolution: '1K',
      aspectRatio: '3:4',
    });

    // Checkpoint (GGUF included) and ordered LoRAs are forwarded exactly; an empty stack is omitted.
    const loras = [
      { name: 'krea2\\detail.safetensors', strength: 0 },
      { name: 'krea2/style/b.safetensors', strength: -0.35 },
    ];
    await (await post({ ...krea, checkpoint: 'krea2Realism.gguf', loras })).text();
    assert.equal(gatewayRequest!.checkpoint, 'krea2Realism.gguf');
    assert.deepEqual(gatewayRequest!.loras, loras);
    await (await post({ ...krea, loras: [] })).text();
    assert.equal('loras' in gatewayRequest!, false);

    // MOSS sampling settings are forwarded.
    const moss = {
      ...krea,
      model: 'moss',
      resolution: '2K',
      steps: 50,
      cfg: 3,
      sampler: 'euler',
      negativePrompt: 'blurry',
      slg: true,
      loras: [{ name: 'moss/turbo/x.safetensors', strength: 1 }],
    };
    await (await post(moss)).text();
    assert.deepEqual(gatewayRequest, {
      provider: 'comfyui',
      n: 1,
      prompt: 'a teapot',
      seed: 7,
      resolution: '2K',
      aspectRatio: '3:4',
      steps: 50,
      cfg: 3,
      sampler: 'euler',
      negativePrompt: 'blurry',
      slg: true,
      model: 'moss',
      loras: moss.loras,
    });

    // Qwen Image 2.1 takes the Krea2 fields with its own LoRA folder.
    const qwen = {
      ...krea,
      model: 'qwen21',
      checkpoint: 'qwen-image-2.1-UC-int8_convrot.safetensors',
      loras: [{ name: 'qwen21\\Fusion_2000.safetensors', strength: 0.8 }],
    };
    await (await post(qwen)).text();
    assert.deepEqual(gatewayRequest, {
      provider: 'comfyui',
      model: 'qwen21',
      n: 1,
      prompt: 'a teapot',
      seed: 7,
      resolution: '1K',
      aspectRatio: '3:4',
      checkpoint: 'qwen-image-2.1-UC-int8_convrot.safetensors',
      loras: qwen.loras,
    });

    // Paid GPT Image 2: Sunburst at medium quality, sized from resolution and aspect, no seed.
    const gpt = { model: 'gpt', prompt: ' a teapot ', resolution: '1K', aspectRatio: '3:4' };
    const gptEvents = (await (await post(gpt)).text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(gptEvents.at(-1).type, 'done');
    assert.deepEqual(gatewayRequest, {
      provider: 'openai',
      model: 'gpt-image-2.5-sunburst',
      quality: 'medium',
      prompt: 'a teapot',
      n: 1,
      size: '880x1184',
    });
    // A chosen GPT Image 2 family model replaces the Sunburst default.
    await (await post({ ...gpt, gptModel: 'gpt-image-2.6-sunburst' })).text();
    assert.equal((gatewayRequest as { model: string }).model, 'gpt-image-2.6-sunburst');
    await (await post({ ...gpt, gptModel: 'gpt-image-2.6-flare', gptQuality: 'xhigh' })).text();
    assert.equal((gatewayRequest as { quality: string }).quality, 'xhigh');
    await (await post({ ...gpt, gptQuality: 'low' })).text();
    assert.deepEqual(
      [
        (gatewayRequest as { model: string }).model,
        (gatewayRequest as { quality: string }).quality,
      ],
      ['gpt-image-2.5-sunburst', 'low'],
    );
    assert.deepEqual((await get('/api/t2i/loras?model=qwen21')).body.loras, [
      'qwen21\\detail.safetensors',
    ]);
    catalogRequests.length = 0;

    // Catalog proxies per model.
    const kreaCheckpoints = await get('/api/t2i/checkpoints?model=krea2');
    assert.equal(kreaCheckpoints.status, 200);
    assert.deepEqual(kreaCheckpoints.body.checkpoints, [
      'krea2Turbo.safetensors',
      'krea2Realism.gguf',
    ]);
    const mossLoras = await get('/api/t2i/loras?model=moss');
    assert.deepEqual(mossLoras.body.loras, ['moss\\detail.safetensors']);
    assert.deepEqual(catalogRequests, [
      '/v1/images/checkpoints?provider=comfyui&model=krea2',
      '/v1/images/loras?provider=comfyui&model=moss',
    ]);
    assert.equal((await get('/api/t2i/loras?model=sdxl-inpaint')).status, 400);
    for (const override of [
      { status: 200, type: 'text/html', body: '<html></html>' },
      { status: 500, type: 'application/json', body: '{"error":"ComfyUI is offline"}' },
      {
        status: 200,
        type: 'application/json',
        body: JSON.stringify({
          supported: true,
          provider: 'comfyui',
          model: 'krea2',
          modelFamily: 'krea2',
          loras: ['moss/wrong-family.safetensors'],
        }),
      },
    ]) {
      catalogOverride = override;
      assert.equal((await get('/api/t2i/loras?model=krea2')).status, 502);
    }
    catalogOverride = undefined;

    // Rejected before inference.
    const before = gatewayCalls;
    for (const body of [
      { ...krea, prompt: '  ' },
      { ...krea, model: 'sdxl-inpaint' },
      { ...krea, resolution: '4K' },
      { ...krea, aspectRatio: '5:8' },
      { ...krea, seed: -1 },
      { ...krea, steps: 30 },
      { ...krea, negativePrompt: 'x' },
      { ...krea, checkpoint: '../escape.safetensors' },
      { ...krea, checkpoint: 'C:/models/a.safetensors' },
      { ...krea, loras: [{ name: 'moss/x.safetensors', strength: 1 }] },
      { ...krea, loras: [{ name: 'krea2/x.safetensors', strength: 101 }] },
      {
        ...krea,
        loras: [
          { name: 'krea2/x.safetensors', strength: 1 },
          { name: 'krea2\\x.safetensors', strength: 1 },
        ],
      },
      { ...moss, steps: 4 },
      { ...moss, cfg: 11 },
      { ...moss, sampler: 'dpmpp' },
      { ...krea, referenceImages: [] },
      { ...qwen, steps: 25 },
      { ...qwen, loras: [{ name: 'krea2/x.safetensors', strength: 1 }] },
      { ...krea, seed: undefined },
      { ...gpt, seed: 7 },
      { ...gpt, checkpoint: 'krea2Turbo.safetensors' },
      { ...gpt, loras: [] },
      { ...gpt, steps: 25 },
      { ...gpt, resolution: '4K' },
      { ...gpt, quality: 'high' },
      { ...gpt, gptModel: 'gpt-image-1.5' },
      { ...gpt, gptModel: 'dall-e-3' },
      { ...krea, gptModel: 'gpt-image-2' },
      { ...gpt, gptModel: 'gpt-image-2', gptQuality: 'max' },
      { ...gpt, gptQuality: 'auto' },
      { ...krea, gptQuality: 'high' },
    ]) {
      const rejected = await post(body);
      assert.equal(rejected.status, 400, JSON.stringify(body));
    }
    assert.equal(gatewayCalls, before);
  } finally {
    close(server);
    close(gateway);
  }
});

test('GPT Image sizes stay within OpenAI limits for every aspect ratio', async () => {
  const { gptImageSize } = await import('../dist/textToImage.js');
  const { TEXT_TO_IMAGE_ASPECTS } = await import('@ai-sketch/shared/gateway');
  assert.equal(gptImageSize('1K', '1:1'), '1024x1024');
  assert.equal(gptImageSize('2K', '16:9'), '2560x1440');
  for (const resolution of ['1K', '2K'] as const)
    for (const aspect of TEXT_TO_IMAGE_ASPECTS) {
      const [width, height] = gptImageSize(resolution, aspect).split('x').map(Number) as [
        number,
        number,
      ];
      const [w, h] = aspect.split(':').map(Number) as [number, number];
      assert.ok(width % 16 === 0 && height % 16 === 0, aspect);
      assert.ok(Math.max(width, height) <= 3840 && Math.max(width / height, height / width) <= 3);
      assert.ok(width * height >= 655_360 && width * height <= 2560 * 1440 * 1.01, aspect);
      assert.ok(Math.abs(width / height - w / h) / (w / h) < 0.02, `${resolution} ${aspect}`);
    }
});
