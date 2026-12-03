// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <algorithm>
#include <cmath>

// Pure view-layout math for the mirror window. No platform dependencies so it
// can be unit tested anywhere.
namespace mmview {

enum class Mode { Fit = 0, Fill, Actual, Scale150, Double };
constexpr int modeCount = 5;

inline const wchar_t *modeLabel(Mode mode) {
    switch (mode) {
    case Mode::Fit: return L"Fit";
    case Mode::Fill: return L"Fill";
    case Mode::Actual: return L"100%";
    case Mode::Scale150: return L"150%";
    case Mode::Double: return L"200%";
    }
    return L"Fit";
}

struct Layout {
    int srcX = 0, srcY = 0, srcW = 0, srcH = 0;
    int dstX = 0, dstY = 0, dstW = 0, dstH = 0;
    double scale = 1.0;
};

// Maps a frame onto an area of the given size. When the scaled picture is larger
// than the area it is centre-cropped, so src/dst always describe a visible region.
inline Layout compute(Mode mode, int frameW, int frameH, int areaW, int areaH) {
    Layout out;
    if (frameW <= 0 || frameH <= 0 || areaW <= 0 || areaH <= 0) return out;
    const double fit = std::min(double(areaW) / frameW, double(areaH) / frameH);
    const double cover = std::max(double(areaW) / frameW, double(areaH) / frameH);
    double scale = fit;
    switch (mode) {
    case Mode::Fit: scale = fit; break;
    case Mode::Fill: scale = cover; break;
    case Mode::Actual: scale = 1.0; break;
    case Mode::Scale150: scale = 1.5; break;
    case Mode::Double: scale = 2.0; break;
    }
    out.scale = scale;
    const int scaledW = std::max(1, int(std::lround(frameW * scale)));
    const int scaledH = std::max(1, int(std::lround(frameH * scale)));
    out.dstW = std::min(scaledW, areaW);
    out.dstH = std::min(scaledH, areaH);
    out.dstX = (areaW - out.dstW) / 2;
    out.dstY = (areaH - out.dstH) / 2;
    out.srcW = scaledW <= areaW ? frameW : std::max(1, std::min(frameW, int(std::lround(out.dstW / scale))));
    out.srcH = scaledH <= areaH ? frameH : std::max(1, std::min(frameH, int(std::lround(out.dstH / scale))));
    out.srcX = (frameW - out.srcW) / 2;
    out.srcY = (frameH - out.srcH) / 2;
    return out;
}

enum Button { ButtonView, ButtonSmooth, ButtonShot, ButtonRecord, ButtonCount };

struct Rect {
    int left = 0, top = 0, right = 0, bottom = 0;
    bool contains(int x, int y) const { return x >= left && x < right && y >= top && y < bottom; }
};

// Scales a 96-DPI length, rounding like Win32 MulDiv.
inline int scaled(int value, int dpi) {
    return int(((long long)value * (dpi > 0 ? dpi : 96) + 48) / 96);
}

inline int toolbarHeight(int dpi) { return scaled(40, dpi); }

struct Toolbar {
    Rect buttons[ButtonCount];
    Rect status; // empty when there is no room between the view and capture buttons
    int height = 0;
};

// View controls sit on the left; capture buttons move to the right edge when there is room.
inline Toolbar toolbarLayout(int dpi, int clientWidth, bool recording) {
    Toolbar out;
    out.height = toolbarHeight(dpi);
    const int top = scaled(6, dpi), bottom = out.height - scaled(6, dpi);
    int x = scaled(8, dpi);
    for (int i = 0; i < ButtonCount; ++i) {
        int width = 0;
        if (i == ButtonView || i == ButtonSmooth) width = scaled(84, dpi);
        if (i == ButtonShot) { x += scaled(8, dpi); width = scaled(32, dpi); }
        if (i == ButtonRecord) width = scaled(recording ? 76 : 32, dpi);
        out.buttons[i] = {x, top, x + width, bottom};
        x += width + scaled(4, dpi);
    }
    const int right = clientWidth - scaled(8, dpi);
    const int block = out.buttons[ButtonRecord].right - out.buttons[ButtonShot].left;
    if (right - block > out.buttons[ButtonSmooth].right + scaled(12, dpi)) {
        const int shift = right - out.buttons[ButtonRecord].right;
        for (int i : {ButtonShot, ButtonRecord}) {
            out.buttons[i].left += shift;
            out.buttons[i].right += shift;
        }
    }
    out.status = {out.buttons[ButtonSmooth].right + scaled(12, dpi), 0,
        out.buttons[ButtonShot].left - scaled(8, dpi), out.height};
    if (out.status.right <= out.status.left) out.status = {};
    return out;
}

inline int toolbarHit(const Toolbar &toolbar, int x, int y) {
    for (int i = 0; i < ButtonCount; ++i)
        if (toolbar.buttons[i].contains(x, y)) return i;
    return -1;
}

}
