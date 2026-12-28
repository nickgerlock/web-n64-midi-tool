# Fixes compared to N64MidiTool /slop

Places where Nick64 gives a different result from N64MidiTool, and where we have evidence of what the game does. /slop
A difference that we cannot explain is not in this list. /slop

Evidence: /slop
- **Code**: we read the sound driver of the game (machine code in the ROM, or a decompilation). /slop
- **Data**: the data of the songs shows it (for example, notes that are not possible). /slop
- **Agent**: a background agent read the driver code. The main session did not check it again. /slop

## How songs play /slop

| Format | Games | N64MidiTool | Nick64 | Evidence /slop |
|---|---|---|---|---|
| SNG | NFL Blitz (7 notes in the song at 0x6FCFB8); Top Gear Rally 2 has 5 such bytes, all with velocity 0 | Plays note bytes 0x61 to 0x7F as rests when 0x60 is the rest note. | Only 0x60 is a rest. Bytes 0x61 to 0x7F are notes. | Agent: the drivers of NFL Blitz (ROM 0xDA98: `li v0,96; beq s3,v0`) and Top Gear Rally 2 (ROM 0x2D32C), and the main session for 7 other games. /slop |
| SNG | Hexen | Plays note byte 0 as a note (key 0). About 25 to 35% of the notes in its MIDI files are not in the game. | Byte 0 is a rest. | Code: the note reader of Hexen (0x80050BDC) releases the note on byte 0. Data: with byte 0 as a note, 26 of 37 songs have notes below MIDI key 0 (7029 notes). /slop |
| SNG | Snowboard Kids, Milo's Astro Lanes | Plays note byte 0 as a very low note. | Byte 0 is a rest. | Code: the decompiled player of Snowboard Kids. Data: the same rule fits Milo's Astro Lanes. /slop |
| SNG | Charlie Blast's Territory, Rocket, Rugrats, Super Bowling, Tigger's Honey Hunt, Vigilante 8, Vigilante 8: 2nd Offense | After a drum note, an ordinary note plays the instrument and the pan of its track. | An ordinary note plays the instrument and the pan of the last drum, until a command of the track changes them. In Rocket, 3388 ordinary notes come after a drum with no pan command. | Code: the note reader of all 7 games writes the instrument and the pan of the drum entry into the channel (Charlie Blast's Territory: ROM 0x2E00C), and an ordinary note reads them from the channel. Agent (2026-12-27): the same drum code in 16 more games (Army Men 1 and 2, Asteroids Hyper 64, BattleTanx: Global Assault, Carmageddon 64, Command & Conquer, Dr. Mario 64, both Elmo games, Fighter Destiny 2, Lode Runner 3-D, Micro Machines 64 Turbo, Pokemon Puzzle League, Scooby-Doo, Shadowgate 64, WinBack). /slop |
| EAD | All EAD games | Follows each channel from start to end, and takes each jump one time. Commands of the sequence script can occur at the wrong time, and branches are guesses. | Plays the sequence script and the channels together, tick by tick, as the driver does. | Code: the decompilations of Super Mario 64 and Ocarina of Time. /slop |
| EAD | Mario Kart 64 (sequence 16) | Leaves a loop of 64 passes after 1 pass. | Plays the 64 passes, as the game does. | Code: the loop command of the driver. /slop |
| EAD | Ocarina of Time (sequence 46) | Starts the same key again on a legato layer. | Continues the first note, as the game does. | Code: the decompilation of Ocarina of Time. /slop |
| Konami | All 15 Konami games | Reads the gate as a number of ticks. | The gate is a part of the duration (gate 0x40 is half the duration). | Agent: the driver of Castlevania (note reader at 0x7D5EC). /slop |
| Konami | All | After gate 0, joins only the next note with the same key. | After gate 0, the next note is legato for all keys. This explains most of the differences in NBA In the Zone 2000. | Agent: the driver of Castlevania. /slop |
| Konami | All | Does not use the velocity step and the pitch step of the loop commands 0xE8 and 0xEA. | Applies the steps after each pass. | Agent: the driver of Castlevania. /slop |
| Konami | All | Reads the commands 0xF8 to 0xFE as the end of the track. Reads 0xF1 with no argument. | 0xF8 to 0xFE are commands with arguments. 0xF1 has 1 argument. | Agent: the command table of Castlevania (0xA0A90). /slop |
| Konami | Goemon's Great Adventure, Hybrid Heaven, International Track & Field 2000 | Stops the track at the first 0xDC command. 0xDC is in 85 songs of these games. | 0xDC is a command, with 1 argument byte in Goemon's Great Adventure, 2 in Hybrid Heaven, and 3 in Track & Field 2000 (the sub-command 0x0D). Nick64 finds the 0xDC handler of the driver in the ROM and uses its size, so all 85 songs agree with the code. If the ROM has no known handler, the track stops at the 0xDC, with a warning. A size guess from the data was wrong in the song at 0x47CFD0 of Track & Field 2000: one track was wrong after tick 576. | Code: the 0xDC handler of each game (ROM 0xE2F0, 0x25884, and 0x11BB8 with its sub-command at 0x1226C). /slop |
| Konami | All (77 of 928 songs in the 15 local games split) | Plays all tracks with the tempo of the first track. | Each track has its own tempo. Nick64 compares the tempos of the tracks at each step of the driver, and gives one MIDI file for each tempo, in a zip with an info file. Tracks stay in one file if their tempos agree for at least 99% of the time (or one tempo is 2, 3 or 4 times the other), or if they are never more than a sixteenth note apart. Their ticks then move (or stretch) to the times that the driver gives, with a warning. | Code: the decompilation of Goemon's Great Adventure (trkUpdate in src/sndtrack.c: each track has its own tempo counter). We did not read the drivers of the other games. /slop |
| Konami | All (27 songs) | Before the first tempo command, the tempo is 120 (the MIDI default). | The driver starts each track with the tempo 0x80 (128). | Code: the decompilation of Goemon's Great Adventure (sndStartSequence in src/audio.c sets the tempo 0x8000). /slop |
| Konami | All | Makes the commands 0xE4, 0xE5 and 0xE6 have no effect. | They change the pitch (slide to a key, a start off pitch, portamento). | Agent: the driver of Castlevania. /slop |
| Konami | All | 0xF3 always makes the note longer. | 0xF3 makes the note longer only while it still sounds. | Agent: the driver of Castlevania. /slop |
| Konami | Hybrid Heaven (song 20), ISS 2000 (song 10), NBA In the Zone 2000 (song 25) | Adds a track that is not in the song when the length word looks like a track offset. | The track count comes from the header variant. | Agent: the header layouts in the data. /slop |
| Konami | All (46 songs) | Wraps notes below key 0. | Moves the full track by whole octaves into the MIDI keys, and tunes the channel back by the same octaves with RPN 2, with a warning. Each note keeps its pitch. | Data: notes below key 0 are not possible in MIDI. Code: the instrument command of Goemon's Great Adventure takes the first sound of the instrument (sndCmdInstrumentSetup), so the key does not select a sample. /slop |

## Songs that N64MidiTool cannot extract /slop

| Game | N64MidiTool | Nick64 | Evidence /slop |
|---|---|---|---|
| International Superstar Soccer '98 | Stops with an error ("memory access out of bounds") when it loads the ROM. | Finds and plays 82 songs. | Agent: all songs decode. /slop |
| Mario Tennis | Gives 0 bytes for 7 songs. | Decompresses the 7 songs. | Agent: the songs decode. /slop |
| Tigger's Honey Hunt | Gives no decompressed files. | Decompresses all 24 songs. Their notes match the MIDI files of N64MidiTool. | Agent. /slop |
| Banjo-Kazooie | Each version in its game list does not have one song, and each missing song is in the list of another version. | Finds all songs of each version with a scan. | Data. /slop |

## Songs that the N64MidiTool game list does not have /slop

These still need a check: see TO-CHECK.md. /slop

| Game | Songs /slop |
|---|---|
| Mega Man 64 | 2 /slop |
| Starshot - Space Circus Fever | 4 /slop |
| Top Gear Rally 2 | 6 in RNC files, and possibly some of 6 in LZSS files /slop |
