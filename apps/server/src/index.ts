import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import { API_PORT } from '@ai-sketch/shared/ports';
import { registerImageEdit } from './imageEdit.js';
import { registerImageGeneration } from './imageGeneration.js';
import { registerLiveRender } from './liveRender.js';
import { registerTextToImage } from './textToImage.js';
import { registerPromptAssist } from './promptAssist.js';
import { createSketchMailbox } from './mailbox.js';
import { registerDocuments } from './documents.js';
import { gatewayUrl } from './gatewayStream.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const data = resolve(process.env.SKETCH_DATA_DIR ?? resolve(root, 'data'));
const blobs = resolve(data, 'blobs');
mkdirSync(blobs, { recursive: true });
const db = new DatabaseSync(resolve(data, 'gallery.sqlite'));
db.exec(`CREATE TABLE IF NOT EXISTS gallery (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, mime TEXT NOT NULL,
  filename TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);`);

const app = express();
app.disable('x-powered-by');
const passcode = process.env.SKETCH_PASSCODE;
app.use('/api', (req, res, next) => {
  if (!passcode || req.path === '/health' || req.header('x-sketch-passcode') === passcode)
    return next();
  res.status(401).json({ error: 'Passcode required' });
});
app.get('/api/health', (_req, res) => res.json({ ok: true }));
registerImageGeneration(app);
registerLiveRender(app);
registerTextToImage(app);
registerImageEdit(app);
registerPromptAssist(app, { dataDir: data });
const mailbox = createSketchMailbox({
  db,
  data,
  baseUrl: process.env.SKETCH_MAILBOX_URL ?? process.env.MAILBOX_URL ?? gatewayUrl,
  name: process.env.SKETCH_MAILBOX_NAME ?? 'ai-sketch',
});
mailbox.registerRoutes(app);
registerDocuments(app, { db, data });
app.get('/api/gallery', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT g.id,g.title,g.mime,g.filename,g.bytes,g.width,g.height,g.created_at,g.updated_at,
        CASE WHEN m.gallery_id IS NULL THEN 'upload' ELSE 'mailbox' END AS source
       FROM gallery g LEFT JOIN mailbox_images m ON m.gallery_id=g.id
       WHERE g.deleted_at IS NULL ORDER BY g.updated_at DESC`,
    )
    .all();
  res.json(rows);
});
const upload = express.raw({
  type: ['image/png', 'image/jpeg', 'image/webp', 'application/zip', 'application/octet-stream'],
  limit: '100mb',
});
app.post('/api/gallery', upload, async (req, res) => {
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length)
      return res.status(400).json({ error: 'Empty upload' });
    const mime = req.header('content-type')?.split(';')[0] ?? 'application/octet-stream';
    if (
      ![
        'image/png',
        'image/jpeg',
        'image/webp',
        'application/zip',
        'application/octet-stream',
      ].includes(mime)
    )
      return res.status(415).json({ error: 'Unsupported file type' });
    const id = crypto.randomUUID();
    const title = z
      .string()
      .trim()
      .min(1)
      .max(120)
      .catch('Untitled')
      .parse(req.header('x-sketch-title'));
    const filename = `${id}.${mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'psk'}`;
    let width: number | null = null,
      height: number | null = null;
    if (mime.startsWith('image/')) {
      const meta = await sharp(req.body).metadata();
      width = meta.width ?? null;
      height = meta.height ?? null;
      await sharp(req.body)
        .resize(480, 480, { fit: 'inside' })
        .webp({ quality: 75 })
        .toFile(resolve(blobs, `${id}.webp`));
    }
    await writeFile(resolve(blobs, filename), req.body);
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO gallery (id,title,mime,filename,bytes,width,height,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(id, title, mime, filename, req.body.length, width, height, now, now);
    res.status(201).json({
      id,
      title,
      mime,
      bytes: req.body.length,
      width,
      height,
      created_at: now,
      updated_at: now,
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Upload failed' });
  }
});
app.get('/api/gallery/:id', async (req, res) => {
  const row = db
    .prepare('SELECT filename,mime FROM gallery WHERE id=? AND deleted_at IS NULL')
    .get(req.params.id) as { filename: string; mime: string } | undefined;
  if (!row) return res.status(404).end();
  res.type(row.mime).send(await readFile(resolve(blobs, row.filename)));
});
app.get('/api/gallery/:id/thumb', async (req, res) => {
  const row = db
    .prepare('SELECT mime FROM gallery WHERE id=? AND deleted_at IS NULL')
    .get(req.params.id) as { mime: string } | undefined;
  if (!row) return res.status(404).end();
  const mailboxThumb = resolve(blobs, `${req.params.id}.thumb.webp`);
  const path = existsSync(mailboxThumb) ? mailboxThumb : resolve(blobs, `${req.params.id}.webp`);
  if (!existsSync(path)) return res.status(404).end();
  res.type('image/webp').send(await readFile(path));
});
app.patch('/api/gallery/:id', express.json(), (req, res) => {
  const parsed = z.object({ title: z.string().trim().min(1).max(120) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid title' });
  const result = db
    .prepare('UPDATE gallery SET title=?,updated_at=? WHERE id=? AND deleted_at IS NULL')
    .run(parsed.data.title, new Date().toISOString(), req.params.id);
  res.status(result.changes ? 204 : 404).end();
});
app.delete('/api/gallery/:id', async (req, res) => {
  const row = db
    .prepare('SELECT filename FROM gallery WHERE id=? AND deleted_at IS NULL')
    .get(req.params.id) as { filename: string } | undefined;
  if (!row) return res.status(404).end();
  db.prepare('UPDATE gallery SET deleted_at=? WHERE id=?').run(
    new Date().toISOString(),
    req.params.id,
  );
  res.status(204).end();
});

const web = resolve(root, 'apps/web/dist');
if (existsSync(web)) {
  app.use(express.static(web));
  app.get('/{*path}', (_req, res) => res.sendFile(resolve(web, 'index.html')));
}
const cert = resolve(root, 'certs/lan.pem');
const key = resolve(root, 'certs/lan-key.pem');
const port = Number(process.env.PORT ?? API_PORT);
const server =
  existsSync(cert) && existsSync(key)
    ? createHttpsServer({ cert: readFileSync(cert), key: readFileSync(key) }, app)
    : createHttpServer(app);
server.listen(port, '0.0.0.0', () =>
  console.log(
    `AI Sketch server listening on ${existsSync(cert) ? 'https' : 'http'}://0.0.0.0:${port}`,
  ),
);
void mailbox.start();
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await mailbox.stop();
  } catch (error) {
    console.warn('Mailbox shutdown failed', error);
  }
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
