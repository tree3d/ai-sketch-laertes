import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import express from 'express';
import sharp from 'sharp';
import { createSketchMailbox } from '../dist/mailbox.js';

const data = await mkdtemp(resolve(tmpdir(), 'sketch-mailbox-test-'));
const db = new DatabaseSync(resolve(data, 'gallery.sqlite'));
db.exec(
  `CREATE TABLE gallery (id TEXT PRIMARY KEY,title TEXT,mime TEXT,filename TEXT,bytes INTEGER,width INTEGER,height INTEGER,created_at TEXT,updated_at TEXT,deleted_at TEXT)`,
);
const png = await sharp({
  create: { width: 64, height: 48, channels: 4, background: { r: 190, g: 50, b: 90, alpha: 0.5 } },
})
  .png()
  .toBuffer();
const file = resolve(data, 'source.png');
await writeFile(file, png);
const sha = createHash('sha256').update(png).digest('hex');
const attachment = {
  path: file,
  verified: true as const,
  sha256: sha,
  size: png.length,
  mime: 'image/png',
  name: 'Delivery.png',
  url: '/mailbox/blobs/' + sha,
};
const gateway = express();
gateway.use(express.json());
const requests: { route: string; body: unknown }[] = [];
const directory = [
  {
    name: 'destination',
    status: 'live',
    handles: ['media.ready'],
    connected: true,
    lastSeenAt: new Date().toISOString(),
  },
  {
    name: 'offline',
    status: 'offline',
    handles: ['media.ready'],
    connected: false,
    lastSeenAt: new Date().toISOString(),
  },
  {
    name: 'video-only',
    status: 'live',
    handles: ['video.ready'],
    connected: true,
    lastSeenAt: new Date().toISOString(),
  },
  {
    name: 'test-sketch',
    status: 'live',
    handles: ['media.ready'],
    connected: true,
    lastSeenAt: new Date().toISOString(),
  },
];
gateway.post('/mailbox/agents', (req, res) => {
  requests.push({ route: req.path, body: req.body });
  res.json({ token: 'test-token' });
});
gateway.use((req, res, next) => {
  assert.equal(req.header('authorization'), 'Bearer test-token');
  next();
});
gateway.get('/mailbox/messages', (_req, res) => {
  const timer = setTimeout(() => res.json({ messages: [] }), 25000);
  res.on('close', () => clearTimeout(timer));
});
gateway.get('/mailbox/apps', (_req, res) => res.json({ apps: directory }));
gateway.post('/mailbox/blobs', express.raw({ type: 'image/png' }), (req, res) => {
  requests.push({ route: req.path, body: req.body });
  res.json({
    sha256: createHash('sha256').update(req.body).digest('hex'),
    size: req.body.length,
    mime: 'image/png',
    existed: false,
  });
});
gateway.post('/mailbox/messages', (req, res) => {
  requests.push({ route: req.path, body: req.body });
  res.json({ message_id: 'sent-1', delivered_to: 1, recipient: directory[0] });
});
gateway.post('/mailbox/agents/offline', (req, res) => {
  requests.push({ route: req.path, body: req.body });
  res.json({ ok: true });
});
const gatewayServer = createServer(gateway);
await new Promise<void>((r) => gatewayServer.listen(0, '127.0.0.1', r));
const address = gatewayServer.address() as { port: number };
let mailbox = createSketchMailbox({
  db,
  data,
  baseUrl: `http://127.0.0.1:${address.port}`,
  name: 'test-sketch',
});
const api = express();
api.use('/api', (req, res, next) => {
  if (req.header('x-sketch-passcode') !== 'test-passcode') return res.status(401).end();
  next();
});
mailbox.registerRoutes(api);
const server = createServer(api);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
async function get(route: string) {
  const r = await fetch(base + route, { headers: { 'x-sketch-passcode': 'test-passcode' } });
  assert.equal(r.status, 200);
  return r.json();
}
async function send(to: string, bytes: Buffer = png, title = 'Canvas á') {
  return fetch(base + '/api/mailbox/send', {
    method: 'POST',
    headers: {
      'content-type': 'image/png',
      'x-mailbox-to': to,
      'x-sketch-title': encodeURIComponent(title),
      'x-sketch-passcode': 'test-passcode',
    },
    body: bytes,
  });
}
try {
  await mailbox.receive(
    {
      id: 'delivery-1',
      recipient: 'test-sketch',
      body: 'Incoming image',
      kind: 'media.ready',
      from: 'source-app',
    },
    [attachment],
  );
  await mailbox.receive({ id: 'delivery-1', recipient: 'test-sketch', body: 'Duplicate' }, [
    attachment,
  ]);
  let inbox = await get('/api/mailbox/images');
  assert.equal(inbox.images.length, 1);
  assert.equal(inbox.images[0].width, 64);
  assert.equal(inbox.images[0].height, 48);
  assert.equal(inbox.images[0].sender, 'source-app');
  assert.equal(inbox.images[0].title, 'Delivery');
  const row = db.prepare('SELECT filename FROM gallery').get() as { filename: string };
  const stored = await readFile(resolve(data, 'blobs', row.filename));
  assert.deepEqual(await sharp(stored).raw().toBuffer(), await sharp(png).raw().toBuffer());
  await assert.rejects(() =>
    mailbox.receive({ id: 'corrupt', recipient: 'test-sketch', body: 'Bad hash' }, [
      { ...attachment, sha256: '0'.repeat(64) },
    ]),
  );
  await assert.rejects(() =>
    mailbox.receive({ id: 'bad-type', recipient: 'test-sketch', body: 'Bad MIME' }, [
      { ...attachment, mime: 'image/jpeg' },
    ]),
  );
  await assert.rejects(() =>
    mailbox.receive({ id: 'too-large', recipient: 'test-sketch', body: 'Large image' }, [
      { ...attachment, size: 26 * 1024 * 1024 },
    ]),
  );
  await assert.rejects(() =>
    mailbox.receive({ id: 'atomic', recipient: 'test-sketch', body: 'Two files' }, [
      attachment,
      { ...attachment, mime: 'image/jpeg' },
    ]),
  );
  assert.equal((await get('/api/mailbox/images')).images.length, 1);
  assert.equal((await get('/api/mailbox/images?after=1')).images.length, 0);
  assert.equal((await fetch(base + '/api/mailbox/images')).status, 401);
  await mailbox.start();
  const registration = requests.find((r) => r.route === '/mailbox/agents')!.body as {
    role: string;
    name: string;
    handles: string[];
    delivery_mode: string;
  };
  assert.deepEqual(registration.handles, ['media.ready']);
  assert.equal(registration.role, 'app');
  assert.equal(registration.delivery_mode, 'lease');
  assert.equal(
    (await get('/api/mailbox/apps')).apps.some((a: { name: string }) => a.name === 'test-sketch'),
    false,
  );
  assert.equal((await send('destination')).status, 200);
  const sent = requests.find((r) => r.route === '/mailbox/messages')!.body as {
    to: string;
    kind: string;
    body: string;
    payload: Record<string, unknown>;
    attachments: { sha256: string; mime: string }[];
    require_live?: boolean;
  };
  assert.equal(sent.to, 'destination');
  assert.equal(sent.kind, 'media.ready');
  assert.equal(sent.payload.title, 'Canvas á');
  assert.equal(sent.payload.width, 64);
  assert.equal(sent.attachments.length, 1);
  assert.equal(sent.attachments[0].mime, 'image/png');
  assert.ok(sent.require_live !== false);
  assert.ok(!JSON.stringify(sent).includes('base64'));
  assert.ok(!JSON.stringify(sent).includes(file));
  assert.equal((await send('offline')).status, 409);
  assert.equal((await send('video-only')).status, 422);
  assert.equal((await send('*')).status, 400);
  assert.equal((await send('test-sketch')).status, 400);
  assert.equal((await send('destination', Buffer.from('invalid'))).status, 400);
  assert.equal(requests.filter((r) => r.route === '/mailbox/messages').length, 1);
  await mailbox.stop();
  assert.ok(requests.some((r) => r.route === '/mailbox/agents/offline'));
  mailbox = createSketchMailbox({
    db,
    data,
    baseUrl: `http://127.0.0.1:${address.port}`,
    name: 'test-sketch',
  });
  await mailbox.receive({ id: 'delivery-1', recipient: 'test-sketch', body: 'Crash redelivery' }, [
    attachment,
  ]);
  assert.equal(
    (db.prepare('SELECT count(*) AS count FROM mailbox_images').get() as { count: number }).count,
    1,
  );
  inbox = await get('/api/mailbox/images');
  assert.equal(inbox.images.length, 1);
  console.log(
    'Mailbox storage and API checks passed: durable pixels, atomic batches, duplicate/restart safety, validation, directory, attachment-only send, passcode, offline/kind errors, shutdown.',
  );
} finally {
  await mailbox.stop();
  await Promise.all([
    new Promise<void>((r) => server.close(() => r())),
    new Promise<void>((r) => gatewayServer.close(() => r())),
  ]);
  db.close();
  assert.ok(resolve(data).startsWith(resolve(tmpdir()) + sep));
  await rm(data, { recursive: true, force: true });
}
