package main

import (
	"fmt"
	"testing"
)

func TestPanelOriginFollowsTaskbarCorner(t *testing.T) {
	work := winRect{0, 0, 1920, 1040}
	for _, tc := range []struct {
		name   string
		ptr    trayPoint
		wx, wy int32
	}{
		{"bottom right", trayPoint{1900, 1060}, 1528, 508},
		{"top left", trayPoint{10, 10}, 12, 12},
		{"bottom left", trayPoint{10, 1060}, 12, 508},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if x, y := panelOrigin(work, tc.ptr, 380, 520, 12); x != tc.wx || y != tc.wy {
				t.Fatalf("panelOrigin() = %d,%d, want %d,%d", x, y, tc.wx, tc.wy)
			}
		})
	}
}

func TestTrayHeaderNamesState(t *testing.T) {
	for status, want := range map[EngineStatus]string{
		StatusAdvertising: "Ready",
		StatusStopped:     "Not receiving",
		StatusError:       "Needs attention",
	} {
		if got := trayHeaderFor(EngineSnapshot{Status: status}); got != want {
			t.Fatalf("trayHeaderFor(%s) = %q, want %q", status, got, want)
		}
	}
	if got := trayHeaderFor(EngineSnapshot{Status: StatusMirroring, DeviceName: "Burke's iPhone"}); got != "Mirroring Burke's iPhone" {
		t.Fatalf("mirroring header = %q", got)
	}
}

func TestTrayMenuShowsOnlyCurrentActions(t *testing.T) {
	labels := func(state TrayMenuState) (out []string) {
		for _, item := range trayMenuItems(state) {
			out = append(out, item.label)
		}
		return out
	}
	ready := labels(TrayMenuState{Header: "Ready", MirroringLabel: "Stop receiving"})
	want := []string{"Ready", "", "Stop receiving", "", "Cast this PC to a TV…", "Settings…", "Quit MirrorMe"}
	if fmt.Sprint(ready) != fmt.Sprint(want) {
		t.Fatalf("ready menu = %q", ready)
	}
	busy := labels(TrayMenuState{Header: "Mirroring", MirroringLabel: "Stop mirroring", ShowMirroredScreenEnabled: true, StopDesktopCastEnabled: true})
	want = []string{"Mirroring", "", "Show screen", "Stop mirroring", "", "Stop casting", "Settings…", "Quit MirrorMe"}
	if fmt.Sprint(busy) != fmt.Sprint(want) {
		t.Fatalf("busy menu = %q", busy)
	}
	if got := trayMenuText("Tom & Jerry"); got != "Tom && Jerry" {
		t.Fatalf("menu text = %q", got)
	}
}
