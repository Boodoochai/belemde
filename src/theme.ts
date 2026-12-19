export const syntaxColorLabels = {
  keyword: "Ключевые слова",
  function: "Функции и методы",
  constructorName: "Конструкторы",
  type: "Типы и классы",
  literal: "Числа и константы",
  string: "Строки",
  property: "Поля и свойства",
  comment: "Комментарии",
};
export const themeColorLabels = {
  surface: "Фон",
  text: "Текст",
  accent: "Акцент",
  selection: "Выделение",
  ...syntaxColorLabels,
};
type Color = keyof typeof themeColorLabels;
type Colors = Record<Color, string>;
export type ThemeMode = "light" | "dark";
export const themeColors = Object.keys(themeColorLabels) as Color[];

const light: Colors = {
  surface: "#f9fbff", text: "#223047", accent: "#2458af", selection: "#dbe8fc",
  keyword: "#6435a4", function: "#1546b5", constructorName: "#9d306e", type: "#00685c",
  literal: "#3d495a", string: "#365a13", property: "#2c2d7b", comment: "#55616f",
};
const dark: Colors = {
  surface: "#141c2b", text: "#c8d3e3", accent: "#90baff", selection: "#263c5a",
  keyword: "#cb9dff", function: "#8bb4ff", constructorName: "#f495cb", type: "#5be0cc",
  literal: "#fcfdff", string: "#a9db86", property: "#c2b4d2", comment: "#a2adbb",
};
export const themePresets = {
  blue: { label: "Синяя", light, dark },
  teal: {
    label: "Бирюзовая",
    light: { ...light, surface: "#f5fbfa", accent: "#14675f", selection: "#d5ece6" },
    dark: { ...dark, surface: "#112421", accent: "#85dacf", selection: "#26433f" },
  },
  violet: {
    label: "Лавандовая",
    light: { ...light, surface: "#faf8ff", accent: "#61469a", selection: "#e8dff7" },
    dark: { ...dark, surface: "#201a2c", accent: "#c8a9fa", selection: "#403450" },
  },
  graphite: {
    label: "Графит",
    light: {
      ...light, surface: "#fbfbfb", text: "#26262c", accent: "#385578", selection: "#e4e8f0",
      keyword: "#653888", function: "#1649a1", type: "#08635e", literal: "#434c58",
      string: "#395e17", comment: "#5b616a",
    },
    dark: {
      ...dark, surface: "#26272a", text: "#c9cbd0", accent: "#9dbcec", selection: "#373d4b",
      keyword: "#c69bfa", function: "#83b8ff", type: "#65d9cb", literal: "#fcfcfe",
      string: "#a8d486", comment: "#a5abb3",
    },
  },
  polar: {
    label: "Полярная",
    light: {
      ...light, surface: "#eef4f9", accent: "#305678", selection: "#dce9f2",
      keyword: "#5e37a0", function: "#205098", type: "#006560", literal: "#414d5e",
      string: "#375d17", comment: "#52616e",
    },
    dark: {
      ...dark, surface: "#1d2938", accent: "#93c7ea", selection: "#2c4055",
      keyword: "#c4a2fd", function: "#87bdff", type: "#67e2d6", literal: "#fbfcff",
      string: "#a9d987", comment: "#a4b1c2",
    },
  },
};
export type ThemePreset = keyof typeof themePresets;
export type ThemePalette = {
  preset: ThemePreset;
  light?: Partial<Colors>;
  dark?: Partial<Colors>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isHex = (value: unknown) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value);

export function validPalette(value: unknown): value is ThemePalette {
  if (!isRecord(value) || typeof value.preset !== "string" || !Object.hasOwn(themePresets, value.preset))
    return false;
  return Object.entries(value).every(([key, colors]) => key === "preset" ||
    ((key === "light" || key === "dark") && isRecord(colors) &&
      Object.entries(colors).every(([color, hex]) => Object.hasOwn(themeColorLabels, color) && isHex(hex))));
}

export function paletteColors(palette: ThemePalette | undefined, mode: ThemeMode): Colors {
  return { ...themePresets[palette?.preset ?? "blue"][mode], ...palette?.[mode] };
}

function channels(hex: string) {
  return [1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16));
}

function blend(base: string, tint: string, amount: number) {
  const other = channels(tint);
  return "#" + channels(base).map((value, index) =>
    Math.round(value * (1 - amount) + other[index] * amount).toString(16).padStart(2, "0"),
  ).join("");
}

function luminance(color: string) {
  const linear = channels(color).map(value => value / 255).map(value =>
    value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4,
  );
  return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
}

const statusColors = {
  success: { light: "#17683b", dark: "#83dfa4" },
  warning: { light: "#775600", dark: "#f1cd60" },
  danger: { light: "#a52c35", dark: "#ffaba9" },
};

function statusColor(surface: string, mode: ThemeMode, colors: Record<ThemeMode, string>) {
  const contrast = (color: string, background: string) => {
    const [low, high] = [luminance(color), luminance(background)].sort((a, b) => a - b);
    return (high + .05) / (low + .05);
  };
  const shades = [colors[mode], colors[mode === "light" ? "dark" : "light"]];
  for (const shade of shades) {
    if (contrast(shade, blend(surface, shade, .14)) >= 4.5) return shade;
  }
  const toward = luminance(surface) > .179 ? "#000000" : "#ffffff";
  const base = toward === "#000000" ? colors.light : colors.dark;
  for (const amount of [.25, .5, .75, 1]) {
    const shade = blend(base, toward, amount);
    if (contrast(shade, blend(surface, shade, .08)) >= 4.5) return shade;
  }
  return toward;
}

export function applyPalette(element: HTMLElement, palette: ThemePalette | undefined, mode: ThemeMode) {
  const colors = paletteColors(palette, mode);
  const { surface, text, accent, selection } = colors;
  const success = statusColor(surface, mode, statusColors.success);
  const warning = statusColor(surface, mode, statusColors.warning);
  const danger = statusColor(surface, mode, statusColors.danger);
  const variables = {
    surface, text, accent, selection,
    "surface-2": blend(surface, text, .035),
    "surface-3": blend(surface, text, .085),
    muted: blend(text, surface, .25),
    border: blend(surface, text, .17),
    "accent-hover": blend(accent, text, .15),
    "accent-soft": blend(surface, accent, .14),
    "on-accent": luminance(accent) > .179 ? "#000000" : "#ffffff",
    success, danger, warning,
    "success-soft": blend(surface, success, .1),
    "danger-soft": blend(surface, danger, .1),
    "warning-soft": blend(surface, warning, .1),
    // CodeMirror paints selection underneath the line text and its decorations.
    "editor-line": accent + "16",
    "editor-debug-line": warning + "25",
    "editor-mark": accent + "30",
    "editor-mark-current": accent + "54",
    "editor-invalid-mark": danger + "40",
  };
  for (const [name, value] of Object.entries(variables)) element.style.setProperty("--" + name, value);
  for (const name of Object.keys(syntaxColorLabels) as (keyof typeof syntaxColorLabels)[])
    element.style.setProperty("--syntax-" + name, colors[name]);
  return colors;
}
