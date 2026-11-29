import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { PACKAGE_FORMAT, PACKAGE_MAGIC } from '@ai-sketch/shared/document-package';
import { listen } from './helpers.ts';

const png = (width: number, height: number, color = '#ff0000') =>
  sharp({ create: { width, height, channels: 4, background: color } })
    .png()
    .toBuffer();

/** Mirrors apps/web/src/serverDocuments.ts encodePackage. */
function pack(manifest: Record<string, unknown>, parts: Buffer[], magic = PACKAGE_MAGIC): Buffer {
  const json = Buffer.from(JSON.stringify(manifest));
  const header = Buffer.alloc(12);
  header.write(magic, 0, 'latin1');
  header.writeUInt32LE(json.length, 8);
  return Buffer.concat([header, json, ...parts]);
}
async function documentPackage(id: string, title: string, layerCount = 2, size = 32) {
  const thumbnail = await png(size, size, '#ffffff');
  const layers = await Promise.all(
    Array.from({ length: layerCount }, (_, i) => png(size, size, i ? '#00ff00' : '#0000ff')),
  );
  let offset = 0;
  const range = (buffer: Buffer) => {
    const r = { offset, length: buffer.length };
    offset += buffer.length;
    return r;
  };
  const manifest = {
    format: PACKAGE_FORMAT,
    version: 1,
    id,
    title,
    width: size,
    height: size,
    updatedAt: 1,
    boundingBoxes: [],
    boundingBoxesVisible: true,
    thumbnail: range(thumbnail),
    layers: layers.map((image, i) => ({
      id: `layer-${i}`,
      name: `Layer ${i + 1}`,
      visible: true,
      opacity: 0.5,
      blendMode: 'multiply',
      image: range(image),
    })),
  };
  return { body: pack(manifest, [thumbnail, ...layers]), manifest, thumbnail, layers };
}

test('layered canvases are stored per id with revisions and conflicts', async () => {
  const data = mkdtempSync(join(tmpdir(), 'sketch-docs-'));
  const db = new DatabaseSync(join(data, 'gallery.sqlite'));
  const { registerDocuments } = await import('../dist/documents.js');
  const app = express();
  registerDocuments(app, { db, data });
  const server = createServer(app);
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}/api/documents`;
  const put = (id: string, body: Buffer, revision: number, force = false) =>
    fetch(`${base}/${id}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/octet-stream',
        'x-sketch-base-revision': String(revision),
        ...(force ? { 'x-sketch-force': '1' } : {}),
      },
      body,
    });
  const id = '7d0f6a52-1111-4222-8333-444455556666';

  try {
    assert.deepEqual(await (await fetch(base)).json(), []);

    // First save: revision 1; the package comes back byte for byte.
    const first = await documentPackage(id, 'Forest', 2);
    const saved = await put(id, first.body, 0);
    assert.equal(saved.status, 200);
    const one = (await saved.json()) as { revision: number; savedAt: string };
    assert.equal(one.revision, 1);
    const listed = (await (await fetch(base)).json()) as Record<string, unknown>[];
    assert.deepEqual(
      { ...listed[0], savedAt: undefined },
      {
        id,
        title: 'Forest',
        width: 32,
        height: 32,
        layers: 2,
        bytes: first.body.length,
        revision: 1,
        savedAt: undefined,
      },
    );
    const download = await fetch(`${base}/${id}`);
    assert.equal(download.headers.get('x-sketch-revision'), '1');
    assert.equal(download.headers.get('x-sketch-saved-at'), one.savedAt);
    assert.ok(Buffer.from(await download.arrayBuffer()).equals(first.body));
    const thumb = await fetch(`${base}/${id}/thumb`);
    assert.equal(thumb.headers.get('content-type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).format, 'webp');

    // Same base revision: update in place, no duplicate row.
    const second = await documentPackage(id, 'Forest at dusk', 3);
    const two = await put(id, second.body, 1);
    assert.equal(((await two.json()) as { revision: number }).revision, 2);
    const after = (await (await fetch(base)).json()) as { title: string; layers: number }[];
    assert.equal(after.length, 1);
    assert.equal(after[0]!.title, 'Forest at dusk');
    assert.equal(after[0]!.layers, 3);

    // A device still on revision 1 conflicts; nothing changes until it forces.
    const stale = await put(id, first.body, 1);
    assert.equal(stale.status, 409);
    const conflict = (await stale.json()) as { revision: number; savedAt: string };
    assert.equal(conflict.revision, 2);
    assert.ok(conflict.savedAt);
    assert.ok(Buffer.from(await (await fetch(`${base}/${id}`)).arrayBuffer()).equals(second.body));
    const forced = await put(id, first.body, 1, true);
    assert.equal(((await forced.json()) as { revision: number }).revision, 3);
    // A first save of an id the server already has is a conflict too.
    assert.equal((await put(id, first.body, 0)).status, 409);

    // Soft delete hides it; a save based on the old revision is told it was deleted.
    assert.equal((await fetch(`${base}/${id}`, { method: 'DELETE' })).status, 204);
    assert.deepEqual(await (await fetch(base)).json(), []);
    assert.equal((await fetch(`${base}/${id}`)).status, 404);
    assert.ok(existsSync(join(data, 'documents', `${id}.sketch`)));
    const gone = await put(id, first.body, 3);
    assert.equal(gone.status, 409);
    assert.equal(((await gone.json()) as { revision: number }).revision, 0);
    const recreated = await put(id, first.body, 0);
    assert.equal(((await recreated.json()) as { revision: number }).revision, 4);

    // Validation before anything is stored.
    const other = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const valid = await documentPackage(other, 'Other', 1);
    const wrongSize = await png(16, 16);
    const bad: [string, Buffer][] = [
      ['magic', pack(valid.manifest, [valid.thumbnail, ...valid.layers], 'NOTADOC1')],
      ['truncated', valid.body.subarray(0, valid.body.length - 10)],
      ['id mismatch', (await documentPackage('someone-else', 'X', 1)).body],
      [
        'layer size',
        pack(
          {
            ...valid.manifest,
            layers: [
              {
                ...(valid.manifest.layers as Record<string, unknown>[])[0],
                image: { offset: valid.thumbnail.length, length: wrongSize.length },
              },
            ],
          },
          [valid.thumbnail, wrongSize],
        ),
      ],
      ['not png', pack(valid.manifest, [Buffer.alloc(valid.thumbnail.length), ...valid.layers])],
      [
        'too many layers',
        pack(
          { ...valid.manifest, layers: Array(25).fill((valid.manifest.layers as unknown[])[0]) },
          [valid.thumbnail, ...valid.layers],
        ),
      ],
      [
        'extra format',
        pack({ ...valid.manifest, format: 'psd' }, [valid.thumbnail, ...valid.layers]),
      ],
    ];
    for (const [name, body] of bad) assert.equal((await put(other, body, 0)).status, 400, name);
    assert.equal((await put('../evil', valid.body, 0)).status, 404);
    assert.equal((await put('bad id!', valid.body, 0)).status, 400);
    assert.equal(
      (
        await fetch(`${base}/${other}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream', 'x-sketch-base-revision': '-1' },
          body: valid.body,
        })
      ).status,
      400,
    );
    assert.deepEqual(
      ((await (await fetch(base)).json()) as { id: string }[]).map((row) => row.id),
      [id],
    );
  } finally {
    server.closeAllConnections();
    server.close();
    db.close();
    rmSync(data, { recursive: true, force: true });
  }
});
