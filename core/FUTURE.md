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
