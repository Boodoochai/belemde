import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";
import { undo, redo } from "@codemirror/commands";
const dom = createDom();
const { formatCode } = await frontend("formatting"),
  { CodeEditor } = await frontend("editor"),
  model = await frontend("model");
const python =
  process.env.BELEMDE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const formatter = fileURLToPath(
  new URL("../language-tools/windows-x64/python-format/format.py", import.meta.url),
);
function actual(source) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      python,
      ["-I", "-B", formatter],
      { encoding: "utf8", windowsHide: true, timeout: 7000 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end(source);
  }).then(JSON.parse);
}
function editor(source) {
  const doc = model.newDocument("python");
  doc.text = source;
  const parent = document.createElement("div");
  document.body.append(parent);
  const e = new CodeEditor(
    parent,
    doc,
    model.defaults(),
    false,
    (text) => (doc.text = text),
    () => {},
  );
  return {
    e,
    doc,
    close() {
      e.destroy();
      parent.remove();
    },
  };
}
test("real Python formatter preserves comments, strings, Unicode and CRLF, with one undo step", async () => {
  const source = '# комментарий 😀\r\ntext="😀"\r\nx=1+2\r\nprint( x )\r\n',
    h = editor(source);
  try {
    const result = await formatCode(
      h.e.view,
      "python",
      { executable: python, arguments: [] },
      { invoke: (_, args) => actual(args.source) },
    );
    assert.equal(result, "formatted");
    assert.match(h.doc.text, /x = 1 \+ 2/);
    assert.match(h.doc.text, /# комментарий 😀/);
    assert.ok(h.doc.text.includes("\r\n"));
    assert.equal((await actual(h.e.view.state.doc.toString())).edits.length, 0);
    assert.equal(undo(h.e.view), true);
    assert.equal(h.doc.text, source);
    assert.equal(redo(h.e.view), true);
  } finally {
    h.close();
  }
});
test("late formatting cannot overwrite a newly edited buffer", async () => {
  const h = editor("x=1\n");
  let resolve;
  try {
    const pending = formatCode(
      h.e.view,
      "python",
      { executable: python, arguments: [] },
      { invoke: () => new Promise((r) => (resolve = r)) },
    );
    h.e.view.dispatch({
      changes: {
        from: 0,
        to: h.e.view.state.doc.length,
        insert: "new_value = 2\n",
      },
    });
    resolve(actual("x=1\n"));
    assert.equal(await pending, "stale");
    assert.equal(h.doc.text, "new_value = 2\n");
  } finally {
    h.close();
  }
});
test("malformed formatter edits fail atomically without altering source or undo history", async () => {
  const h = editor("x=1\n");
  try {
    await assert.rejects(
      () =>
        formatCode(
          h.e.view,
          "python",
          { executable: python, arguments: [] },
          {
            invoke: async () => ({
              text: "broken",
              edits: [{ from: 999, to: 1000, insert: "bad" }],
            }),
          },
        ),
      /диапазон/,
    );
    assert.equal(h.doc.text, "x=1\n");
    assert.equal(undo(h.e.view), false);
  } finally {
    h.close();
  }
});
test("formatting started before Debug cannot edit its locked source snapshot", async () => {
  const h = editor("x=1\n");
  let resolve;
  try {
    const pending = formatCode(
      h.e.view,
      "python",
      { executable: python, arguments: [] },
      { invoke: () => new Promise((r) => (resolve = r)) },
    );
    h.e.debugState(true);
    resolve(actual("x=1\n"));
    assert.equal(await pending, "stale");
    assert.equal(h.doc.text, "x=1\n");
    assert.equal(undo(h.e.view), false);
  } finally {
    h.close();
  }
});
test.after(async () => {
  await dom.happyDOM.abort();
  dom.close();
});
