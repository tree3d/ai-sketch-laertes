import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { test, mock } from 'node:test';
import sharp from 'sharp';
import { downloadHostedImage, isPublicImageAddress } from '../dist/hostedImage.js';

test('hosted Flux results: pinned public DNS, image validation, bounded redirects and downloads', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#eeccaa' } })
    .png()
    .toBuffer();
  let addresses = [{ address: '8.8.8.8', family: 4 }];
  let fixtures: {
    status: number;
    headers?: Record<string, string>;
    bytes?: Buffer;
    aborted?: boolean;
  }[] = [];
  const requests: string[] = [];
  mock.method(dns, 'lookup', async () => addresses);
  mock.method(
    https,
    'get',
    (url: URL, options: { lookup: CallableFunction }, callback: CallableFunction) => {
      requests.push(url.href);
      const request = new EventEmitter();
      queueMicrotask(() => {
        options.lookup(url.hostname, {}, (error: Error | null, address: string) => {
          if (error) {
            request.emit('error', error);
            return;
          }
          assert.equal(
            address,
            addresses[0].address,
            'validated address pins the socket destination',
          );
          const fixture = fixtures.shift()!;
          const response = Object.assign(new EventEmitter(), {
            statusCode: fixture.status,
            headers: fixture.headers ?? {},
            resume() {},
            destroy() {},
          });
          callback(response);
          if (fixture.aborted) response.emit('aborted');
          else {
            if (fixture.bytes) response.emit('data', fixture.bytes);
            response.emit('end');
          }
        });
      });
      return request;
    },
  );
  syncBuiltinESMExports();
  const download = (url = 'https://images.example.test/result.png') =>
    downloadHostedImage(url, new AbortController().signal);
  try {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '192.168.1.10',
      '172.16.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '198.18.0.1',
      '224.0.0.1',
      '::1',
      '::ffff:127.0.0.1',
      'fc00::1',
      'fe80::1',
      '2001:db8::1',
    ]) {
      assert.equal(isPublicImageAddress(ip), false, ip);
    }
    assert.equal(isPublicImageAddress('8.8.8.8'), true);
    assert.equal(isPublicImageAddress('2606:4700:4700::1111'), true);
    for (const url of [
      'http://images.example.test/result.png',
      'https://user:pass@images.example.test/result.png',
      'https://127.0.0.1/result.png',
      'https://[::1]/result.png',
      'https://images.example.test:8188/result.png',
      'not-a-url',
    ]) {
      await assert.rejects(download(url));
    }
    assert.equal(requests.length, 0, 'bad result URLs must never open a connection');
    fixtures = [
      { status: 302, headers: { location: '/final.png' } },
      { status: 200, bytes: png },
    ];
    assert.deepEqual(await download(), { mimeType: 'image/png', base64: png.toString('base64') });
    assert.deepEqual(requests.slice(-2), [
      'https://images.example.test/result.png',
      'https://images.example.test/final.png',
    ]);
    addresses = [{ address: '127.0.0.1', family: 4 }];
    await assert.rejects(download(), /not public/);
    addresses = [
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ];
    await assert.rejects(download(), /not public/, 'reject mixed public/private DNS answers');
    addresses = [{ address: '8.8.8.8', family: 4 }];
    fixtures = [{ status: 302, headers: { location: 'http://127.0.0.1/secret' } }];
    await assert.rejects(download(), /invalid hosted image URL/);
    fixtures = [{ status: 302, headers: { location: 'https://[' } }];
    await assert.rejects(download(), /Invalid URL/);
    fixtures = Array.from({ length: 4 }, () => ({
      status: 302,
      headers: { location: '/again.png' },
    }));
    await assert.rejects(download(), /too many/);
    fixtures = [{ status: 403 }];
    await assert.rejects(download(), /403/);
    fixtures = [{ status: 200, headers: { 'content-length': String(25 * 1024 * 1024 + 1) } }];
    await assert.rejects(download(), /too large/);
    fixtures = [{ status: 200, bytes: Buffer.alloc(25 * 1024 * 1024 + 1) }];
    await assert.rejects(download(), /too large/);
    fixtures = [{ status: 200, bytes: Buffer.from('<html>Expired link</html>') }];
    await assert.rejects(download());
    fixtures = [{ status: 200, aborted: true }];
    await assert.rejects(download(), /interrupted/);
    const cancelled = new AbortController();
    cancelled.abort();
    const countBeforeCancel = requests.length;
    await assert.rejects(
      downloadHostedImage('https://images.example.test/result.png', cancelled.signal),
    );
    assert.equal(requests.length, countBeforeCancel);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});
