// Types for n64midi.js, the Emscripten build of the converter (made by `make`
// from wasm/bridge.cpp and the N64MidiTool source; not checked in). Only the
// parts the page uses.

export interface EmscriptenFS {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array<ArrayBuffer>;
  readdir(path: string): string[];
  unlink(path: string): void;
}

type CType = 'number' | 'string';

export interface N64MidiModule {
  FS: EmscriptenFS;
  /** Wraps a C function of wasm/bridge.cpp; see BridgeApi in src/lib/converter.ts for their types. */
  cwrap(name: string, returnType: CType | null, argTypes: CType[]): (...args: any[]) => any;
}

export default function createN64Midi(options?: {
  locateFile?: (file: string, dir: string) => string;
}): Promise<N64MidiModule>;
