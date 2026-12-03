// SPDX-License-Identifier: GPL-3.0-or-later
#include <cstdio>
#include "../media_view.h"
using namespace mmview;

static int failures = 0;
#define CHECK(c) do { if (!(c)) { std::printf("FAIL line %d: %s\n", __LINE__, #c); ++failures; } } while (0)

int main() {
    // Phone 1170x2532 in a 600x800 area.
    auto fit = compute(Mode::Fit, 1170, 2532, 600, 800);
    CHECK(fit.dstH == 800 && fit.dstW < 600 && fit.srcW == 1170 && fit.srcH == 2532);
    CHECK(fit.dstX == (600 - fit.dstW) / 2 && fit.dstY == 0);

    auto fill = compute(Mode::Fill, 1170, 2532, 600, 800);
    CHECK(fill.dstW == 600 && fill.dstH == 800 && fill.srcW == 1170 && fill.srcH < 2532);
    CHECK(fill.srcY == (2532 - fill.srcH) / 2);

    auto actual = compute(Mode::Actual, 1170, 2532, 600, 800);
    CHECK(actual.dstW == 600 && actual.dstH == 800 && actual.srcW == 600 && actual.srcH == 800);
    CHECK(actual.srcX == 285 && actual.srcY == 866);

    auto small = compute(Mode::Actual, 300, 400, 600, 800);
    CHECK(small.dstW == 300 && small.dstX == 150 && small.dstY == 200 && small.srcW == 300);

    auto dbl = compute(Mode::Double, 300, 400, 700, 900);
    CHECK(dbl.dstW == 600 && dbl.dstH == 800 && dbl.srcW == 300);

    auto oneAndHalf = compute(Mode::Scale150, 300, 400, 700, 900);
    CHECK(oneAndHalf.scale == 1.5 && oneAndHalf.dstW == 450 && oneAndHalf.dstH == 600);

    auto empty = compute(Mode::Fit, 0, 10, 10, 10);
    CHECK(empty.dstW == 0);
    auto tiny = compute(Mode::Fit, 100, 100, 1, 1);
    CHECK(tiny.dstW == 1 && tiny.dstH == 1);

    // Toolbar sizes round like Win32 MulDiv at common scale factors.
    CHECK(scaled(40, 96) == 40 && scaled(40, 120) == 50 && scaled(40, 144) == 60 && scaled(40, 192) == 80);
    CHECK(scaled(6, 120) == 8 && scaled(4, 120) == 5 && scaled(84, 168) == 147 && scaled(10, 0) == 10);

    // 96 DPI: view controls on the left, capture buttons pinned to the right edge.
    auto bar = toolbarLayout(96, 600, false);
    CHECK(bar.height == 40);
    CHECK(bar.buttons[ButtonView].left == 8 && bar.buttons[ButtonView].right == 92);
    CHECK(bar.buttons[ButtonSmooth].left == 96 && bar.buttons[ButtonSmooth].right == 180);
    CHECK(bar.buttons[ButtonShot].left == 524 && bar.buttons[ButtonShot].right == 556);
    CHECK(bar.buttons[ButtonRecord].left == 560 && bar.buttons[ButtonRecord].right == 592);
    CHECK(bar.buttons[ButtonView].top == 6 && bar.buttons[ButtonView].bottom == 34);
    CHECK(bar.status.left == 192 && bar.status.right == 516);

    // Recording widens the record button for its timer and keeps the right edge fixed.
    auto rec = toolbarLayout(96, 600, true);
    CHECK(rec.buttons[ButtonRecord].right == 592 && rec.buttons[ButtonRecord].left == 516);
    CHECK(rec.buttons[ButtonShot].right == 512 && rec.status.right == 472);

    // Narrow (portrait) windows keep all buttons in sequence and drop the status area.
    auto narrow = toolbarLayout(96, 250, false);
    CHECK(narrow.buttons[ButtonShot].left == 192 && narrow.buttons[ButtonRecord].right == 260);
    CHECK(narrow.status.right == narrow.status.left);

    for (int dpi : {96, 120, 144, 168, 192}) {
        for (int width : {200, 360, 480, 720, 1600}) {
            for (bool recording : {false, true}) {
                const auto t = toolbarLayout(dpi, width, recording);
                CHECK(t.height == scaled(40, dpi));
                for (int i = 0; i < ButtonCount; ++i) {
                    const auto &b = t.buttons[i];
                    CHECK(b.left < b.right && b.top > 0 && b.bottom < t.height);
                    if (i) CHECK(t.buttons[i - 1].right < b.left);
                    const int cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
                    CHECK(toolbarHit(t, cx, cy) == i);
                    CHECK(toolbarHit(t, b.right, cy) != i && toolbarHit(t, cx, b.bottom) == -1);
                }
                CHECK(toolbarHit(t, t.buttons[ButtonView].left - 1, t.height / 2) == -1);
                CHECK(toolbarHit(t, t.buttons[ButtonView].right + 1, t.height / 2) == -1);
                if (t.status.right > t.status.left) {
                    CHECK(t.status.left > t.buttons[ButtonSmooth].right && t.status.right < t.buttons[ButtonShot].left);
                    CHECK(t.buttons[ButtonRecord].right == width - scaled(8, dpi));
                }
                if (t.buttons[ButtonRecord].right != width - scaled(8, dpi))
                    CHECK(t.status.right <= t.status.left);
            }
        }
    }

    if (!failures) std::printf("ok\n");
    return failures ? 1 : 0;
}
