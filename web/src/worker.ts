// Runs the WebAssembly converter in a worker, so the page stays responsive.
// Messages are the Request/Reply types of lib/protocol.ts. If the module traps,
// the reply says "fatal", and the page replaces this worker with a new one.

import createN64Midi from './wasm/n64midi.js';
import iniUrl from '../../vendor/N64MidiTool/Release/gameconfigmidi.ini?url';
import { createConverter } from './lib/converter.ts';
import type { Reply, Request } from './lib/protocol.ts';

const converter = (async () => {
  const [M, ini] = await Promise.all([
    createN64Midi(),
    fetch(iniUrl).then((r) => r.arrayBuffer()),
  ]);
  return createConverter(M, new Uint8Array(ini));
})();

self.onmessage = async (e: MessageEvent<Request>) => {
  let reply: Reply;
  try {
    reply = await (await converter).handle(e.data);
  } catch (err) {
    // The module or the ini failed to load. Not fatal: a new worker would fail the same way.
    reply = { id: e.data.id, ok: false, error: `Could not load the converter: ${err}`, fatal: false };
  }
  // Hand exported files over instead of copying them.
  const files = reply.ok && reply.result && 'files' in reply.result ? reply.result.files : [];
  self.postMessage(reply, { transfer: files.map((f) => f.data.buffer) });
};
