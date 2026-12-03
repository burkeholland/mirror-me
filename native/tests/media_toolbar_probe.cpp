// SPDX-License-Identifier: GPL-3.0-or-later
// Drives the real mirror-window toolbar with window messages: clicks, shortcuts,
// a busy clipboard, status expiry without new video, recording and DPI changes.
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wsubobject-linkage"
#include "../media.cpp"
#pragma GCC diagnostic pop

#include <fstream>
#include <functional>
#include <iterator>

namespace {
constexpr UINT probeCall = WM_APP + 90;
WNDPROC originalProc = nullptr;
std::atomic<unsigned> probeErrors{0};
std::mutex noticeMutex;
std::vector<std::string> notices;
bool passed = true;

void expect(bool condition, const char *message) {
    if (!condition) {
        std::fprintf(stderr, "FAIL: %s\n", message);
        passed = false;
    }
}

// Runs test code on the window thread, the only thread allowed to touch toolbar state.
LRESULT CALLBACK probeProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
    if (message == probeCall) {
        (*reinterpret_cast<std::function<void()> *>(lParam))();
        return 0;
    }
    return CallWindowProcW(originalProc, window, message, wParam, lParam);
}

void onWindow(HWND window, std::function<void()> call) {
    SendMessageW(window, probeCall, 0, reinterpret_cast<LPARAM>(&call));
}

void probeEvent(void *, int kind, const char *message) {
    if (kind == MM_EVENT_ERROR) {
        ++probeErrors;
        std::fprintf(stderr, "ERROR: %s\n", message);
    }
    if (kind == MM_EVENT_NOTICE) {
        std::lock_guard<std::mutex> lock(noticeMutex);
        notices.push_back(message);
    }
}

size_t countNotices(const char *text) {
    std::lock_guard<std::mutex> lock(noticeMutex);
    return size_t(std::count_if(notices.begin(), notices.end(),
        [&](const std::string &notice) { return notice.find(text) != std::string::npos; }));
}

bool waitFor(const std::function<bool()> &done) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (!done() && std::chrono::steady_clock::now() < deadline) Sleep(20);
    return done();
}

std::vector<std::wstring> filesIn(const std::wstring &folder, const wchar_t *pattern) {
    std::vector<std::wstring> files;
    WIN32_FIND_DATAW item{};
    HANDLE find = FindFirstFileW((folder + L"\\" + pattern).c_str(), &item);
    if (find == INVALID_HANDLE_VALUE) return files;
    do {
        if (!(item.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) files.push_back(folder + L"\\" + item.cFileName);
    } while (FindNextFileW(find, &item));
    FindClose(find);
    return files;
}

bool isPng(const std::wstring &path) {
    unsigned char header[8]{};
    DWORD read = 0;
    HANDLE file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
    if (file == INVALID_HANDLE_VALUE) return false;
    LARGE_INTEGER size{};
    const bool ok = ReadFile(file, header, 8, &read, nullptr) && read == 8 && GetFileSizeEx(file, &size) &&
        size.QuadPart > 1000 && std::memcmp(header, "\x89PNG\r\n\x1A\n", 8) == 0;
    CloseHandle(file);
    return ok;
}

uint64_t fileSize(const std::wstring &path) {
    WIN32_FILE_ATTRIBUTE_DATA data{};
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &data)) return 0;
    return (uint64_t(data.nFileSizeHigh) << 32) | data.nFileSizeLow;
}

mmview::Toolbar toolbarOf(HWND window) {
    mmview::Toolbar toolbar;
    onWindow(window, [&] { toolbar = toolbarFor(window); });
    return toolbar;
}

void click(HWND window, int button) {
    const auto rect = toolbarOf(window).buttons[button];
    const LPARAM at = MAKELPARAM((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    SendMessageW(window, WM_LBUTTONDOWN, MK_LBUTTON, at);
    SendMessageW(window, WM_LBUTTONUP, 0, at);
}

void shortcut(HWND window, WPARAM key) {
    onWindow(window, [&] {
        BYTE keys[256]{};
        GetKeyboardState(keys);
        const BYTE control = keys[VK_CONTROL];
        keys[VK_CONTROL] = 0x80;
        SetKeyboardState(keys);
        SendMessageW(window, WM_KEYDOWN, key, 0);
        keys[VK_CONTROL] = control;
        SetKeyboardState(keys);
    });
}

// True when anything other than the toolbar background is visible in the status area.
bool statusVisible(HWND window, const mmview::Rect &status) {
    RECT client{};
    GetClientRect(window, &client);
    BITMAPINFO info{};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = client.right;
    info.bmiHeader.biHeight = -client.bottom;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    HDC dc = GetDC(window);
    HDC memory = CreateCompatibleDC(dc);
    void *bits = nullptr;
    HBITMAP bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
    HGDIOBJ previous = SelectObject(memory, bitmap);
    BitBlt(memory, 0, 0, client.right, client.bottom, dc, 0, 0, SRCCOPY);
    GdiFlush();
    bool visible = false;
    const auto *pixels = static_cast<const unsigned char *>(bits);
    for (int y = status.top; y < status.bottom && !visible; ++y) {
        for (int x = status.left; x < status.right && !visible; ++x) {
            const auto *pixel = pixels + (size_t(y) * client.right + x) * 4;
            visible = pixel[0] != 36 || pixel[1] != 32 || pixel[2] != 32;
        }
    }
    SelectObject(memory, previous);
    DeleteObject(bitmap);
    DeleteDC(memory);
    ReleaseDC(window, dc);
    return visible;
}

std::wstring statusText(HWND window, mm_media *media) {
    std::wstring text;
    onWindow(window, [&] { text = media->status; });
    return text;
}

bool recording(HWND window, mm_media *media) {
    bool active = false;
    onWindow(window, [&] { active = media->recorder.recording(); });
    return active;
}
}

int main() {
    std::ifstream file("receiver\\tests\\blue-frame.h264", std::ios::binary);
    std::vector<unsigned char> fixture{std::istreambuf_iterator<char>(file), {}};
    if (fixture.empty()) return 1;
    wchar_t temp[MAX_PATH];
    if (!GetTempPathW(MAX_PATH, temp)) return 1;
    const std::wstring root = std::wstring(temp) + L"MirrorMeToolbarProbe-" + std::to_wstring(GetCurrentProcessId());
    const std::wstring shots = root + L"\\Screenshots", videos = root + L"\\Videos";
    if (!CreateDirectoryW(root.c_str(), nullptr) || !CreateDirectoryW(shots.c_str(), nullptr) ||
        !CreateDirectoryW(videos.c_str(), nullptr)) return 1;
    const std::string shotsUtf8 = narrow(shots), videosUtf8 = narrow(videos);

    mm_receiver_config config{};
    config.width = 1920;
    config.height = 1080;
    config.max_fps = 60;
    config.screenshots_folder = shotsUtf8.c_str();
    config.videos_folder = videosUtf8.c_str();
    char error[512]{};
    mm_media *media = mm_media_create(&config, probeEvent, nullptr, error, sizeof(error));
    if (!media) {
        std::fprintf(stderr, "CREATE ERROR: %s\n", error);
        return 1;
    }
    mm_media_test_stats stats{};
    mm_media_test_snapshot(media, &stats);
    HWND window = reinterpret_cast<HWND>(stats.window);
    SetWindowTextW(window, L"MirrorMe - toolbar regression");
    originalProc = reinterpret_cast<WNDPROC>(GetWindowLongPtrW(window, GWLP_WNDPROC));
    SetWindowLongPtrW(window, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(probeProc));
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (!mm_media_rendered_frames(media) && std::chrono::steady_clock::now() < deadline) {
        mm_media_push_video(media, fixture.data(), fixture.size(), 0);
        Sleep(20);
    }
    expect(mm_media_rendered_frames(media) > 0, "fixture frame presented");
    SetWindowPos(window, HWND_TOPMOST, 40, 40, 900, 600, SWP_NOACTIVATE);
    RedrawWindow(window, nullptr, nullptr, RDW_INVALIDATE | RDW_UPDATENOW);

    // Mouse: Smooth toggles on click and back again.
    bool smooth = false, toggled = false;
    onWindow(window, [&] { smooth = media->smooth; });
    click(window, ButtonSmooth);
    onWindow(window, [&] { toggled = media->smooth; });
    expect(toggled != smooth, "clicking Smooth toggles smoothing");
    click(window, ButtonSmooth);
    onWindow(window, [&] { toggled = media->smooth; });
    expect(toggled == smooth, "clicking Smooth again restores it");

    // Screenshot by mouse and twice by Ctrl+S while another program holds the clipboard.
    bool holding = false;
    for (int i = 0; i < 100 && !holding; ++i) {
        holding = OpenClipboard(nullptr) != FALSE;
        if (!holding) Sleep(10);
    }
    expect(holding, "probe can hold the clipboard");
    const DWORD sequence = GetClipboardSequenceNumber();
    click(window, ButtonShot);
    shortcut(window, 'S');
    shortcut(window, 'S');
    if (holding) CloseClipboard();
    expect(GetClipboardSequenceNumber() == sequence, "failed copies leave the clipboard untouched");
    const auto pngs = filesIn(shots, L"*.png");
    expect(pngs.size() == 3, "three back-to-back screenshots create three files");
    for (const auto &png : pngs) expect(isPng(png), "each screenshot is a complete PNG");
    expect(waitFor([] { return countNotices("but it could not be copied to the clipboard") == 3; }),
        "each failed copy is reported to the app");
    expect(countNotices("Screenshot saved to") == 3, "each screenshot reports its saved path");
    expect(statusText(window, media) == L"Saved, not copied", "toolbar says the copy failed");

    // The status clears on its own even when the phone sends no new frames.
    const auto status = toolbarOf(window).status;
    expect(status.right > status.left, "the window is wide enough for status text");
    expect(statusVisible(window, status), "status text is drawn");
    const uint64_t frames = mm_media_rendered_frames(media);
    Sleep(4600);
    expect(mm_media_rendered_frames(media) == frames, "no video frames arrived while waiting");
    expect(statusText(window, media).empty(), "status text expires");
    expect(!statusVisible(window, status), "expired status is erased from the window without a new frame");

    // Recording: Ctrl+R starts, the toolbar widens the button for the timer, a click stops it.
    shortcut(window, 'R');
    expect(recording(window, media), "Ctrl+R starts recording");
    const auto recordingBar = toolbarOf(window);
    const int dpi = int(GetDpiForWindow(window));
    expect(recordingBar.buttons[ButtonRecord].right - recordingBar.buttons[ButtonRecord].left ==
        mmview::scaled(76, dpi), "the record button shows its timer while recording");
    for (int i = 0; i < 5; ++i) {
        mm_media_push_video(media, fixture.data(), fixture.size(), 0);
        Sleep(150);
    }
    click(window, ButtonRecord);
    expect(!recording(window, media), "clicking Record stops recording");
    expect(statusText(window, media) == L"Saved recording", "toolbar confirms the saved recording");
    auto mp4s = filesIn(videos, L"*.mp4");
    expect(mp4s.size() == 1 && fileSize(mp4s[0]) > 0, "recording saved as a non-empty MP4");

    // Ending the stream (rotation or session close) finishes an active recording.
    shortcut(window, 'R');
    expect(recording(window, media), "second recording starts");
    Sleep(300);
    mm_media_flush_video(media);
    expect(waitFor([&] { return !recording(window, media); }), "flushing the stream stops recording");
    mp4s = filesIn(videos, L"*.mp4");
    expect(mp4s.size() == 2, "the interrupted recording is saved to its own file");
    for (const auto &mp4 : mp4s) expect(fileSize(mp4) > 0, "every recording has content");
    expect(waitFor([] { return countNotices("Recording saved to") == 2; }), "each recording reports its path");

    // Per-monitor DPI: the window takes the bounds Windows suggests.
    RECT suggested{100, 120, 100 + 640, 120 + 480};
    SendMessageW(window, WM_DPICHANGED, MAKEWPARAM(144, 144), reinterpret_cast<LPARAM>(&suggested));
    RECT applied{};
    GetWindowRect(window, &applied);
    expect(EqualRect(&applied, &suggested) != FALSE, "WM_DPICHANGED applies the suggested window bounds");

    mm_media_destroy(media);
    expect(!IsWindow(window), "window closes on teardown");
    expect(probeErrors == 0, "no media errors");
    for (const auto &path : filesIn(shots, L"*")) DeleteFileW(path.c_str());
    for (const auto &path : filesIn(videos, L"*")) DeleteFileW(path.c_str());
    RemoveDirectoryW(shots.c_str());
    RemoveDirectoryW(videos.c_str());
    RemoveDirectoryW(root.c_str());
    std::printf("%s: toolbar clicks, Ctrl+S/Ctrl+R, busy clipboard, unique files, status expiry without frames, "
        "recording stop on flush, DPI change.\n", passed ? "PASS" : "FAIL");
    return passed ? 0 : 1;
}
