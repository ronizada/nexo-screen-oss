// Nexo Screen · Detector nativo de janela em foco e tela cheia (Win32 / C++17)
// Imprime uma linha JSON UTF-8 em stdout e encerra em <3 ms.
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN

#include <windows.h>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>

#pragma comment(lib, "user32.lib")

namespace {

std::string WideToUtf8(const std::wstring& w) {
  if (w.empty()) return "";
  int len = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  if (len <= 0) return "";
  std::string out(static_cast<size_t>(len), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), len, nullptr, nullptr);
  return out;
}

std::string EscapeJson(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    if (c == '"') out += "\\\"";
    else if (c == '\\') out += "\\\\";
    else if (c == '\n') out += "\\n";
    else if (c == '\r') out += "\\r";
    else if (c == '\t') out += "\\t";
    else if (c >= 0x20) out.push_back(static_cast<char>(c));
  }
  return out;
}

bool IsDesktopShellClass(const std::wstring& cls) {
  return cls == L"Progman" ||
         cls == L"WorkerW" ||
         cls == L"Shell_TrayWnd" ||
         cls == L"Shell_SecondaryTrayWnd" ||
         cls == L"NotifyIconOverflowWindow" ||
         cls == L"Windows.UI.Core.CoreWindow";
}

} // namespace

int main() {
  // Garante coordenadas físicas reais em setups com escala DPI (125%, 150%, multi-monitor)
  using SetDpiCtxFn = BOOL(WINAPI*)(DPI_AWARENESS_CONTEXT);
  HMODULE hUser = GetModuleHandleW(L"user32.dll");
  if (hUser) {
    auto fn = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(hUser, "SetProcessDpiAwarenessContext"));
    if (fn) fn(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  }

  HWND fg = GetForegroundWindow();
  if (!fg) {
    std::printf("{\"ok\":false}\n");
    return 0;
  }
  HWND root = GetAncestor(fg, GA_ROOT);
  if (root) fg = root;

  DWORD pid = 0;
  GetWindowThreadProcessId(fg, &pid);

  wchar_t clsBuf[128]{};
  GetClassNameW(fg, clsBuf, 128);
  std::wstring clsName(clsBuf);

  wchar_t titleBuf[256]{};
  GetWindowTextW(fg, titleBuf, 256);
  std::wstring titleW(titleBuf);

  RECT wr{};
  GetWindowRect(fg, &wr);

  HMONITOR hMon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
  MONITORINFO mi{};
  mi.cbSize = sizeof(mi);
  bool hasMon = hMon && GetMonitorInfoW(hMon, &mi);

  bool shellWin = IsDesktopShellClass(clsName);
  bool isFullscreen = false;
  long monLeft = 0, monTop = 0, monW = 0, monH = 0;

  if (hasMon) {
    monLeft = mi.rcMonitor.left;
    monTop = mi.rcMonitor.top;
    monW = mi.rcMonitor.right - mi.rcMonitor.left;
    monH = mi.rcMonitor.bottom - mi.rcMonitor.top;

    long winW = wr.right - wr.left;
    long winH = wr.bottom - wr.top;
    long dx = std::labs(wr.left - monLeft);
    long dy = std::labs(wr.top - monTop);

    // Considera tela cheia se a janela cobre praticamente todo o monitor (inclui borderless/YouTube F11/jogos)
    if (!shellWin && monW > 0 && monH > 0 &&
        winW >= monW - 6 && winH >= monH - 6 &&
        dx <= 10 && dy <= 10) {
      isFullscreen = true;
    }
  }

  uintptr_t hwndNum = reinterpret_cast<uintptr_t>(fg);
  std::string titleUtf8 = EscapeJson(WideToUtf8(titleW));
  std::string clsUtf8 = EscapeJson(WideToUtf8(clsName));

  std::printf(
      "{\"ok\":true,\"hwnd\":\"%llu\",\"pid\":%lu,\"isFullscreen\":%s,\"isDesktopShell\":%s,"
      "\"monitorLeft\":%ld,\"monitorTop\":%ld,\"monitorWidth\":%ld,\"monitorHeight\":%ld,"
      "\"className\":\"%s\",\"title\":\"%s\"}\n",
      static_cast<unsigned long long>(hwndNum),
      static_cast<unsigned long>(pid),
      isFullscreen ? "true" : "false",
      shellWin ? "true" : "false",
      monLeft, monTop, monW, monH,
      clsUtf8.c_str(),
      titleUtf8.c_str());
  return 0;
}
