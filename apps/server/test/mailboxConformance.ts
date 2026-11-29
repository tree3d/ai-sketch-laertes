import { createReceiver } from '../dist/vendor/mailbox-receiver/index.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInterface } from 'node:readline';

if (process.env.MAILBOX_CONFORMANCE_REMOTE === '1') {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await original(input, init);
    if (!String(input).includes('/mailbox/messages?') || !response.ok) return response;
    const result = (await response.json()) as {
      messages: { attachments?: { localPath?: string }[] }[];
    };
    for (const message of result.messages)
      for (const a of message.attachments ?? []) delete a.localPath;
    return new Response(JSON.stringify(result), {
      status: response.status,
      headers: response.headers,
    });
  };
}

const receiver = createReceiver({
  baseUrl: process.env.MAILBOX_URL,
  name: process.env.MAILBOX_RECEIVER_NAME!,
  dataDir: process.env.MAILBOX_RECEIVER_DATA_DIR,
  description: 'Conformance reference app',
  handlers: {
    'media.ready': async (message, files) => {
      if (message.payload?.echo) {
        const blob = await receiver.uploadBlob(files[0].path, files[0].mime);
        await receiver.sendMessage({
          to: String(message.from),
          body: 'Receiver sender helpers returned verified media',
          kind: 'test.echo',
          payload: { original_id: message.id, existed: blob.existed },
          attachments: [{ sha256: blob.sha256, mime: blob.mime }],
        });
      }
      console.log(JSON.stringify({ event: 'handled', id: message.id, files }));
    },
    'test.slow': async (message) => {
      console.log(JSON.stringify({ event: 'started', id: message.id, attempt: message.attempt }));
      if (message.attempt === 1) await sleep(30000);
      console.log(JSON.stringify({ event: 'handled', id: message.id, files: [] }));
    },
    'test.send': async (message) => {
      try {
        const result = await receiver.send(
          message.payload!.envelope as unknown as Parameters<typeof receiver.send>[0],
        );
        console.log(JSON.stringify({ event: 'send_result', id: message.id, result }));
      } catch (error) {
        console.log(
          JSON.stringify({
            event: 'send_result',
            id: message.id,
            code: (error as { code?: string }).code,
            errorType: (error as Error).name,
          }),
        );
      }
    },
  },
});
await receiver.start();
console.log(
  JSON.stringify({
    event: 'apps',
    apps: await receiver.listApps({ kind: 'media.ready', liveOnly: true }),
  }),
);
console.log(JSON.stringify({ event: 'ready' }));
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await receiver.stop();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  if (line === 'stop') void stop();
});
