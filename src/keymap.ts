export const shortcutDefaults: Record<string, string> = {
  run: "F5", stop: "Shift+F5", "run-one": "Ctrl+Enter", "add-test": "Ctrl+Shift+Enter",
  debug: "F6", breakpoint: "F9", "debug-next": "F10", "debug-stepIn": "F11", "debug-stepOut": "Shift+F11",
  new: "Ctrl+N", open: "Ctrl+O", save: "Ctrl+S", "save-as": "Ctrl+Shift+S",
  "copy-source": "Ctrl+Shift+C", print: "Ctrl+P", palette: "Ctrl+Shift+P",
  "toggle-panel": "Ctrl+J", settings: "Ctrl+,", restore: "Ctrl+Shift+T", format: "Shift+Alt+F",
  "code-rename": "F2", "code-definition": "F12",
};
const reserved = new Set(["Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Y", "Ctrl+X", "Ctrl+C", "Ctrl+V", "Ctrl+A",
  "Ctrl+F", "Ctrl+H", "Ctrl+G", "Ctrl+Space", "Ctrl+Shift+Space", "Alt+F4"]);

export function shortcut(event: KeyboardEvent) {
  const code = event.code;
  const key = /^(?:Key[A-Z]|Digit[0-9])$/.test(code) ? code.replace(/^(?:Key|Digit)/, "") :
    event.key.length === 1 ? event.key.toUpperCase() : event.key;
  if (!/^(?:[A-Z0-9,]|F(?:[1-9]|1[0-2])|Enter)$/.test(key)) return "";
  if (!event.ctrlKey && !event.metaKey && !event.altKey && !key.startsWith("F")) return "";
  return [event.ctrlKey || event.metaKey ? "Ctrl" : "", event.shiftKey ? "Shift" : "", event.altKey ? "Alt" : "", key]
    .filter(Boolean).join("+");
}

export function validKeymap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const overrides = value as Record<string, string>;
  return Object.entries(overrides).every(([command, keys]) => Object.hasOwn(shortcutDefaults, command) &&
      typeof keys === "string" && /^(?:Ctrl\+)?(?:Shift\+)?(?:Alt\+)?(?:[A-Z0-9,]|F(?:[1-9]|1[0-2])|Enter)$/.test(keys) &&
      (/^(?:F\d|Shift\+F\d)/.test(keys) || /(?:Ctrl|Alt)\+/.test(keys)) && !reserved.has(keys)) &&
    new Set(Object.values({ ...shortcutDefaults, ...overrides })).size === Object.keys(shortcutDefaults).length;
}
