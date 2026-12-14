//! Atlas's own pointer, drawn on screen while it works in the background.
//!
//! `uia.rs` presses buttons and fills fields without touching the person's mouse, which also means
//! nothing on screen shows where it is working. This is that "where": a small window holding an arrow
//! labelled Atlas, which glides to the control about to be used and hides again shortly after.
//!
//! It is a picture and nothing else. It is not a second mouse and sends no input. The window is
//! click-through (`WS_EX_TRANSPARENT`) and never activates. It is drawn only where the control can be
//! seen: if the person's own window covers that spot, there is no arrow floating over their work.
//!
//! No command reaches this module from the webview, and no action ever fails because of it: if the
//! window cannot be made or drawn, Atlas simply works without a visible pointer.

#![cfg(windows)]

use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW, GdiFlush,
    MonitorFromPoint, SelectObject, SetBkMode, SetTextColor, AC_SRC_ALPHA, AC_SRC_OVER,
    ANTIALIASED_QUALITY, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, CLIP_DEFAULT_PRECIS,
    DEFAULT_CHARSET, DIB_RGB_COLORS, DT_CENTER, DT_NOCLIP, DT_SINGLELINE, DT_VCENTER, FW_SEMIBOLD,
    MONITOR_DEFAULTTONEAREST, OUT_DEFAULT_PRECIS, TRANSPARENT,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetAncestor, GetWindowThreadProcessId,
    PeekMessageW, RegisterClassW, SetWindowPos, ShowWindow, UpdateLayeredWindow, WindowFromPoint,
    GA_ROOT, HWND_TOPMOST, MSG, PM_REMOVE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE,
    SW_SHOWNOACTIVATE, ULW_ALPHA, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
};

/// The bitmap's size and the arrow tip's place in it, at 96 DPI.
const WIDTH: f32 = 96.0;
const HEIGHT: f32 = 60.0;
const TIP: f32 = 16.0;
const FILL: (u8, u8, u8) = (124, 92, 255);
/// The arrow, as offsets from its tip.
const ARROW: [(f32, f32); 7] =
    [(0.0, 0.0), (0.0, 19.0), (4.6, 14.8), (7.8, 22.0), (11.2, 20.5), (8.0, 13.5), (14.0, 13.5)];

const GLIDE: Duration = Duration::from_millis(260);
const PRESS_SHOWN: Duration = Duration::from_millis(220);
const LINGER: Duration = Duration::from_millis(1800);
/// The longest an action waits for the pointer to arrive.
const WAIT: Duration = Duration::from_millis(900);

struct Show {
    /// The window being worked on, as a raw handle (`0` for none).
    over: isize,
    x: i32,
    y: i32,
    press: bool,
    arrived: Sender<()>,
}

/// Move the pointer to a screen position over `target`, and return once it has arrived. `press` adds
/// the ring that marks a click.
pub fn point_at(target: HWND, x: i32, y: i32, press: bool) {
    static THREAD: OnceLock<Option<Sender<Show>>> = OnceLock::new();
    let Some(tx) = THREAD.get_or_init(start) else { return };
    let (arrived, waiting) = channel();
    if tx.send(Show { over: target.0 as isize, x, y, press, arrived }).is_ok() {
        let _ = waiting.recv_timeout(WAIT);
    }
}

fn start() -> Option<Sender<Show>> {
    let (tx, rx) = channel::<Show>();
    std::thread::Builder::new()
        .name("atlas-cursor".into())
        .spawn(move || {
            // A window belongs to the thread that made it, so everything about it happens here.
            let Some(window) = create_window() else { return };
            let mut at: Option<(i32, i32)> = None;
            let mut hide_at: Option<Instant> = None;
            loop {
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(show) => {
                        show_at(window, &mut at, &show);
                        hide_at = Some(Instant::now() + LINGER);
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                if hide_at.is_some_and(|t| Instant::now() >= t) {
                    let _ = unsafe { ShowWindow(window, SW_HIDE) };
                    hide_at = None;
                }
                pump();
            }
        })
        .ok()?;
    Some(tx)
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn create_window() -> Option<HWND> {
    let class: PCWSTR = w!("AtlasAgentCursor");
    unsafe {
        let wc = WNDCLASSW { lpfnWndProc: Some(wndproc), lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            class,
            PCWSTR::null(),
            WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            None,
            None,
        )
        .ok()
    }
}

fn pump() {
    let mut msg = MSG::default();
    unsafe {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            DispatchMessageW(&msg);
        }
    }
}

fn scale_at(x: i32, y: i32) -> f32 {
    let (mut dx, mut dy) = (96u32, 96u32);
    unsafe {
        let monitor = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dx, &mut dy);
    }
    (dx as f32 / 96.0).clamp(1.0, 4.0)
}

/// Is the target app what the person sees at this spot? Compared by process, so the app's own menus
/// and pop-ups count. The arrow's own window is click-through and so is never the answer.
fn visible_at(target: isize, x: i32, y: i32) -> bool {
    if target == 0 {
        return true;
    }
    let owner = |window: HWND| {
        let mut id = 0u32;
        unsafe { GetWindowThreadProcessId(window, Some(&mut id)) };
        id
    };
    let there = unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) };
    !there.is_invalid() && owner(there) == owner(HWND(target as *mut _))
}

fn show_at(window: HWND, at: &mut Option<(i32, i32)>, show: &Show) {
    if !visible_at(show.over, show.x, show.y) {
        let _ = unsafe { ShowWindow(window, SW_HIDE) };
        let _ = show.arrived.send(());
        return;
    }
    let scale = scale_at(show.x, show.y);
    let tip = (TIP * scale).round() as i32;
    // The first appearance glides in from just below and to the right.
    let from = at.unwrap_or((show.x + 90, show.y + 70));
    if !paint(window, from.0 - tip, from.1 - tip, scale, false) {
        return;
    }
    unsafe {
        let _ = SetWindowPos(window, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        let _ = ShowWindow(window, SW_SHOWNOACTIVATE);
    }
    let began = Instant::now();
    loop {
        let t = (began.elapsed().as_secs_f32() / GLIDE.as_secs_f32()).min(1.0);
        let eased = 1.0 - (1.0 - t).powi(3);
        let x = from.0 + ((show.x - from.0) as f32 * eased).round() as i32;
        let y = from.1 + ((show.y - from.1) as f32 * eased).round() as i32;
        paint(window, x - tip, y - tip, scale, false);
        pump();
        if t >= 1.0 {
            break;
        }
        std::thread::sleep(Duration::from_millis(12));
    }
    *at = Some((show.x, show.y));
    if show.press {
        paint(window, show.x - tip, show.y - tip, scale, true);
    }
    let _ = show.arrived.send(());
    if show.press {
        std::thread::sleep(PRESS_SHOWN);
        paint(window, show.x - tip, show.y - tip, scale, false);
    }
}

/// Signed distance to the arrow's outline: negative inside.
fn arrow_distance(x: f32, y: f32) -> f32 {
    let mut inside = false;
    let mut nearest = f32::MAX;
    for i in 0..ARROW.len() {
        let (ax, ay) = ARROW[i];
        let (bx, by) = ARROW[(i + 1) % ARROW.len()];
        if (ay > y) != (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax) {
            inside = !inside;
        }
        let (ex, ey) = (bx - ax, by - ay);
        let t = (((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)).clamp(0.0, 1.0);
        nearest = nearest.min((x - ax - ex * t).hypot(y - ay - ey * t));
    }
    if inside {
        -nearest
    } else {
        nearest
    }
}

/// The arrow and, after a press, its ring: premultiplied BGRA, `0xAARRGGBB`, top row first.
fn draw_arrow(pixels: &mut [u32], width: usize, scale: f32, pressed: bool) {
    const SAMPLES: usize = 4;
    for (index, pixel) in pixels.iter_mut().enumerate() {
        let (px, py) = ((index % width) as f32, (index / width) as f32);
        let (mut r, mut g, mut b, mut covered) = (0u32, 0u32, 0u32, 0u32);
        for sample in 0..SAMPLES * SAMPLES {
            let x = (px + ((sample % SAMPLES) as f32 + 0.5) / SAMPLES as f32) / scale - TIP;
            let y = (py + ((sample / SAMPLES) as f32 + 0.5) / SAMPLES as f32) / scale - TIP;
            let d = arrow_distance(x, y);
            let colour = if d <= -1.4 {
                Some(FILL)
            } else if d <= 0.4 {
                Some((255, 255, 255))
            } else if pressed && (x.hypot(y) - 12.0).abs() <= 1.5 {
                Some(FILL)
            } else {
                None
            };
            if let Some((cr, cg, cb)) = colour {
                r += cr as u32;
                g += cg as u32;
                b += cb as u32;
                covered += 1;
            }
        }
        let n = (SAMPLES * SAMPLES) as u32;
        *pixel = ((covered * 255 / n) << 24) | ((r / n) << 16) | ((g / n) << 8) | (b / n);
    }
}

/// The name tag, in bitmap pixels.
fn label_box(scale: f32) -> RECT {
    let s = |v: f32| (v * scale).round() as i32;
    RECT { left: s(TIP + 13.0), top: s(TIP + 21.0), right: s(TIP + 57.0), bottom: s(TIP + 39.0) }
}

/// Draw the window's whole contents at a screen position. False if Windows would not.
fn paint(window: HWND, left: i32, top: i32, scale: f32, pressed: bool) -> bool {
    let (width, height) = ((WIDTH * scale).round() as i32, (HEIGHT * scale).round() as i32);
    unsafe {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return false;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative: rows run top to bottom.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        let Ok(bitmap) = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(dc);
            return false;
        };
        let old = SelectObject(dc, bitmap);
        let pixels = std::slice::from_raw_parts_mut(bits as *mut u32, (width * height) as usize);
        draw_arrow(pixels, width as usize, scale, pressed);
        draw_label(dc, pixels, width as usize, scale);

        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let done = UpdateLayeredWindow(
            window,
            None,
            Some(&POINT { x: left, y: top }),
            Some(&SIZE { cx: width, cy: height }),
            dc,
            Some(&POINT::default()),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        )
        .is_ok();
        SelectObject(dc, old);
        let _ = DeleteObject(bitmap);
        let _ = DeleteDC(dc);
        done
    }
}

unsafe fn draw_label(dc: windows::Win32::Graphics::Gdi::HDC, pixels: &mut [u32], width: usize, scale: f32) {
    let mut area = label_box(scale);
    let radius = (5.0 * scale) as i32;
    // Rounded corners: a pixel belongs to the tag if it is within `radius` of the box shrunk by it.
    let within = |x: i32, y: i32| {
        let cx = x.clamp(area.left + radius, area.right - 1 - radius);
        let cy = y.clamp(area.top + radius, area.bottom - 1 - radius);
        (x - cx).pow(2) + (y - cy).pow(2) <= radius * radius
    };
    let inside: Vec<usize> = (area.top..area.bottom)
        .flat_map(|y| (area.left..area.right).map(move |x| (x, y)))
        .filter(|&(x, y)| within(x, y))
        .map(|(x, y)| y as usize * width + x as usize)
        .filter(|&i| i < pixels.len())
        .collect();
    let fill = ((FILL.0 as u32) << 16) | ((FILL.1 as u32) << 8) | FILL.2 as u32;
    for &i in &inside {
        pixels[i] = 0xFF00_0000 | fill;
    }
    let font = CreateFontW(
        -(12.0 * scale) as i32,
        0,
        0,
        0,
        FW_SEMIBOLD.0 as i32,
        0,
        0,
        0,
        DEFAULT_CHARSET.0 as u32,
        OUT_DEFAULT_PRECIS.0 as u32,
        CLIP_DEFAULT_PRECIS.0 as u32,
        ANTIALIASED_QUALITY.0 as u32,
        0,
        w!("Segoe UI"),
    );
    let old = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, COLORREF(0x00FF_FFFF));
    let mut text: Vec<u16> = "Atlas".encode_utf16().collect();
    DrawTextW(dc, &mut text, &mut area, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOCLIP);
    let _ = GdiFlush();
    SelectObject(dc, old);
    let _ = DeleteObject(font);
    // GDI text clears the alpha of what it writes over, which would leave holes in the tag.
    for &i in &inside {
        pixels[i] |= 0xFF00_0000;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_arrow_is_opaque_inside_clear_outside_and_ringed_only_when_pressed() {
        let width = WIDTH as usize;
        let mut plain = vec![0u32; width * HEIGHT as usize];
        let mut pressed = plain.clone();
        draw_arrow(&mut plain, width, 1.0, false);
        draw_arrow(&mut pressed, width, 1.0, true);
        let at = |p: &[u32], x: f32, y: f32| p[(TIP + y) as usize * width + (TIP + x) as usize];
        assert_eq!(at(&plain, 3.0, 9.0) >> 24, 255, "inside the arrow");
        assert_eq!(at(&plain, -10.0, -10.0), 0, "away from it");
        assert_eq!(at(&plain, -12.0, 0.0), 0, "no ring");
        assert!(at(&pressed, -12.0, 0.0) >> 24 > 200, "a ring after a press");
    }

    /// Live, ignored by default (it needs a desktop): the pointer really appears on screen, and the
    /// person's cursor and window in front are left alone. `cargo test --lib agent_cursor -- --ignored`.
    #[test]
    #[ignore]
    fn the_pointer_appears_on_screen_without_taking_focus() {
        use windows::Win32::Graphics::Gdi::{GetDC, GetPixel, ReleaseDC};
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

        let front = unsafe { GetForegroundWindow() };
        let (x, y) = (300, 300);
        point_at(HWND::default(), x, y, false);
        std::thread::sleep(Duration::from_millis(100));
        let scale = scale_at(x, y);
        let seen = unsafe {
            let screen = GetDC(None);
            let c = GetPixel(screen, x + (3.0 * scale) as i32, y + (9.0 * scale) as i32);
            ReleaseDC(None, screen);
            c.0
        };
        assert_eq!(unsafe { GetForegroundWindow() }, front, "it must not take focus");
        let expected = (FILL.0 as u32) | ((FILL.1 as u32) << 8) | ((FILL.2 as u32) << 16);
        assert_eq!(seen, expected, "the arrow's colour is on screen (saw {seen:#08x})");
    }
}
