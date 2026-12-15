# Upstream source

`N64MidiTool/` is copied from https://github.com/jombo23/N64-Tools (folder `N64MidiTool/`),
commit bd3bb3cb369f005a037fa606559ccbf7ae829fb1. The upstream code is public domain.

Removed from the copy: prebuilt binaries in `Release/` (`*.exe`, `*.dll`, `*.lib`) and
Visual Studio per-user files. `Release/seq64.exe-link-and-license.txt` is kept as the
license note for seq64 (GPLv3, https://github.com/sauraen/seq64), which is not included.

## Edits to upstream files

Code changes (see `git diff e3a7c4d -- vendor/`), none of which change the Windows build:

- `stdafx.h` (library and reader): include `compat/afxcompat.h` when not on Windows.
- `MidiParse.cpp`, `GECompression.cpp`, `rnc_deco.cpp`: code that runs external programs
  is wrapped in `#ifndef _WIN32` and reports "not supported" instead.
- `N64MidiToolReader.cpp`, `N64MidiToolReader.h`: `#include` paths use `/` instead of `\`.
- `MidiParse.h`: removed a redundant `CMidiParse::` qualifier on a member declaration.

Data changes:

- `Release/gameconfigmidi.ini`: removed the `:` from the Majora's Mask song name
  "Zora guitar playing color dungeon music from the legend of zelda: link's awakening dx"
  (10 entries, one per Majora's Mask version). Song entries are parsed by counting colons,
  and for these games the entry includes the name, so the colon made the tool misread
  the entry and crash.
