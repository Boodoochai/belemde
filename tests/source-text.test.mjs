import test from "node:test";
import assert from "node:assert/strict";
import { undo, redo } from "@codemirror/commands";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";
const dom = createDom();
const { CodeEditor } = await frontend("editor"),
  { replaceSource } = await frontend("source-text"),
  model = await frontend("model");
function setup(source) {
  const root = document.createElement("div");
  document.body.append(root);
  const doc = model.newDocument("python");
  doc.text = source;
  const editor = new CodeEditor(
    root,
    doc,
    model.defaults(),
    false,
    (t) => (doc.text = t),
    () => {},
  );
  return {
    doc,
    editor,
    close() {
      editor.destroy();
      root.remove();
    },
  };
}
for (const [from, to] of [
  ["\n", "\r\n"],
  ["\r\n", "\n"],
]) {
  test(`source restoration changes ${JSON.stringify(from)} to ${JSON.stringify(to)} and Undo/Redo restores both text and line model`, () => {
    const original = `first${from}second${from}`,
      restored = `новый 🐍${to}tail${to}`,
      h = setup(original);
    try {
      replaceSource(h.editor.view, restored);
      assert.equal(h.doc.text, restored);
      assert.equal(h.editor.view.state.doc.lines, 3);
      assert.equal(h.editor.view.state.doc.line(1).text, "новый 🐍");
      assert.equal(h.editor.view.state.lineBreak, to);
      assert.ok(undo(h.editor.view));
      assert.equal(h.doc.text, original);
      assert.equal(h.editor.view.state.lineBreak, from);
      assert.ok(redo(h.editor.view));
      assert.equal(h.doc.text, restored);
      assert.equal(h.editor.view.state.lineBreak, to);
    } finally {
      h.close();
    }
  });
}
test("restoring only the line endings notifies the document model and stays undoable", () => {
  const h = setup("one\ntwo\n");
  try {
    replaceSource(h.editor.view, "one\r\ntwo\r\n");
    assert.equal(h.doc.text, "one\r\ntwo\r\n");
    assert.ok(undo(h.editor.view));
    assert.equal(h.doc.text, "one\ntwo\n");
    assert.ok(redo(h.editor.view));
    assert.equal(h.doc.text, "one\r\ntwo\r\n");
  } finally {
    h.close();
  }
});
test("restoration cannot merge into preceding or following typing", () => {
  const h = setup("old\n");
  try {
    h.editor.view.dispatch({
      changes: { from: 0, insert: "a" },
      userEvent: "input.type",
    });
    replaceSource(h.editor.view, "restored\r\n");
    h.editor.view.dispatch({
      changes: { from: 0, insert: "b" },
      userEvent: "input.type",
    });
    assert.ok(undo(h.editor.view));
    assert.equal(h.doc.text, "restored\r\n");
    assert.ok(undo(h.editor.view));
    assert.equal(h.doc.text, "aold\n");
    assert.ok(undo(h.editor.view));
    assert.equal(h.doc.text, "old\n");
  } finally {
    h.close();
  }
});
test("restoration respects the debugger's source lock", () => {
  const h = setup("unchanged\n");
  try {
    h.editor.debugState(true);
    assert.throws(
      () => replaceSource(h.editor.view, "replacement\r\n"),
      /зафиксирован/,
    );
    assert.equal(h.doc.text, "unchanged\n");
    assert.equal(undo(h.editor.view), false);
  } finally {
    h.close();
  }
});
test("pasting LF text into a CRLF file creates real editor lines", () => {
  const h = setup("first\r\n");
  try {
    h.editor.focus();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "one\ntwo\n", files: [] },
    });
    h.editor.view.contentDOM.dispatchEvent(paste);
    assert.ok(paste.defaultPrevented);
    assert.equal(h.editor.view.state.doc.lines, 4);
    assert.equal(h.editor.view.state.doc.line(1).text, "one");
    assert.equal(h.editor.view.state.doc.line(2).text, "two");
    assert.ok(h.doc.text.includes("one\r\ntwo\r\n"));
  } finally {
    h.close();
  }
});
test.after(() => dom.happyDOM.abort());
