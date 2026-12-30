// Process-loopback capture follows the Windows ApplicationLoopback sample API pattern.
// https://learn.microsoft.com/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/
#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <tlhelp32.h>
#include <wrl/client.h>
#include <wrl/implements.h>
#include <cstdio>
#include <cstdlib>
#include <cwchar>
#include <vector>

using Microsoft::WRL::ComPtr;
using Microsoft::WRL::FtmBase;
using Microsoft::WRL::Make;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;
using Microsoft::WRL::ClassicCom;

class ActivationHandler final : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase, IActivateAudioInterfaceCompletionHandler> {
 public:
  explicit ActivationHandler(HANDLE completed) : completed_(completed) {}
  HRESULT result = E_FAIL;
  ComPtr<IAudioClient> client;

  IFACEMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* operation) override {
    ComPtr<IUnknown> unknown;
    HRESULT activation = E_FAIL;
    result = operation->GetActivateResult(&activation, unknown.GetAddressOf());
    if (SUCCEEDED(result)) result = activation;
    if (SUCCEEDED(result)) result = unknown.As(&client);
    SetEvent(completed_);
    return S_OK;
  }
 private:
  HANDLE completed_;
};

static int fail(const char* stage, HRESULT result) {
  std::fprintf(stderr, "%s (0x%08lx)\n", stage, static_cast<unsigned long>(result));
  return 1;
}

static bool isStoreAppFrame(DWORD processId) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, processId);
  if (!process) return false;
  wchar_t path[MAX_PATH] = {};
  DWORD length = MAX_PATH;
  const BOOL ok = QueryFullProcessImageNameW(process, 0, path, &length);
  CloseHandle(process);
  if (!ok) return false;
  const wchar_t* name = std::wcsrchr(path, L'\\');
  return _wcsicmp(name ? name + 1 : path, L"ApplicationFrameHost.exe") == 0;
}

struct ChildSearch { DWORD frameProcess; DWORD appProcess; };

static BOOL CALLBACK findAppChild(HWND child, LPARAM param) {
  auto* search = reinterpret_cast<ChildSearch*>(param);
  DWORD processId = 0;
  if (!GetWindowThreadProcessId(child, &processId) || !processId || processId == search->frameProcess) return TRUE;
  search->appProcess = processId;
  return FALSE;
}

// Microsoft Store windows belong to a shared frame host; the app that plays sound owns a child window.
// Returns 0 when that app cannot be identified (a minimized Store window detaches it).
static DWORD windowAppProcess(HWND hwnd) {
  DWORD processId = 0;
  if (!GetWindowThreadProcessId(hwnd, &processId) || !processId || !isStoreAppFrame(processId)) return processId;
  ChildSearch search{processId, 0};
  EnumChildWindows(hwnd, findAppChild, reinterpret_cast<LPARAM>(&search));
  return search.appProcess;
}

static BOOL CALLBACK printVisibleWindow(HWND hwnd, LPARAM) {
  if (!IsWindowVisible(hwnd)) return TRUE;
  DWORD processId = windowAppProcess(hwnd);
  if (!processId) GetWindowThreadProcessId(hwnd, &processId);
  if (processId) {
    std::printf("W %llu %lu\n", static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(hwnd)), processId);
  }
  return TRUE;
}

// Prints visible top-level windows ("W <hwnd> <pid>") and every process ("P <pid> <parent> <exe>") so the
// app can follow a shared window to another window of the same application.
static int printProcessTree() {
  EnumWindows(printVisibleWindow, 0);
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return fail("Lista de processos indisponível", HRESULT_FROM_WIN32(GetLastError()));
  PROCESSENTRY32W entry{};
  entry.dwSize = sizeof(entry);
  for (BOOL more = Process32FirstW(snapshot, &entry); more; more = Process32NextW(snapshot, &entry)) {
    char exe[MAX_PATH * 3] = {};
    WideCharToMultiByte(CP_UTF8, 0, entry.szExeFile, -1, exe, sizeof(exe) - 1, nullptr, nullptr);
    std::printf("P %lu %lu %s\n", entry.th32ProcessID, entry.th32ParentProcessID, exe);
  }
  CloseHandle(snapshot);
  return 0;
}

int wmain(int argc, wchar_t** argv) {
  if (argc == 2 && std::wcscmp(argv[1], L"--tree") == 0) return printProcessTree();
  const bool systemAudio = argc == 3 && std::wcscmp(argv[1], L"--system") == 0;
  if (argc != 2 && !systemAudio) return fail("Fonte de áudio inválida", E_INVALIDARG);
  wchar_t* end = nullptr;
  unsigned long long id = _wcstoui64(argv[systemAudio ? 2 : 1], &end, 10);
  if (!id || !end || *end != L'\0') return fail("ID da janela inválido", E_INVALIDARG);
  DWORD processId = 0;
  if (systemAudio) {
    if (id > MAXDWORD) return fail("Processo inválido", E_INVALIDARG);
    processId = static_cast<DWORD>(id);
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, processId);
    if (!process) return fail("Processo do Lumen indisponível", HRESULT_FROM_WIN32(GetLastError()));
    CloseHandle(process);
  } else {
    HWND hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(id));
    if (!IsWindow(hwnd)) return fail("Janela não encontrada", E_INVALIDARG);
    processId = windowAppProcess(hwnd);
    if (!processId) return fail("Processo da janela indisponível", E_FAIL);
  }

  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) return fail("Falha ao iniciar COM", hr);
  HANDLE ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!ready) return fail("Falha ao criar evento de áudio", HRESULT_FROM_WIN32(GetLastError()));
  auto handler = Make<ActivationHandler>(ready);
  if (!handler) return fail("Falha ao preparar captura", E_OUTOFMEMORY);

  AUDIOCLIENT_ACTIVATION_PARAMS params{};
  params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = processId;
  // Monitor: capture all applications except Lumen to avoid rebroadcasting viewers.
  // Window: capture only that application's process tree, never the system mix.
  params.ProcessLoopbackParams.ProcessLoopbackMode = systemAudio
    ? PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
    : PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
  PROPVARIANT variant{};
  variant.vt = VT_BLOB;
  variant.blob.cbSize = sizeof(params);
  variant.blob.pBlobData = reinterpret_cast<BYTE*>(&params);
  ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
  hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &variant, handler.Get(), &operation);
  if (FAILED(hr)) return fail("Captura por aplicativo indisponível", hr);
  if (WaitForSingleObject(ready, 8000) != WAIT_OBJECT_0) return fail("Tempo esgotado na captura", E_ABORT);
  CloseHandle(ready);
  if (FAILED(handler->result)) return fail("Falha ao abrir áudio do aplicativo", handler->result);

  WAVEFORMATEX format{};
  format.wFormatTag = WAVE_FORMAT_PCM;
  format.nChannels = 2;
  format.nSamplesPerSec = 44100;
  format.wBitsPerSample = 16;
  format.nBlockAlign = 4;
  format.nAvgBytesPerSec = 176400;
  HANDLE sampleReady = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!sampleReady) return fail("Falha ao criar evento de amostra", HRESULT_FROM_WIN32(GetLastError()));
  hr = handler->client->Initialize(AUDCLNT_SHAREMODE_SHARED,
      AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
      0, 0, &format, nullptr);
  if (FAILED(hr)) return fail("Formato de áudio não suportado", hr);
  hr = handler->client->SetEventHandle(sampleReady);
  if (FAILED(hr)) return fail("Falha ao sinalizar áudio", hr);
  ComPtr<IAudioCaptureClient> capture;
  hr = handler->client->GetService(IID_PPV_ARGS(&capture));
  if (FAILED(hr)) return fail("Falha ao abrir buffer de áudio", hr);
  hr = handler->client->Start();
  if (FAILED(hr)) return fail("Falha ao iniciar captura de áudio", hr);
  std::fprintf(stderr, "READY\n");
  std::fflush(stderr);
  HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
  std::vector<BYTE> silence;
  for (;;) {
    DWORD wait = WaitForSingleObject(sampleReady, 1000);
    if (wait == WAIT_FAILED) break;
    if (wait == WAIT_TIMEOUT) continue;
    UINT32 frames = 0;
    while (SUCCEEDED(capture->GetNextPacketSize(&frames)) && frames > 0) {
      BYTE* data = nullptr;
      DWORD flags = 0;
      hr = capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
      if (FAILED(hr)) break;
      DWORD bytes = frames * format.nBlockAlign;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
        silence.assign(bytes, 0);
        data = silence.data();
      }
      DWORD written = 0;
      BOOL ok = WriteFile(output, data, bytes, &written, nullptr);
      capture->ReleaseBuffer(frames);
      if (!ok || written != bytes) {
        handler->client->Stop();
        CloseHandle(sampleReady);
        CoUninitialize();
        return fail("Canal de áudio encerrado", E_ABORT);
      }
    }
    if (FAILED(hr)) break;
  }
  handler->client->Stop();
  CloseHandle(sampleReady);
  CoUninitialize();
  return fail("Captura de áudio interrompida", hr);
}
