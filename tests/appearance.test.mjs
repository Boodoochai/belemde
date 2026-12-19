// Real CodeMirror state and CSS cascade in Happy DOM; no GUI or native input.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { EditorView } from "@codemirror/view";
import { forceParsing } from "@codemirror/language";
import { undo, redo } from "@codemirror/commands";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";
const dom = createDom();
const { CodeEditor } = await frontend("editor"),
  model = await frontend("model"),
  draft = await frontend("draft"),
  { applyPalette, paletteColors, themePresets } = await frontend("theme");
const style = document.createElement("style");
style.textContent = await readFile("src/style.css", "utf8");
document.head.append(style);
test("every theme keeps success green, warning yellow and danger red with readable tinted labels", () => {
  const sample = document.createElement("div");
  const rgb = hex => hex.slice(1).match(/../g).map(channel => Number.parseInt(channel, 16));
  const luminance = hex => rgb(hex).map(channel => channel / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    .reduce((value, channel, index) => value + channel * [.2126, .7152, .0722][index], 0);
  for (const preset of Object.keys(themePresets)) {
    for (const mode of ["light", "dark"]) {
      applyPalette(sample, { preset }, mode);
      for (const tone of ["success", "warning", "danger"]) {
        const color = sample.style.getPropertyValue("--" + tone);
        const background = sample.style.getPropertyValue("--" + tone + "-soft");
        const [low, high] = [luminance(color), luminance(background)].sort((a, b) => a - b);
        assert.ok((high + .05) / (low + .05) >= 4.5, `${preset} ${mode} ${tone}`);
        const [red, green, blue] = rgb(color);
        if (tone === "success") assert.ok(green > red && green > blue);
        if (tone === "warning") assert.ok(red > green && green > blue);
        if (tone === "danger") assert.ok(red > green && red > blue);
      }
    }
  }
});
function make(language, settings, dark, text = "abc") {
  const parent = document.createElement("div");
  document.body.append(parent);
  const doc = model.newDocument(language);
  doc.text = text;
  const editor = new CodeEditor(
    parent,
    doc,
    settings,
    dark,
    (text) => (doc.text = text),
    () => {},
  );
  return {
    editor,
    doc,
    cleanup() {
      editor.destroy();
      parent.remove();
    },
  };
}
test("legacy appearance remains valid, language themes reject malformed data and do not change execution identity", () => {
  const session = model.initialSession(),
    key = draft.programKey(session);
  assert.ok(model.validSettings(session.settings));
  for (const bad of [
    null,
    {},
    { cpp: "dark" },
    { cpp: "dark", python: "blue" },
    { cpp: "dark", python: "light", rust: "inherit" },
  ])
    assert.equal(
      model.validSettings({ ...session.settings, editor_themes: bad }),
      false,
    );
  session.settings.editor_themes = { cpp: "dark", python: "light" };
  assert.ok(model.validSettings(session.settings));
  assert.equal(draft.programKey(session), key);
});
test("two languages have independent CodeMirror dark facets, backgrounds and text colors under the opposite interface theme", () => {
  const settings = model.defaults();
  settings.editor_themes = { cpp: "dark", python: "light" };
  document.documentElement.dataset.theme = "light";
  document.documentElement.style.setProperty("--editor-font-size", "19px");
  const cpp = make("cpp", settings, false),
    py = make("python", settings, false);
  try {
    assert.equal(cpp.editor.view.state.facet(EditorView.darkTheme), true);
    assert.equal(py.editor.view.state.facet(EditorView.darkTheme), false);
    for (const theme of ["light", "dark"]) {
      document.documentElement.dataset.theme = theme;
      cpp.editor.configure(settings, theme === "dark");
      py.editor.configure(settings, theme === "dark");
      const c = getComputedStyle(cpp.editor.container),
        p = getComputedStyle(py.editor.container);
      assert.equal(c.getPropertyValue("--surface").trim(), paletteColors(undefined, "dark").surface);
      assert.equal(p.getPropertyValue("--surface").trim(), paletteColors(undefined, "light").surface);
      assert.equal(c.getPropertyValue("--text").trim(), paletteColors(undefined, "dark").text);
      assert.equal(p.getPropertyValue("--text").trim(), paletteColors(undefined, "light").text);
      assert.equal(
        document.documentElement.style.getPropertyValue("--editor-font-size"),
        "19px",
      );
    }
  } finally {
    cpp.cleanup();
    py.cleanup();
  }
});
test("a backwards selection ending inside the first line keeps that line's background translucent", () => {
  const settings = model.defaults();
  for (const dark of [false, true]) {
    const h = make("cpp", settings, dark, "first line\nsecond line");
    try {
      const { view } = h.editor;
      view.dispatch({ selection: { anchor: 17, head: 3 } });
      assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), "st line\nsecond");
      const first = view.contentDOM.querySelector(".cm-line");
      assert.ok(first.classList.contains("cm-activeLine"));
      const overlay = getComputedStyle(h.editor.container).getPropertyValue("--editor-line").trim();
      assert.match(overlay, /^#[\da-f]{8}$/i);
      assert.ok(Number.parseInt(overlay.slice(-2), 16) < 64);
      assert.ok(view.scrollDOM.querySelector(".cm-selectionLayer"));
    } finally {
      h.cleanup();
    }
  }
});
test("custom palettes apply separately to light and dark modes without changing the execution fingerprint", () => {
  const session = model.initialSession();
  const identity = draft.programKey(session);
  session.settings.palette = {
    preset: "polar",
    light: { surface: "#f0f4ff", type: "#00685c" },
    dark: { selection: "#284b70", function: "#a1c4fc" },
  };
  assert.ok(model.validSettings(session.settings));
  const h = make("python", session.settings, false);
  try {
    assert.equal(getComputedStyle(h.editor.container).getPropertyValue("--surface").trim(), "#f0f4ff");
    h.editor.configure(session.settings, true);
    assert.equal(getComputedStyle(h.editor.container).getPropertyValue("--selection").trim(), "#284b70");
    assert.equal(getComputedStyle(h.editor.container).getPropertyValue("--syntax-function").trim(), "#a1c4fc");
    assert.equal(
      getComputedStyle(h.editor.container).getPropertyValue("--syntax-type").trim(),
      paletteColors({ preset: "polar" }, "dark").type,
    );
    assert.equal(draft.programKey(session), identity);
  } finally {
    h.cleanup();
  }
  for (const invalid of [null, { preset: "unknown" }, { preset: "blue", dark: { accent: "red" } }, { preset: "blue", light: { unexpected: "#112233" } }]) {
    assert.equal(model.validSettings({ ...session.settings, palette: invalid }), false);
  }
});
test("the C++ and Python editors give functions, types and fields their own token classes", () => {
  const samples = [
    ["cpp", `struct Item { int points; int size(int step) const; };
int Item::size(int step) const { return points + step; }
template<class T> T read(T value) { return value; }
int score(const Item& item) { return item.size(2) + item.points + read<int>(4); }
// comment
`, {
      "code-definition": ["size", "score"],
      "code-function": ["size", "score", "read"],
      "code-type": ["int", "Item", "T"],
      "code-property": ["points"],
      "code-literal": ["2", "4"],
      "code-keyword": ["const", "return"],
      "code-comment": ["// comment"],
    }],
    ["python", `class Item:
    def size(self, step: int) -> float:
        return self.points + step

def score(rows: list[model.Item]) -> int:
    item: Item = rows[0]
    return item.size(2) + bonus("win")
`, {
      "code-definition": ["size", "score"],
      "code-function": ["size", "bonus"],
      "code-type": ["Item", "int", "float", "list"],
      "code-property": ["points"],
      "code-literal": ["0", "2"],
      "code-string": ['"win"'],
      "code-keyword": ["return"],
    }],
  ];
  for (const [language, source, expected] of samples) {
    const h = make(language, model.defaults(), true, source);
    try {
      assert.ok(forceParsing(h.editor.view, source.length, 1000));
      const content = h.editor.view.contentDOM;
      for (const [role, tokens] of Object.entries(expected)) {
        const actual = [...content.querySelectorAll("." + role)].map(node => node.textContent);
        for (const token of tokens) assert.ok(actual.includes(token), `${language} ${role} ${token}`);
      }
      assert.ok(content.querySelector(".code-function:not(.code-definition)"));
      assert.ok(![...content.querySelectorAll(".code-function,.code-type")].some(node => node.textContent === "points"));
      assert.ok(![...content.querySelectorAll(".code-type")].some(node => node.textContent === "step"));
    } finally {
      h.cleanup();
    }
  }
});
test("language changes and inherited system appearance preserve source, cursor and undo history", () => {
  const settings = model.defaults();
  settings.editor_themes = { cpp: "dark", python: "light" };
  const h = make("cpp", settings, false);
  try {
    h.editor.view.dispatch({
      changes: { from: 3, insert: "d" },
      selection: { anchor: 2 },
    });
    h.editor.setLanguage("python");
    assert.equal(h.editor.view.state.facet(EditorView.darkTheme), false);
    assert.equal(h.editor.view.state.selection.main.head, 2);
    assert.equal(h.doc.text, "abcd");
    settings.editor_themes.python = "inherit";
    h.editor.configure(settings, true);
    assert.equal(h.editor.view.state.facet(EditorView.darkTheme), true);
    h.editor.configure(settings, false);
    assert.equal(h.editor.view.state.facet(EditorView.darkTheme), false);
    assert.ok(undo(h.editor.view));
    assert.equal(h.doc.text, "abc");
    assert.ok(redo(h.editor.view));
    assert.equal(h.doc.text, "abcd");
  } finally {
    h.cleanup();
  }
});
test("constructors and nested brackets use separate marks without coloring brackets in strings", () => {
  const samples = [
    ["cpp", `struct Item {
    Item(int x) {}
    ~Item() {}
    int size() { return 1; }
};
Item::Item() {}
int main() {
    auto item = Item(4);
    auto ptr = new Item(4);
    std::vector<std::vector<int>> rows;
    if (1 < 2) return 0;
    return item.size() + f(a[0]);
    // ignore ([{}])
    char s[] = "([{}])";
}`, ["Item", "~Item"], 5],
    ["python", `class Item:
    def __init__(self):
        self.values = [1, 2]
    def __new__(cls, args):
        return super().__new__(cls)
    def size(self):
        return len(self.values)
item = Item()
print(f([item.size()]))
# ignore ([{}])
s = "([{}])"
`, ["__init__", "__new__", "Item"], 3],
  ];
  for (const [language, source, names, count] of samples) {
    const h = make(language, model.defaults(), true, source);
    try {
      const { view } = h.editor;
      assert.ok(forceParsing(view, source.length, 1000));
      const content = view.contentDOM;
      const constructors = Array.from(content.querySelectorAll(".code-constructor"), span => span.textContent);
      assert.equal(constructors.length, count, language);
      for (const name of names) assert.ok(constructors.includes(name), name);
      assert.ok(Array.from(content.querySelectorAll(".code-function"), span => span.textContent).includes("size"));
      assert.ok(content.querySelector(".code-bracket-2"), language);
      assert.ok(content.querySelector(".code-indent-guides"), language);
      assert.equal(content.querySelector(".code-string .code-bracket, .code-comment .code-bracket"), null);
      if (language === "cpp") {
        const angles = Array.from(content.querySelectorAll(".code-bracket"), span => span.textContent)
          .filter(text => text === "<" || text === ">");
        assert.deepEqual(angles, ["<", "<", ">", ">"]);
      }
      assert.notEqual(
        getComputedStyle(h.editor.container).getPropertyValue("--syntax-constructorName").trim(),
        getComputedStyle(h.editor.container).getPropertyValue("--syntax-function").trim(),
      );
    } finally {
      h.cleanup();
    }
  }
});
test.after(async () => {
  await dom.happyDOM.abort();
  dom.close();
});
