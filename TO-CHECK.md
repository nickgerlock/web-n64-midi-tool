# Things to check /slop

## Songs that Nick64 finds and the N64MidiTool game list does not have /slop

You decided to keep these songs (2026-12-26). Listen to them and make sure that they are real songs. /slop

- Mega Man 64: /slop
  - Song at 0x872CD8 (in the LZSS file at 0x872CD8) /slop
  - Song at 0x1981C44 (in the LZSS file at 0x1981C44) /slop
- Starshot - Space Circus Fever (in the Infogrames archive files at these positions): /slop
  - Song at 0x8700D4 /slop
  - Song at 0x892A0A /slop
  - Song at 0x892BA4 /slop
  - Song at 0x892BFA /slop
- Top Gear Rally 2: /slop
  - In RNC files: 0x384A38, 0x3853BC, 0x385E4C, 0x3868DC, 0x61A182, 0x61AC12 /slop
  - In LZSS files: 0x3847A0, 0x3847F4, 0x616AB6, 0x616B08, 0x617576, 0x6175D8. N64MidiTool reads some of the same /slop
    data as "AVL_0" files, so some of these are possibly not new. /slop

## Hexen: note byte 0 (answered) /slop

The player code of Hexen answers it: byte 0 is a rest. If you listen, compare the "byte 0 is a rest" files with the /slop
music of the game: they are now what Nick64 gives. /slop

## Konami songs where the tracks have different tempos (the driver is answered) /slop

The driver of Goemon's Great Adventure gives each track its own tempo, so the game plays these tracks apart (see /slop
core/FUTURE.md). Nick64 now gives one MIDI file for each tempo. Listen to some split songs, for example Goemon's Great /slop
Adventure 0x53FC40 (tracks 5 and 6 alone), to make sure that the parts sound correct together. /slop

Each track of the Konami driver has its own tempo. MIDI has one tempo, so Nick64 uses the tempo of the first track that /slop
sets a tempo, and warns about each track that moves away from it by more than 0.05 seconds (93 of 928 songs). /slop
Listen to these songs in the game and in the MIDI files, and decide what Nick64 must do with the other tempos. /slop

- Goemon's Great Adventure, song at 0x56D9A0: Track 9 is at 35 beats per minute, and Track 1 is at 112. /slop
- Goemon's Great Adventure, song at 0x547450: Track 1 slows to 40 beats per minute, and Track 3 stays at 130. /slop
- International Superstar Soccer '98, songs at 0x9AD0D0 and 0x9AD3F0: one track slows to about a third of its tempo, /slop
  and the other tracks do not. N64MidiTool cannot read this game. /slop
- International Track & Field 2000, song at 0x47ADA0: the tempo changes are the same at the start and different later. /slop
- Hybrid Heaven, song at 0x54130, and Goemon's Great Adventure, songs at 0x547B40 and 0x5483A0: the tracks move apart /slop
  by more than 2 minutes, after the loops are written out. /slop

The files from 2026-12-26 are in the scratchpad of that session (temporary): N64MidiTool, Nick64 with the tempo of /slop
Track 1, and a test version where each track keeps its own tempo. /slop
