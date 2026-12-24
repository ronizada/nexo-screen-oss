// Nexo Screen · Instalador Online Nativo (Web Bootstrapper · C++17 / Win32 / WinHTTP / CNG)
// Consulta a versão mais recente em https://<NEXO_API_HOST>/api/updates/latest,
// baixa o instalador oficial com verificação SHA-256 e executa automaticamente.
// Defina /DNEXO_API_HOST=L"seu-servidor.com" ao compilar para apontar para o seu servidor.

#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <windowsx.h>
#include <winhttp.h>
#include <shellapi.h>
#include <dwmapi.h>
#include <bcrypt.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "user32.lib")

#ifndef DWMWA_WINDOW_CORNER_PREFERENCE
#define DWMWA_WINDOW_CORNER_PREFERENCE 33
#endif
#ifndef DWMWCP_ROUND
#define DWMWCP_ROUND 2
#endif
#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif

namespace {

#ifndef NEXO_API_HOST
#define NEXO_API_HOST L"nexo.example.com"
#endif

constexpr wchar_t kApiHost[] = NEXO_API_HOST;
constexpr wchar_t kApiPath[] = L"/api/updates/latest";
constexpr wchar_t kUserAgent[] = L"NexoScreenWebSetup/1.0";
constexpr int kBaseWidth = 440;
constexpr int kBaseHeight = 268;
constexpr UINT_PTR kTimerAnim = 1;
constexpr UINT kMsgStateChanged = WM_APP + 1;
constexpr UINT kMsgLaunchDone = WM_APP + 2;

enum class Phase {
  Checking,
  Downloading,
  Verifying,
  Launching,
  Error,
};

struct UiState {
  Phase phase = Phase::Checking;
  std::wstring title = L"Preparando o Nexo Screen...";
  std::wstring subtitle = L"Verificando a versão mais recente...";
  std::wstring version;
  double progress = -1.0; // < 0 = indeterminado
  double speedMBs = 0.0;
};

struct ReleaseInfo {
  std::wstring version;
  std::wstring fileName;
  std::wstring downloadUrl;
  std::string expectedSha256;
  uint64_t sizeBytes = 0;
};

struct AppContext {
  HWND hwnd = nullptr;
  HICON appIcon = nullptr;
  UINT dpi = 96;
  std::mutex mu;
  UiState ui;
  std::atomic<bool> cancelRequested{false};
  std::atomic<bool> workerRunning{false};
  std::thread worker;
  float animTick = 0.0f;
  bool hoverClose = false;
  bool hoverRetry = false;
  RECT rcClose{};
  RECT rcRetry{};
};

AppContext g_app;

int Scale(int px) {
  return MulDiv(px, static_cast<int>(g_app.dpi), 96);
}

std::wstring Utf8ToWide(const std::string& utf8) {
  if (utf8.empty()) return L"";
  int len = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  if (len <= 0) return L"";
  std::wstring out(static_cast<size_t>(len), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), len);
  return out;
}

std::string ToLowerAscii(std::string s) {
  for (char& c : s) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return s;
}

std::string FormatMb(uint64_t bytes) {
  double mb = static_cast<double>(bytes) / (1024.0 * 1024.0);
  char buf[48];
  std::snprintf(buf, sizeof(buf), "%.1f MB", mb);
  for (char* p = buf; *p; ++p) if (*p == '.') *p = ',';
  return buf;
}

void UpdateUi(Phase phase, const std::wstring& title, const std::wstring& subtitle,
              double progress = -1.0, const std::wstring& version = L"") {
  {
    std::lock_guard<std::mutex> lock(g_app.mu);
    g_app.ui.phase = phase;
    g_app.ui.title = title;
    g_app.ui.subtitle = subtitle;
    g_app.ui.progress = progress;
    if (!version.empty()) g_app.ui.version = version;
  }
  if (g_app.hwnd) PostMessageW(g_app.hwnd, kMsgStateChanged, 0, 0);
}

// Extrator JSON enxuto e seguro para campos conhecidos do /api/updates/latest
std::string ExtractJsonObject(const std::string& json, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return "";
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return "";
  pos = json.find('{', pos + 1);
  if (pos == std::string::npos) return "";
  int depth = 0;
  bool inStr = false;
  for (size_t i = pos; i < json.size(); ++i) {
    char c = json[i];
    if (c == '"' && (i == 0 || json[i - 1] != '\\')) inStr = !inStr;
    if (inStr) continue;
    if (c == '{') ++depth;
    else if (c == '}') {
      --depth;
      if (depth == 0) return json.substr(pos, i - pos + 1);
    }
  }
  return "";
}

std::string ExtractJsonString(const std::string& json, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return "";
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return "";
  ++pos;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\n' || json[pos] == '\r')) ++pos;
  if (pos >= json.size() || json[pos] != '"') return "";
  ++pos;
  std::string out;
  while (pos < json.size()) {
    char c = json[pos++];
    if (c == '\\' && pos < json.size()) {
      char next = json[pos++];
      if (next == '"' || next == '\\' || next == '/') out.push_back(next);
      else if (next == 'n') out.push_back('\n');
      else if (next == 't') out.push_back('\t');
    } else if (c == '"') {
      break;
    } else {
      out.push_back(c);
    }
  }
  return out;
}

uint64_t ExtractJsonUint64(const std::string& json, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return 0;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return 0;
  ++pos;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
  uint64_t val = 0;
  while (pos < json.size() && json[pos] >= '0' && json[pos] <= '9') {
    val = val * 10 + static_cast<uint64_t>(json[pos] - '0');
    ++pos;
  }
  return val;
}

bool IsSafeFileName(const std::wstring& name) {
  if (name.empty() || name.size() > 140) return false;
  for (wchar_t c : name) {
    if (c == L'\\' || c == L'/' || c == L':' || c == L'*' || c == L'?' ||
        c == L'"' || c == L'<' || c == L'>' || c == L'|') return false;
  }
  if (name.size() < 4) return false;
  std::wstring tail = name.substr(name.size() - 4);
  for (wchar_t& c : tail) if (c >= L'A' && c <= L'Z') c = static_cast<wchar_t>(c - L'A' + L'a');
  return tail == L".exe";
}

bool IsAllowedDownloadHost(const std::wstring& host) {
  std::wstring h = host;
  for (wchar_t& c : h) if (c >= L'A' && c <= L'Z') c = static_cast<wchar_t>(c - L'A' + L'a');
  std::wstring apiHost = kApiHost;
  for (wchar_t& c : apiHost) if (c >= L'A' && c <= L'Z') c = static_cast<wchar_t>(c - L'A' + L'a');
  return h == apiHost ||
         h == L"github.com" ||
         h == L"objects.githubusercontent.com" ||
         h == L"release-assets.githubusercontent.com" ||
         h == L"github-releases.githubusercontent.com";
}

bool ParseHttpsUrl(const std::wstring& url, std::wstring& hostOut, INTERNET_PORT& portOut, std::wstring& pathOut) {
  URL_COMPONENTSW uc{};
  uc.dwStructSize = sizeof(uc);
  wchar_t hostBuf[256]{};
  wchar_t pathBuf[2048]{};
  wchar_t extraBuf[1024]{};
  uc.lpszHostName = hostBuf;
  uc.dwHostNameLength = _countof(hostBuf);
  uc.lpszUrlPath = pathBuf;
  uc.dwUrlPathLength = _countof(pathBuf);
  uc.lpszExtraInfo = extraBuf;
  uc.dwExtraInfoLength = _countof(extraBuf);
  if (!WinHttpCrackUrl(url.c_str(), static_cast<DWORD>(url.size()), 0, &uc)) return false;
  if (uc.nScheme != INTERNET_SCHEME_HTTPS) return false;
  hostOut = hostBuf;
  portOut = uc.nPort ? uc.nPort : INTERNET_DEFAULT_HTTPS_PORT;
  pathOut = std::wstring(pathBuf) + std::wstring(extraBuf);
  if (pathOut.empty()) pathOut = L"/";
  return true;
}

bool FetchMetadataFromHost(HINTERNET hSession, const wchar_t* host, std::string& bodyOut, std::wstring& errorOut) {
  HINTERNET hConnect = WinHttpConnect(hSession, host, INTERNET_DEFAULT_HTTPS_PORT, 0);
  if (!hConnect) {
    errorOut = L"Servidor de downloads indisponível no momento.";
    return false;
  }

  HINTERNET hRequest = WinHttpOpenRequest(hConnect, L"GET", kApiPath, nullptr,
                                          WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
                                          WINHTTP_FLAG_SECURE);
  if (!hRequest) {
    WinHttpCloseHandle(hConnect);
    errorOut = L"Falha ao criar requisição segura (HTTPS).";
    return false;
  }

  bool ok = false;
  bodyOut.clear();
  if (WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
      WinHttpReceiveResponse(hRequest, nullptr)) {
    DWORD status = 0;
    DWORD statusSize = sizeof(status);
    WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &statusSize, WINHTTP_NO_HEADER_INDEX);
    if (status == 200) {
      DWORD avail = 0;
      while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
        if (g_app.cancelRequested.load()) break;
        std::vector<char> chunk(avail);
        DWORD read = 0;
        if (!WinHttpReadData(hRequest, chunk.data(), avail, &read) || read == 0) break;
        bodyOut.append(chunk.data(), read);
        if (bodyOut.size() > 256 * 1024) break;
      }
      ok = !bodyOut.empty();
    } else {
      wchar_t msg[128];
      swprintf_s(msg, L"Servidor respondeu com código %lu.", status);
      errorOut = msg;
    }
  } else {
    errorOut = L"Sem conexão com a internet ou servidor fora do ar.";
  }

  WinHttpCloseHandle(hRequest);
  WinHttpCloseHandle(hConnect);
  return ok;
}

bool FetchLatestMetadata(ReleaseInfo& out, std::wstring& errorOut) {
  HINTERNET hSession = WinHttpOpen(kUserAgent, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                                   WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!hSession) { errorOut = L"Não foi possível iniciar conexão de rede."; return false; }
  WinHttpSetTimeouts(hSession, 10000, 10000, 15000, 15000);

  std::string body;
  bool ok = FetchMetadataFromHost(hSession, kApiHost, body, errorOut);

  WinHttpCloseHandle(hSession);
  if (!ok) return false;

  std::string version = ExtractJsonString(body, "version");
  std::string installerObj = ExtractJsonObject(body, "installer");
  std::string name = ExtractJsonString(installerObj, "name");
  std::string url = ExtractJsonString(installerObj, "url");
  std::string sha = ToLowerAscii(ExtractJsonString(installerObj, "sha256"));
  uint64_t size = ExtractJsonUint64(installerObj, "size");

  if (version.empty() || name.empty() || url.empty()) {
    errorOut = L"Nenhuma versão pronta para download foi encontrada.";
    return false;
  }

  out.version = Utf8ToWide(version);
  out.fileName = Utf8ToWide(name);
  out.downloadUrl = Utf8ToWide(url);
  out.expectedSha256 = sha;
  out.sizeBytes = size;

  if (!IsSafeFileName(out.fileName)) {
    errorOut = L"Nome do instalador rejeitado por segurança.";
    return false;
  }
  return true;
}

class Sha256Hasher {
public:
  bool Init() {
    if (BCryptOpenAlgorithmProvider(&alg_, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0) return false;
    DWORD cbData = 0;
    DWORD objLen = 0;
    if (BCryptGetProperty(alg_, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&objLen), sizeof(objLen), &cbData, 0) != 0)
      return false;
    hashObj_.resize(objLen);
    if (BCryptCreateHash(alg_, &hash_, hashObj_.data(), static_cast<ULONG>(hashObj_.size()), nullptr, 0, 0) != 0)
      return false;
    return true;
  }

  bool Update(const void* data, size_t len) {
    if (!hash_) return false;
    return BCryptHashData(hash_, const_cast<PUCHAR>(reinterpret_cast<const UCHAR*>(data)),
                          static_cast<ULONG>(len), 0) == 0;
  }

  std::string FinalHex() {
    if (!hash_) return "";
    UCHAR digest[32]{};
    if (BCryptFinishHash(hash_, digest, sizeof(digest), 0) != 0) return "";
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(64);
    for (UCHAR b : digest) {
      out.push_back(kHex[(b >> 4) & 0x0f]);
      out.push_back(kHex[b & 0x0f]);
    }
    return out;
  }

  ~Sha256Hasher() {
    if (hash_) BCryptDestroyHash(hash_);
    if (alg_) BCryptCloseAlgorithmProvider(alg_, 0);
  }

private:
  BCRYPT_ALG_HANDLE alg_ = nullptr;
  BCRYPT_HASH_HANDLE hash_ = nullptr;
  std::vector<UCHAR> hashObj_;
};

bool DownloadInstaller(const ReleaseInfo& info, std::wstring& finalExePath, std::wstring& errorOut) {
  wchar_t tempDir[MAX_PATH]{};
  if (!GetTempPathW(MAX_PATH, tempDir)) {
    errorOut = L"Não foi possível acessar a pasta temporária do Windows.";
    return false;
  }
  std::wstring workDir = std::wstring(tempDir) + L"NexoScreenSetup";
  CreateDirectoryW(workDir.c_str(), nullptr);
  finalExePath = workDir + L"\\" + info.fileName;
  std::wstring partPath = finalExePath + L".part";
  DeleteFileW(partPath.c_str());

  std::wstring currentUrl = info.downloadUrl;
  HINTERNET hSession = WinHttpOpen(kUserAgent, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                                   WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!hSession) { errorOut = L"Falha ao abrir sessão de download."; return false; }
  WinHttpSetTimeouts(hSession, 12000, 15000, 30000, 30000);

  HINTERNET hConnect = nullptr;
  HINTERNET hRequest = nullptr;
  DWORD statusCode = 0;

  // Segue manualmente redirecionamentos HTTPS validando cada host permitido
  for (int hop = 0; hop < 5; ++hop) {
    std::wstring host, path;
    INTERNET_PORT port = INTERNET_DEFAULT_HTTPS_PORT;
    if (!ParseHttpsUrl(currentUrl, host, port, path) || !IsAllowedDownloadHost(host)) {
      errorOut = L"URL de download bloqueada pela verificação de segurança.";
      WinHttpCloseHandle(hSession);
      return false;
    }

    hConnect = WinHttpConnect(hSession, host.c_str(), port, 0);
    if (!hConnect) { errorOut = L"Falha ao conectar ao servidor de download."; WinHttpCloseHandle(hSession); return false; }

    hRequest = WinHttpOpenRequest(hConnect, L"GET", path.c_str(), nullptr,
                                  WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
                                  WINHTTP_FLAG_SECURE);
    if (!hRequest) {
      WinHttpCloseHandle(hConnect);
      WinHttpCloseHandle(hSession);
      errorOut = L"Falha ao abrir download seguro.";
      return false;
    }

    DWORD noRedirect = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    WinHttpSetOption(hRequest, WINHTTP_OPTION_REDIRECT_POLICY, &noRedirect, sizeof(noRedirect));

    if (!WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
        !WinHttpReceiveResponse(hRequest, nullptr)) {
      WinHttpCloseHandle(hRequest);
      WinHttpCloseHandle(hConnect);
      WinHttpCloseHandle(hSession);
      errorOut = L"Conexão interrompida durante o download.";
      return false;
    }

    DWORD sz = sizeof(statusCode);
    WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &sz, WINHTTP_NO_HEADER_INDEX);

    if (statusCode >= 300 && statusCode < 400) {
      DWORD locLen = 0;
      WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_LOCATION, WINHTTP_HEADER_NAME_BY_INDEX,
                          nullptr, &locLen, WINHTTP_NO_HEADER_INDEX);
      std::wstring nextUrl;
      if (locLen > 0) {
        nextUrl.resize(locLen / sizeof(wchar_t));
        if (WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_LOCATION, WINHTTP_HEADER_NAME_BY_INDEX,
                                nextUrl.data(), &locLen, WINHTTP_NO_HEADER_INDEX)) {
          while (!nextUrl.empty() && nextUrl.back() == L'\0') nextUrl.pop_back();
        }
      }
      WinHttpCloseHandle(hRequest);
      WinHttpCloseHandle(hConnect);
      hRequest = nullptr;
      hConnect = nullptr;
      if (nextUrl.empty()) {
        WinHttpCloseHandle(hSession);
        errorOut = L"Redirecionamento inválido do servidor de download.";
        return false;
      }
      currentUrl = nextUrl;
      continue;
    }
    break;
  }

  if (statusCode != 200 || !hRequest) {
    if (hRequest) WinHttpCloseHandle(hRequest);
    if (hConnect) WinHttpCloseHandle(hConnect);
    WinHttpCloseHandle(hSession);
    errorOut = L"Não foi possível baixar o instalador agora.";
    return false;
  }

  uint64_t totalBytes = info.sizeBytes;
  wchar_t clBuf[64]{};
  DWORD clLen = sizeof(clBuf);
  if (WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX,
                          clBuf, &clLen, WINHTTP_NO_HEADER_INDEX)) {
    uint64_t parsedLen = _wcstoui64(clBuf, nullptr, 10);
    if (parsedLen > 0) totalBytes = parsedLen;
  }

  HANDLE hFile = CreateFileW(partPath.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                             FILE_ATTRIBUTE_NORMAL, nullptr);
  if (hFile == INVALID_HANDLE_VALUE) {
    WinHttpCloseHandle(hRequest);
    WinHttpCloseHandle(hConnect);
    WinHttpCloseHandle(hSession);
    errorOut = L"Não foi possível criar arquivo temporário para o instalador.";
    return false;
  }

  Sha256Hasher hasher;
  bool hashReady = hasher.Init();
  std::vector<char> buffer(65536);
  uint64_t downloaded = 0;
  ULONGLONG startTick = GetTickCount64();
  ULONGLONG lastUiTick = 0;
  bool writeError = false;

  while (!g_app.cancelRequested.load()) {
    DWORD read = 0;
    if (!WinHttpReadData(hRequest, buffer.data(), static_cast<DWORD>(buffer.size()), &read)) {
      writeError = true;
      break;
    }
    if (read == 0) break;
    DWORD written = 0;
    if (!WriteFile(hFile, buffer.data(), read, &written, nullptr) || written != read) {
      writeError = true;
      break;
    }
    if (hashReady) hasher.Update(buffer.data(), read);
    downloaded += read;

    ULONGLONG now = GetTickCount64();
    if (now - lastUiTick >= 90 || (totalBytes > 0 && downloaded >= totalBytes)) {
      lastUiTick = now;
      double elapsedSec = std::max(0.15, static_cast<double>(now - startTick) / 1000.0);
      double speedMBs = (static_cast<double>(downloaded) / (1024.0 * 1024.0)) / elapsedSec;
      double pct = totalBytes > 0 ? std::min(1.0, static_cast<double>(downloaded) / static_cast<double>(totalBytes)) : -1.0;

      std::wstring title = L"Baixando Nexo Screen v" + info.version;
      char subUtf8[160];
      if (totalBytes > 0) {
        int pctInt = static_cast<int>(std::round(pct * 100.0));
        std::snprintf(subUtf8, sizeof(subUtf8), "%d%%  ·  %s / %s  ·  %.1f MB/s",
                      pctInt, FormatMb(downloaded).c_str(), FormatMb(totalBytes).c_str(), speedMBs);
      } else {
        std::snprintf(subUtf8, sizeof(subUtf8), "%s baixados  ·  %.1f MB/s",
                      FormatMb(downloaded).c_str(), speedMBs);
      }
      UpdateUi(Phase::Downloading, title, Utf8ToWide(subUtf8), pct);
    }
  }

  CloseHandle(hFile);
  WinHttpCloseHandle(hRequest);
  WinHttpCloseHandle(hConnect);
  WinHttpCloseHandle(hSession);

  if (g_app.cancelRequested.load()) {
    DeleteFileW(partPath.c_str());
    return false;
  }
  if (writeError || downloaded == 0) {
    DeleteFileW(partPath.c_str());
    errorOut = L"O download foi interrompido. Verifique sua conexão.";
    return false;
  }

  UpdateUi(Phase::Verifying, L"Verificando integridade...", L"Conferindo assinatura SHA-256 do instalador...", -1.0);
  if (!info.expectedSha256.empty() && hashReady) {
    std::string actualSha = hasher.FinalHex();
    if (actualSha != info.expectedSha256) {
      DeleteFileW(partPath.c_str());
      errorOut = L"Arquivo corrompido na transferência (SHA-256 divergente). Tente novamente.";
      return false;
    }
  }

  if (!MoveFileExW(partPath.c_str(), finalExePath.c_str(), MOVEFILE_REPLACE_EXISTING)) {
    DeleteFileW(partPath.c_str());
    errorOut = L"Não foi possível preparar o arquivo final do instalador.";
    return false;
  }

  return true;
}

void RunInstallerWorkflow() {
  g_app.workerRunning.store(true);
  UpdateUi(Phase::Checking, L"Preparando o Nexo Screen...", L"Buscando a versão mais recente...", -1.0);

  ReleaseInfo info;
  std::wstring error;
  if (!FetchLatestMetadata(info, error)) {
    if (!g_app.cancelRequested.load()) {
      UpdateUi(Phase::Error, L"Não foi possível conectar", error, 0.0);
    }
    g_app.workerRunning.store(false);
    return;
  }

  if (g_app.cancelRequested.load()) {
    g_app.workerRunning.store(false);
    return;
  }

  UpdateUi(Phase::Downloading, L"Baixando Nexo Screen v" + info.version,
           L"Iniciando transferência segura...", 0.0, info.version);

  std::wstring exePath;
  if (!DownloadInstaller(info, exePath, error)) {
    if (!g_app.cancelRequested.load()) {
      UpdateUi(Phase::Error, L"Falha no download", error, 0.0);
    }
    g_app.workerRunning.store(false);
    return;
  }

  UpdateUi(Phase::Launching, L"Iniciando instalação...",
           L"Abrindo o instalador oficial da versão v" + info.version + L"...", 1.0);

  SHELLEXECUTEINFOW sei{};
  sei.cbSize = sizeof(sei);
  sei.fMask = SEE_MASK_NOCLOSEPROCESS;
  sei.hwnd = g_app.hwnd;
  sei.lpVerb = L"open";
  sei.lpFile = exePath.c_str();
  sei.nShow = SW_SHOWNORMAL;
  if (!ShellExecuteExW(&sei)) {
    UpdateUi(Phase::Error, L"Não foi possível abrir o instalador",
             L"A execução foi cancelada ou bloqueada pelo sistema.", 0.0);
    g_app.workerRunning.store(false);
    return;
  }
  if (sei.hProcess) CloseHandle(sei.hProcess);

  Sleep(650);
  g_app.workerRunning.store(false);
  if (g_app.hwnd) PostMessageW(g_app.hwnd, kMsgLaunchDone, 0, 0);
}

void StartWorker() {
  if (g_app.workerRunning.load()) return;
  if (g_app.worker.joinable()) g_app.worker.join();
  g_app.cancelRequested.store(false);
  g_app.worker = std::thread(RunInstallerWorkflow);
}

void DrawRoundRect(HDC hdc, RECT rc, int radius, COLORREF fill, COLORREF border, bool hasBorder) {
  HBRUSH brush = CreateSolidBrush(fill);
  HPEN pen = hasBorder ? CreatePen(PS_SOLID, 1, border) : static_cast<HPEN>(GetStockObject(NULL_PEN));
  HGDIOBJ oldBrush = SelectObject(hdc, brush);
  HGDIOBJ oldPen = SelectObject(hdc, pen);
  RoundRect(hdc, rc.left, rc.top, rc.right, rc.bottom, radius, radius);
  SelectObject(hdc, oldBrush);
  SelectObject(hdc, oldPen);
  DeleteObject(brush);
  if (hasBorder) DeleteObject(pen);
}

void PaintWindow(HWND hwnd) {
  PAINTSTRUCT ps;
  HDC hdcScreen = BeginPaint(hwnd, &ps);
  RECT rcClient{};
  GetClientRect(hwnd, &rcClient);
  int w = rcClient.right - rcClient.left;
  int h = rcClient.bottom - rcClient.top;

  HDC hdc = CreateCompatibleDC(hdcScreen);
  HBITMAP bmp = CreateCompatibleBitmap(hdcScreen, w, h);
  HGDIOBJ oldBmp = SelectObject(hdc, bmp);

  UiState snapshot;
  {
    std::lock_guard<std::mutex> lock(g_app.mu);
    snapshot = g_app.ui;
  }

  // Fundo Graphite Studio + borda 1px sutil
  HBRUSH bgBrush = CreateSolidBrush(RGB(18, 19, 24));
  FillRect(hdc, &rcClient, bgBrush);
  DeleteObject(bgBrush);

  HPEN framePen = CreatePen(PS_SOLID, 1, RGB(36, 38, 47));
  HGDIOBJ oldFramePen = SelectObject(hdc, framePen);
  HGDIOBJ oldFrameBrush = SelectObject(hdc, GetStockObject(NULL_BRUSH));
  Rectangle(hdc, 0, 0, w, h);
  SelectObject(hdc, oldFramePen);
  SelectObject(hdc, oldFrameBrush);
  DeleteObject(framePen);

  SetBkMode(hdc, TRANSPARENT);

  // Badge "N" + "Nexo Screen" no topo esquerdo
  int pad = Scale(24);
  RECT rcBadge{ pad, Scale(20), pad + Scale(26), Scale(46) };
  DrawRoundRect(hdc, rcBadge, Scale(7), RGB(240, 242, 245), 0, false);

  HFONT fontLogo = CreateFontW(-Scale(14), 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                               DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                               CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
  HFONT fontBrand = CreateFontW(-Scale(13), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
                                DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
  HFONT fontTitle = CreateFontW(-Scale(18), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
                                DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
  HFONT fontSub = CreateFontW(-Scale(12), 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                              DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                              CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
  HFONT fontFoot = CreateFontW(-Scale(11), 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                               DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                               CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");

  HGDIOBJ oldFont = SelectObject(hdc, fontLogo);
  SetTextColor(hdc, RGB(14, 15, 19));
  DrawTextW(hdc, L"N", 1, &rcBadge, DT_CENTER | DT_VCENTER | DT_SINGLELINE);

  SelectObject(hdc, fontBrand);
  SetTextColor(hdc, RGB(236, 238, 242));
  RECT rcBrand{ rcBadge.right + Scale(10), Scale(20), w - Scale(64), Scale(46) };
  DrawTextW(hdc, L"Nexo Screen", -1, &rcBrand, DT_LEFT | DT_VCENTER | DT_SINGLELINE);

  // Botão fechar (×)
  g_app.rcClose = { w - Scale(42), Scale(16), w - Scale(14), Scale(44) };
  if (g_app.hoverClose) {
    DrawRoundRect(hdc, g_app.rcClose, Scale(7), RGB(38, 40, 50), 0, false);
  }
  HPEN xPen = CreatePen(PS_SOLID, std::max(1, Scale(1)), g_app.hoverClose ? RGB(242, 244, 248) : RGB(148, 154, 166));
  HGDIOBJ oldXPen = SelectObject(hdc, xPen);
  int cx = (g_app.rcClose.left + g_app.rcClose.right) / 2;
  int cy = (g_app.rcClose.top + g_app.rcClose.bottom) / 2;
  int xr = Scale(4);
  MoveToEx(hdc, cx - xr, cy - xr, nullptr);
  LineTo(hdc, cx + xr + 1, cy + xr + 1);
  MoveToEx(hdc, cx + xr, cy - xr, nullptr);
  LineTo(hdc, cx - xr - 1, cy + xr + 1);
  SelectObject(hdc, oldXPen);
  DeleteObject(xPen);

  // Título e subtítulo principais
  SelectObject(hdc, fontTitle);
  SetTextColor(hdc, snapshot.phase == Phase::Error ? RGB(248, 128, 134) : RGB(244, 245, 248));
  RECT rcTitle{ pad, Scale(84), w - pad, Scale(116) };
  DrawTextW(hdc, snapshot.title.c_str(), -1, &rcTitle, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS);

  SelectObject(hdc, fontSub);
  SetTextColor(hdc, RGB(154, 160, 174));
  RECT rcSub{ pad, Scale(116), w - pad, Scale(154) };
  DrawTextW(hdc, snapshot.subtitle.c_str(), -1, &rcSub, DT_LEFT | DT_TOP | DT_WORDBREAK);

  // Barra de progresso OU botão "Tentar novamente"
  g_app.rcRetry = { 0, 0, 0, 0 };
  if (snapshot.phase == Phase::Error) {
    g_app.rcRetry = { pad, Scale(172), pad + Scale(152), Scale(206) };
    DrawRoundRect(hdc, g_app.rcRetry, Scale(8),
                  g_app.hoverRetry ? RGB(255, 255, 255) : RGB(236, 238, 242), 0, false);
    SelectObject(hdc, fontBrand);
    SetTextColor(hdc, RGB(14, 15, 19));
    DrawTextW(hdc, L"Tentar novamente", -1, &g_app.rcRetry, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
  } else {
    RECT rcTrack{ pad, Scale(176), w - pad, Scale(184) };
    DrawRoundRect(hdc, rcTrack, Scale(8), RGB(33, 35, 44), 0, false);
    int trackW = rcTrack.right - rcTrack.left;
    if (snapshot.progress < 0.0) {
      int segW = std::max(Scale(54), trackW / 3);
      float t = fmodf(g_app.animTick, 1.0f);
      int offset = static_cast<int>(t * static_cast<float>(trackW + segW)) - segW;
      RECT rcBar{
        std::max(rcTrack.left, rcTrack.left + offset),
        rcTrack.top,
        std::min(rcTrack.right, rcTrack.left + offset + segW),
        rcTrack.bottom
      };
      if (rcBar.right > rcBar.left + 2) {
        DrawRoundRect(hdc, rcBar, Scale(8), RGB(236, 238, 244), 0, false);
      }
    } else {
      int fillW = static_cast<int>(std::clamp(snapshot.progress, 0.0, 1.0) * static_cast<double>(trackW));
      if (fillW > 2) {
        RECT rcBar{ rcTrack.left, rcTrack.top, rcTrack.left + fillW, rcTrack.bottom };
        DrawRoundRect(hdc, rcBar, Scale(8), RGB(240, 242, 247), 0, false);
      }
    }
  }

  // Rodapé discreto
  SelectObject(hdc, fontFoot);
  SetTextColor(hdc, RGB(104, 110, 124));
  RECT rcFoot{ pad, h - Scale(34), w - pad, h - Scale(14) };
  DrawTextW(hdc, L"Instalador Online Oficial  ·  Sempre baixa a versão mais recente", -1,
            &rcFoot, DT_LEFT | DT_VCENTER | DT_SINGLELINE);

  SelectObject(hdc, oldFont);
  DeleteObject(fontLogo);
  DeleteObject(fontBrand);
  DeleteObject(fontTitle);
  DeleteObject(fontSub);
  DeleteObject(fontFoot);

  BitBlt(hdcScreen, 0, 0, w, h, hdc, 0, 0, SRCCOPY);
  SelectObject(hdc, oldBmp);
  DeleteObject(bmp);
  DeleteDC(hdc);
  EndPaint(hwnd, &ps);
}

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_CREATE: {
      BOOL dark = TRUE;
      DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark));
      DWORD corner = DWMWCP_ROUND;
      DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &corner, sizeof(corner));
      SetTimer(hwnd, kTimerAnim, 16, nullptr);
      return 0;
    }
    case WM_TIMER: {
      if (wp == kTimerAnim) {
        g_app.animTick += 0.015f;
        if (g_app.animTick > 1000.0f) g_app.animTick = 0.0f;
        bool needsAnim = false;
        {
          std::lock_guard<std::mutex> lock(g_app.mu);
          needsAnim = g_app.ui.progress < 0.0 && g_app.ui.phase != Phase::Error;
        }
        if (needsAnim) InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;
    }
    case kMsgStateChanged:
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    case kMsgLaunchDone:
      DestroyWindow(hwnd);
      return 0;
    case WM_MOUSEMOVE: {
      POINT pt{ GET_X_LPARAM(lp), GET_Y_LPARAM(lp) };
      bool hc = PtInRect(&g_app.rcClose, pt) != FALSE;
      bool hr = PtInRect(&g_app.rcRetry, pt) != FALSE;
      if (hc != g_app.hoverClose || hr != g_app.hoverRetry) {
        g_app.hoverClose = hc;
        g_app.hoverRetry = hr;
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      SetCursor(LoadCursorW(nullptr, (hc || hr) ? IDC_HAND : IDC_ARROW));
      return 0;
    }
    case WM_LBUTTONDOWN: {
      POINT pt{ GET_X_LPARAM(lp), GET_Y_LPARAM(lp) };
      if (PtInRect(&g_app.rcClose, pt)) {
        g_app.cancelRequested.store(true);
        DestroyWindow(hwnd);
        return 0;
      }
      if (PtInRect(&g_app.rcRetry, pt)) {
        StartWorker();
        return 0;
      }
      ReleaseCapture();
      SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
      return 0;
    }
    case WM_KEYDOWN:
      if (wp == VK_ESCAPE) {
        g_app.cancelRequested.store(true);
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_ERASEBKGND:
      return 1;
    case WM_PAINT:
      PaintWindow(hwnd);
      return 0;
    case WM_DESTROY:
      KillTimer(hwnd, kTimerAnim);
      g_app.cancelRequested.store(true);
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

} // namespace

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = hInstance;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hIcon = LoadIconW(hInstance, MAKEINTRESOURCEW(1));
  wc.hIconSm = wc.hIcon;
  wc.lpszClassName = L"NexoScreenWebInstallerWnd";
  if (!RegisterClassExW(&wc)) return 1;

  g_app.appIcon = wc.hIcon;
  HDC screenDc = GetDC(nullptr);
  g_app.dpi = screenDc ? static_cast<UINT>(GetDeviceCaps(screenDc, LOGPIXELSX)) : 96;
  if (screenDc) ReleaseDC(nullptr, screenDc);

  int winW = Scale(kBaseWidth);
  int winH = Scale(kBaseHeight);
  int screenW = GetSystemMetrics(SM_CXSCREEN);
  int screenH = GetSystemMetrics(SM_CYSCREEN);
  int posX = (screenW - winW) / 2;
  int posY = (screenH - winH) / 2;

  g_app.hwnd = CreateWindowExW(
      WS_EX_APPWINDOW,
      wc.lpszClassName,
      L"Nexo Screen — Instalador",
      WS_POPUP | WS_VISIBLE,
      posX, posY, winW, winH,
      nullptr, nullptr, hInstance, nullptr);
  if (!g_app.hwnd) return 1;

  ShowWindow(g_app.hwnd, SW_SHOW);
  UpdateWindow(g_app.hwnd);
  StartWorker();

  MSG msg{};
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  g_app.cancelRequested.store(true);
  if (g_app.worker.joinable()) g_app.worker.join();
  return 0;
}
