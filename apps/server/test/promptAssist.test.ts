import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { close, listen } from './helpers.ts';

test('prompt assistant uses the local Ollama lane and its Docker controls', async () => {
  const chats: Record<string, unknown>[] = [];
  const power: { path: string; body: unknown }[] = [];
  let running = true;
  let reply = 'A misty forest at dawn, volumetric light.';
  let chatError: { status: number; body: unknown } | undefined;
  const gateway = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const url = req.url!;
    const status = (state: string, extra = {}) => ({
      status: state,
      message: null,
      container: 'ollama',
      url: 'http://127.0.0.1:11434',
      ...extra,
    });
    if (url === '/v1/llm/docker')
      return json(200, running ? status('ready') : status('idle', { lastError: 'pull failed' }));
    if (url === '/v1/llm/docker/start' || url === '/v1/llm/docker/stop') {
      power.push({ path: url, body: JSON.parse(raw || '{}') });
      running = url.endsWith('start');
      return json(
        running ? 202 : 200,
        running
          ? status('starting', { message: 'Starting the container…', model: 'x' })
          : status('idle'),
      );
    }
    if (url === '/v1/llm/models')
      return json(200, {
        provider: 'ollama',
        up: running,
        models: running
          ? [
              {
                name: 'qwen3.8:27b',
                parameterSize: '27B',
                quantization: 'Q4_K_M',
                capabilities: ['completion', 'vision', 'thinking'],
                thinking: true,
                loaded: true,
                vramBytes: 1,
              },
              { name: 'gemma4:12b', capabilities: ['completion'], thinking: false, loaded: false },
            ]
          : [],
      });
    if (url === '/v1/llm/chat') {
      chats.push(JSON.parse(raw));
      if (chatError) return json(chatError.status, chatError.body);
      return json(200, {
        result: {
          provider: 'ollama',
          model: 'qwen3.8:27b',
          text: reply,
          thinkingApplied: false,
          timing: { totalMs: 1 },
        },
      });
    }
    json(404, { error: { code: 'NOT_FOUND', message: url } });
  });
  const gatewayPort = await listen(gateway);
  process.env.SKETCH_IMAGE_GATEWAY_URL = `http://127.0.0.1:${gatewayPort}`;
  const dataDir = mkdtempSync(join(tmpdir(), 'sketch-assist-'));
  const { registerPromptAssist } = await import('../dist/promptAssist.js');
  const app = express();
  registerPromptAssist(app, { dataDir });
  const server = createServer(app);
  const port = await listen(server);
  const call = async (
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      ...(body !== undefined
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON for assertions
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  try {
    // Settings: defaults, persisted, validated.
    assert.deepEqual((await call('/api/assist/settings')).body, {
      model: '',
      think: false,
      extraSystemPrompt: '',
    });
    const settings = { model: '', think: true, extraSystemPrompt: 'Always watercolor.' };
    assert.equal((await call('/api/assist/settings', settings, 'PUT')).status, 200);
    assert.deepEqual((await call('/api/assist/settings')).body, settings);
    assert.equal(
      (await call('/api/assist/settings', { ...settings, extra: 1 }, 'PUT')).status,
      400,
    );

    // No model chosen: rejected before any chat (the gateway has no default).
    const unchosen = await call('/api/assist/enhance', { prompt: 'a forest', target: 't2i-krea2' });
    assert.equal(unchosen.status, 400);
    assert.equal(unchosen.body.code, 'NO_MODEL');
    assert.equal(chats.length, 0);

    // Enhance: chosen model, extra prompt and target guidance in system.
    await call('/api/assist/settings', { ...settings, model: 'qwen3.8:27b' }, 'PUT');
    const enhanced = await call('/api/assist/enhance', {
      prompt: ' a forest ',
      target: 't2i-krea2',
    });
    assert.equal(enhanced.status, 200);
    assert.equal(enhanced.body.prompt, 'A misty forest at dawn, volumetric light.');
    const first = chats[0]!;
    assert.equal(first.provider, 'ollama');
    assert.equal(first.model, 'qwen3.8:27b');
    assert.equal(first.think, true);
    assert.deepEqual(first.images, []);
    assert.deepEqual(first.options, { temperature: 0.55, top_k: 30, top_p: 0.9, min_p: 0.05 });
    assert.match(first.system as string, /Prompt Administrator/);
    assert.match(first.system as string, /Krea 2 text-to-image/);
    assert.match(
      first.system as string,
      /ADDITIONAL INSTRUCTIONS FROM THE USER:\nAlways watercolor\./,
    );
    assert.equal(first.user, 'USER REQUEST:\na forest');

    // Chosen model, canvas image, tag-wrapped answer with leaked reasoning.
    await call('/api/assist/settings', { ...settings, model: 'gemma4:12b' }, 'PUT');
    reply = 'Okay, let me think.\n\n<final_output>1girl, red scarf, snow</final_output>';
    const image = 'data:image/jpeg;base64,AAAA';
    const live = await call('/api/assist/enhance', { prompt: 'girl', target: 'live', image });
    assert.equal(live.body.prompt, '1girl, red scarf, snow');
    assert.equal(chats[1]!.model, 'gemma4:12b');
    assert.deepEqual(chats[1]!.images, [image]);
    assert.match(chats[1]!.system as string, /Danbooru-style tags/);
    assert.match(chats[1]!.system as string, /<final_output>/);
    reply = 'Plain prose.';
    await call('/api/assist/enhance', {
      prompt: 'girl',
      target: 'live',
      checkpoint: 'fasciummossSFTARTY_v15_int8.safetensors',
    });
    assert.match(chats[2]!.system as string, /MOSS Image model refining a sketch/);

    // Refine sends the prompt and requested changes; no sampling override.
    reply = 'Reasoning: shorter.\n\nA small red boat.';
    const refined = await call('/api/assist/refine', {
      prompt: 'A big red boat on a lake',
      instructions: 'make it smaller',
      target: 'gpt-image-2',
    });
    assert.equal(refined.body.prompt, 'A small red boat.');
    assert.deepEqual(JSON.parse(chats[3]!.user as string), {
      prompt: 'A big red boat on a lake',
      requestedChanges: 'make it smaller',
    });
    assert.equal('options' in chats[3]!, false);
    assert.match(chats[3]!.system as string, /You refine an existing creative prompt/);
    assert.match(chats[3]!.system as string, /GPT Image edits the attached sketch canvas/);

    // Stopped or missing model: the gateway code reaches the browser; nothing is started.
    chatError = {
      status: 503,
      body: { error: { code: 'OLLAMA_UNAVAILABLE', message: 'Ollama is down', retryable: true } },
    };
    const down = await call('/api/assist/enhance', { prompt: 'x', target: 'flux-3' });
    assert.deepEqual(down, {
      status: 503,
      body: { error: 'Ollama is down', code: 'OLLAMA_UNAVAILABLE' },
    });
    chatError = {
      status: 404,
      body: { error: { code: 'MODEL_NOT_INSTALLED', message: 'Not installed', retryable: false } },
    };
    const missing = await call('/api/assist/enhance', { prompt: 'x', target: 'flux-3' });
    assert.deepEqual(missing.body, { error: 'Not installed', code: 'MODEL_NOT_INSTALLED' });
    chatError = undefined;
    assert.equal(power.length, 0);

    // Rejected before any chat.
    const before = chats.length;
    for (const body of [
      { prompt: '  ', target: 'flux-3' },
      { prompt: 'x', target: 'sdxl' },
      { prompt: 'x', target: 'flux-3', image: 'data:image/gif;base64,AAAA' },
      { prompt: 'x', target: 'flux-3', model: 'other' },
      { prompt: 'x'.repeat(4001), target: 'flux-3' },
    ])
      assert.equal((await call('/api/assist/enhance', body)).status, 400, JSON.stringify(body));
    assert.equal(chats.length, before);

    // Container status, models, start/stop.
    assert.deepEqual((await call('/api/assist/docker')).body, {
      status: 'ready',
      message: null,
      model: null,
      lastError: null,
    });
    const models = await call('/api/assist/models');
    assert.deepEqual(models.body.models[0], {
      name: 'qwen3.8:27b',
      parameterSize: '27B',
      quantization: 'Q4_K_M',
      thinking: true,
      vision: true,
      loaded: true,
    });
    assert.equal(models.body.models[1].vision, false);
    assert.equal((await call('/api/assist/stop', {})).body.status, 'idle');
    assert.deepEqual((await call('/api/assist/models')).body.models, []);
    assert.equal((await call('/api/assist/docker')).body.lastError, 'pull failed');
    // Start passes the saved model (gemma4:12b, from the live enhance above).
    const started = await call('/api/assist/start', {});
    assert.equal(started.status, 202);
    assert.equal(started.body.status, 'starting');
    await call('/api/assist/settings', { ...settings, model: '' }, 'PUT');
    await call('/api/assist/start', {});
    assert.deepEqual(power, [
      { path: '/v1/llm/docker/stop', body: {} },
      { path: '/v1/llm/docker/start', body: { model: 'gemma4:12b' } },
      { path: '/v1/llm/docker/start', body: {} },
    ]);
  } finally {
    close(server);
    close(gateway);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
