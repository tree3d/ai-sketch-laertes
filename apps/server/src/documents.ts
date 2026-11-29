import type { Express } from 'express';
import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import {
  MAX_LAYERS,
  PACKAGE_FORMAT,
  PACKAGE_MAGIC,
  PACKAGE_VERSION,
  type ServerDocument,
} from '@ai-sketch/shared/document-package';

/**
 * Layered canvases shared between devices. The browser uploads one package per
 * document (format: `@ai-sketch/shared/document-package`) and the server keeps it verbatim,
 * keyed by document id, with a revision that increases on every save. A save names
 * the revision it was based on; a different current revision is a 409 conflict
 * unless the client explicitly forces the overwrite.
 */

export const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const MAX_SIDE = 16384;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const idSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);
const range = z.object({
  offset: z.number().int().min(0),
  length: z.number().int().min(1),
});
const manifestSchema = z.object({
  format: z.literal(PACKAGE_FORMAT),
  version: z.literal(PACKAGE_VERSION),
  id: idSchema,
  title: z.string().trim().min(1).max(120),
  width: z.number().int().min(1).max(MAX_SIDE),
  height: z.number().int().min(1).max(MAX_SIDE),
  updatedAt: z.number().finite(),
  boundingBoxes: z.array(z.unknown()).max(100).optional(),
  boundingBoxesVisible: z.boolean().optional(),
  thumbnail: range,
  layers: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().max(200),
        visible: z.boolean(),
        opacity: z.number().min(0).max(1),
        blendMode: z.string().max(32).optional(),
        image: range,
      }),
    )
    .min(1)
    .max(MAX_LAYERS),
});
type Manifest = z.infer<typeof manifestSchema>;

export class PackageError extends Error {}

/** Checks a package's framing, manifest, and that every image is a PNG of the right size. */
export function parsePackage(body: Buffer): { manifest: Manifest; thumbnail: Buffer } {
  if (body.length < 12 || body.toString('latin1', 0, 8) !== PACKAGE_MAGIC)
    throw new PackageError('Not an AI Sketch document package');
  const manifestLength = body.readUInt32LE(8);
  const dataStart = 12 + manifestLength;
  if (dataStart > body.length) throw new PackageError('Truncated document package');
  let json: unknown;
  try {
    json = JSON.parse(body.toString('utf8', 12, dataStart));
  } catch {
    throw new PackageError('Invalid document manifest');
  }
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) throw new PackageError('Invalid document manifest');
  const manifest = parsed.data;
  const slice = ({ offset, length }: { offset: number; length: number }) => {
    if (dataStart + offset + length > body.length)
      throw new PackageError('Document image is outside the package');
    const bytes = body.subarray(dataStart + offset, dataStart + offset + length);
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE))
      throw new PackageError('Document images must be PNG');
    return bytes;
  };
  const layerIds = new Set<string>();
  for (const layer of manifest.layers) {
    if (layerIds.has(layer.id)) throw new PackageError('Duplicate layer id');
    layerIds.add(layer.id);
    const png = slice(layer.image);
    // IHDR width/height follow the signature, chunk length and type.
    if (png.readUInt32BE(16) !== manifest.width || png.readUInt32BE(20) !== manifest.height)
      throw new PackageError('Layer size does not match the document');
  }
  return { manifest, thumbnail: slice(manifest.thumbnail) };
}

interface Row {
  id: string;
  title: string;
  width: number;
  height: number;
  layers: number;
  bytes: number;
  revision: number;
  saved_at: string;
  deleted_at: string | null;
}
const listItem = (row: Row): ServerDocument => ({
  id: row.id,
  title: row.title,
  width: row.width,
  height: row.height,
  layers: row.layers,
  bytes: row.bytes,
  revision: row.revision,
  savedAt: row.saved_at,
});

export function registerDocuments(app: Express, { db, data }: { db: DatabaseSync; data: string }) {
  const dir = resolve(data, 'documents');
  mkdirSync(dir, { recursive: true });
  db.exec(`CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
    layers INTEGER NOT NULL, bytes INTEGER NOT NULL, revision INTEGER NOT NULL,
    saved_at TEXT NOT NULL, deleted_at TEXT
  );`);
  const get = (id: string) =>
    db.prepare('SELECT * FROM documents WHERE id=?').get(id) as Row | undefined;
  const live = (id: string) => {
    const row = get(id);
    return row && !row.deleted_at ? row : undefined;
  };
  const file = (id: string, ext: string) => resolve(dir, `${id}.${ext}`);

  app.get('/api/documents', (_req, res) => {
    const rows = db
      .prepare('SELECT * FROM documents WHERE deleted_at IS NULL ORDER BY saved_at DESC')
      .all() as unknown as Row[];
    res.set('cache-control', 'no-store').json(rows.map(listItem));
  });

  app.get('/api/documents/:id', async (req, res) => {
    const row = idSchema.safeParse(req.params.id).success ? live(req.params.id) : undefined;
    if (!row) return res.status(404).json({ error: 'Canvas not found on the server' });
    res
      .set({
        'cache-control': 'no-store',
        'x-sketch-revision': String(row.revision),
        'x-sketch-saved-at': row.saved_at,
      })
      .type('application/octet-stream')
      .send(await readFile(file(row.id, 'sketch')));
  });

  app.get('/api/documents/:id/thumb', async (req, res) => {
    const row = idSchema.safeParse(req.params.id).success ? live(req.params.id) : undefined;
    if (!row || !existsSync(file(row.id, 'webp'))) return res.status(404).end();
    res
      .set('cache-control', 'no-store')
      .type('image/webp')
      .send(await readFile(file(row.id, 'webp')));
  });

  app.put(
    '/api/documents/:id',
    express.raw({ type: 'application/octet-stream', limit: MAX_PACKAGE_BYTES }),
    async (req, res) => {
      const id = req.params.id as string;
      if (!idSchema.safeParse(id).success) return res.status(400).json({ error: 'Invalid id' });
      const base = Number(req.header('x-sketch-base-revision') ?? '0');
      if (!Number.isInteger(base) || base < 0)
        return res.status(400).json({ error: 'Invalid base revision' });
      const force = req.header('x-sketch-force') === '1';
      if (!Buffer.isBuffer(req.body) || !req.body.length)
        return res.status(400).json({ error: 'Empty upload' });
      let parsed: ReturnType<typeof parsePackage>;
      try {
        parsed = parsePackage(req.body);
      } catch (error) {
        return res.status(400).json({ error: (error as Error).message });
      }
      if (parsed.manifest.id !== id)
        return res.status(400).json({ error: 'Document id does not match' });
      const conflict = () => {
        const current = live(id);
        return !force && (current?.revision ?? 0) !== base ? (current ?? null) : undefined;
      };
      // Fail fast before the thumbnail work; checked again before publishing.
      const early = conflict();
      if (early !== undefined)
        return res.status(409).json({
          error: 'The server copy changed on another device',
          revision: early?.revision ?? 0,
          savedAt: early?.saved_at ?? null,
        });
      const token = crypto.randomUUID();
      const tmpPackage = file(id, `${token}.tmp`);
      const tmpThumb = file(id, `${token}.webp.tmp`);
      try {
        await sharp(parsed.thumbnail)
          .resize(480, 480, { fit: 'inside' })
          .webp({ quality: 75 })
          .toFile(tmpThumb);
        await writeFile(tmpPackage, req.body);
      } catch (error) {
        rmSync(tmpPackage, { force: true });
        rmSync(tmpThumb, { force: true });
        return res.status(400).json({ error: `Invalid document: ${(error as Error).message}` });
      }
      // Synchronous from here: no other save can interleave with check-and-publish.
      const late = conflict();
      if (late !== undefined) {
        rmSync(tmpPackage, { force: true });
        rmSync(tmpThumb, { force: true });
        return res.status(409).json({
          error: 'The server copy changed on another device',
          revision: late?.revision ?? 0,
          savedAt: late?.saved_at ?? null,
        });
      }
      renameSync(tmpPackage, file(id, 'sketch'));
      renameSync(tmpThumb, file(id, 'webp'));
      // Deleted copies keep counting up so an old base revision cannot match by accident.
      const revision = (get(id)?.revision ?? 0) + 1;
      const savedAt = new Date().toISOString();
      const { manifest } = parsed;
      db.prepare(
        `INSERT INTO documents (id,title,width,height,layers,bytes,revision,saved_at,deleted_at)
         VALUES (?,?,?,?,?,?,?,?,NULL)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title, width=excluded.width,
           height=excluded.height, layers=excluded.layers, bytes=excluded.bytes,
           revision=excluded.revision, saved_at=excluded.saved_at, deleted_at=NULL`,
      ).run(
        id,
        manifest.title,
        manifest.width,
        manifest.height,
        manifest.layers.length,
        req.body.length,
        revision,
        savedAt,
      );
      res.json({ revision, savedAt });
    },
  );

  app.delete('/api/documents/:id', (req, res) => {
    const row = idSchema.safeParse(req.params.id).success ? live(req.params.id) : undefined;
    if (!row) return res.status(404).end();
    // Soft delete: the package file stays on disk.
    db.prepare('UPDATE documents SET deleted_at=? WHERE id=?').run(
      new Date().toISOString(),
      row.id,
    );
    res.status(204).end();
  });
}
