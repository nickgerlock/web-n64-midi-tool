# Builds N64MidiLibrary + N64MidiToolReader + the bridge to WebAssembly.
#
#   make          -> build/n64midi.js + build/n64midi.wasm, copied into web/src/wasm/
#   make serve    -> the page at http://localhost:8064/, reloading as you edit web/
#   make site     -> _site/, the static site as deployed to GitHub Pages
#   make clean
#
# The page itself (web/) is a Svelte + TypeScript project built with Vite;
# `make serve` and `make site` install its packages (npm ci) when needed.

LIB_DIR    := vendor/N64MidiTool/N64MidiLibrary
READER_DIR := vendor/N64MidiTool/N64MidiToolReader

# vendor/N64MidiTool is a git submodule (github.com/nickgerlock/N64MidiTool-web-fork).
ifeq ($(wildcard $(LIB_DIR)/MidiParse.cpp),)
$(error vendor/N64MidiTool is empty: run `git submodule update --init`)
endif

# The same files the Visual Studio project builds (SnoDecoder.cpp and
# SPRallyAudioDecompression.cpp are on disk but not in the project).
LIB_SRCS := $(filter-out $(LIB_DIR)/stdafx.cpp $(LIB_DIR)/SnoDecoder.cpp $(LIB_DIR)/SPRallyAudioDecompression.cpp, \
              $(wildcard $(LIB_DIR)/*.cpp))
SRCS := $(LIB_SRCS) $(READER_DIR)/N64MidiToolReader.cpp compat/afxcompat.cpp wasm/bridge.cpp

OBJ_DIR := build/obj
OBJS    := $(patsubst %.cpp,$(OBJ_DIR)/%.o,$(SRCS))

# Some #includes differ in case from the file names ("StdAfx.h" for stdafx.h),
# which Windows and macOS accept but Linux (the GitHub Actions build) doesn't.
# For those, build/case/ holds headers that include the real file. It comes
# last in the search path, so where case doesn't matter the real file is found
# first. (The library's and the reader's stdafx.h are identical.)
CASE_DIR  := build/case
CASE_HDRS := $(CASE_DIR)/StdAfx.h $(CASE_DIR)/gecompression.h $(CASE_DIR)/YAZ0.h $(CASE_DIR)/YAY0.h

CXX      := em++
CXXFLAGS := -std=c++17 -O2 -fwasm-exceptions -Icompat -I$(LIB_DIR) -I$(CASE_DIR) -w

# Memory: the parser allocates ~180 MB of track-event slots at startup and
# ROMs are up to 64 MB, so memory must grow. The stack is raised from the
# 64 KB default because some decompressors keep large arrays on it.
LDFLAGS := -O2 -fwasm-exceptions \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createN64Midi \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=256MB -sMAXIMUM_MEMORY=4GB \
  -sSTACK_SIZE=8MB \
  -sFORCE_FILESYSTEM=1 \
  -sEXPORTED_RUNTIME_METHODS=FS,ccall,cwrap,UTF8ToString

OUT := build/n64midi.js

WEB_WASM := web/src/wasm/n64midi.js
NPM_DEPS := web/node_modules/.package-lock.json

all: $(OUT) $(WEB_WASM)

# Vite's dev server: serves web/ and reloads the page when a file changes.
serve: all $(NPM_DEPS)
	cd web && npm run dev

# The static site, as deployed to GitHub Pages. Type-checks first. Vite puts a
# hash of each file's contents in its name, so browsers never combine files
# from different deploys.
site: all $(NPM_DEPS)
	cd web && npm run check && npm run build

$(NPM_DEPS): web/package.json web/package-lock.json
	cd web && npm ci

$(OUT): $(OBJS)
	$(CXX) $(OBJS) $(LDFLAGS) -o $@

$(WEB_WASM): $(OUT)
	cp build/n64midi.js build/n64midi.wasm web/src/wasm/

$(OBJ_DIR)/%.o: %.cpp compat/afxcompat.h | $(CASE_HDRS)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(CASE_DIR)/StdAfx.h:         real := stdafx.h
$(CASE_DIR)/gecompression.h:  real := GECompression.h
$(CASE_DIR)/YAZ0.h:           real := yaz0.h
$(CASE_DIR)/YAY0.h:           real := yay0.h
$(CASE_HDRS):
	@mkdir -p $(CASE_DIR)
	printf '#pragma once\n#include <%s>\n' $(real) > $@

clean:
	rm -rf build _site web/src/wasm/n64midi.js web/src/wasm/n64midi.wasm

.PHONY: all clean serve site

# Debug build with symbols and assertions, for crash stack traces:
#   make debug && N64MIDI_DEBUG=1 node tools/cli.mjs ...
DBG_DIR  := build/debug
DBG_OBJS := $(patsubst %.cpp,$(DBG_DIR)/obj/%.o,$(SRCS))

debug: $(DBG_DIR)/n64midi.js

$(DBG_DIR)/n64midi.js: $(DBG_OBJS)
	$(CXX) $(DBG_OBJS) $(subst -O2,-O0 -g -sASSERTIONS=2 -sSAFE_HEAP=1,$(LDFLAGS)) -o $@

$(DBG_DIR)/obj/%.o: %.cpp compat/afxcompat.h | $(CASE_HDRS)
	@mkdir -p $(dir $@)
	$(CXX) $(subst -O2,-O0 -g,$(CXXFLAGS)) -c $< -o $@

.PHONY: debug
