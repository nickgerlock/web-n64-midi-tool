// bridge.cpp: a small C API over N64MidiToolReader / CMidiParse for the web
// page and the Node test runner. It does what the dialog code in
// vendor/N64MidiTool/N64MidiTool/N64MidiToolDlg.cpp does when you load a ROM
// and export songs, without the UI.
//
// Files are exchanged through Emscripten's in-memory file system: the host
// writes the ini and ROM to paths and passes the paths in; exports are
// written into an output directory the host then reads.

#include "stdafx.h"
#include "../vendor/N64MidiTool/N64MidiToolReader/N64MidiToolReader.h"
#include "../vendor/N64MidiTool/N64MidiLibrary/rnc_deco.h"
#include "../vendor/N64MidiTool/N64MidiLibrary/yaz0.h"

#include <dirent.h>
#include <sys/stat.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API extern "C"
#endif

namespace {

int g_countGames = 0;
MidiGameConfig* g_gameConfig = nullptr;

int g_gameNumber = -1;
unsigned char* g_rom = nullptr;
int g_romSize = 0;
bool g_compressed = false;
int g_numberInstruments = 0;
std::vector<CString> g_songs;  // "ADDRESS:SIZE[:EXTRA[:EXTRA2]]", as the dialog lists them

// Export options, matching the dialog's checkboxes and fields.
bool g_separateByInstrument = false;
bool g_writeOutLoops = false;
int g_loopWriteCount = 1;
bool g_extendTracksToHighest = false;
bool g_debugTextFile = false;
int g_pitchBendSensitivity = 4;  // 4 means "use default" in the dialog

std::string g_result;  // backing store for returned strings

const char* ret(const CString& s) { g_result = s.str(); return g_result.c_str(); }

const MidiGameConfig* currentGame() {
    if (g_gameNumber < 0 || g_gameNumber >= g_countGames) return nullptr;
    return &g_gameConfig[g_gameNumber];
}

bool typeIs(const char* t) {
    const MidiGameConfig* g = currentGame();
    return g && g->gameType.CompareNoCase(t) == 0;
}

void parseSong(const CString& spotStr, unsigned long& address, unsigned long& size,
               unsigned long& extra, unsigned long& extra2) {
    address = size = extra = extra2 = 0;
    CString tmp = spotStr;
    int countColons = tmp.Replace(":", "");
    unsigned int a = 0, s = 0, e = 0, e2 = 0;
    if (countColons == 3) sscanf(spotStr, "%08X:%08X:%08X:%08X", &a, &s, &e, &e2);
    else if (countColons == 2) sscanf(spotStr, "%08X:%08X:%08X", &a, &s, &e);
    else sscanf(spotStr, "%08X:%08X", &a, &s);
    address = a; size = s; extra = e; extra2 = e2;
}

// Output file extension for MIDI export, per the dialog's export-all logic.
const char* exportExtension() {
    if (typeIs("MultipartZLibXMFastTracker2")) return "xm";
    if (typeIs("DCM") || typeIs("Aidyn") || typeIs("SmpOffsetAidDebug") || typeIs("LZSamplesDCM")) return "dcm";
    if (typeIs("ImpulseTracker")) return "it";
    return "mid";
}

bool isTrackerType() { return std::strcmp(exportExtension(), "mid") != 0; }

CString sanitize(CString s) {
    s.Trim();
    s.Replace("/", "_");   // e.g. Tigger's "LEVEL1\\level1.bin"
    s.Replace("\\", "_");
    const char* bad[] = {"\n", "\r", "*", "?", "<", ">", "|", ":", "\""};
    for (const char* b : bad) s.Replace(b, "");
    return s;
}

CString baseName(int index, unsigned long address) {
    const MidiGameConfig* g = currentGame();
    CString name;
    name.Format("%s %08X %08X", sanitize(g->gameName), (unsigned)index, (unsigned)address);
    return name;
}

void removeDirContents(const char* dir) {
    DIR* d = opendir(dir);
    if (!d) return;
    while (struct dirent* e = readdir(d)) {
        if (!std::strcmp(e->d_name, ".") || !std::strcmp(e->d_name, "..")) continue;
        std::string p = std::string(dir) + "/" + e->d_name;
        std::remove(p.c_str());
    }
    closedir(d);
}

void prepareOutDir(const char* outDir) {
    mkdir(outDir, 0777);
    removeDirContents(outDir);
}

void runExportToMidi(int index, const CString& outputName) {
    const MidiGameConfig* g = currentGame();
    unsigned long address, size, extra, extra2;
    parseSong(g_songs[(size_t)index], address, size, extra, extra2);
    bool usePitchBend = g_pitchBendSensitivity != 4;
    int numberInstruments = 0;
    bool hasLoopPoint = false;
    int loopStart = 0, loopEnd = 0;
    CN64MidiToolReader::midiParse.ExportToMidi(
        g->gameName, g_rom, g_romSize, address, size, outputName, g->gameType, numberInstruments, 0,
        g_compressed, hasLoopPoint, loopStart, loopEnd, false, g_separateByInstrument, g_debugTextFile,
        extra, extra2, g_writeOutLoops, g_loopWriteCount, g_extendTracksToHighest, g->extraGameMidiInfo,
        usePitchBend, g_pitchBendSensitivity, false);
}

// Nintendo (EAD) formats: the song entry is "TABLE:DATA:INDEX[:TABLE2]", not
// "ADDRESS:SIZE", so the generic raw export (which copies SIZE bytes from
// ADDRESS) would dump megabytes of unrelated ROM. This finds the sequence's
// real range the same way ExportToMidi does. Returns false for other types.
bool eadSequenceRange(int index, unsigned long& seqStart, unsigned long& seqLength, bool& handled) {
    unsigned long address, size, extra, extra2;
    parseSong(g_songs[(size_t)index], address, size, extra, extra2);
    handled = true;
    auto L = [](const unsigned char* p) { return CN64MidiToolReader::CharArrayToLong(const_cast<unsigned char*>(p)); };
    if (typeIs("EADMario")) {
        if (address + 4 + extra * 8 + 8 > (unsigned long)g_romSize) return false;
        seqStart = size + L(&g_rom[address + 4 + extra * 8]);
        seqLength = L(&g_rom[address + 4 + extra * 8 + 4]);
    } else if (typeIs("EADZelda") || typeIs("EADStarFox")) {
        if (address + 0x10 + extra * 0x10 + 8 > (unsigned long)g_romSize) return false;
        seqStart = size + L(&g_rom[address + 0x10 + extra * 0x10]);
        seqLength = L(&g_rom[address + 0x10 + extra * 0x10 + 4]);
    } else if (typeIs("Yaz0EADZelda")) {
        YAZ0 yaz0;
        int compressedSize = -1;
        int sizeUncompressed = yaz0.yaz0_get_size(&g_rom[address]);
        if (sizeUncompressed <= 0) return false;
        std::vector<unsigned char> code((size_t)sizeUncompressed);
        if (yaz0.yaz0_decode(&g_rom[address], code.data(), compressedSize) == 0) return false;
        if (extra2 + 0x10 + extra * 0x10 + 8 > code.size()) return false;
        seqStart = size + L(&code[extra2 + 0x10 + extra * 0x10]);
        seqLength = L(&code[extra2 + 0x10 + extra * 0x10 + 4]);
    } else {
        handled = false;
        return false;
    }
    return seqStart + seqLength <= (unsigned long)g_romSize;
}

}  // namespace

// ---------------------------------------------------------------------------
// Game list
// ---------------------------------------------------------------------------

// Loads gameconfigmidi.ini. Returns the number of games.
API int n64_init(const char* iniPath) {
    AfxCompatClearMessages();
    g_countGames = 0;
    g_gameConfig = nullptr;
    CN64MidiToolReader::InitializeSpecificGames(iniPath, g_countGames, g_gameConfig);
    return g_countGames;
}

API const char* n64_game_name(int i) { return (i >= 0 && i < g_countGames) ? ret(g_gameConfig[i].gameName) : ""; }
API const char* n64_game_type(int i) { return (i >= 0 && i < g_countGames) ? ret(g_gameConfig[i].gameType) : ""; }

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

API void n64_set_options(int separateByInstrument, int writeOutLoops, int loopWriteCount,
                         int extendTracksToHighest, int debugTextFile, int pitchBendSensitivity) {
    g_separateByInstrument = separateByInstrument != 0;
    g_writeOutLoops = writeOutLoops != 0;
    g_loopWriteCount = loopWriteCount;
    g_extendTracksToHighest = extendTracksToHighest != 0;
    g_debugTextFile = debugTextFile != 0;
    g_pitchBendSensitivity = pitchBendSensitivity;
}

// ---------------------------------------------------------------------------
// ROM
// ---------------------------------------------------------------------------

API int n64_select_game(int gameIndex);

// Reads the ROM, converts it to big-endian (.z64) byte order, and lists its
// songs using the given game's configuration. Returns the number of songs,
// or -1 if the ROM could not be read.
API int n64_load_rom(const char* romPath, int gameIndex) {
    AfxCompatClearMessages();
    g_songs.clear();
    delete[] g_rom;
    g_rom = nullptr;
    g_romSize = 0;
    g_gameNumber = -1;

    if (gameIndex < 0 || gameIndex >= g_countGames) {
        MessageBox(NULL, "No game selected", "Error", 0u);
        return -1;
    }
    FILE* f = fopen(romPath, "rb");
    if (!f) {
        MessageBox(NULL, "Error opening ROM", "Error", 0u);
        return -1;
    }
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (sz <= 0) { fclose(f); MessageBox(NULL, "ROM is empty", "Error", 0u); return -1; }
    g_rom = new unsigned char[(size_t)sz];
    g_romSize = (int)fread(g_rom, 1, (size_t)sz, f);
    fclose(f);

    if (g_romSize >= 4 && g_rom[0] == 0x37) {  // .v64: 16-bit byte-swapped
        for (int x = 0; x + 1 < g_romSize; x += 2) std::swap(g_rom[x], g_rom[x + 1]);
    } else if (g_romSize >= 4 && g_rom[0] == 0x40) {  // .n64: little-endian 32-bit
        for (int x = 0; x + 3 < g_romSize; x += 4) {
            std::swap(g_rom[x], g_rom[x + 3]);
            std::swap(g_rom[x + 1], g_rom[x + 2]);
        }
    }

    return n64_select_game(gameIndex);
}

// Lists the songs of the loaded ROM using another game entry's configuration
// (e.g. the ROM's "(Binary FX)" entry), without reading the ROM again.
// Returns the number of songs, or -1 if no ROM is loaded.
API int n64_select_game(int gameIndex) {
    AfxCompatClearMessages();
    g_songs.clear();
    if (!g_rom || gameIndex < 0 || gameIndex >= g_countGames) return -1;
    g_gameNumber = gameIndex;
    std::vector<CString> addMidiStrings;
    int numberMidiStrings = 0;
    g_numberInstruments = 0;
    unsigned long startSpot = 0, endSpot = 0;
    try {
        CN64MidiToolReader::ProcessMidis(g_gameConfig, g_gameNumber, addMidiStrings, numberMidiStrings,
                                         g_numberInstruments, g_compressed, g_rom, g_romSize, startSpot, endSpot,
                                         true, g_separateByInstrument, g_writeOutLoops, g_loopWriteCount,
                                         g_extendTracksToHighest, g_gameConfig[g_gameNumber].extraGameMidiInfo);
    } catch (...) {
        MessageBox(NULL, "Exception while reading songs from the ROM", "Error", 0u);
    }
    for (int x = 0; x < numberMidiStrings && x < (int)addMidiStrings.size(); x++) g_songs.push_back(addMidiStrings[(size_t)x]);
    return (int)g_songs.size();
}

API int n64_song_count() { return (int)g_songs.size(); }
API int n64_instrument_count() { return g_numberInstruments; }

// The song's entry as the original tool lists it ("ADDRESS:SIZE[...]").
API const char* n64_song_label(int i) {
    if (i < 0 || i >= (int)g_songs.size()) return "";
    CString s = g_songs[(size_t)i];
    s.Replace("\r", "");
    s.Replace("\n", "");
    return ret(s.Trim());
}

// The song's name from the ini, if it has one.
API const char* n64_song_name(int i) {
    const MidiGameConfig* g = currentGame();
    if (!g || i < 0 || i >= g->numberMidiNames) return "";
    CString n = g->midiNames[i];
    n.Trim();
    n.Replace("\r", "");
    n.Replace("\n", "");
    return ret(n);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

// Exports song i as MIDI (or the format's native tracker file) into outDir,
// which is emptied first. Returns the number of files written.
API int n64_export_midi(int i, const char* outDir) {
    AfxCompatClearMessages();
    const MidiGameConfig* g = currentGame();
    if (!g || i < 0 || i >= (int)g_songs.size()) return 0;
    prepareOutDir(outDir);

    unsigned long address, size, extra, extra2;
    parseSong(g_songs[(size_t)i], address, size, extra, extra2);
    if (size == 0 && !typeIs("Seq64Mario") && !typeIs("Seq64Zelda") && !typeIs("Yaz0Seq64") &&
        !typeIs("ZipSng") && !typeIs("ZLibIndexedSng")) {
        MessageBox(NULL, "Song has zero size", "Skipped", 0u);
        return 0;
    }

    CString name = baseName(i, address);
    CString songName = n64_song_name(i);
    if (!isTrackerType() && songName.GetLength() > 0) name += " " + sanitize(songName);
    CString outputName = CString(outDir) + "/" + name + "." + exportExtension();
    try {
        runExportToMidi(i, outputName);
    } catch (...) {
        MessageBox(NULL, "Exception processing midi, maybe bad auto-read", "Error", 0u);
    }

    int count = 0;
    if (DIR* d = opendir(outDir)) {
        while (struct dirent* e = readdir(d)) if (e->d_name[0] != '.') count++;
        closedir(d);
    }
    return count;
}

// Exports song i's raw sequence data into outDir, which is emptied first.
// Returns the number of files written.
API int n64_export_raw(int i, const char* outDir) {
    AfxCompatClearMessages();
    const MidiGameConfig* g = currentGame();
    if (!g || i < 0 || i >= (int)g_songs.size()) return 0;
    prepareOutDir(outDir);

    unsigned long address, size, extra, extra2;
    parseSong(g_songs[(size_t)i], address, size, extra, extra2);
    CString base = CString(outDir) + "/" + baseName(i, address);

    try {
        unsigned long seqStart = 0, seqLength = 0;
        bool ead = false;
        bool eadOk = eadSequenceRange(i, seqStart, seqLength, ead);
        if (ead) {
            if (!eadOk) { MessageBox(NULL, "Sequence table entry is out of range", "Error", 0u); return 0; }
            if (seqLength == 0) { MessageBox(NULL, "Entry has no data of its own (an alias of another song)", "Skipped", 0u); return 0; }
            FILE* f = fopen(base + ".bin", "wb");
            if (!f) { MessageBox(NULL, "Cannot Write File", "Error", 0u); return 0; }
            fwrite(&g_rom[seqStart], 1, seqLength, f);
            fclose(f);
        } else if (isTrackerType()) {
            // The dialog exports these through the MIDI path even for "raw".
            runExportToMidi(i, base + "." + exportExtension());
        } else if (typeIs("RNCSeq") && g_compressed) {
            int fileSizeCompressed = -1;
            RncDecoder decode;
            std::vector<unsigned char> out(0x100000);
            decode.unpackM1(&g_rom[address], out.data(), 0x0000, fileSizeCompressed);
            unsigned long realSpot = size;
            unsigned long realStart = CN64MidiToolReader::CharArrayToLong(&out[0x8]) +
                                      CN64MidiToolReader::CharArrayToLong(&out[realSpot]);
            unsigned long realSize = CN64MidiToolReader::CharArrayToLong(&out[realSpot + 4]) -
                                     CN64MidiToolReader::CharArrayToLong(&out[realSpot]);
            if (realStart + realSize > out.size()) {
                MessageBox(NULL, "RNC sequence is out of range", "Error", 0u);
                return 0;
            }
            FILE* f = fopen(base + ".bin", "wb");
            if (!f) { MessageBox(NULL, "Cannot Write File", "Error", 0u); return 0; }
            fwrite(&out[realStart], 1, realSize, f);
            fclose(f);
        } else {
            CN64MidiToolReader::midiParse.ExportToBin(g->gameType, g_rom, address, size, base + ".bin", g_compressed, extra);
        }
    } catch (...) {
        MessageBox(NULL, "Exception exporting raw data", "Error", 0u);
    }

    int count = 0;
    if (DIR* d = opendir(outDir)) {
        while (struct dirent* e = readdir(d)) if (e->d_name[0] != '.') count++;
        closedir(d);
    }
    return count;
}

// ---------------------------------------------------------------------------
// Messages (what the Windows build showed in message boxes)
// ---------------------------------------------------------------------------

API const char* n64_messages() { g_result = AfxCompatGetMessages(); return g_result.c_str(); }
