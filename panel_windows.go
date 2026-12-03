//go:build windows

package main

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// mainWindowClass names the Wails window so the tray code can find it.
const mainWindowClass = "MirrorMeWindow"

const (
	monitorDefaultToNearest = 0x00000002
	swpNoSize               = 0x0001
	swpNoZOrder             = 0x0004
	swpNoActivate           = 0x0010
)

var (
	procFindWindow       = user32.NewProc("FindWindowW")
	procGetWindowRect    = user32.NewProc("GetWindowRect")
	procSetWindowPos     = user32.NewProc("SetWindowPos")
	procMonitorFromPoint = user32.NewProc("MonitorFromPoint")
	procGetMonitorInfo   = user32.NewProc("GetMonitorInfoW")
	procGetDpiForWindow  = user32.NewProc("GetDpiForWindow")
	procNotifyIconRect   = shell32.NewProc("Shell_NotifyIconGetRect")
)

type notifyIconIdentifier struct {
	CbSize   uint32
	HWnd     windows.Handle
	UID      uint32
	GuidItem windows.GUID
}

type winRect struct{ Left, Top, Right, Bottom int32 }

type monitorInfo struct {
	CbSize    uint32
	RcMonitor winRect
	RcWork    winRect
	DwFlags   uint32
}

// IconCenter reports where MirrorMe's tray icon is on screen.
func (t *SystemTray) IconCenter() (trayPoint, bool) {
	if t == nil {
		return trayPoint{}, false
	}
	t.mu.RLock()
	id := notifyIconIdentifier{CbSize: uint32(unsafe.Sizeof(notifyIconIdentifier{})), HWnd: t.hwnd, UID: 1}
	t.mu.RUnlock()
	if id.HWnd == 0 {
		return trayPoint{}, false
	}
	var r winRect
	if hr, _, _ := procNotifyIconRect.Call(uintptr(unsafe.Pointer(&id)), uintptr(unsafe.Pointer(&r))); hr != 0 {
		return trayPoint{}, false
	}
	return trayPoint{X: (r.Left + r.Right) / 2, Y: (r.Top + r.Bottom) / 2}, true
}

// positionNearTray moves the main window into the work-area corner nearest the
// tray icon. The taskbar can sit on any edge, so the nearest corner is where
// the icon is. Without an icon position it uses the bottom-right corner of the
// monitor under the pointer, which is where the clock usually is.
func positionNearTray(tray *SystemTray) {
	className, err := windows.UTF16PtrFromString(mainWindowClass)
	if err != nil {
		return
	}
	hwnd, _, _ := procFindWindow.Call(uintptr(unsafe.Pointer(className)), 0)
	if hwnd == 0 {
		return
	}
	pt, found := tray.IconCenter()
	if !found {
		procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	}
	monitor, _, _ := procMonitorFromPoint.Call(uintptr(uint32(pt.X))|uintptr(uint32(pt.Y))<<32, monitorDefaultToNearest)
	info := monitorInfo{CbSize: uint32(unsafe.Sizeof(monitorInfo{}))}
	if monitor == 0 {
		return
	}
	if ok, _, _ := procGetMonitorInfo.Call(monitor, uintptr(unsafe.Pointer(&info))); ok == 0 {
		return
	}
	var bounds winRect
	if ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&bounds))); ok == 0 {
		return
	}
	dpi, _, _ := procGetDpiForWindow.Call(hwnd)
	if dpi == 0 {
		dpi = 96
	}
	if !found {
		pt = trayPoint{X: info.RcWork.Right, Y: info.RcWork.Bottom}
	}
	x, y := panelOrigin(info.RcWork, pt, bounds.Right-bounds.Left, bounds.Bottom-bounds.Top, int32(12*dpi/96))
	procSetWindowPos.Call(hwnd, 0, uintptr(x), uintptr(y), 0, 0, swpNoSize|swpNoZOrder|swpNoActivate)
}

func panelOrigin(work winRect, pointer trayPoint, width, height, margin int32) (int32, int32) {
	x := work.Right - width - margin
	if pointer.X < (work.Left+work.Right)/2 {
		x = work.Left + margin
	}
	y := work.Bottom - height - margin
	if pointer.Y < (work.Top+work.Bottom)/2 {
		y = work.Top + margin
	}
	return max(x, work.Left), max(y, work.Top)
}
