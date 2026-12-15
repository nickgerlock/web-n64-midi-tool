// afxcompat.h: stand-ins for the small part of MFC / Win32 that N64MidiLibrary
// and N64MidiToolReader use, so they build with clang / Emscripten.
//
// Included from the vendored stdafx.h files when _WIN32 is not defined.
#pragma once

#include <cctype>
#include <cstdarg>
#include <map>
#include <sstream>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>
#include <algorithm>
#include <math.h>
#include <sys/stat.h>
#include <unistd.h>
#include <strings.h>

// ---------------------------------------------------------------------------
// Win32 types and macros
// ---------------------------------------------------------------------------
typedef int BOOL;
typedef uint32_t DWORD;
typedef uint16_t WORD;
typedef unsigned char BYTE;
typedef unsigned char byte;
typedef char* LPSTR;
typedef const char* LPCSTR;
typedef char* PTSTR;
typedef const char* LPCTSTR;
typedef char TCHAR;
typedef void* HANDLE;
typedef void* HWND;
#define __int64 long long

#ifndef TRUE
#define TRUE 1
#endif
#ifndef FALSE
#define FALSE 0
#endif

#define _T(x) x
#define MAX_PATH 260

#define MB_OK 0x0
#define MB_YESNO 0x4
#define MB_ICONERROR 0x10
#define IDOK 1
#define IDCANCEL 2
#define IDYES 6
#define IDNO 7

#define _stricmp strcasecmp
#define stricmp strcasecmp
#define _strnicmp strncasecmp
#define strnicmp strncasecmp

// ---------------------------------------------------------------------------
// CString: the subset of ATL/MFC CStringA the library uses.
// ---------------------------------------------------------------------------
class CString;

namespace afxcompat_detail {
template <typename T,
          typename = typename std::enable_if<!std::is_same<typename std::decay<T>::type, CString>::value>::type>
inline T&& fmtArg(T&& v) { return std::forward<T>(v); }
const char* fmtArg(const CString& s);
const char* fmtArg(CString& s);
void appendFormatted(std::string& out, const char* fmt, ...)
#if defined(__GNUC__) || defined(__clang__)
    __attribute__((format(printf, 2, 3)))
#endif
    ;
}  // namespace afxcompat_detail

class CString {
public:
    CString() {}
    CString(const char* s) : s_(s ? s : "") {}
    CString(const char* s, int n) : s_(s ? std::string(s, (size_t)n) : std::string()) {}
    CString(char c, int n = 1) : s_((size_t)(n > 0 ? n : 0), c) {}
    CString(const std::string& s) : s_(s) {}
    CString(const CString&) = default;
    CString(CString&&) = default;
    CString& operator=(const CString&) = default;
    CString& operator=(CString&&) = default;
    CString& operator=(const char* s) { s_ = s ? s : ""; return *this; }
    CString& operator=(char c) { s_.assign(1, c); return *this; }

    operator const char*() const { return s_.c_str(); }
    const char* c_str() const { return s_.c_str(); }
    const char* GetString() const { return s_.c_str(); }
    const std::string& str() const { return s_; }

    int GetLength() const { return (int)s_.size(); }
    bool IsEmpty() const { return s_.empty(); }
    void Empty() { s_.clear(); }

    char GetAt(int i) const { return s_[(size_t)i]; }
    void SetAt(int i, char c) { s_[(size_t)i] = c; }
    char operator[](int i) const { return s_[(size_t)i]; }

    CString& operator+=(const CString& o) { s_ += o.s_; return *this; }
    CString& operator+=(const char* o) { if (o) s_ += o; return *this; }
    CString& operator+=(char c) { s_ += c; return *this; }

    int Compare(const char* o) const { return std::strcmp(s_.c_str(), o ? o : ""); }
    int CompareNoCase(const char* o) const { return strcasecmp(s_.c_str(), o ? o : ""); }

    CString Mid(int start) const {
        if (start < 0) start = 0;
        if ((size_t)start >= s_.size()) return CString();
        return CString(s_.substr((size_t)start));
    }
    CString Mid(int start, int count) const {
        if (start < 0) start = 0;
        if (count < 0) count = 0;
        if ((size_t)start >= s_.size()) return CString();
        return CString(s_.substr((size_t)start, (size_t)count));
    }
    CString Left(int count) const { return Mid(0, count); }
    CString Right(int count) const {
        if (count < 0) count = 0;
        if ((size_t)count >= s_.size()) return *this;
        return CString(s_.substr(s_.size() - (size_t)count));
    }

    int Find(char c, int start = 0) const {
        if (start < 0) start = 0;
        size_t p = s_.find(c, (size_t)start);
        return p == std::string::npos ? -1 : (int)p;
    }
    int Find(const char* sub, int start = 0) const {
        if (start < 0) start = 0;
        size_t p = s_.find(sub ? sub : "", (size_t)start);
        return p == std::string::npos ? -1 : (int)p;
    }
    int ReverseFind(char c) const {
        size_t p = s_.rfind(c);
        return p == std::string::npos ? -1 : (int)p;
    }

    int Replace(char from, char to) {
        int n = 0;
        for (auto& ch : s_) if (ch == from) { ch = to; ++n; }
        return n;
    }
    int Replace(const char* from, const char* to) {
        if (!from || !*from) return 0;
        std::string f(from), t(to ? to : "");
        int n = 0;
        size_t p = 0;
        while ((p = s_.find(f, p)) != std::string::npos) {
            s_.replace(p, f.size(), t);
            p += t.size();
            ++n;
        }
        return n;
    }

    CString& Trim() { return TrimLeft().TrimRight(); }
    CString& TrimLeft() {
        size_t i = 0;
        while (i < s_.size() && std::isspace((unsigned char)s_[i])) ++i;
        s_.erase(0, i);
        return *this;
    }
    CString& TrimRight() {
        while (!s_.empty() && std::isspace((unsigned char)s_.back())) s_.pop_back();
        return *this;
    }
    CString& MakeUpper() { for (auto& ch : s_) ch = (char)std::toupper((unsigned char)ch); return *this; }
    CString& MakeLower() { for (auto& ch : s_) ch = (char)std::tolower((unsigned char)ch); return *this; }

    // GetBuffer hands out writable storage; ReleaseBuffer re-syncs the length.
    char* GetBuffer() { return &s_[0]; }
    char* GetBuffer(int minLen) {
        if (minLen > 0 && (size_t)minLen > s_.size()) s_.resize((size_t)minLen, '\0');
        return &s_[0];
    }
    void ReleaseBuffer(int newLen = -1) {
        if (newLen < 0) s_.resize(std::strlen(s_.c_str()));
        else s_.resize((size_t)newLen);
    }

    // printf-style formatting; CString arguments are converted to const char*.
    template <typename... Args>
    void Format(const char* fmt, Args&&... args) {
        std::string out;
        afxcompat_detail::appendFormatted(out, fmt, afxcompat_detail::fmtArg(std::forward<Args>(args))...);
        s_.swap(out);
    }
    template <typename... Args>
    void AppendFormat(const char* fmt, Args&&... args) {
        afxcompat_detail::appendFormatted(s_, fmt, afxcompat_detail::fmtArg(std::forward<Args>(args))...);
    }

private:
    std::string s_;
};

namespace afxcompat_detail {
inline const char* fmtArg(const CString& s) { return s.c_str(); }
inline const char* fmtArg(CString& s) { return s.c_str(); }
}  // namespace afxcompat_detail

inline CString operator+(const CString& a, const CString& b) { CString r(a); r += b; return r; }
inline CString operator+(const CString& a, const char* b) { CString r(a); r += b; return r; }
inline CString operator+(const char* a, const CString& b) { CString r(a); r += b; return r; }
inline CString operator+(const CString& a, char b) { CString r(a); r += b; return r; }
inline CString operator+(char a, const CString& b) { CString r(a); r += b; return r; }

inline bool operator==(const CString& a, const CString& b) { return a.str() == b.str(); }
inline bool operator==(const CString& a, const char* b) { return a.Compare(b) == 0; }
inline bool operator==(const char* a, const CString& b) { return b.Compare(a) == 0; }
inline bool operator!=(const CString& a, const CString& b) { return !(a == b); }
inline bool operator!=(const CString& a, const char* b) { return !(a == b); }
inline bool operator!=(const char* a, const CString& b) { return !(a == b); }
inline bool operator<(const CString& a, const CString& b) { return a.str() < b.str(); }

// ---------------------------------------------------------------------------
// Win32 functions
// ---------------------------------------------------------------------------

// MessageBox does not block: text is appended to a log the host can read.
// Yes/No prompts answer IDYES (the same choice as continuing in the original).
int MessageBox(HWND, const char* text, const char* caption, unsigned int type);
inline int AfxMessageBox(const char* text, unsigned int type = 0) { return MessageBox(nullptr, text, "", type); }

// Messages collected from MessageBox calls since the last clear.
const std::string& AfxCompatGetMessages();
void AfxCompatClearMessages();

inline BOOL DeleteFile(const char* path) { return std::remove(path) == 0; }
BOOL CopyFile(const char* from, const char* to, BOOL failIfExists);
DWORD GetCurrentDirectory(DWORD size, char* buf);
BOOL SetCurrentDirectory(const char* path);

inline DWORD GetFileAttributes(const char* path) {
    struct stat st;
    return stat(path, &st) == 0 ? 0x80u /* FILE_ATTRIBUTE_NORMAL */ : 0xffffffffu;
}

// Windows headers define min/max as macros; the library relies on them.
#ifndef min
#define min(a, b) (((a) < (b)) ? (a) : (b))
#endif
#ifndef max
#define max(a, b) (((a) > (b)) ? (a) : (b))
#endif

// MSVC lets a CString be passed straight to printf-style functions. This
// overload is preferred over the C variadic one and converts CString arguments.
template <typename... Args>
inline int fprintf(FILE* f, const char* fmt, Args&&... args) {
    return std::fprintf(f, fmt, afxcompat_detail::fmtArg(std::forward<Args>(args))...);
}

#define ZeroMemory(p, n) std::memset((p), 0, (n))
