import express, { type Express } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { z } from 'zod';
import {
  createReceiver,
  RecipientNotLiveError,
  KindNotHandledError,
  InvalidAppRecipientError,
  type Message,
  type VerifiedFile,
} from './vendor/mailbox-receiver/index.js';

export const IMAGE_KIND = 'media.ready';
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_PIXELS = 32 * 1024 * 1024;
const formats: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
};
async function imageBytes(bytes: Buffer, mime: string) {
  if (!formats[mime] || !bytes.length || bytes.length > MAX_BYTES)
    throw new Error('Use a PNG, JPEG, or WebP image of at most 25 MB.');
  const input = sharp(bytes, { limitInputPixels: MAX_PIXELS });
  const meta = await input.metadata();
  if (
    meta.format !== formats[mime] ||
    !meta.width ||
    !meta.height ||
    meta.width > 8192 ||
    meta.height > 8192 ||
    (meta.pages ?? 1) > 1
  )
    throw new Error(
      'Unsupported image format or dimensions (maximum 8192 per side, 32 megapixels).',
    );
  const png = await input.rotate().png().toBuffer({ resolveWithObject: true });
  if (png.data.length > MAX_BYTES) throw new Error('Decoded image exceeds 25 MB.');
  return { bytes: png.data, width: png.info.width, height: png.info.height };
}

export function createSketchMailbox(options: {
  db: DatabaseSync;
  data: string;
  baseUrl: string;
  name: string;
}) {
  const { db, data, baseUrl, name } = options;
  const blobs = resolve(data, 'blobs');
  db.exec(`CREATE TABLE IF NOT EXISTS mailbox_deliveries (message_id TEXT PRIMARY KEY, completed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mailbox_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mailbox_images (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT NOT NULL,
      attachment_index INTEGER NOT NULL, gallery_id TEXT NOT NULL UNIQUE,
      sender TEXT NOT NULL, received_at TEXT NOT NULL,
      UNIQUE(message_id, attachment_index)
    );`);
  db.prepare('INSERT OR IGNORE INTO mailbox_state (key,value) VALUES (?,?)').run(
    'inbox_id',
    randomUUID(),
  );
  const inboxId = (
    db.prepare('SELECT value FROM mailbox_state WHERE key=?').get('inbox_id') as { value: string }
  ).value;
  let running = false,
    stopping = false,
    error = '';
  let startup: Promise<void> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function receive(message: Message, files: VerifiedFile[]) {
    if (db.prepare('SELECT 1 FROM mailbox_deliveries WHERE message_id=?').get(message.id)) return;
    const images = [];
    for (let index = 0; index < files.length; index++) {
      const file = files[index]!;
      if (!file.mime.startsWith('image/')) continue;
      if (file.size > MAX_BYTES) throw new Error('Attachment exceeds 25 MB.');
      const original = await readFile(file.path);
      // The reference receiver verifies delivery; verify our copy again before storage.
      if (
        original.length !== file.size ||
        createHash('sha256').update(original).digest('hex') !== file.sha256
      )
        throw new Error('Verified attachment changed before it could be stored.');
      const image = await imageBytes(original, file.mime);
      const id = `mail-${createHash('sha256')
        .update(message.id + ':' + index)
        .digest('hex')
        .slice(0, 32)}`;
      const title =
        (typeof message.payload?.title === 'string'
          ? message.payload.title
          : (file.name ?? 'Received image')
        )
          .replace(/\.[a-z0-9]{2,5}$/i, '')
          .trim()
          .slice(0, 120) || 'Received image';
      const filename = `${id}.png`;
      await mkdir(blobs, { recursive: true });
      const temporary = resolve(blobs, `${id}.${randomUUID()}.tmp`);
      await writeFile(temporary, image.bytes);
      await rename(temporary, resolve(blobs, filename));
      await sharp(image.bytes)
        .resize(480, 480, { fit: 'inside' })
        .webp({ quality: 75 })
        .toFile(resolve(blobs, `${id}.thumb.webp`));
      images.push({
        id,
        title,
        filename,
        bytes: image.bytes.length,
        width: image.width,
        height: image.height,
        index,
      });
    }
    if (!images.length) throw new Error('No supported image attachment was provided.');
    const now = new Date().toISOString();
    // Files are durable before publishing the batch; all database effects are atomic.
    db.exec('BEGIN');
    try {
      for (const image of images) {
        db.prepare(
          'INSERT OR IGNORE INTO gallery (id,title,mime,filename,bytes,width,height,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        ).run(
          image.id,
          image.title,
          'image/png',
          image.filename,
          image.bytes,
          image.width,
          image.height,
          now,
          now,
        );
        db.prepare(
          'INSERT OR IGNORE INTO mailbox_images (message_id,attachment_index,gallery_id,sender,received_at) VALUES (?,?,?,?,?)',
        ).run(message.id, image.index, image.id, String(message.from ?? 'External app'), now);
      }
      db.prepare('INSERT INTO mailbox_deliveries (message_id,completed_at) VALUES (?,?)').run(
        message.id,
        now,
      );
      db.exec('COMMIT');
    } catch (cause) {
      db.exec('ROLLBACK');
      throw cause;
    }
  }
  const receiver = createReceiver({
    baseUrl,
    name,
    dataDir: resolve(data, 'mailbox-receiver'),
    description: 'AI Sketch canvas editor: receive images and send painted canvases',
    handlers: { [IMAGE_KIND]: receive },
    log: (message) => console.warn(`[mailbox] ${message}`),
  });
  async function start() {
    if (running || stopping) return;
    if (startup) return startup;
    startup = receiver
      .start()
      .then(() => {
        running = true;
        error = '';
      })
      .catch((cause) => {
        error = cause instanceof Error ? cause.message : 'Mailbox unavailable';
        console.warn(`[mailbox] ${error}`);
        if (!stopping) {
          retry = setTimeout(() => void start(), 5000);
          retry.unref();
        }
      })
      .finally(() => {
        startup = undefined;
      });
    return startup;
  }
  async function stop() {
    stopping = true;
    clearTimeout(retry);
    await startup;
    if (running) await receiver.stop();
    running = false;
  }
  function registerRoutes(app: Express) {
    app.get('/api/mailbox/images', (req, res) => {
      const after = z.coerce
        .number()
        .int()
        .nonnegative()
        .safeParse(req.query.after ?? 0);
      if (!after.success) return res.status(400).json({ error: 'Invalid image cursor' });
      const newest = req.query.after === undefined;
      const images = db
        .prepare(
          `SELECT m.seq,m.gallery_id AS id,m.sender,m.received_at AS receivedAt,
        g.title,g.width,g.height FROM mailbox_images m JOIN gallery g ON g.id=m.gallery_id
        WHERE m.seq>? AND g.deleted_at IS NULL ORDER BY m.seq ${newest ? 'DESC' : 'ASC'} LIMIT 100`,
        )
        .all(after.data);
      res.json({ name, inboxId, running, error, images: newest ? images.reverse() : images });
    });
    app.get('/api/mailbox/apps', async (_req, res) => {
      if (!running) return res.status(503).json({ error: error || 'Mailbox is connecting.' });
      try {
        res.json({ name, apps: (await receiver.listApps()).filter((app) => app.name !== name) });
      } catch {
        res.status(502).json({ error: 'Could not load the app directory. Try refreshing.' });
      }
    });
    app.post(
      '/api/mailbox/send',
      express.raw({ type: 'image/png', limit: MAX_BYTES }),
      async (req, res) => {
        if (!running) return res.status(503).json({ error: error || 'Mailbox is connecting.' });
        const to = z.string().trim().min(1).max(200).safeParse(req.header('x-mailbox-to'));
        let rawTitle;
        try {
          rawTitle = decodeURIComponent(req.header('x-sketch-title') ?? '');
        } catch {
          rawTitle = '';
        }
        const title = z.string().trim().min(1).max(120).safeParse(rawTitle);
        if (!to.success || !title.success || !Buffer.isBuffer(req.body))
          return res.status(400).json({ error: 'Choose an app and provide a PNG canvas.' });
        let image;
        try {
          image = await imageBytes(req.body, 'image/png');
        } catch {
          return res
            .status(400)
            .json({ error: 'Use a valid PNG canvas of at most 25 MB and 32 megapixels.' });
        }
        try {
          const app = (await receiver.listApps()).find((entry) => entry.name === to.data);
          if (!app || app.name === name)
            return res.status(400).json({ error: 'Choose an external app from the directory.' });
          if (!app.handles.includes(IMAGE_KIND))
            return res.status(422).json({ error: 'This app does not accept images.' });
          if (app.status !== 'live')
            return res
              .status(409)
              .json({ error: 'The destination app is offline. Refresh and try again.' });
          const blob = await receiver.uploadBlob(image.bytes, 'image/png');
          const result = await receiver.send({
            to: app.name,
            kind: IMAGE_KIND,
            body: `Canvas from AI Sketch: ${title.data}`,
            payload: { title: title.data, width: image.width, height: image.height },
            attachments: [{ sha256: blob.sha256, mime: blob.mime, name: `${title.data}.png` }],
          });
          res.json({ messageId: result.message_id, recipient: result.recipient });
        } catch (cause) {
          const code =
            cause instanceof RecipientNotLiveError
              ? 409
              : cause instanceof KindNotHandledError
                ? 422
                : cause instanceof InvalidAppRecipientError
                  ? 400
                  : 502;
          res
            .status(code)
            .json({ error: cause instanceof Error ? cause.message : 'Image delivery failed.' });
        }
      },
    );
  }
  return { start, stop, registerRoutes, receive };
}
