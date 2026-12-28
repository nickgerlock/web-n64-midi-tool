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
play its drums (for example, two tracks with a different reverb). The first percussion track uses channel 10, and each /slop
other one uses a free channel with the GS message "use for rhythm part", which FluidSynth obeys in its default mode. A /slop
General MIDI player ignores the message and plays those tracks as melodic instruments. When the melodic tracks use all /slop
other channels, the extra percussion tracks share channel 10, and a warning tells about it (25 of 152 songs of the 7 /slop
local SNG games with drums). Not checked yet: other players (for example, the GS synth of Windows, and DAWs). /slop

## SNG settings that stay after a drum note /slop

The drivers of the 7 local SNG games with drums do the same as the Snowboard Kids player (disassembly, 2026-12-27; /slop
Charlie Blast's Territory, Rocket, Rugrats, Super Bowling, Tigger's Honey Hunt, Vigilante 8 and Vigilante 8: 2nd /slop
Offense). In Charlie Blast's Territory (ROM offsets): /slop
- 0x9E (0x2C624) sets the drum pointer of the channel to the drum table + index * 6. The index has 1 byte, or 2 bytes /slop
  if the first byte is 0x80 or more. No local song uses 2 bytes, and Nick64 reads 1 byte. /slop
- A note (0x2E00C) with a drum pointer reads the entry at pointer + note * 6: a u16 instrument, a u16 envelope /slop
  index, the pan and the key. The driver writes the instrument and the pan / 2 into the channel, and loads the envelope. /slop
  The key of the entry becomes the note. /slop
- Then (0x2E13C) the driver adds the transpose (0x8D) to the note, except when 0x8E has set its flag. No code that /slop
  the search found clears the flag. No local song uses 0x8E, and Nick64 does not know the command. /slop
- An ordinary note uses the instrument and the pan of the channel, so it plays the instrument and the pan of the last /slop
  drum until a command changes them. The envelope of the drum also stays. /slop

Nick64 does this for the instrument and the pan: before the next ordinary note, the track gets an instrument change /slop
and a pan change to the values of the last drum, unless a command of the track sets its own values first. Thousands of /slop
ordinary notes come after a drum with no pan command (Rocket: 3388), and 42 in Vigilante 8 with no instrument command. /slop
The envelope of the drum also stays, but Nick64 does not export envelopes yet. /slop

The transpose changes the pitch of a drum, not the entry. Only Charlie Blast's Territory plays drums with a transpose /slop
(348 drum notes). Nick64 puts the transpose on the percussion track as a coarse tune event, which the MIDI writer /slop
writes as RPN 2 ("channel coarse tuning"). FluidSynth applies RPN 2 to all notes of the channel, also drums. Two /slop
differences: the game adds the transpose when a note starts, but RPN 2 also changes the release of the drum before /slop
it. Not checked yet: players other than FluidSynth. If a player ignores RPN 2, the kit can have a key for each pair /slop
of a drum and a transpose. /slop

Other differences between these drivers and the Nick64 reader: /slop
- Only 0x60 is a rest. The reader makes all bytes from 0x60 to 0x7F rests. Top Gear Rally 2 has 245 notes above 0x60, /slop
  and Mia Hamm Soccer 64 has 4. Their drivers are not checked yet. /slop
- 0xA3 sets the transpose to a random value + a second byte before each note. The reader ignores it. /slop

## Konami tracks with their own tempo /slop

Each track of the Konami driver has its own tempo (from the decompilation of Goemon's Great Adventure: trkUpdate in /slop
src/sndtrack.c). Nick64 gives a song whose track tempos phase as one MIDI file for each tempo (see tempoRelation in /slop
konami-tempo.ts). This is in 77 of 928 songs of the 15 local games. In each file, the ticks of tracks that only drift, /slop
or that have 2, 3 or 4 times the tempo, move to the times of the first track (see tickMapping), so all notes play at /slop
their correct times. Open items: /slop
- A track goes into a group if it agrees with the first track of the group only, not with all tracks of the group. /slop
  The ticks of each track move to the ticks of the first track, so this is the comparison that matters. /slop
- A track that is 2 to 4 times faster than the first track of its group has fewer ticks in the file than in the game, /slop
  so some of its notes round to the nearest tick. No song in the 15 local games has this. /slop
- We use the timing of the driver of Goemon's Great Adventure for all Konami games. /slop
- The web app has no control to select one file ('oneFile' in MidiExportOptions). /slop
- In one-file mode, warnings about the loops of the tracks come from the tempo parts, not from the one file. /slop
- Goemon's Great Adventure fades tracks 1 to 4 for the time of day (camSunDawnDuskWatch in src/camera.c). In many /slop
  split songs, tracks 5 and 6 have short loops with few keys, possibly a sound layer under the music. /slop

## Konami settings that stay after a drum note /slop

In the decompilation of Goemon's Great Adventure (sndCmdDrumInstrument in src/sndcmd.c), a drum note sets the /slop
instrument, the bank (0), the tuning, the envelope and the volume of the track from the drum table, and they stay. /slop
A later melodic note with no instrument command between plays with these settings. In the 15 local games, this occurs /slop
only in 3 songs (Goemon's Great Adventure, International Superstar Soccer '98, Mystical Ninja Starring Goemon), /slop
2 notes each. No instrument command comes after a drum on a track whose bank is not 0. To do this correctly, the /slop
reader must have the drum table of the game (see the soundfont ripper). /slop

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
