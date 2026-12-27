# Future features /slop

Features that we want later. They are not planned in detail. /slop

## MIDI export with a limit of 16 tracks /slop

The export puts each instrument on its own track. A song can then have more than 16 tracks. /slop
DAWs accept this, but some MIDI players and hardware synthesizers have only 16 channels. /slop

An export option can limit the output to 16 tracks (15 for melodic instruments, because channel 10 is for drums). /slop
Instruments that do not play at the same time can share a track, with program changes between them. /slop
The games do this too. The export can use the same method, but it does not need to copy the assignments of the game. /slop
If too many instruments play at the same time, a limit of 16 tracks is not possible. Then the export must tell the user. /slop

## Echoes and doubled notes as annotations /slop

Some songs write echoes and doubled notes as separate notes on other voices. /slop
Examples: Wetrix uses a delay with two copies (24 and 36 ticks later, at lower velocity). /slop
Some instruments in Wetrix are doubled on all notes, sometimes with a different fine tune or pan. /slop
Now these copies go on separate tracks. Wetrix then has up to 64 tracks in one song. /slop
Later, the model can keep only the original notes, with an annotation that gives the delay, velocity, pan and fine tune of each copy. /slop

## Instrument families /slop

In Wetrix, one voice repeats the same notes while the instrument changes in steps (instruments 31 to 38). /slop
This is possibly a filter sweep made from different versions of one sample. /slop
Now each instrument goes on its own track. When we can read the sound banks, we can find out if these instruments are /slop
versions of one sample. Then the export can put a family on one track with program changes. /slop

## Channel mixes that the game controls /slop

In some games, the game code makes channels of a song louder or quieter while it plays. The music data does not show this. /slop
Example: Banjo-Kazooie plays all channels of a level song at all times. For each level, the game code selects a mask /slop
of channels from the position of the player and the water state, and fades the channels to that mask. /slop
The masks are in `src/core1/code_CE60.c` of the Banjo-Kazooie decompilation. A ROM scan cannot find them. /slop
EAD games can also mute channels and fade them from outside the sequence. /slop

Later, an input kind for channel mutes and fades can apply to all formats, also to formats that are not programs. /slop
The catalog of a game can then give named mixes, for example "Mumbo's Mountain, underwater" (channel mask 0x0200). /slop
The live player can change between the mixes, and the export can have an option to write one mix. /slop

## Later versions of the EAD command set /slop

The EAD interpreter has a command set for each version of the driver (super-mario-64.ts, mario-kart-64.ts, /slop
star-fox-64.ts, ocarina-of-time.ts, majoras-mask.ts). The sequence table finder selects the oldest version that plays /slop
all sequences with no unknown commands. Other EAD games can use versions between these, or after them. /slop
The European Super Mario 64 is not exactly the Mario Kart 64 version: for example, it has no EF command and it does /slop
not limit large note velocities. These differences have no effect on the model. Its maximum tempo is also different /slop
(PAL). /slop
Pokemon Stadium 2 uses a version after Ocarina of Time: with the Ocarina of Time version, its sequences have 16 /slop
commands that the interpreter does not know. /slop
Also, 40 of its 134 sequences give a MIDI file of less than 100 bytes. They are possibly sound effects, or sequences /slop
that need these commands. /slop

## Sequences that load other sequences /slop

In Ocarina of Time, sequence 2 (Hyrule Field) loads parts of sequence 3 into its own data (the BX command) and then /slop
plays them. The game selects the parts from the state of the game. The playback has only the data of one sequence, so /slop
it stops with an error there. To play it, the playback needs the other sequences of the table, and inputs for the /slop
choices of the game. /slop

## Values of the EAD variation input /slop

In Mario Kart 64 and later versions, the variation input has a range from -128 to 127, but a sequence usually uses only a /slop
few values (for example Star Fox 64 sequence 25 tests for 0, 1 and negative values). The interpreter can look at the /slop
branches after a read of the variation and give only the values that lead to different paths. Then a player can show /slop
a short list instead of a range. This is near the plan to find inputs by exploring all branches. The same applies to /slop
the eight ports of Ocarina of Time sequences (for example sequence 62 waits at its start only if port 7 is 2 or more). /slop
The ambience sequence of Majora's Mask (sequence 1) ends at once if port 0 is not set, and port 5 selects its channels. /slop

## Legato notes and grouping by instrument /slop

A legato note continues the previous note of its track. When the grouping puts the notes of two layers on one track, /slop
a legato note can follow a note of the other layer. Super Mario 64 and Mario Kart 64 have no legato notes, so the /slop
grouping does not handle this yet. /slop

## Drum tracks and their channels /slop

Drum notes go on percussion tracks, and a song gets more than one percussion track only where one MIDI channel cannot /slop
play its drums (for example, two tracks with a different reverb). The MIDI writer puts all percussion tracks on /slop
channel 10, so in a MIDI file they share one channel again, and a warning tells about it. A player that gives each /slop
track its own channel (for example, a future Nick64 player) plays them correctly. Possible change: put the extra /slop
percussion tracks on other channels with a drum kit selected, which a SoundFont player can do but a General MIDI /slop
player cannot. /slop

## SNG settings that stay after a drum note /slop

In the Snowboard Kids player, a drum note sets the instrument, the pan and the envelope of the channel, and they stay /slop
after the drum. Nick64 gives the next ordinary note the settings of its track. Open questions: /slop
- Pan: thousands of ordinary notes come after a drum with no pan command (Rocket: 3388). Find out if the later /slop
  drivers keep the pan of the drum, or set the pan of the track again. /slop
- Instrument: in Vigilante 8, 42 ordinary notes come after a drum with no instrument command. With the player code, they /slop
  play the instrument of the drum. /slop
- Transpose: Charlie Blast's Territory plays drums while a transpose is set (10 tracks). Find out if the driver /slop
  transposes drums. A drum kit cannot, so Nick64 warns. /slop

## Konami tracks with their own tempo /slop

Each voice of the Konami driver has its own tempo, and in 93 of 928 songs the tracks move apart by more than 0.05 /slop
seconds. N64MidiTool and Nick64 use the tempo of the first track. Possible changes, after we listen (see TO-CHECK.md): /slop
- Change the ticks of each track so that its notes play at the correct time with the tempo of the sequence. The /slop
  timing is then correct, but the notes of that track are not on the beats in a DAW. /slop
- Find out if a different tempo is a mistake in the data or a part of the music, for example a track that fades /slop
  out slowly at the end. /slop

## The Banjo-Tooie search as a fast profile /slop

The compressed files of Banjo-Tooie have no magic word, so `compressedFiles(banjoTooieRareZip)` tries to decompress /slop
data at each position where DEFLATE data can start. It now has a start test: it decompresses only the first bytes, and /slop
decompresses the file only if they can be a compact MIDI header. This changed the search on NBA Live 2000 from 11 /slop
seconds to 0.7 seconds, and on Banjo-Tooie from 2.2 seconds to 1.6 seconds, with the same songs. /slop
The search is still a slow profile, because 0.7 seconds on each ROM is much time. Possible changes: /slop
- Find the file table of the game, and decompress only the files in it. Then it can be a fast profile. /slop

## Compressed files that a scan cannot find /slop

Some compression schemes have no header, so `compressedFiles` cannot find their files by a scan. These games need a /slop
locator that reads the file table of the game, then the same inner finder: /slop
- Snowboard Kids 2 and NFL Blitz now use a start test: `compressedFiles` decompresses the first 24 bytes at each /slop
  position near an anchor, and continues only where they are an SNG header. /slop
- Quake II (N64MidiTool "Quake2Sng", an adaptive Huffman code) and Army Men: Air Combat ("ARISng", LZARI): not done. /slop
  An adaptive code has no literal bytes for an anchor, and we did not find a file table. /slop
- The Williams games (San Francisco Rush, Rush 2, California Speed): the Williams LZSS data has no header and no end /slop
  that a probe can find fast. /slop
