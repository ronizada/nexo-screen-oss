// Captura WASAPI por árvore de processos. Windows 10 build 20348+.
// stdout: NEXA + taxa uint32LE + canais uint16LE + reservado uint16LE + PCM16 stereo.
// Em falha, áudio é bloqueado (sem fallback para loopback de todo o computador).
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <tlhelp32.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <propsys.h>
#include <wrl/client.h>
#include <wrl/implements.h>
#include <map>
#include <set>
#include <string>
#include <vector>
#include <cstdint>
#include <cwchar>
#include <iostream>

using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;
using Microsoft::WRL::ClassicCom;
using Microsoft::WRL::FtmBase;
struct Proc { DWORD parent; std::wstring name; };

static std::map<DWORD, Proc> listProcesses() {
  std::map<DWORD, Proc> data;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return data;
  PROCESSENTRY32W e{}; e.dwSize = sizeof(e);
  if (Process32FirstW(snap, &e)) do {
    data[e.th32ProcessID] = {e.th32ParentProcessID, e.szExeFile};
  } while (Process32NextW(snap, &e));
  CloseHandle(snap);
  return data;
}

static DWORD rootOf(DWORD pid, const std::map<DWORD, Proc>& all) {
  auto current = all.find(pid);
  if (current == all.end()) return 0;
  const std::wstring exe = current->second.name;
  std::set<DWORD> seen;
  while (seen.insert(pid).second) {
    auto parent = all.find(current->second.parent);
    if (parent == all.end() || _wcsicmp(parent->second.name.c_str(), exe.c_str())) break;
    current = parent; pid = parent->first;
  }
  return pid;
}

static bool isDiscord(const std::wstring& exe) {
  return !_wcsicmp(exe.c_str(), L"Discord.exe") ||
    !_wcsicmp(exe.c_str(), L"DiscordPTB.exe") ||
    !_wcsicmp(exe.c_str(), L"DiscordCanary.exe") ||
    !_wcsicmp(exe.c_str(), L"DiscordDevelopment.exe");
}

// PID=0 quando Discord não está aberto; MAXDWORD quando há múltiplas árvores.
static DWORD discordRoot(const std::map<DWORD, Proc>& all) {
  std::set<DWORD> roots;
  for (const auto& [pid, info] : all) if (isDiscord(info.name)) roots.insert(rootOf(pid, all));
  return roots.size() > 1 ? MAXDWORD : roots.empty() ? 0 : *roots.begin();
}

class Handler : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase,
                                    IActivateAudioInterfaceCompletionHandler> {
public:
  HANDLE ready = nullptr;
  HRESULT status = E_FAIL;
  ComPtr<IAudioClient> client;
  STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation* op) override {
    HRESULT activation = E_FAIL;
    ComPtr<IUnknown> unknown;
    status = op->GetActivateResult(&activation, &unknown);
    if (SUCCEEDED(status)) status = activation;
    if (SUCCEEDED(status)) status = unknown.As(&client);
    if (ready) SetEvent(ready);
    return S_OK;
  }
};

static HRESULT activate(DWORD pid, bool include, ComPtr<IAudioClient>& client) {
  HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!event) return E_FAIL;
  auto cb = Make<Handler>(); cb->ready = event;
  AUDIOCLIENT_ACTIVATION_PARAMS request{};
  request.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  request.ProcessLoopbackParams.TargetProcessId = pid;
  request.ProcessLoopbackParams.ProcessLoopbackMode = include
    ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
    : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;
  PROPVARIANT props{};
  props.vt = VT_BLOB;
  props.blob.cbSize = sizeof(request);
  props.blob.pBlobData = reinterpret_cast<BYTE*>(&request);
  ComPtr<IActivateAudioInterfaceAsyncOperation> op;
  HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
    __uuidof(IAudioClient), &props, cb.Get(), &op);
  if (SUCCEEDED(hr)) {
    if (WaitForSingleObject(event, 5000) != WAIT_OBJECT_0) hr = E_FAIL;
    else { hr = cb->status; if (SUCCEEDED(hr)) client = cb->client; }
  }
  cb->ready = nullptr; CloseHandle(event);
  return hr;
}

static int capture(DWORD pid, bool include, bool watchDiscord, DWORD initialDiscord) {
  ComPtr<IAudioClient> audio;
  HRESULT hr = activate(pid, include, audio);
  if (FAILED(hr)) { std::wcerr << L"Erro WASAPI 0x" << std::hex << hr << std::endl; return 4; }
  WAVEFORMATEX fmt{};
  fmt.wFormatTag = WAVE_FORMAT_PCM;
  fmt.nChannels = 2; fmt.nSamplesPerSec = 48000; fmt.wBitsPerSample = 16;
  fmt.nBlockAlign = 4; fmt.nAvgBytesPerSec = 192000;
  hr = audio->Initialize(AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, 0, 0, &fmt, nullptr);
  if (FAILED(hr)) { std::wcerr << L"Formato PCM incompatível 0x" << std::hex << hr << std::endl; return 5; }
  ComPtr<IAudioCaptureClient> source;
  if (FAILED(audio->GetService(IID_PPV_ARGS(&source)))) return 6;
  HANDLE ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!ready) return 7;
  if (FAILED(audio->SetEventHandle(ready)) || FAILED(audio->Start())) {
    CloseHandle(ready); return 8;
  }
  HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
  const BYTE header[12] = {'N','E','X','A',0x80,0xBB,0,0,2,0,0,0};
  DWORD written = 0;
  if (!WriteFile(output, header, sizeof(header), &written, nullptr)) return 9;
  std::vector<BYTE> zeroes;
  ULONGLONG lastCheck = GetTickCount64();
  int exitCode = 0;
  while (true) {
    if (WaitForSingleObject(ready, 150) == WAIT_FAILED) { exitCode = 10; break; }
    if (watchDiscord && GetTickCount64() - lastCheck >= 300) {
      lastCheck = GetTickCount64();
      if (discordRoot(listProcesses()) != initialDiscord) {
        std::wcerr << L"Discord reiniciou/abriu. Som desligado por privacidade." << std::endl;
        exitCode = 11; break;
      }
    }
    UINT32 available = 0;
    while (SUCCEEDED(source->GetNextPacketSize(&available)) && available) {
      BYTE* data = nullptr; UINT32 frames = 0; DWORD flags = 0;
      if (FAILED(source->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) { exitCode = 12; break; }
      DWORD bytes = frames * fmt.nBlockAlign;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
        zeroes.assign(bytes, 0); data = zeroes.data();
      }
      BOOL ok = WriteFile(output, data, bytes, &written, nullptr);
      source->ReleaseBuffer(frames);
      if (!ok) { exitCode = 13; break; }
    }
    if (exitCode) break;
  }
  audio->Stop(); CloseHandle(ready);
  return exitCode;
}

int wmain(int argc, wchar_t* argv[]) {
  if (argc < 2 || FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
  auto all = listProcesses();
  DWORD target = 0; bool include = false; bool watchDiscord = false; DWORD discord = 0;
  if (!_wcsicmp(argv[1], L"window") && argc >= 3) {
    auto hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(_wcstoui64(argv[2], nullptr, 10)));
    DWORD pid = 0; GetWindowThreadProcessId(hwnd, &pid);
    target = rootOf(pid, all);
    auto it = all.find(target);
    if (!target || it == all.end() || isDiscord(it->second.name)) {
      std::wcerr << L"Janela inválida ou Discord não pode ser retransmitido." << std::endl;
      return 3;
    }
    include = true;
  } else if (!_wcsicmp(argv[1], L"screen")) {
    discord = discordRoot(all);
    if (discord == MAXDWORD) { std::wcerr << L"Mais de uma instância de Discord aberta." << std::endl; return 3; }
    target = discord; watchDiscord = true;
  } else return 2;
  int result = capture(target, include, watchDiscord, discord);
  CoUninitialize(); return result;
}
