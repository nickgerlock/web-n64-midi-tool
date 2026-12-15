# web-n64-midi-tools

A browser port of [N64MidiTool](https://github.com/jombo23/N64-Tools/tree/master/N64MidiTool):
load an N64 ROM, list its songs, and export them as MIDI or raw sequence data.
The original C++ parsing library is compiled to WebAssembly with Emscripten;
everything runs locally and the ROM never leaves the machine.

## Layout

| Path | What |
|---|---|
| `vendor/N64MidiTool/` | Upstream source (public domain), with small, marked `#ifndef _WIN32` edits. See `vendor/UPSTREAM.md` |
| `compat/` | Stand-ins for the MFC / Win32 pieces the library uses (`CString`, `MessageBox`, ...) |
| `wasm/bridge.cpp` | C API over the library, doing what the Windows dialog did on load / export |
| `tools/cli.mjs` | Node runner for testing the WebAssembly build without a browser |
| `web/` | The web page (Phase 3) |

## Build

Needs Emscripten and Node.js (`brew install emscripten node`).

```sh
make            # -> build/n64midi.{js,wasm}, copied into web/
```

## Test from the command line

```sh
node tools/cli.mjs games "goldeneye"                              # find the exact game name
node tools/cli.mjs list   path/to/rom.z64 "GoldenEye 007 (U)"     # list songs
node tools/cli.mjs export path/to/rom.z64 "GoldenEye 007 (U)" out/          # all songs as MIDI
node tools/cli.mjs export path/to/rom.z64 "GoldenEye 007 (U)" out/ --raw    # raw sequence data
#   options: --song N  --separate  --loops N  --extend  --debug
```

As in the original tool, the game is chosen by name, not detected from the ROM,
and choosing the wrong game can read garbage or crash the module.

## Port notes

- `unsigned long` is used throughout for 32-bit ROM values. It is 32 bits on
  Windows and in wasm32, but 64 bits in a native macOS/Linux build, so only the
  WebAssembly build should be trusted for output.
- `MessageBox` does not block: messages are collected and returned by
  `n64_messages()`. Yes/No prompts answer Yes.
- Paths: the library builds temp-file paths as `mainFolder + "name"` with
  `mainFolder == "\\"`. In Emscripten's in-memory file system that is just a
  file whose name starts with a backslash, which works consistently.
- `.n64` (little-endian) ROMs are byte-swapped too; the original only handled `.v64`.

## Not supported yet

### External programs

The Windows tool runs these bundled programs. The browser can't, so the code that
calls them is stubbed (`#ifndef _WIN32`) and reports "not supported in the web build".

| Program | Used for | Affects | Replacement idea |
|---|---|---|---|
| `seq64.exe` | MIDI export via `Release/romdesc/*.xml` | Game types `Seq64Mario`, `Seq64Zelda`, `Yaz0Seq64`: Super Mario 64, Mario Kart 64, Zelda OoT / MM, Yoshi's Story (11 ini entries) | seq64 is GPLv3 (https://github.com/sauraen/seq64): compile it to wasm (fine for local use) or reimplement its MIDI export |
| `7z.exe` | Listing and extracting `.sng` files from a zip archive inside the ROM | Game type `ZipSng` (3 ini entries) | A JS unzip library (e.g. fflate) |
| `MikIT.exe` | Rendering DCM tracker files to WAV for the Play button | Preview only | Drop, or browser playback |
| `gzip.exe` | Recompressing Rare-format data when importing songs (`GECompression`) | Import only | zlib (Emscripten `-sUSE_ZLIB=1`) |
| `rncencode.exe` | RNC compression when importing | Import only | Port an open-source RNC packer. Not shipped in upstream `Release/` |
| `rn64crc.exe` | Fixing the ROM checksum after writing a modified ROM | Write ROM only | Reimplement the (small, well-known) CRC routine |
| Windows Media Player / Explorer | Play button; opening exported files | Preview only | Browser MIDI playback |

### Dialog features not ported

Import raw / MIDI into ROM, Write ROM, Scan directory for MIDIs, Rip ROMs,
Generate MIDIs, Loop debug, Binary FX toggle and master track effect for Sng
types, pitch bend sensitivity UI.
