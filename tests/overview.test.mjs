import test from "node:test";
import assert from "node:assert/strict";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { setDiagnostics } from "@codemirror/lint";
const dom = createDom();
const { selectedLines, diagnosticLines, overview } = await frontend("overview");
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
test("selected text matches literal whole words including Unicode and distant lines", () => {
  const text = "foo foobar _foo foo_\nfoo\n" + "other\n".repeat(1000) + "foo";
  let state = EditorState.create({
    doc: text,
    selection: { anchor: 0, head: 3 },
  });
  assert.deepEqual(
    selectedLines(state).map((m) => m.line),
    [1, 1003], // Adjacent lines coalesce into the same ruler pixel bucket.
  );
  const unicode = "число числовой\nчисло\n𝒙 𝒙a 𝒙";
  state = EditorState.create({
    doc: unicode,
    selection: { anchor: 0, head: 5 },
  });
  assert.deepEqual(
    selectedLines(state).map((m) => m.line),
    [1, 2],
  );
  const from = unicode.indexOf("𝒙");
  state = state.update({ selection: { anchor: from, head: from + 2 } }).state;
  assert.equal(selectedLines(state).length, 1);
  state = state.update({ selection: { anchor: 0 } }).state;
  assert.deepEqual(selectedLines(state), []);
  const dotted = "std::sort std::sorter\nstd::sort";
  state = EditorState.create({
    doc: dotted,
    selection: { anchor: 0, head: 9 },
  });
  assert.deepEqual(
    selectedLines(state).map((m) => m.line),
    [1, 2],
  );
});
test("diagnostic ruler keeps errors and warnings and excludes informational diagnostics", () => {
  let state = EditorState.create({ doc: "one\ntwo\nthree" });
  state = state.update(
    setDiagnostics(state, [
      { from: 0, to: 3, severity: "warning", message: "warn" },
      { from: 4, to: 7, severity: "error", message: "error" },
      { from: 8, to: 10, severity: "info", message: "info" },
    ]),
  ).state;
  assert.deepEqual(
    diagnosticLines(state).map((m) => [m.line, m.severity]),
    [
      [1, "warning"],
      [2, "error"],
    ],
  );
});
test("ruler renders both lanes, jumps to a matching word, and clears with the selection", async () => {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: "foo\nother\nfoo",
      selection: { anchor: 0, head: 3 },
      extensions: overview,
    }),
  });
  try {
    view.dispatch(
      setDiagnostics(view.state, [
        { from: 4, to: 9, severity: "warning", message: "warning here" },
      ]),
    );
    await tick(150);
    assert.equal(parent.querySelectorAll(".overview-mark.match").length, 2);
    assert.equal(parent.querySelectorAll(".overview-mark.warning").length, 1);
    parent.querySelectorAll(".overview-mark.match")[1].click();
    await tick(120);
    assert.equal(
      view.state.sliceDoc(
        view.state.selection.main.from,
        view.state.selection.main.to,
      ),
      "foo",
    );
    assert.equal(view.state.selection.main.from, 10);
    view.dispatch({ selection: { anchor: 4 } });
    await tick(120);
    assert.equal(parent.querySelectorAll(".overview-mark.match").length, 0);
  } finally {
    view.destroy();
    parent.remove();
  }
});
test.after(async () => {
  await dom.happyDOM.abort();
  dom.close();
});
