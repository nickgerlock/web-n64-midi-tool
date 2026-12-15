# Builds N64MidiLibrary + N64MidiToolReader + the bridge to WebAssembly.
#
#   make          -> build/n64midi.js + build/n64midi.wasm, copied into web/
#   make clean

LIB_DIR    := vendor/N64MidiTool/N64MidiLibrary
READER_DIR := vendor/N64MidiTool/N64MidiToolReader

# The same files the Visual Studio project builds (SnoDecoder.cpp and
# SPRallyAudioDecompression.cpp are on disk but not in the project).
LIB_SRCS := $(filter-out $(LIB_DIR)/stdafx.cpp $(LIB_DIR)/SnoDecoder.cpp $(LIB_DIR)/SPRallyAudioDecompression.cpp, \
              $(wildcard $(LIB_DIR)/*.cpp))
SRCS := $(LIB_SRCS) $(READER_DIR)/N64MidiToolReader.cpp compat/afxcompat.cpp wasm/bridge.cpp

OBJ_DIR := build/obj
OBJS    := $(patsubst %.cpp,$(OBJ_DIR)/%.o,$(SRCS))

CXX      := em++
CXXFLAGS := -std=c++17 -O2 -fwasm-exceptions -Icompat -I$(LIB_DIR) -w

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

all: $(OUT) web/n64midi.js web/gameconfigmidi.ini

web/gameconfigmidi.ini: vendor/N64MidiTool/Release/gameconfigmidi.ini
	cp $< $@

# The page uses a module worker, which browsers won't load from file:// URLs.
serve: all
	@echo "Open http://localhost:8064/"
	python3 -m http.server 8064 --bind 127.0.0.1 --directory web

$(OUT): $(OBJS)
	$(CXX) $(OBJS) $(LDFLAGS) -o $@

web/n64midi.js: $(OUT)
	cp build/n64midi.js build/n64midi.wasm web/

$(OBJ_DIR)/%.o: %.cpp compat/afxcompat.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -c $< -o $@

clean:
	rm -rf build

.PHONY: all clean serve

# Debug build with symbols and assertions, for crash stack traces:
#   make debug && N64MIDI_DEBUG=1 node tools/cli.mjs ...
DBG_DIR  := build/debug
DBG_OBJS := $(patsubst %.cpp,$(DBG_DIR)/obj/%.o,$(SRCS))

debug: $(DBG_DIR)/n64midi.js

$(DBG_DIR)/n64midi.js: $(DBG_OBJS)
	$(CXX) $(DBG_OBJS) $(subst -O2,-O0 -g -sASSERTIONS=2 -sSAFE_HEAP=1,$(LDFLAGS)) -o $@

$(DBG_DIR)/obj/%.o: %.cpp compat/afxcompat.h
	@mkdir -p $(dir $@)
	$(CXX) $(subst -O2,-O0 -g,$(CXXFLAGS)) -c $< -o $@

.PHONY: debug
