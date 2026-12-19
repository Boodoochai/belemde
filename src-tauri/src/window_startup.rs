use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Mutex},
};
use tauri::{window::Color, Theme, Window};

#[derive(Clone, Copy, Deserialize, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Normal,
    #[serde(alias = "fullscreen")]
    Maximized,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Scheme {
    Light,
    Dark,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Appearance {
    scheme: Scheme,
    follow_system: bool,
    surface: [u8; 3],
    text: [u8; 3],
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            scheme: Scheme::Dark,
            follow_system: true,
            surface: [20, 28, 43],
            text: [200, 211, 227],
        }
    }
}

impl Appearance {
    pub fn new(
        theme: &str,
        follow_system: bool,
        surface: &str,
        text: &str,
    ) -> Result<Self, String> {
        let scheme = match theme {
            "dark" => Scheme::Dark,
            "light" => Scheme::Light,
            _ => return Err("Неизвестная тема".into()),
        };
        let rgb = |hex: &str| -> Result<[u8; 3], String> {
            let value = hex
                .strip_prefix('#')
                .filter(|s| s.len() == 6)
                .and_then(|s| u32::from_str_radix(s, 16).ok())
                .ok_or("Некорректный цвет темы")?;
            let [_, r, g, b] = value.to_be_bytes();
            Ok([r, g, b])
        };
        Ok(Self {
            scheme,
            follow_system,
            surface: rgb(surface)?,
            text: rgb(text)?,
        })
    }

    pub fn theme(&self) -> Option<Theme> {
        (!self.follow_system).then_some(match self.scheme {
            Scheme::Light => Theme::Light,
            Scheme::Dark => Theme::Dark,
        })
    }

    pub fn color(&self) -> Color {
        let [r, g, b] = self.surface;
        Color(r, g, b, 255)
    }

    pub fn webview_background(&self) -> String {
        let [r, g, b] = self.surface;
        format!("FF{r:02X}{g:02X}{b:02X}")
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(default)]
pub struct Preferences {
    pub mode: Mode,
    pub normal_size: [u32; 2],
    pub appearance: Appearance,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            mode: Mode::Maximized,
            normal_size: [1280, 820],
            appearance: Appearance::default(),
        }
    }
}

impl Preferences {
    fn decode(bytes: &[u8]) -> Self {
        serde_json::from_slice(bytes).unwrap_or_default()
    }

    pub fn sizes(&self, monitor: Option<tauri::Monitor>) -> ([f64; 2], [f64; 2]) {
        let work_area = monitor.map(|monitor| {
            let area = monitor.work_area().size.to_logical::<f64>(monitor.scale_factor());
            [area.width, area.height]
        });
        self.fit_sizes(work_area)
    }

    fn fit_sizes(&self, work_area: Option<[f64; 2]>) -> ([f64; 2], [f64; 2]) {
        // The work area already excludes the taskbar. Leave space for the window frame.
        let available = work_area
            .map(|[width, height]| [(width - 24.0).max(1.0), (height - 48.0).max(1.0)])
            .unwrap_or([16384.0, 16384.0]);
        let minimum = [available[0].min(900.0), available[1].min(600.0)];
        let size = std::array::from_fn(|i| f64::from(self.normal_size[i]).clamp(minimum[i], available[i]));
        (size, minimum)
    }
}

pub struct Startup {
    pub ready: AtomicBool,
    path: PathBuf,
    preferences: Mutex<Preferences>,
}

impl Startup {
    pub fn load(data: &Path) -> (Self, Preferences) {
        let path = data.join("window.json");
        let mut bytes = Vec::new();
        let preferences = if File::open(&path)
            .and_then(|file| file.take(4097).read_to_end(&mut bytes))
            .is_ok_and(|size| size <= 4096)
        {
            Preferences::decode(&bytes)
        } else {
            Preferences::default()
        };
        (
            Self {
                ready: AtomicBool::new(false),
                path,
                preferences: Mutex::new(preferences),
            },
            preferences,
        )
    }

    pub fn appearance(&self, appearance: Appearance) {
        if let Ok(mut preferences) = self.preferences.lock() {
            preferences.appearance = appearance;
        }
    }

    pub fn save(&self, window: &Window) {
        // Tauri window queries can wait for the UI thread, which also handles theme changes.
        let mut mode = None;
        let mut normal_size = None;
        if let (Ok(maximized), Ok(minimized)) = (window.is_maximized(), window.is_minimized()) {
            let current = if maximized || (minimized && restore_to_maximized(window)) {
                Mode::Maximized
            } else {
                Mode::Normal
            };
            mode = Some(current);
            if current == Mode::Normal && !minimized {
                if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
                    let logical = size.to_logical::<u32>(scale);
                    normal_size = Some([logical.width, logical.height]);
                }
            }
        }
        let Ok(mut preferences) = self.preferences.lock() else {
            return;
        };
        if let Some(mode) = mode {
            preferences.mode = mode;
        }
        if let Some(size) = normal_size {
            preferences.normal_size = size;
        }
        if let Ok(bytes) = serde_json::to_vec(&*preferences) {
            let _ = sport_ide_core::storage::atomic_write(&self.path, &bytes);
        }
    }
}

fn restore_to_maximized(window: &Window) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowPlacement, WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
    };
    let Ok(handle) = window.hwnd() else {
        return false;
    };
    let mut placement: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
    placement.length = std::mem::size_of_val(&placement) as u32;
    (unsafe { GetWindowPlacement(handle.0 as _, &mut placement) != 0 })
        && placement.flags & WPF_RESTORETOMAXIMIZED != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "custom-protocol")]
    #[test]
    fn bundled_startup_allows_codemirror_generated_styles() {
        let app = tauri::test::mock_builder()
            .build(tauri::generate_context!())
            .unwrap();
        let page = app
            .asset_resolver()
            .get_for_scheme("index.html".into(), false)
            .expect("embedded startup page");
        let policy = page.csp_header.expect("startup CSP response header");
        let style_sources = policy
            .split(';')
            .find_map(|directive| directive.trim().strip_prefix("style-src "))
            .expect("style-src directive");
        // CSP ignores 'unsafe-inline' if the same directive also has a nonce or hash.
        assert!(
            style_sources
                .split_whitespace()
                .any(|source| source == "'unsafe-inline'")
                && !style_sources.split_whitespace().any(|source| {
                    source.starts_with("'nonce-") || source.starts_with("'sha")
                }),
            "CodeMirror styles would be blocked by style-src {style_sources}"
        );
    }

    #[test]
    fn old_profiles_and_damaged_window_preferences_start_maximized() {
        for bytes in [b"".as_slice(), b"{}", b"{\"mode\":\"unknown\"}"] {
            let preferences = Preferences::decode(bytes);
            assert_eq!(preferences.mode, Mode::Maximized);
            assert_eq!(preferences.appearance.webview_background(), "FF141C2B");
        }
    }

    #[test]
    fn restores_each_window_mode_and_an_opaque_custom_palette() {
        for mode in [Mode::Normal, Mode::Maximized] {
            let preferences = Preferences {
                mode,
                normal_size: [1120, 740],
                appearance: Appearance::new("dark", false, "#172535", "#d3e0ef").unwrap(),
            };
            let restored = Preferences::decode(&serde_json::to_vec(&preferences).unwrap());
            assert_eq!(restored.mode, mode);
            assert_eq!(restored.sizes(None), ([1120.0, 740.0], [900.0, 600.0]));
            assert_eq!(restored.appearance.webview_background(), "FF172535");
        }
    }

    #[test]
    fn fullscreen_profiles_restore_as_standard_maximized_windows() {
        let preferences = Preferences::decode(br#"{"mode":"fullscreen","normal_size":[1120,740]}"#);
        assert_eq!(preferences.mode, Mode::Maximized);
        assert_eq!(preferences.normal_size, [1120, 740]);
        assert_eq!(serde_json::to_value(preferences).unwrap()["mode"], "maximized");
    }

    #[test]
    fn saved_size_and_minimum_fit_the_work_area_at_high_dpi() {
        let preferences = Preferences { normal_size: [1400, 1000], ..Preferences::default() };
        // 1366×720 physical work area with 150% display scaling.
        let area = [1366.0 / 1.5, 720.0 / 1.5];
        let (size, minimum) = preferences.fit_sizes(Some(area));
        assert_eq!(size, [area[0] - 24.0, 432.0]);
        assert_eq!(size, minimum);
        assert_eq!(preferences.fit_sizes(Some([1920.0, 1040.0])), ([1400.0, 992.0], [900.0, 600.0]));
    }
}
