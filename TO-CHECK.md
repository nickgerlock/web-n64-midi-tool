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

Since 2026-12-27, the rule compares the tempos at each step of the driver (see tempoRelation in /slop
core/src/sequence-formats/konami-tempo.ts). Listen to these songs to check the rule: /slop
- Castlevania, song at 0x66B2E0: Tracks 5 and 6 have half the tempo, and are now stretched into one file. /slop
- Hybrid Heaven, song at 0x5A250: Track 3 has tempo 127 in place of 126 for 528 ticks. It is one file, and the notes /slop
  of the other tracks move by up to 7 ticks. /slop
- Castlevania, song at 0x65ED30: one track is 1.4% slower for a part of the song. It is now 2 files. /slop

## Tracks that the MIDI writer tunes with RPN 2 /slop

If the keys of a melodic track go below 0 or above 127, the writer moves the full track by whole octaves and tunes the /slop
channel back with RPN 2 (for example Hexen, Army Men, BattleTanx, Rat Attack and some Konami songs). Check that your /slop
DAW or synthesizer obeys RPN 2: if it does not, these tracks play 1 or more octaves too high or too low. /slop
