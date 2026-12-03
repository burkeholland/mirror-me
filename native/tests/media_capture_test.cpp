// SPDX-License-Identifier: GPL-3.0-or-later
#include "../media_capture.h"
#include <chrono>
#include <cstdlib>
#include <set>

static void check(bool condition, const char *message) {
    if (!condition) {
        std::fprintf(stderr, "FAIL: %s\n", message);
        std::exit(1);
    }
}

namespace {
struct TempFolder {
    std::wstring path;
    TempFolder() {
        wchar_t directory[MAX_PATH];
        check(GetTempPathW(MAX_PATH, directory) != 0, "temporary directory");
        path = std::wstring(directory) + L"MirrorMeCaptureTest-" + std::to_wstring(GetCurrentProcessId()) +
            L"-" + std::to_wstring(GetTickCount64());
        check(CreateDirectoryW(path.c_str(), nullptr) != 0, "create temporary capture folder");
    }
    ~TempFolder() {
        WIN32_FIND_DATAW item{};
        HANDLE find = FindFirstFileW((path + L"\\*").c_str(), &item);
        if (find != INVALID_HANDLE_VALUE) {
            do {
                if (!(item.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
                    DeleteFileW((path + L"\\" + item.cFileName).c_str());
            } while (FindNextFileW(find, &item));
            FindClose(find);
        }
        RemoveDirectoryW(path.c_str());
    }
};
}

static mmcapture::Image testImage(unsigned width, unsigned height, unsigned char seed = 0) {
    mmcapture::Image image;
    image.width = width;
    image.height = height;
    image.pixels.resize(size_t(width) * height * 4);
    for (unsigned y = 0; y < height; ++y) {
        for (unsigned x = 0; x < width; ++x) {
            auto *pixel = image.pixels.data() + (size_t(y) * width + x) * 4;
            pixel[0] = (unsigned char)(seed + x * 40);
            pixel[1] = (unsigned char)(seed + y * 60);
            pixel[2] = (unsigned char)(200 - x * 10 - y);
            pixel[3] = 255;
        }
    }
    return image;
}

static mmcapture::Image decodePng(const std::wstring &path) {
    IWICImagingFactory *factory = nullptr;
    IWICBitmapDecoder *decoder = nullptr;
    IWICBitmapFrameDecode *frame = nullptr;
    IWICFormatConverter *converter = nullptr;
    GUID container{};
    check(SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&factory))), "WIC factory");
    check(SUCCEEDED(factory->CreateDecoderFromFilename(path.c_str(), nullptr, GENERIC_READ,
        WICDecodeMetadataCacheOnDemand, &decoder)), "open saved screenshot");
    check(SUCCEEDED(decoder->GetContainerFormat(&container)) && IsEqualGUID(container, GUID_ContainerFormatPng),
        "screenshot is a PNG container");
    check(SUCCEEDED(decoder->GetFrame(0, &frame)), "screenshot frame");
    check(SUCCEEDED(factory->CreateFormatConverter(&converter)) &&
        SUCCEEDED(converter->Initialize(frame, GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone,
            nullptr, 0.0, WICBitmapPaletteTypeCustom)), "screenshot pixel conversion");
    mmcapture::Image image;
    check(SUCCEEDED(converter->GetSize(&image.width, &image.height)), "screenshot size");
    image.pixels.resize(size_t(image.width) * image.height * 4);
    check(SUCCEEDED(converter->CopyPixels(nullptr, image.width * 4, UINT(image.pixels.size()),
        image.pixels.data())), "decode screenshot pixels");
    converter->Release();
    frame->Release();
    decoder->Release();
    factory->Release();
    return image;
}

static void checkPng() {
    TempFolder folder;
    const auto image = testImage(5, 3);
    std::wstring path;
    std::string error;
    check(mmcapture::reserveCaptureFile(folder.path, L".png", path), "reserve screenshot file");
    check(mmcapture::savePng(path, image, error), error.c_str());
    unsigned char header[8]{};
    DWORD read = 0;
    HANDLE file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
    check(file != INVALID_HANDLE_VALUE && ReadFile(file, header, 8, &read, nullptr) && read == 8, "read PNG header");
    CloseHandle(file);
    const unsigned char signature[8] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'};
    check(std::memcmp(header, signature, 8) == 0, "screenshot starts with the PNG signature");
    const auto decoded = decodePng(path);
    check(decoded.width == 5 && decoded.height == 3 && decoded.pixels == image.pixels,
        "PNG keeps size, top-down row order and exact BGRA pixels");

    const std::wstring missing = folder.path + L"\\missing\\shot.png";
    error.clear();
    check(!mmcapture::savePng(missing, image, error) && !error.empty(), "unwritable screenshot path reports an error");
    check(GetFileAttributesW(missing.c_str()) == INVALID_FILE_ATTRIBUTES, "failed screenshot leaves no file");
}

static void checkNames() {
    SYSTEMTIME fixed{};
    fixed.wYear = 2024; fixed.wMonth = 1; fixed.wDay = 2;
    fixed.wHour = 3; fixed.wMinute = 4; fixed.wSecond = 5; fixed.wMilliseconds = 6;
    check(mmcapture::timestampName(fixed) == L"MirrorMe-20240102-030405-006", "capture names include milliseconds");

    TempFolder folder;
    std::wstring first, second, third;
    check(mmcapture::reserveCaptureFile(folder.path, L".png", fixed, first) &&
        mmcapture::reserveCaptureFile(folder.path, L".png", fixed, second) &&
        mmcapture::reserveCaptureFile(folder.path, L".png", fixed, third), "reserve same-instant names");
    const std::wstring base = folder.path + L"\\MirrorMe-20240102-030405-006";
    check(first == base + L".png" && second == base + L"-2.png" && third == base + L"-3.png",
        "same-instant captures get numbered names instead of overwriting");
    std::string error;
    const auto a = testImage(4, 4, 0), b = testImage(4, 4, 7);
    check(mmcapture::savePng(first, a, error) && mmcapture::savePng(second, b, error), error.c_str());
    check(decodePng(first).pixels == a.pixels && decodePng(second).pixels == b.pixels,
        "same-instant screenshots keep their own pixels");

    // Real clock: back-to-back captures never collide (the same-instant case is pinned above).
    std::set<std::wstring> rapid;
    for (int i = 0; i < 20; ++i) {
        std::wstring path;
        check(mmcapture::reserveCaptureFile(folder.path, L".png", path), "reserve rapid screenshot");
        check(mmcapture::savePng(path, a, error), error.c_str());
        rapid.insert(path);
    }
    check(rapid.size() == 20, "20 rapid captures produce 20 distinct files");
    for (const auto &path : rapid) check(decodePng(path).pixels == a.pixels, "every rapid capture is a valid PNG");

    std::wstring unused;
    check(!mmcapture::reserveCaptureFile(folder.path + L"\\missing", L".png", unused), "missing folder is reported");
}

static void checkReservedRecording() {
    TempFolder folder;
    std::wstring path;
    std::string error;
    check(mmcapture::reserveCaptureFile(folder.path, L".mp4", path), "reserve recording file");
    const unsigned width = 64, height = 64;
    std::vector<unsigned char> pixels(size_t(width) * height * 4, 90);
    mmcapture::Recorder recorder;
    check(recorder.start(path, width, height, error), error.c_str());
    check(recorder.push(pixels.data(), width, height, error), error.c_str());
    Sleep(120);
    check(recorder.push(pixels.data(), width, height, error), error.c_str());
    check(recorder.stop(error), error.c_str());
    IMFSourceReader *reader = nullptr;
    check(SUCCEEDED(MFCreateSourceReaderFromURL(path.c_str(), nullptr, &reader)), "reserved recording is a playable MP4");
    reader->Release();
}

static void checkDib() {
    const auto image = testImage(3, 2);
    HGLOBAL memory = mmcapture::makeDib(image);
    check(memory != nullptr, "allocate clipboard bitmap");
    check(GlobalSize(memory) >= sizeof(BITMAPINFOHEADER) + 3 * 2 * 4, "clipboard bitmap holds every pixel");
    const auto *header = static_cast<const BITMAPINFOHEADER *>(GlobalLock(memory));
    check(header && header->biSize == sizeof(BITMAPINFOHEADER) && header->biWidth == 3 && header->biHeight == 2 &&
        header->biPlanes == 1 && header->biBitCount == 32 && header->biCompression == BI_RGB,
        "clipboard bitmap is a 32-bit bottom-up CF_DIB");
    const auto *rows = reinterpret_cast<const unsigned char *>(header + 1);
    check(std::memcmp(rows, image.pixels.data() + 12, 12) == 0 && std::memcmp(rows + 12, image.pixels.data(), 12) == 0,
        "clipboard bitmap stores the bottom row first");
    GlobalUnlock(memory);
    GlobalFree(memory);
}

static void checkBusyClipboard() {
    HANDLE opened = CreateEventW(nullptr, TRUE, FALSE, nullptr), release = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    bool holding = false;
    // Windows only treats the clipboard as busy for a different owner window, as with the real mirror window.
    std::thread holder([&] {
        HWND other = CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, nullptr, nullptr);
        for (int i = 0; other && i < 100 && !holding; ++i) {
            holding = OpenClipboard(other) != FALSE;
            if (!holding) Sleep(10);
        }
        SetEvent(opened);
        WaitForSingleObject(release, 10000);
        if (holding) CloseClipboard();
        if (other) DestroyWindow(other);
    });
    WaitForSingleObject(opened, 10000);
    HWND owner = CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, nullptr, nullptr);
    const DWORD sequence = GetClipboardSequenceNumber();
    const auto start = std::chrono::steady_clock::now();
    const bool copied = holding && owner && mmcapture::copyToClipboard(owner, testImage(3, 2));
    const auto waited = std::chrono::steady_clock::now() - start;
    SetEvent(release);
    holder.join();
    if (owner) DestroyWindow(owner);
    CloseHandle(opened);
    CloseHandle(release);
    check(holding, "another thread can hold the clipboard");
    check(!copied, "copy reports failure while another program holds the clipboard");
    check(waited < std::chrono::seconds(1), "a busy clipboard does not stall the mirror window");
    check(GetClipboardSequenceNumber() == sequence, "a failed copy leaves the clipboard unchanged");
}

static HGLOBAL copyGlobal(HANDLE source) {
    const SIZE_T bytes = source ? GlobalSize(source) : 0;
    const void *from = bytes ? GlobalLock(source) : nullptr;
    if (!from) return nullptr;
    HGLOBAL copy = GlobalAlloc(GMEM_MOVEABLE, bytes);
    if (copy) {
        std::memcpy(GlobalLock(copy), from, bytes);
        GlobalUnlock(copy);
    }
    GlobalUnlock(source);
    return copy;
}

// Changes the real clipboard, so it only runs when asked; the user's text and image are restored afterwards.
static void checkClipboardRoundTrip() {
    char flag[8]{};
    if (!GetEnvironmentVariableA("MIRRORME_TEST_CLIPBOARD", flag, sizeof(flag)) || std::strcmp(flag, "1") != 0) {
        std::puts("SKIP: real clipboard round trip (set MIRRORME_TEST_CLIPBOARD=1)");
        return;
    }
    HWND owner = CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, nullptr, nullptr);
    check(owner != nullptr, "clipboard owner window");
    const UINT formats[] = {CF_UNICODETEXT, CF_DIB};
    HGLOBAL saved[2]{};
    if (OpenClipboard(owner)) {
        for (int i = 0; i < 2; ++i) saved[i] = copyGlobal(GetClipboardData(formats[i]));
        CloseClipboard();
    }
    const auto image = testImage(3, 2);
    check(mmcapture::copyToClipboard(owner, image), "copy screenshot to the clipboard");
    check(OpenClipboard(owner) != FALSE, "reopen clipboard");
    HANDLE data = GetClipboardData(CF_DIB);
    const auto *header = data ? static_cast<const BITMAPINFOHEADER *>(GlobalLock(data)) : nullptr;
    const bool matches = header && header->biWidth == 3 && header->biHeight == 2 &&
        std::memcmp(header + 1, image.pixels.data() + 12, 12) == 0;
    if (header) GlobalUnlock(data);
    EmptyClipboard();
    for (int i = 0; i < 2; ++i)
        if (saved[i] && !SetClipboardData(formats[i], saved[i])) GlobalFree(saved[i]);
    CloseClipboard();
    DestroyWindow(owner);
    check(matches, "pasted bitmap matches the screenshot");
    std::puts("PASS: real clipboard round trip");
}

static void checkReport() {
    const auto copied = mmcapture::screenshotReport(true, "C:\\Shots\\a.png");
    check(copied.status == L"Screenshot saved and copied" && copied.notice == "Screenshot saved to C:\\Shots\\a.png",
        "successful copy is reported as copied");
    const auto failed = mmcapture::screenshotReport(false, "C:\\Shots\\a.png");
    check(failed.status == L"Saved, not copied" &&
        failed.notice == "Screenshot saved to C:\\Shots\\a.png, but it could not be copied to the clipboard.",
        "failed copy is reported truthfully");
}

static std::wstring tempRecording() {
    wchar_t directory[MAX_PATH], path[MAX_PATH];
    check(GetTempPathW(MAX_PATH, directory) != 0, "temporary directory");
    check(GetTempFileNameW(directory, L"mmc", 0, path) != 0, "temporary recording");
    check(DeleteFileW(path) != 0, "remove temporary placeholder");
    return std::wstring(path) + L".mp4";
}

static void checkStillScreen() {
    const unsigned width = 64, height = 64;
    std::vector<unsigned char> pixels(size_t(width) * height * 4, 128);
    std::string error;
    {
        const std::wstring file = tempRecording();
        mmcapture::Recorder recorder;
        check(recorder.start(file, width, height, error), error.c_str());
        check(recorder.push(pixels.data(), width, height, error), error.c_str());
        Sleep(800);
        check(recorder.stop(error), "a single unchanged frame still produces a recording");
        IMFSourceReader *reader = nullptr;
        check(SUCCEEDED(MFCreateSourceReaderFromURL(file.c_str(), nullptr, &reader)), "open still recording");
        PROPVARIANT duration;
        PropVariantInit(&duration);
        check(SUCCEEDED(reader->GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE, MF_PD_DURATION, &duration)),
            "still recording duration");
        check(duration.uhVal.QuadPart >= 6000000, "the last frame is held until Stop");
        PropVariantClear(&duration);
        reader->Release();
        check(DeleteFileW(file.c_str()) != 0, "remove still recording");
    }
    {
        const std::wstring file = tempRecording();
        mmcapture::Recorder recorder;
        check(recorder.start(file, width, height, error), error.c_str());
        error.clear();
        check(!recorder.stop(error) && !error.empty(), "a frameless recording reports a clear error");
        check(GetFileAttributesW(file.c_str()) == INVALID_FILE_ATTRIBUTES, "a frameless recording leaves no empty file");
    }
}

static void checkOrientation(unsigned width, unsigned height) {
    const std::wstring file = tempRecording();
    std::vector<unsigned char> pixels(size_t(width) * height * 4);
    for (unsigned y = 0; y < height; ++y) {
        for (unsigned x = 0; x < width; ++x) {
            auto *pixel = pixels.data() + (size_t(y) * width + x) * 4;
            pixel[0] = y < height / 2 ? 0 : 255;
            pixel[1] = 0;
            pixel[2] = y < height / 2 ? 255 : 0;
            pixel[3] = 255;
        }
    }
    mmcapture::Recorder recorder;
    std::string error;
    check(recorder.start(file, width, height, error), error.c_str());
    for (unsigned i = 0; i < 6; ++i) {
        check(recorder.push(pixels.data(), width, height, error), error.c_str());
        Sleep(35);
    }
    check(recorder.stop(error), error.c_str());

    IMFAttributes *attributes = nullptr;
    IMFSourceReader *reader = nullptr;
    IMFMediaType *type = nullptr;
    check(SUCCEEDED(MFCreateAttributes(&attributes, 1)), "reader attributes");
    check(SUCCEEDED(attributes->SetUINT32(MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE)),
        "enable RGB decoding");
    check(SUCCEEDED(MFCreateSourceReaderFromURL(file.c_str(), attributes, &reader)), "open recorded MP4");
    attributes->Release();
    check(SUCCEEDED(MFCreateMediaType(&type)), "decoded media type");
    check(SUCCEEDED(type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video)), "decoded video");
    check(SUCCEEDED(type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32)), "decoded RGB32");
    check(SUCCEEDED(reader->SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, type)),
        "configure RGB decoding");
    type->Release();
    check(SUCCEEDED(reader->GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, &type)),
        "decoded layout");
    UINT32 decodedWidth = 0, decodedHeight = 0;
    check(SUCCEEDED(MFGetAttributeSize(type, MF_MT_FRAME_SIZE, &decodedWidth, &decodedHeight)) &&
        decodedWidth == width && decodedHeight == height, "recording preserves dimensions");
    LONG stride = LONG(MFGetAttributeUINT32(type, MF_MT_DEFAULT_STRIDE, UINT32(-LONG(width * 4))));
    type->Release();
    IMFSample *sample = nullptr;
    for (unsigned i = 0; i < 20 && !sample; ++i) {
        DWORD flags = 0;
        check(SUCCEEDED(reader->ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, nullptr,
            &flags, nullptr, &sample)), "decode recorded frame");
        check(!(flags & MF_SOURCE_READERF_ENDOFSTREAM), "recording contains video");
    }
    check(sample != nullptr, "decoded frame available");
    IMFMediaBuffer *buffer = nullptr;
    check(SUCCEEDED(sample->ConvertToContiguousBuffer(&buffer)), "decoded frame buffer");
    BYTE *base = nullptr;
    check(SUCCEEDED(buffer->Lock(&base, nullptr, nullptr)), "lock decoded pixels");
    const BYTE *top = stride < 0 ? base + size_t(-stride) * (height - 1) : base;
    const BYTE *upper = top + ptrdiff_t(stride) * (height / 4) + (width / 2) * 4;
    const BYTE *lower = top + ptrdiff_t(stride) * (height * 3 / 4) + (width / 2) * 4;
    const bool upright = upper[2] > 180 && upper[0] < 75 &&
        lower[0] > 180 && lower[2] < 75;
    buffer->Unlock();
    buffer->Release();
    sample->Release();
    reader->Release();
    check(DeleteFileW(file.c_str()) != 0, "remove test recording");
    check(upright, "recorded MP4 keeps red above blue, matching top-down source pixels");
}

int main() {
    check(SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)), "COM startup");
    check(SUCCEEDED(MFStartup(MF_VERSION)), "Media Foundation startup");
    checkOrientation(160, 96);
    checkOrientation(96, 160);
    checkStillScreen();
    checkReservedRecording();
    checkPng();
    checkNames();
    checkDib();
    checkBusyClipboard();
    checkClipboardRoundTrip();
    checkReport();
    MFShutdown();
    CoUninitialize();
    std::puts("PASS: MP4 orientation, still-screen duration, frameless-recording cleanup, PNG output, "
        "collision-free names and truthful clipboard results");
}
