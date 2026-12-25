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

The EAD interpreter has a command set for each version of the driver (super-mario-64.ts, mario-kart-64.ts). The /slop
sequence table finder selects the oldest version that plays all sequences with no unknown commands. /slop
Star Fox 64, Ocarina of Time and Majora's Mask use later versions, which need their own command sets. They also keep /slop
the sound banks of each sequence in a table in the game code, which the finder does not find yet. /slop
The European Super Mario 64 is not exactly the Mario Kart 64 version: for example, it has no EF command and it does /slop
not limit large note velocities. These differences have no effect on the model. Its maximum tempo is also different /slop
(PAL). /slop

## Values of the EAD variation input /slop

In Mario Kart 64 and later versions, the variation input has a range from -128 to 127, but a sequence usually uses only a /slop
few values (for example Star Fox 64 sequence 25 tests for 0, 1 and negative values). The interpreter can look at the /slop
branches after a read of the variation and give only the values that lead to different paths. Then a player can show /slop
a short list instead of a range. This is near the plan to find inputs by exploring all branches. /slop

## Legato notes and grouping by instrument /slop

A legato note continues the previous note of its track. When the grouping puts the notes of two layers on one track, /slop
a legato note can follow a note of the other layer. Super Mario 64 and Mario Kart 64 have no legato notes, so the /slop
grouping does not handle this yet. /slop
