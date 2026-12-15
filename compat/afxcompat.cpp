#include "afxcompat.h"
#include <cstdarg>

namespace {
std::string g_messages;
}

namespace afxcompat_detail {
void appendFormatted(std::string& out, const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    va_list ap2;
    va_copy(ap2, ap);
    int n = std::vsnprintf(nullptr, 0, fmt, ap);
    va_end(ap);
    if (n > 0) {
        size_t old = out.size();
        out.resize(old + (size_t)n + 1);
        std::vsnprintf(&out[old], (size_t)n + 1, fmt, ap2);
        out.resize(old + (size_t)n);
    }
    va_end(ap2);
}
}  // namespace afxcompat_detail

int MessageBox(HWND, const char* text, const char* caption, unsigned int type) {
    if (caption && *caption) {
        g_messages += caption;
        g_messages += ": ";
    }
    g_messages += text ? text : "";
    g_messages += '\n';
    return (type & MB_YESNO) ? IDYES : IDOK;
}

const std::string& AfxCompatGetMessages() { return g_messages; }
void AfxCompatClearMessages() { g_messages.clear(); }

BOOL CopyFile(const char* from, const char* to, BOOL failIfExists) {
    if (failIfExists) {
        struct stat st;
        if (stat(to, &st) == 0) return FALSE;
    }
    FILE* in = std::fopen(from, "rb");
    if (!in) return FALSE;
    FILE* out = std::fopen(to, "wb");
    if (!out) { std::fclose(in); return FALSE; }
    char buf[65536];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof buf, in)) > 0) std::fwrite(buf, 1, n, out);
    std::fclose(in);
    std::fclose(out);
    return TRUE;
}

DWORD GetCurrentDirectory(DWORD size, char* buf) {
    if (!getcwd(buf, size)) { if (size) buf[0] = 0; return 0; }
    // Root becomes "" so that callers that append "\\" don't produce "//".
    if (std::strcmp(buf, "/") == 0) buf[0] = 0;
    return (DWORD)std::strlen(buf);
}

BOOL SetCurrentDirectory(const char* path) { return chdir(path) == 0; }
