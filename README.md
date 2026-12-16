# AI SLOP WARNING
All of the text below is AI slop. Do not read it unless you are okay taking psychic damage.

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
| `web/` | The web page: `app.js` (UI), `worker.js` (runs the wasm build), `rom.js` (header, checksum match and game guess), `formats.js` (format descriptions, which options each format shows), `midi.js` (song length and instruments, read from the exported MIDI), `zip.js` |

## Build

Needs Emscripten and Node.js (`brew install emscripten node`).

```sh
make            # -> build/n64midi.{js,wasm}, copied into web/
```

## Run the page

```sh
make serve      # then open http://localhost:8064/
```

Drop a ROM on the page. The game is found by the two CRCs in the ROM header,
which identify the exact release, when its ini entry lists them as
`{Checksum1:…}` / `{Checksum2:…}` (89 entries do, including all 30 test ROMs).
Otherwise it is guessed from the header title (29 of the 30 test ROMs would
guess right); check it, and pick another entry if needed. To fix a ROM that is
guessed wrong, add its CRCs to its entry. Songs can be
exported one at a time or all at once as a zip. If the converter crashes (usually
the wrong game for the ROM), it is restarted and the ROM reloaded automatically.

## Test from the command line

```sh
node tools/cli.mjs games "goldeneye"                              # find the exact game name
node tools/cli.mjs list   path/to/rom.z64 "GoldenEye 007 (U)"     # list songs
node tools/cli.mjs export path/to/rom.z64 "GoldenEye 007 (U)" out/          # all songs as MIDI
node tools/cli.mjs export path/to/rom.z64 "GoldenEye 007 (U)" out/ --raw    # raw sequence data
ROM_DIR=~/path/to/roms tools/testroms.sh out   # every ROM in tools/testroms.txt
ROM_DIR=~/path/to/roms node tools/test-web.mjs # page logic: worker, game guess, zip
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
- Raw export for the Nintendo formats (`EADMario`, `EADZelda`, `EADStarFox`,
  `Yaz0EADZelda`) writes the song's actual sequence bytes, read from the song
  table. The original's generic raw export copied "size" bytes from "address",
  which for these entries means megabytes of unrelated ROM.
- `gameconfigmidi.ini`: removed the `:` from the Majora's Mask song name "...the
  legend of zelda: link's awakening dx" (10 entries). The tool parses a song entry
  by counting its colons, and for these games the entry includes the name, so the
  extra colon made it misread the entry and crash.

## Test results (2026-12-15, `tools/testroms.sh`, 30 USA ROMs)

All 30 export without crashing: 2,662 MIDI files. The remaining oddities are
upstream behaviour, not port differences:

- **Empty songs** in Star Fox 64 (21), Majora's Mask (9), Ocarina of Time (3): the
  sequence table entries are aliases (length 0), 16-byte stubs, or the SFX
  sequence. The original has nothing to write for these either.
- **Banjo-Tooie** (21 files): the MIDI header's track count comes from the song
  header, but empty track slots are skipped, so the header claims more tracks than
  the file has. Most players don't mind.
- **8 files** (Banjo-Kazooie, DK64, DKR, Mario Party 3, Smash Bros.): the converter
  hit an event type it doesn't know and wrote `XX ERROR MISSING PARSE OF TYPE` text
  into the track, as the original does.

`make debug` builds with symbols; run the CLI with `N64MIDI_DEBUG=1` to get named
stack traces. Map a crash offset to a source line with
`$(em-config LLVM_ROOT)/llvm-dwarfdump --lookup=<offset - code section start> build/debug/n64midi.wasm`.

## Not supported yet

### External programs

The Windows tool runs these bundled programs. The browser can't, so the code that
calls them is stubbed (`#ifndef _WIN32`) and reports "not supported in the web build".

| Program | Used for | Affects | Replacement idea |
|---|---|---|---|
| `seq64.exe` | MIDI export via `Release/romdesc/*.xml` for game types `Seq64Mario`, `Seq64Zelda`, `Yaz0Seq64` | **No active games.** Every such ini entry (SM64, MK64, Zelda, Yoshi's Story, Animal Crossing) is commented out; those games now use the built-in EAD parser (`EADMario`, `EADZelda`, `Yaz0EADZelda`) | Only needed if someone re-enables those entries. seq64 is GPLv3 (https://github.com/sauraen/seq64) |
| `7z.exe` | Listing and extracting `.sng` files from a zip archive inside the ROM | Game type `ZipSng`: V-Rally Edition 99 (E/J/U) | A JS unzip library (e.g. fflate) |
| `MikIT.exe` | Rendering DCM tracker files to WAV for the Play button | Preview only | Drop, or browser playback |
| `gzip.exe` | Recompressing Rare-format data when importing songs (`GECompression`) | Import only | zlib (Emscripten `-sUSE_ZLIB=1`) |
| `rncencode.exe` | RNC compression when importing | Import only | Port an open-source RNC packer. Not shipped in upstream `Release/` |
| `rn64crc.exe` | Fixing the ROM checksum after writing a modified ROM | Write ROM only | Reimplement the (small, well-known) CRC routine |
| Windows Media Player / Explorer | Play button; opening exported files | Preview only | Browser MIDI playback |

### Dialog features not ported

Import raw / MIDI into ROM, Write ROM, Scan directory for MIDIs, Rip ROMs,
Generate MIDIs, Loop debug, master track effect for Sng types.

The original's "Show Effects Games" is the page's "Show SFX sequences": it
adds the ROM's "(Binary FX)" entry to the song list instead of listing those
entries as games.
