# Summary
This project is a web-based port of the fantastic [N64MidiTool](https://github.com/jombo23/N64-Tools/tree/master/N64MidiTool) module, which is part of the larger [N64-Tools](https://github.com/jombo23/N64-Tools/tree/master) library. This app allows you to upload an N64 ROM and extract any music sequence data from it. This data can then be exported as either a MIDI file, or as the raw binary of the data as it exists within the game.

# AI Usage Disclosure
In creating this port, I relied on AI very heavily. However, I have taken pains to make sure everything you see as a user was created by me, a human (design, copy, etc.). I personally despise the quality of AI writing and AI art of any kind, so I consider this very important. None of this readme was written by AI.

# Structure
Overall, this project consists of two pieces:
1. A very minorly modified version of the original C++ code from N64MidiTool
2. A web app which provides an interface for this tool

## N64MidiTool
This project statically compiles the forked code from N64MidiTool into WASM. This WASM code is then executed in the browser.

The only changes I've made to the original code are:
- I've created 2 new modules which mimic some modules used in N64MidiTool which were specific to whatever Microsoft development environment was being used.
- In the table which contains information about games and the songs they contain, I updated one of the song names to prevent a bug which occurred when a song name contained a colon.

## Web App
The web app has a few major components:
- The web page itself
- Code which sets up a worker to run all of the N64MidiTool code. This allows the page to remain responsive while any computation is happening.

# Local Development
This repository has all the C++ code as a sub-repository. So if you want to clone this repo, make sure you do so with `git clone --recurse-submodules`.
