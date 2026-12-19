import test from "node:test";
import assert from "node:assert/strict";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";
const dom = createDom();
const { sanitizeDocumentation, uriKey, hoverCard, codeHover } =
    await frontend("intelligence"),
  { CodeEditor } = await frontend("editor"),
  model = await frontend("model");
const {
  startCompletion,
  currentCompletions,
  setSelectedCompletion,
  acceptCompletion,
  closeCompletion,
  completionStatus,
  insertBracket,
} = await import("@codemirror/autocomplete");
const { EditorView, runScopeHandlers } = await import("@codemirror/view");
const { LSPClient, LSPPlugin } = await import("@codemirror/lsp-client");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ghost = (view) => view.dom.querySelector(".cm-inline-completion")?.textContent ?? "";
const editorKey = (view, key, modifiers = {}) =>
  runScopeHandlers(view, new KeyboardEvent("keydown", { key, ...modifiers }), "editor");
async function connectionFixture() {
  const { Intelligence } = await frontend("intelligence");
  let receive;
  const calls = [],
    pending = [];
  const b = {
    async on(event, fn) {
      receive = fn;
      return () => {};
    },
    async invoke(command, args) {
      calls.push({ command, args });
      if (command === "lsp_available") return true;
      if (command === "lsp_start")
        return {
          server: `server-${pending.length}`,
          rootUri: "file:///C:/analysis/",
        };
      if (command === "lsp_document") {
        if (!pending.length) {
          await new Promise((resolve) => pending.push(resolve));
        }
        return `file:///C:/analysis/${args.documentId}.py`;
      }
      if (command === "lsp_send") {
        const m = JSON.parse(args.message);
        if (m.method === "initialize")
          queueMicrotask(() =>
            receive({
              event: "message",
              server: args.server,
              data: JSON.stringify({
                jsonrpc: "2.0",
                id: m.id,
                result: { capabilities: { textDocumentSync: 1 } },
              }),
            }),
          );
      }
    },
  };
  const doc = model.newDocument("python"),
    settings = model.defaults(),
    parent = document.createElement("div");
  settings.tools.python.executable = "C:\\tools\\python.exe";
  document.body.append(parent);
  const editor = new CodeEditor(
      parent,
      doc,
      settings,
      false,
      () => {},
      () => {},
    ),
    analysis = new Intelligence(
      b,
      () => {},
      async () => null,
    );
  return {
    calls,
    pending,
    doc,
    settings,
    editor,
    analysis,
    close() {
      analysis.dispose();
      editor.destroy();
      parent.remove();
    },
  };
}
test("disabling analysis during document registration cannot create a late live connection", async () => {
  const h = await connectionFixture();
  let active;
  try {
    active = h.analysis.activate(h.doc, h.editor, h.settings, null);
    await until(() => h.pending.length);
    await h.analysis.activate(
      h.doc,
      h.editor,
      { ...h.settings, intelligence: false },
      null,
    );
    h.pending[0]();
    await active;
    assert.equal(
      h.calls.filter(
        (c) =>
          c.command === "lsp_send" &&
          JSON.parse(c.args.message).method === "initialize",
      ).length,
      0,
    );
    assert.ok(
      h.calls.some(
        (c) => c.command === "lsp_stop" && c.args.server === "server-0",
      ),
    );
    assert.equal(LSPPlugin.get(h.editor.view), null);
  } finally {
    h.pending[0]?.();
    await active;
    h.close();
  }
});
test("changing tools replaces a pending analysis connection without waiting for the old registration", async () => {
  const h = await connectionFixture();
  let first, second;
  try {
    first = h.analysis.activate(h.doc, h.editor, h.settings, null);
    await until(() => h.pending.length);
    second = h.analysis.activate(
      h.doc,
      h.editor,
      {
        ...h.settings,
        tools: {
          ...h.settings.tools,
          python: { executable: "C:\\other\\python.exe", arguments: [] },
        },
      },
      null,
    );
    await second;
    assert.equal(h.calls.filter((c) => c.command === "lsp_start").length, 2);
    const plugin = LSPPlugin.get(h.editor.view);
    assert.ok(plugin);
    h.pending[0]();
    await first;
    assert.equal(LSPPlugin.get(h.editor.view), plugin);
    assert.ok(
      h.calls.some(
        (c) => c.command === "lsp_stop" && c.args.server === "server-0",
      ),
    );
  } finally {
    h.pending[0]?.();
    await Promise.allSettled([first, second]);
    h.close();
  }
});
async function until(fn, description = "Completion did not appear") {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await wait(20);
  }
  throw new Error(description);
}
test("documentation keeps formatting while removing active markup and navigation", () => {
  const html = sanitizeDocumentation(
    '<p onclick="bad()">Привет <strong>type</strong><code>x &lt; y</code><script>bad()</script><img src=x onerror=bad()><a href="javascript:bad()">link</a><iframe src=x></iframe></p><svg><script>bad()</script></svg>',
  );
  const host = document.createElement("div");
  host.innerHTML = html;
  assert.match(html, /<strong>type<\/strong>/);
  assert.match(host.textContent, /x < y/);
  assert.equal(host.querySelector("script,img,iframe,svg,a"), null);
  assert.equal(host.querySelector("[onclick],[href],[src]"), null);
});

async function hoverEditor(reply = () => null) {
  let receive;
  const client = new LSPClient({ sanitizeHTML: sanitizeDocumentation });
  client.connect({
    subscribe(handler) {
      receive = handler;
    },
    unsubscribe() {},
    send(text) {
      const message = JSON.parse(text);
      if (message.method === "initialize")
        queueMicrotask(() =>
          receive(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                capabilities: { hoverProvider: true, textDocumentSync: 1 },
              },
            }),
          ),
        );
      if (message.method === "textDocument/hover")
        Promise.resolve()
          .then(() => reply(message.params))
          .then(
            (result) =>
              receive(
                JSON.stringify({ jsonrpc: "2.0", id: message.id, result }),
              ),
            () =>
              receive(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: message.id,
                  error: { code: -32800, message: "cancelled" },
                }),
              ),
          );
    },
  });
  await client.initializing;
  const doc = model.newDocument("python");
  doc.text = "sum(1, 2)";
  const parent = document.createElement("div");
  document.body.append(parent);
  const editor = new CodeEditor(
    parent,
    doc,
    model.defaults(),
    false,
    () => {},
    () => {},
  );
  editor.setIntelligence(client.plugin("file:///C:/hover.py", "python"));
  return {
    editor,
    plugin: LSPPlugin.get(editor.view),
    close() {
      editor.destroy();
      client.disconnect();
      parent.remove();
    },
  };
}

test("hover card separates the declaration and safe formatted description", async () => {
  const h = await hoverEditor();
  try {
    const card = hoverCard(h.plugin, {
      kind: "markdown",
      value:
        "```python\ndef sum(a: int, b: int) -> int\n```\n\nСумма **двух** чисел.\n\n<img src=x onerror=bad()><script>bad()</script>",
    });
    assert.match(
      card.querySelector(".cm-hover-declaration").textContent,
      /def sum\(a: int, b: int\) -> int/,
    );
    assert.match(
      card.querySelector(".cm-hover-description").textContent,
      /Сумма двух чисел/,
    );
    assert.equal(card.querySelector("strong").textContent, "двух");
    assert.equal(card.querySelector("img,script,a,[src],[onerror]"), null);
    assert.equal(card.getAttribute("role"), "tooltip");
  } finally {
    h.close();
  }
});
test("hover handles legacy MarkedString, literal plaintext, absent docs and empty content", async () => {
  const h = await hoverEditor();
  try {
    const card = hoverCard(h.plugin, [
      { language: "cpp", value: "int sum(int a, int b);" },
      "Adds two numbers.",
    ]);
    assert.equal(
      card.querySelector(".cm-hover-declaration").textContent,
      "int sum(int a, int b);",
    );
    assert.match(
      card.querySelector(".cm-hover-description").textContent,
      /Adds two numbers/,
    );
    const plain = hoverCard(h.plugin, {
      kind: "plaintext",
      value: "<img src=x>\nNo markup",
    });
    assert.match(plain.textContent, /<img src=x>/);
    assert.equal(plain.querySelector("img"), null);
    const signature = hoverCard(h.plugin, {
      language: "python",
      value: "def sum(a, b)",
    });
    assert.equal(signature.querySelector(".cm-hover-description"), null);
    assert.equal(hoverCard(h.plugin, { kind: "markdown", value: "   " }), null);
    assert.equal(hoverCard(h.plugin, null), null);
  } finally {
    h.close();
  }
});
test("hover source ignores a late reply after an edit or detachment", async () => {
  for (const detach of [false, true]) {
    let resolve;
    const h = await hoverEditor(() => new Promise((r) => (resolve = r)));
    try {
      const pending = codeHover(h.editor.view, 1);
      await until(() => resolve);
      if (detach) h.editor.setIntelligence([]);
      else
        h.editor.view.dispatch({
          changes: { from: 0, insert: "different = " },
        });
      resolve({
        contents: { kind: "markdown", value: "```python\ndef sum(a, b)\n```" },
      });
      assert.equal(await pending, null);
    } finally {
      h.close();
    }
  }
});
test("hover source uses the server range and treats cancellation as no tooltip", async () => {
  const h = await hoverEditor(() => ({
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
    contents: { kind: "markdown", value: "```python\ndef sum(a, b)\n```" },
  }));
  try {
    const tip = await codeHover(h.editor.view, 1);
    assert.equal(tip.pos, 0);
    assert.equal(tip.end, 3);
    assert.match(tip.create(h.editor.view).dom.textContent, /def sum/);
    assert.equal(await codeHover(h.editor.view, 0, -1), null);
  } finally {
    h.close();
  }
  const failed = await hoverEditor(() => {
    throw new Error("stopped");
  });
  try {
    assert.equal(await codeHover(failed.editor.view, 1), null);
  } finally {
    failed.close();
  }
});
test("Windows URI identities agree across escaped drive letters, case, Unicode and spaces", () => {
  assert.equal(
    uriKey("file:///C:/Work/%D1%84%D0%B0%D0%B9%D0%BB%20%F0%9F%98%80.py"),
    uriKey("file:///c%3A/work/%D1%84%D0%B0%D0%B9%D0%BB%20%F0%9F%98%80.py"),
  );
  assert.notEqual(uriKey("file:///C:/a.py"), uriKey("file:///C:/b.py"));
  assert.equal(
    uriKey("https://example.com/Cased"),
    "https://example.com/Cased",
  );
});
test("basic document-word completion works without a server, and Tab acceptance has one undo step", async () => {
  const doc = model.newDocument("cpp");
  doc.text = "int customCounter = 0;\ncustomC";
  const parent = document.createElement("div");
  document.body.append(parent);
  const editor = new CodeEditor(
    parent,
    doc,
    model.defaults(),
    false,
    (text) => (doc.text = text),
    () => {},
  );
  try {
    const view = editor.view;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    startCompletion(view);
    await until(() =>
      currentCompletions(view.state).some((o) => o.label === "customCounter"),
    );
    view.dispatch({
      effects: setSelectedCompletion(
        currentCompletions(view.state).findIndex(
          (o) => o.label === "customCounter",
        ),
      ),
    });
    const before = doc.text;
    assert.equal(
      runScopeHandlers(
        view,
        new KeyboardEvent("keydown", { key: "Tab", code: "Tab" }),
        "editor",
      ),
      true,
    );
    assert.ok(doc.text.endsWith("customCounter"));
    const { undo } = await import("@codemirror/commands");
    assert.equal(undo(view), true);
    assert.equal(doc.text, before);
  } finally {
    editor.destroy();
    parent.remove();
  }
});
test("Enter keeps its newline behavior by default and can explicitly accept a completion", async () => {
  const doc = model.newDocument("python");
  doc.text = "customCounter = 0\ncustomC";
  const parent = document.createElement("div");
  document.body.append(parent);
  const settings = model.defaults();
  const editor = new CodeEditor(
    parent,
    doc,
    settings,
    false,
    (text) => (doc.text = text),
    () => {},
  );
  try {
    const view = editor.view;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    startCompletion(view);
    await until(() =>
      currentCompletions(view.state).some((o) => o.label === "customCounter"),
    );
    runScopeHandlers(
      view,
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter" }),
      "editor",
    );
    assert.ok(doc.text.endsWith("customC\n"));
    closeCompletion(view);
    settings.completion_enter = true;
    editor.configure(settings, false);
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: "customCounter = 0\ncustomC",
      },
    });
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    startCompletion(view);
    await until(() =>
      currentCompletions(view.state).some((o) => o.label === "customCounter"),
    );
    view.dispatch({
      effects: setSelectedCompletion(
        currentCompletions(view.state).findIndex(
          (o) => o.label === "customCounter",
        ),
      ),
    });
    runScopeHandlers(
      view,
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter" }),
      "editor",
    );
    assert.ok(doc.text.endsWith("customCounter"));
  } finally {
    editor.destroy();
    parent.remove();
  }
});
test("legacy settings remain valid and intelligence preferences reject invalid types", () => {
  const settings = model.defaults();
  delete settings.intelligence;
  delete settings.live_diagnostics;
  delete settings.completion_enter;
  delete settings.inline_completion;
  assert.equal(model.validSettings(settings), true);
  for (const key of [
    "intelligence",
    "live_diagnostics",
    "completion_enter",
    "inline_completion",
    "format_on_save",
  ]) {
    const bad = { ...settings, [key]: 1 };
    assert.equal(model.validSettings(bad), false);
  }
});
test("custom snippets complete without a server, link repeated fields, navigate with Tab and undo as one insertion", async () => {
  const settings = model.defaults();
  settings.snippets = {
    cpp: [
      {
        prefix: "dsu",
        description: "custom",
        body: "struct ${name} { ${name}(${size}); ${} };",
      },
    ],
    python: [],
  };
  const doc = model.newDocument("cpp");
  doc.text = "dsu";
  const parent = document.createElement("div");
  document.body.append(parent);
  const editor = new CodeEditor(
    parent,
    doc,
    settings,
    false,
    (text) => (doc.text = text),
    () => {},
  );
  try {
    const view = editor.view;
    view.dispatch({ selection: { anchor: 3 } });
    startCompletion(view);
    await until(() =>
      currentCompletions(view.state).some((c) => c.label === "dsu"),
    );
    view.dispatch({
      effects: setSelectedCompletion(
        currentCompletions(view.state).findIndex((c) => c.label === "dsu"),
      ),
    });
    assert.equal(acceptCompletion(view), true);
    assert.equal(
      view.state.sliceDoc(
        view.state.selection.main.from,
        view.state.selection.main.to,
      ),
      "name",
    );
    assert.equal(view.state.selection.ranges.length, 2);
    assert.equal(
      runScopeHandlers(
        view,
        new KeyboardEvent("keydown", { key: "Tab", code: "Tab" }),
        "editor",
      ),
      true,
    );
    assert.equal(
      view.state.sliceDoc(
        view.state.selection.main.from,
        view.state.selection.main.to,
      ),
      "size",
    );
    assert.equal(
      runScopeHandlers(
        view,
        new KeyboardEvent("keydown", {
          key: "Tab",
          code: "Tab",
          shiftKey: true,
        }),
        "editor",
      ),
      true,
    );
    const { undo } = await import("@codemirror/commands");
    assert.ok(undo(view));
    assert.equal(doc.text, "dsu");
  } finally {
    editor.destroy();
    parent.remove();
  }
});

test("updating a custom snippet reconfigures completion without changing text, selection or language isolation", async () => {
  const settings = model.defaults();
  settings.snippets = {
    cpp: [{ prefix: "hello", description: "", body: "cpp" }],
    python: [{ prefix: "hello", description: "", body: "python" }],
  };
  const doc = model.newDocument("cpp");
  doc.text = "hel";
  const parent = document.createElement("div");
  document.body.append(parent);
  const editor = new CodeEditor(
    parent,
    doc,
    settings,
    false,
    (text) => (doc.text = text),
    () => {},
  );
  try {
    const view = editor.view;
    view.dispatch({ selection: { anchor: 3 } });
    settings.snippets.cpp[0].body = "updated cpp";
    editor.configure(settings, true);
    assert.equal(doc.text, "hel");
    assert.equal(view.state.selection.main.head, 3);
    editor.setLanguage("python");
    startCompletion(view);
    await until(() =>
      currentCompletions(view.state).some((c) => c.label === "hello"),
    );
    view.dispatch({
      effects: setSelectedCompletion(
        currentCompletions(view.state).findIndex((c) => c.label === "hello"),
      ),
    });
    acceptCompletion(view);
    assert.equal(doc.text, "python");
  } finally {
    editor.destroy();
    parent.remove();
  }
});

async function withCompletionServer(language, source, testCompletion) {
  let receive;
  const requests = [], cancelled = [];
  const reply = (request, result) => receive(JSON.stringify({
    jsonrpc: "2.0", id: request.id, result,
  }));
  const client = new LSPClient();
  client.connect({
    subscribe: (f) => (receive = f),
    unsubscribe() {},
    send(text) {
      const m = JSON.parse(text);
      if (m.method === "initialize")
        queueMicrotask(() => reply(m, {
          capabilities: { completionProvider: { triggerCharacters: [".", ":"] }, textDocumentSync: 1 },
        }));
      if (m.method === "textDocument/completion") requests.push(m);
      if (m.method === "$/cancelRequest") cancelled.push(m.params.id);
    },
  });
  await client.initializing;
  const settings = model.defaults();
  settings.snippets = {
    cpp: [{ prefix: "dsu", description: "mine", body: "struct ${name} {};" }],
    python: [],
  };
  const doc = model.newDocument(language);
  doc.text = source;
  const parent = document.createElement("div");
  document.body.append(parent);
  const editor = new CodeEditor(
    parent,
    doc,
    settings,
    false,
    () => {},
    () => {},
  );
  try {
    editor.setIntelligence(client.plugin(`file:///C:/completion.${language === "cpp" ? "cpp" : "py"}`, language));
    const view = editor.view;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    await testCompletion({
      editor, settings, view, requests, cancelled, reply,
      options: () => currentCompletions(view.state),
      type(insert) {
        const from = view.state.selection.main.head;
        view.dispatch({
          changes: { from, insert },
          selection: { anchor: from + insert.length },
          userEvent: "input.type",
        });
      },
    });
  } finally {
    editor.destroy();
    client.disconnect();
    parent.remove();
  }
}

function inlineRange(from, to, line = 0) {
  return { start: { line, character: from }, end: { line, character: to } };
}

test("inline completion follows the selected semantic item, accepts it once and clears on Escape or blur", async () => {
  await withCompletionServer("cpp", "value.s", async ({ view, requests, reply, options, type }) => {
    view.focus();
    type("i");
    await until(() => requests.length === 1);
    reply(requests[0], [
      { label: "size", kind: 2, insertText: "size()", sortText: "1" },
      { label: "signedSize", kind: 2, insertText: "signedSize()", sortText: "2" },
    ]);
    await until(() => ghost(view) === "ze()");
    const display = view.dom.querySelector(".cm-inline-completion");
    assert.equal(display.getAttribute("aria-hidden"), "true");
    assert.equal(view.state.doc.toString(), "value.si");
    view.dispatch({ effects: setSelectedCompletion(options().findIndex(item => item.label === "signedSize")) });
    await until(() => ghost(view) === "gnedSize()");
    assert.ok(editorKey(view, "Tab"));
    assert.equal(view.state.doc.toString(), "value.signedSize()");
    assert.equal(ghost(view), "");
    const { undo } = await import("@codemirror/commands");
    assert.equal(undo(view), true);
    assert.equal(view.state.doc.toString(), "value.si");

    startCompletion(view);
    await until(() => requests.length === 2);
    reply(requests[1], [{ label: "size", kind: 2 }]);
    await until(() => ghost(view) === "ze");
    assert.ok(editorKey(view, "Escape"));
    await until(() => ghost(view) === "");
    assert.equal(view.state.doc.toString(), "value.si");

    startCompletion(view);
    await until(() => requests.length === 3);
    reply(requests[2], [{ label: "size", kind: 2 }]);
    await until(() => ghost(view) === "ze");
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    try { await until(() => ghost(view) === ""); }
    finally { outside.remove(); }
  });
});

test("inline completion uses server edit bounds and keeps snippet fields and imports", async () => {
  await withCompletionServer("python", "import sys\r\nvalue = dequ", async ({ view, requests, reply }) => {
    view.focus();
    startCompletion(view);
    await until(() => requests.length === 1);
    reply(requests[0], [{
      label: "deque", kind: 7, insertTextFormat: 2,
      textEdit: { range: inlineRange(8, 12, 1), newText: "deque(${1:items})$0" },
      additionalTextEdits: [{ range: inlineRange(0, 0, 1), newText: "from collections import deque\n" }],
    }]);
    await until(() => ghost(view) === "e(items)");
    assert.ok(editorKey(view, "ArrowRight", { altKey: true }));
    assert.equal(view.state.sliceDoc(), "import sys\r\nfrom collections import deque\r\nvalue = deque(items)");
    assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), "items");
    const { undo } = await import("@codemirror/commands");
    assert.ok(undo(view));
    assert.equal(view.state.sliceDoc(), "import sys\r\nvalue = dequ");
  });
});

test("a multi-line snippet is previewed in the editor and accepts as one undo step", async () => {
  await withCompletionServer("cpp", "    fo", async ({ view, requests, reply }) => {
    view.focus();
    startCompletion(view);
    await until(() => requests.length === 1);
    reply(requests[0], [{
      label: "for", kind: 15, insertTextFormat: 2,
      textEdit: { range: inlineRange(4, 6), newText: "for (auto item : ${1:items}) {\n\tuse(item);\n}$0" },
    }]);
    const lines = () => [...view.dom.querySelectorAll(".cm-inline-completion-lines > div")].map(line => line.textContent);
    await until(() => ghost(view) === "r (auto item : items) {" && lines().length === 2);
    assert.deepEqual(lines(), ["        use(item);", "    }"]);
    assert.equal(view.state.doc.toString(), "    fo");
    assert.ok(editorKey(view, "Tab"));
    assert.equal(view.state.doc.toString(), "    for (auto item : items) {\n        use(item);\n    }");
    assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), "items");
    const { undo } = await import("@codemirror/commands");
    assert.ok(undo(view));
    assert.equal(view.state.doc.toString(), "    fo");
  });
});

test("inline suggestions work offline for vector and list members and respect the setting", async () => {
  for (const [language, text, typed, expected] of [
    ["cpp", "std::vector<int> values;\nvalues.", "si", "ze()"],
    ["python", "items = []\nitems.", "ap", "pend"],
  ]) {
    const doc = model.newDocument(language);
    doc.text = text;
    const parent = document.createElement("div");
    document.body.append(parent);
    const settings = model.defaults();
    const editor = new CodeEditor(parent, doc, settings, false, () => {}, () => {});
    const { view } = editor;
    try {
      view.focus();
      const from = view.state.doc.length;
      view.dispatch({ changes: { from, insert: typed }, selection: { anchor: from + typed.length }, userEvent: "input.type" });
      await until(() => ghost(view) === expected);
      editor.configure({ ...settings, inline_completion: false }, false);
      assert.equal(ghost(view), "");
      startCompletion(view);
      await until(() => currentCompletions(view.state).length > 0);
      assert.equal(ghost(view), "");
      assert.ok(currentCompletions(view.state).some(item => item.label === (language === "cpp" ? "size" : "append")));
    } finally { editor.destroy(); parent.remove(); }
  }
});

test("local inline continuations can appear without the completion popup", async () => {
  for (const [language, source, expected] of [
    ["cpp", "int main() {}", "return 0;"],
    ["python", "def solve():", "pass"],
    ["cpp", "int main() {\n    std::ios::sync_with_stdio(false);", "std::cin.tie(nullptr);"],
  ]) {
    const doc = model.newDocument(language);
    doc.text = source;
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = new CodeEditor(parent, doc, model.defaults(), false, () => {}, () => {});
    const { view } = editor;
    try {
      view.focus();
      view.dispatch({ selection: { anchor: source.length - (source.endsWith("{}") ? 1 : 0) } });
      assert.ok(editorKey(view, "Enter"));
      const before = view.state.doc.toString();
      await until(() => ghost(view) === expected, "inline after " + source + ": " + view.state.doc.toString());
      assert.equal(currentCompletions(view.state).length, 0);
      assert.equal(view.state.doc.toString(), before);
      assert.ok(editorKey(view, "Tab"));
      assert.ok(view.state.doc.toString().includes(expected));
      const { undo } = await import("@codemirror/commands");
      assert.ok(undo(view));
      assert.equal(view.state.doc.toString(), before);
    } finally { editor.destroy(); parent.remove(); }
  }
});

test("generated inline completions preserve suffixes, track typing and discard stale replies", async () => {
  const doc = model.newDocument("python");
  doc.text = "def total(values):\n    answer = sum(values)\n    return answer\n    ";
  const parent = document.createElement("div");
  document.body.append(parent);
  const requests = [];
  const editor = new CodeEditor(parent, doc, { ...model.defaults(), qwen_completion: true }, false,
    () => {}, () => {}, (prefix, suffix, signal) => new Promise(resolve => requests.push({ prefix, suffix, signal, resolve })));
  const { view } = editor;
  function type(insert) {
    const from = view.state.selection.main.head;
    view.dispatch({ changes: { from, insert }, selection: { anchor: from + insert.length }, userEvent: "input.type" });
  }
  try {
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    type(" + ");
    await until(() => requests.length === 1);
    assert.ok(requests[0].prefix.endsWith("sum(values) + "));
    assert.equal(requests[0].suffix, "\n    return answer\n    ");
    requests[0].resolve("100");
    await until(() => ghost(view) === "100");
    type("1");
    await until(() => ghost(view) === "00");
    const { undo } = await import("@codemirror/commands");
    assert.ok(editorKey(view, "Tab"));
    assert.ok(view.state.doc.toString().includes("sum(values) + 100\n    return answer"));
    assert.ok(undo(view));
    type(" + ");
    await until(() => requests.length === 2);
    view.dispatch({ selection: { anchor: 0 } });
    assert.equal(requests[1].signal.aborted, true);
    requests[1].resolve("42");
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(ghost(view), "");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    type(" ");
    await until(() => requests.length === 3);
    requests[2].resolve("   return 0");
    await until(() => ghost(view) === "return 0");
  } finally { editor.destroy(); parent.remove(); }
});

test("generated completions balance their own brackets and only replace matching suffix brackets", async () => {
  const cases = [
    ["cpp", "auto value =|;", "size(", "size()", "auto value = size(|);", ")"],
    ["cpp", "for (int i=0; i<n;|)", "++i) {", "++i) {}", "for (int i=0; i<n; ++i) {|}", "}"],
    ["cpp", "for (int i=0; i<n;|)", "++i {", "++i) {}", "for (int i=0; i<n; ++i) {|}", "}"],
    ["cpp", "for (int i=0; i<n;|\n)", "++i) {", "++i", "for (int i=0; i<n; ++i|\n)"],
    ["cpp", "for (int i=0; i<n;|)\n    { use(i); }", "++i) {", "++i)", "for (int i=0; i<n; ++i)|\n    { use(i); }"],
    ["cpp", "while (|)\n    step();", "ready) {", "ready)", "while ( ready)|\n    step();"],
    ["cpp", "auto value = table[|];", "indexOf(", "indexOf()", "auto value = table[ indexOf(|)];", ")"],
    ["cpp", "use(|);", "Point{1, 2}", "Point{1, 2}", "use( Point{1, 2}|);"],
    ["cpp", "use(|);", "[&] {", "[&] {}", "use( [&] {|});", "}"],
    ["cpp", "use(|);", "item) {", "item)", "use( item)|;"],
    ["python", "value = call(|)", '{"x": values[', '{"x": values[]}', 'value = call( {"x": values[|]})', "]"],
    ["python", "value = call(|)", '"brackets: ([{"', '"brackets: ([{"', 'value = call( "brackets: ([{"|)'],
    ["cpp", "for (int i=0; i<n;|)", "++i) {", "++i) {", "for (int i=0; i<n; ++i) {|", undefined, false],
  ];
  const { undo } = await import("@codemirror/commands");
  for (const [language, source, response, expected, result, skip, pairs = true] of cases) {
    const doc = model.newDocument(language), at = source.indexOf("|");
    doc.text = source.replace("|", "");
    const parent = document.body.appendChild(document.createElement("div"));
    const editor = new CodeEditor(parent, doc, { ...model.defaults(), pairs, qwen_completion: true }, false,
      () => {}, () => {}, async () => response);
    const { view } = editor;
    try {
      view.focus();
      view.dispatch({ selection: { anchor: at } });
      view.dispatch({ changes: { from: at, insert: " " }, selection: { anchor: at + 1 }, userEvent: "input.type" });
      const before = view.state.sliceDoc();
      await until(() => ghost(view) === expected, source + " ghost: " + ghost(view));
      assert.equal(view.state.sliceDoc(), before);
      assert.ok(editorKey(view, "Tab"), source);
      assert.equal(view.state.sliceDoc(), result.replace("|", ""), source);
      assert.equal(view.state.selection.main.head, result.indexOf("|"), source);
      if (skip) {
        const after = view.state.sliceDoc();
        const selection = view.state.selection.main.head;
        const move = insertBracket(view.state, skip);
        assert.ok(move, source);
        view.dispatch(move);
        assert.equal(view.state.sliceDoc(), after, source);
        assert.equal(view.state.selection.main.head, selection + 1, source);
        // CodeMirror records skipping as a replacement of the same character.
        assert.ok(undo(view), source);
        assert.equal(view.state.sliceDoc(), after, source);
      }
      assert.ok(undo(view), source);
      assert.equal(view.state.sliceDoc(), before, source);
    } finally { editor.destroy(); parent.remove(); }
  }
});

async function withGeneratedEditor(source, exercise, window) {
  const doc = model.newDocument("cpp"), pos = source.indexOf("|"), requests = [];
  doc.text = source.replace("|", "");
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = new CodeEditor(parent, doc, { ...model.defaults(), qwen_completion: true }, false,
    () => {}, () => {}, (prefix, suffix, signal, options) =>
      new Promise(resolve => requests.push({ prefix, suffix, signal, resolve, options })), window);
  const { view } = editor;
  const type = (value) => {
    const state = view.state, { from, to } = state.selection.main;
    const insert = () => state.update({
      changes: { from, to, insert: value },
      selection: { anchor: from + value.length },
      userEvent: "input.type",
    });
    if (!state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, value, insert)))
      view.dispatch(insert());
  };
  try {
    view.focus();
    view.dispatch({ selection: { anchor: pos } });
    await exercise({ view, type, requests });
  } finally { editor.destroy(); parent.remove(); }
}

test("Qwen stays visible beside the completion menu and Tab follows explicit menu selection", async () => {
  const { undo } = await import("@codemirror/commands");
  for (const route of ["automatic", "manual", "arrow", "force-model"]) {
    await withGeneratedEditor("std::vector<int> values;\nvalues.|", async ({ view, type, requests }) => {
      type("si");
      await until(() => requests.length === 1 && ghost(view) === "ze()");
      requests[0].resolve("ze() + 1");
      await until(() => ghost(view) === "ze() + 1");
      assert.ok(currentCompletions(view.state).some(option => option.label === "size"));
      type("z");
      await until(() => ghost(view) === "e() + 1");
      if (route === "manual") {
        assert.ok(editorKey(view, " ", { ctrlKey: true }));
        if (completionStatus(view.state) === "pending") {
          assert.ok(editorKey(view, "Tab"));
          assert.equal(view.state.doc.line(2).text, "values.siz");
        }
        await until(() => completionStatus(view.state) === "active");
      }
      if (route === "arrow" || route === "force-model") {
        await until(() => completionStatus(view.state) === "active");
        assert.ok(editorKey(view, "ArrowDown"), route);
      }
      await until(() => ghost(view) === "e() + 1", route);
      assert.ok(route === "force-model"
        ? editorKey(view, "ArrowRight", { altKey: true })
        : editorKey(view, "Tab"));
      const completed = route === "automatic" || route === "force-model" ? "values.size() + 1" : "values.size()";
      assert.equal(view.state.doc.line(2).text, route === "arrow" ? "values.resize" : completed, route);
      assert.ok(undo(view));
      assert.equal(view.state.doc.line(2).text, "values.siz");
      await wait(180);
      assert.equal(requests.length, 1);
    });
  }
});

test("matching typing, native bracket insertion and Backspace keep the same model response", async () => {
  await withGeneratedEditor("auto value =|;", async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 1);
    requests[0].resolve("lookup(index) + 1");
    await until(() => ghost(view) === "lookup(index) + 1");
    type("lookup");
    await until(() => ghost(view) === "(index) + 1");
    type("(");
    await until(() => ghost(view) === "index) + 1");
    assert.equal(view.state.sliceDoc(), "auto value = lookup();");
    assert.ok(editorKey(view, "Backspace"));
    await until(() => ghost(view) === "(index) + 1");
    type("(");
    type("ind");
    await until(() => ghost(view) === "ex) + 1");
    assert.ok(editorKey(view, "Backspace"));
    await until(() => ghost(view) === "dex) + 1");
    await wait(180);
    assert.equal(requests.length, 1);
  });
  await withGeneratedEditor("for (int i=0; i<n;|)", async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 1);
    requests[0].resolve("++i {");
    await until(() => ghost(view) === "++i) {}");
    type("++i");
    await until(() => ghost(view) === ") {}");
    type(")");
    assert.equal(view.state.sliceDoc(), "for (int i=0; i<n; ++i)");
    await until(() => ghost(view) === " {}");
    assert.ok(editorKey(view, "Tab"));
    assert.equal(view.state.sliceDoc(), "for (int i=0; i<n; ++i) {}");
    assert.equal(requests.length, 1);
  });
  await withGeneratedEditor("auto value =|;", async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 1);
    requests[0].resolve('"ready"');
    await until(() => ghost(view) === '"ready"');
    type('"');
    assert.equal(view.state.sliceDoc(), 'auto value = "";');
    await until(() => ghost(view) === 'ready"');
    assert.ok(editorKey(view, "Tab"));
    assert.equal(view.state.sliceDoc(), 'auto value = "ready";');
    assert.equal(requests.length, 1);
  });
});

test("slow replies can reuse typing in flight and stale context gets at most one replacement", async () => {
  await withGeneratedEditor("auto value =|;", async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 1);
    type("lo");
    await wait(1180);
    assert.equal(requests[0].signal.aborted, false);
    assert.equal(requests.length, 1);
    requests[0].resolve("lookup()");
    await until(() => ghost(view) === "okup()");
    type("x");
    await until(() => requests.length === 2);
    type("b");
    requests[1].resolve("other()");
    await until(() => requests.length === 3);
    assert.match(requests[2].prefix, /loxb$/);
    assert.equal(ghost(view), "");
    view.dispatch({ changes: { from: view.state.doc.length, insert: " // elsewhere" } });
    assert.equal(requests[2].signal.aborted, true);
    requests[2].resolve("stale");
    await wait(180);
    assert.equal(ghost(view), "");
    assert.equal(requests.length, 3);
  });
});

test("streamed Qwen suggestions wait for a safe boundary and replace a mismatched request without waiting for it", async () => {
  await withGeneratedEditor("auto value =|;\n" + "int other = 1;\n".repeat(16), async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 1);
    requests[0].options.progress("lookup(");
    await wait(20);
    assert.equal(ghost(view), "");
    requests[0].options.progress("lookup(index)");
    await until(() => ghost(view) === "lookup(index)");
    await wait(470);
    assert.equal(requests.length, 1);
    type("lo");
    await until(() => ghost(view) === "okup(index)");
    assert.equal(requests[0].signal.aborted, false);
    type("x");
    assert.equal(requests[0].signal.aborted, true);
    await until(() => requests.length === 2);
    requests[0].options.progress("lookup(index) + 1");
    requests[0].resolve("lookup(index) + 1");
    requests[1].resolve("ical()");
    await until(() => ghost(view) === "ical()");
    assert.match(requests[1].prefix, /lox$/);
  }, () => ({ left: 800, right: 120, alternate: true }));
});

test("Qwen prepares one idle follow-up and reuses it when the context matches", async () => {
  await withGeneratedEditor("auto value =|;", async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 1);
    requests[0].resolve("lookup()");
    await until(() => ghost(view) === "lookup()");
    assert.ok(editorKey(view, "Tab"));
    await until(() => requests.length === 2);
    assert.equal(requests[1].options.prefetch, true);
    assert.equal(requests[1].suffix, ";");
    requests[1].resolve(" + offset");
    await until(() => ghost(view) === " + offset");
    type("x");
    const pos = view.state.selection.main.head;
    view.dispatch({ changes: { from: pos - 1, to: pos }, selection: { anchor: pos - 1 }, userEvent: "delete.backward" });
    await until(() => ghost(view) === " + offset");
    assert.equal(requests.length, 2);
  });
});

test("the optional second Qwen slot uses different context and cancels the first on a usable result", async () => {
  await withGeneratedEditor("auto value =|;\n" + "int other = 1;\n".repeat(22), async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 2);
    assert.equal(requests[1].options.alternate, true);
    assert.ok(requests[1].signal === requests[0].signal);
    assert.ok(requests[1].suffix.startsWith(requests[0].suffix));
    assert.ok(requests[1].suffix.length - requests[0].suffix.length >= 40);
    requests[1].resolve("lookup()");
    await until(() => ghost(view) === "lookup()");
    assert.equal(requests[0].signal.aborted, true);
    requests[0].resolve("stale()");
    await wait(20);
    assert.equal(ghost(view), "lookup()");
  }, () => ({ left: 800, right: 120, alternate: true }));
});

test("Qwen accepts one code word with matching brackets and one undo step per acceptance", async () => {
  const { undo } = await import("@codemirror/commands");
  await withGeneratedEditor("auto value =|;", async ({ view, type, requests }) => {
    type(" ");
    await until(() => requests.length === 1);
    requests[0].resolve("lookup(index + offset)");
    await until(() => ghost(view) === "lookup(index + offset)");
    const initial = view.state.sliceDoc();
    const word = () => editorKey(view, "ArrowRight", { altKey: true, shiftKey: true });
    assert.ok(word());
    assert.equal(view.state.sliceDoc(), "auto value = lookup;");
    await until(() => ghost(view) === "(index + offset)");
    assert.ok(word());
    assert.equal(view.state.sliceDoc(), "auto value = lookup(index);");
    assert.equal(view.state.sliceDoc(view.state.selection.main.head, view.state.selection.main.head + 1), ")");
    await until(() => ghost(view) === " + offset)");
    assert.ok(undo(view));
    assert.equal(view.state.sliceDoc(), "auto value = lookup;");
    assert.ok(undo(view));
    assert.equal(view.state.sliceDoc(), initial);
    assert.equal(requests.length, 1);
  });
});

test("the selected model can shorten context deep in a file", async () => {
  const doc = model.newDocument("python");
  doc.text = "value = 0\n".repeat(160) + "total = 1\n" + "#".repeat(200);
  const parent = document.createElement("div");
  document.body.append(parent);
  const requests = [];
  const editor = new CodeEditor(parent, doc, { ...model.defaults(), qwen_completion: true, qwen_model: "q8" }, false,
    () => {}, () => {}, async (prefix, suffix) => {
      requests.push({ prefix, suffix });
      return "2";
    }, () => ({ left: 800, longLeft: 380, right: 120 }));
  const { view } = editor;
  try {
    view.focus();
    const pos = view.state.doc.line(161).to;
    view.dispatch({ changes: { from: pos, insert: " + " }, selection: { anchor: pos + 3 }, userEvent: "input.type" });
    await until(() => requests.length === 1);
    assert.match(requests[0].prefix, /total = 1 \+ $/);
    assert.ok(requests[0].prefix.length <= 392 && requests[0].prefix.length > 350);
    assert.equal(requests[0].suffix, "\n" + "#".repeat(119));
    await until(() => ghost(view) === "2");
  } finally { editor.destroy(); parent.remove(); }
});

test("local suggestions arrive before the server and same-name overloads keep separate edit ranges", async () => {
  await withCompletionServer("cpp", "dsu", async ({ view, requests, reply, options }) => {
    startCompletion(view);
    await until(() => requests.length && options().some(item => item.detail === "mine"));
    assert.deepEqual(options().map(item => item.label), ["dsu"]);
    reply(requests[0], [
      { label: "dsu(int)", filterText: "dsu", kind: 3,
        textEdit: { range: inlineRange(0, 3), newText: "first" } },
      { label: "dsu(long)", filterText: "dsu", kind: 3,
        textEdit: { range: inlineRange(1, 3), newText: "second" } },
    ]);
    await until(() => options().filter(item => item.label === "dsu").length === 3);
    assert.equal(options()[0].type, "function");
    view.dispatch({ effects: setSelectedCompletion(options().findIndex(item => item.displayLabel === "dsu(long)")) });
    assert.equal(acceptCompletion(view), true);
    assert.equal(view.state.doc.toString(), "dsecond");
  });
});

test("server snippets carry additional edits, map through typing, and undo in one step", async () => {
  await withCompletionServer("cpp", "fas", async ({ view, requests, reply, options, type }) => {
    startCompletion(view);
    await until(() => requests.length);
    reply(requests[0], {
      isIncomplete: false,
      itemDefaults: { editRange: { insert: inlineRange(0, 3), replace: inlineRange(0, 3) }, insertTextFormat: 2 },
      items: [{ label: "fastSort", kind: 3, textEditText: "fastSort(${1:values}, ${2:count})$0",
        additionalTextEdits: [{ range: inlineRange(0, 0), newText: "#include <algorithm>\n" }] }],
    });
    await until(() => options().some(item => item.label === "fastSort"));
    type("t");
    assert.equal(requests.length, 1);
    assert.equal(acceptCompletion(view), true);
    assert.equal(view.state.doc.toString(), "#include <algorithm>\nfastSort(values, count)");
    const selected = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    assert.equal(selected(), "values");
    assert.equal(runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Tab" }), "editor"), true);
    assert.equal(selected(), "count");
    const { undo } = await import("@codemirror/commands");
    assert.equal(undo(view), true);
    assert.equal(view.state.doc.toString(), "fast");
  });
});

test("multi-line server edits preserve the line separator and document offsets", async () => {
  const before = "# Привет 😀\r\nvalue = dequ";
  await withCompletionServer("python", before, async ({ view, requests, reply, options }) => {
    startCompletion(view);
    await until(() => requests.length);
    reply(requests[0], [{
      label: "deque", kind: 7,
      textEdit: { range: inlineRange(8, 12, 1), newText: "deque" },
      additionalTextEdits: [{ range: inlineRange(0, 0, 1), newText: "from collections import deque\n" }],
    }]);
    await until(() => options().some(item => item.label === "deque"));
    assert.equal(acceptCompletion(view), true);
    assert.equal(view.state.doc.lines, 3);
    assert.equal(view.state.sliceDoc(), "# Привет 😀\r\nfrom collections import deque\r\nvalue = deque");
    const { undo } = await import("@codemirror/commands");
    assert.equal(undo(view), true);
    assert.equal(view.state.sliceDoc(), before);
  });
});

test("member completion starts on punctuation without a prefix and cancels stale requests", async () => {
  for (const [language, start, punctuation] of [
    ["cpp", "container", "."], ["cpp", "pointer-", ">"], ["cpp", "std:", ":"], ["python", "items", "."],
  ]) {
    await withCompletionServer(language, start, async ({ view, requests, reply, cancelled, options, type }) => {
      type(punctuation);
      await until(() => requests.length === 1);
      const trigger = punctuation === ">" ? { triggerKind: 1 } : { triggerKind: 2, triggerCharacter: punctuation };
      assert.deepEqual(requests[0].params.context, trigger);
      assert.equal(requests[0].params.position.character, start.length + punctuation.length);
      assert.equal(options().length, 0);
      type("ap");
      await until(() => requests.length === 2 && cancelled.includes(requests[0].id));
      reply(requests[0], [{ label: "apStale", kind: 2 }]);
      reply(requests[1], [{ label: "append", kind: 2 }]);
      await until(() => options().some(item => item.label === "append"));
      assert.deepEqual(options().map(item => item.label), ["append"]);
      startCompletion(view);
      await until(() => requests.length === 3);
      runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Escape" }), "editor");
      await until(() => cancelled.includes(requests[2].id));
      reply(requests[2], [{ label: "apIgnored", kind: 2 }]);
      await wait(80);
      assert.equal(options().length, 0);
    });
  }
});

test("comments and string literals do not open a completion menu", async () => {
  for (const [language, text] of [
    ["cpp", "// container."], ["cpp", 'auto text = "container.'], ["python", "# items."],
    ["python", 'text = "items.'], ["python", "value = 1."],
  ]) {
    await withCompletionServer(language, text.slice(0, -1), async ({ requests, options, type }) => {
      type(text.at(-1));
      await wait(120);
      assert.equal(requests.length, 0, text);
      assert.equal(options().length, 0, text);
    });
  }
});

test.after(async () => {
  await dom.happyDOM.abort();
  dom.close();
});
