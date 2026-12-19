import test from "node:test";
import assert from "node:assert/strict";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";
const dom = createDom();
const { CodeEditor } = await frontend("editor"),
  { DebuggerUI } = await frontend("debugger"),
  { CodeHistory, sourceDiff } = await frontend("code-history"),
  model = await frontend("model");
const { undo } = await import("@codemirror/commands");
function setup() {
  const root = document.createElement("div");
  root.innerHTML =
    '<main class="workspace"><div id="editor"></div><aside class="check-panel"></aside></main>';
  document.body.append(root);
  const doc = model.newDocument("python"),
    settings = model.defaults();
  doc.text = "n = 7\narr = [1, 2, 3]\nprint(n)\n";
  settings.tools.python.executable = "C:/python.exe";
  const editor = new CodeEditor(
      root.querySelector("#editor"),
      doc,
      settings,
      false,
      (t) => (doc.text = t),
      () => {},
    ),
    listeners = new Map(),
    calls = [];
  const b = {
    async on(name, fn) {
      listeners.set(name, fn);
      return () => listeners.delete(name);
    },
    async invoke(c, a) {
      calls.push({ c, a });
      if (c === "debugger" && a.action === "start")
        return {
          id: a.spec.id,
          active: true,
          phase: "starting",
          stopId: 0,
          frames: [],
          threads: [],
          breakpoints: [],
          stdout: "",
          stderr: "",
          reason: "Starting",
        };
      if (a.action === "scopes") return [{ name: "Locals", reference: 1 }];
      if (a.action === "variables")
        return [{ name: "n", value: "7", type: "int", reference: 0 }];
      return {};
    },
  };
  const ui = new DebuggerUI(b, root, {
    current: () => ({ doc, editor, settings, test: { stdin: "7\n" } }),
    key: (d) => d.id,
    busy: () => false,
    changed() {},
    message() {},
    beforeStart: async () => {},
  });
  ui.initEditor(doc, editor);
  return {
    root,
    doc,
    settings,
    editor,
    b,
    ui,
    listeners,
    calls,
    dispose() {
      ui.dispose();
      editor.destroy();
      root.remove();
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 25));
test("breakpoints follow inserted lines and Undo without changing source text", () => {
  const h = setup();
  try {
    h.ui.toggle(h.doc, h.editor, 3);
    h.editor.view.dispatch({ changes: { from: 0, insert: "# inserted\n" } });
    assert.equal(h.editor.getBreakpoints()[0].line, 4);
    assert.equal(h.settings.debug_points[h.doc.id][0].line, 4);
    undo(h.editor.view);
    assert.equal(h.editor.getBreakpoints()[0].line, 3);
    assert.equal(h.doc.text, "n = 7\narr = [1, 2, 3]\nprint(n)\n");
  } finally {
    h.dispose();
  }
});
test("debugger locks only its editor and clears current values after continue and termination", async () => {
  const h = setup();
  try {
    await h.ui.init();
    await h.ui.start();
    assert.equal(h.editor.view.state.readOnly, true);
    assert.equal(h.calls[0].a.spec.input, "7\n");
    const id = h.ui.state.id;
    h.listeners.get("debug-change")({
      id,
      active: true,
      phase: "paused",
      stopId: 1,
      frames: [{ id: 1, name: "main", line: 3, ownSource: true }],
      threads: [],
      breakpoints: [{ line: 3, verified: true }],
      stdout: "",
      stderr: "",
      reason: "Breakpoint",
    });
    await tick();
    assert.equal(h.root.querySelector(".debug-variables .debug-name").textContent, "n");
    assert.equal(h.root.querySelector(".debug-variables .debug-value").textContent, "7");
    assert.equal(h.root.querySelector(".debug-variables .debug-type").textContent, "int");
    const control = action => h.root.querySelector(`[data-debug-action="${action}"]`);
    assert.equal(control("next").hidden, false);
    control("continue").focus();
    h.listeners.get("debug-change")({
      ...h.ui.state,
      phase: "running",
      frames: [],
    });
    assert.equal(control("next").hidden, true);
    assert.equal(document.activeElement, control("pause"));
    assert.doesNotMatch(
      h.root.querySelector(".debug-variables").textContent,
      /n = 7/,
    );
    h.listeners.get("debug-change")({
      ...h.ui.state,
      active: false,
      phase: "terminated",
    });
    assert.equal(h.editor.view.state.readOnly, false);
    assert.equal(control("continue").hidden, true);
    assert.equal(control("stop").hidden, true);
    await h.ui.action("close");
    assert.equal(h.root.querySelector(".check-panel").hidden, false);
  } finally {
    h.dispose();
  }
});
test("late variables and notifications from another session cannot replace a current stop", async () => {
  const h = setup();
  try {
    let resolve;
    const base = h.b.invoke.bind(h.b);
    h.b.invoke = async (c, a) =>
      a.action === "variables" ? new Promise((r) => (resolve = r)) : base(c, a);
    await h.ui.init();
    await h.ui.start();
    const id = h.ui.state.id,
      paused = {
        id,
        active: true,
        phase: "paused",
        stopId: 1,
        frames: [{ id: 1, name: "main", line: 3, ownSource: true }],
        threads: [],
        breakpoints: [],
        stdout: "",
        stderr: "",
        reason: "Breakpoint",
      };
    h.listeners.get("debug-change")(paused);
    await tick();
    h.listeners.get("debug-change")({
      ...paused,
      stopId: 2,
      phase: "running",
      frames: [],
    });
    resolve([{ name: "old", value: "stale", reference: 0 }]);
    await tick();
    assert.doesNotMatch(
      h.root.querySelector(".debug-variables").textContent,
      /stale/,
    );
    h.listeners.get("debug-change")({ ...paused, id: "other-session" });
    assert.equal(h.ui.state.stopId, 2);
  } finally {
    h.dispose();
  }
});
test("Stop during snapshot preparation prevents a later native start", async () => {
  const h = setup();
  try {
    let resolve;
    h.ui.options.beforeStart = () => new Promise((r) => (resolve = r));
    const pending = h.ui.start();
    await h.ui.action("stop");
    resolve();
    await pending;
    assert.equal(h.calls.filter((v) => v.a.action === "start").length, 0);
    assert.equal(h.editor.view.state.readOnly, false);
  } finally {
    h.dispose();
  }
});
test("source history diff preserves Unicode, CRLF and exact changed lines", () => {
  const diff = sourceDiff("same\nстарое\r\ntail", "same\nновое\r\ntail");
  assert.match(diff, /- старое\r/);
  assert.match(diff, /\+ новое\r/);
  assert.doesNotMatch(diff, /tail/);
  assert.equal(sourceDiff("a", "a"), "Изменений нет.");
});
test("history restore is one Undo operation and never writes the source file", async () => {
  const h = setup();
  let history;
  try {
    const original = h.doc.text;
    h.b.invoke = async (c, a) => {
      h.calls.push({ c, a });
      if (a.action === "list") return [{ id: "old", time: 1, reason: "run" }];
      if (a.action === "read") return 'print("раньше")\r\n';
      return null;
    };
    history = new CodeHistory(h.b, h.root);
    await history.open(h.doc, h.editor);
    const button = [...h.root.querySelectorAll(".history-dialog button")].find(
      (b) => b.textContent === "Вернуть эту версию",
    );
    button.click();
    await tick();
    assert.equal(h.doc.text, 'print("раньше")\r\n');
    assert.equal(h.editor.view.state.doc.line(1).text, 'print("раньше")');
    assert.equal(h.editor.view.state.doc.lines, 2);
    assert.equal(h.editor.view.state.lineBreak, "\r\n");
    undo(h.editor.view);
    assert.equal(h.doc.text, original);
    assert.ok(h.calls.every((c) => c.c === "history"));
  } finally {
    history?.dispose();
    h.dispose();
  }
});
test("debug settings reject malformed breakpoint and watch data", () => {
  const s = model.defaults();
  s.debug_points = { x: [{ line: 0, condition: "", enabled: true }] };
  assert.equal(model.validSettings(s), false);
  s.debug_points = { x: [{ line: 1, condition: "n==7", enabled: true }] };
  assert.equal(model.validSettings(s), true);
  s.debug_watches = Array(21).fill("n");
  assert.equal(model.validSettings(s), false);
});

function pausedState(h, stopId = 1) {
  return {
    id: h.ui.state.id,
    active: true,
    phase: "paused",
    stopId,
    frames: [{ id: 1, name: "main", line: 3, ownSource: true }],
    threads: [],
    breakpoints: [],
    stdout: "",
    stderr: "",
    reason: "Breakpoint",
  };
}

test("duplicate steps coalesce and a rejected step reloads the paused frame", async () => {
  const h = setup();
  try {
    const invoke = h.b.invoke.bind(h.b);
    let rejectStep, steps = 0;
    h.b.invoke = (command, args) => {
      if (args.action !== "next") return invoke(command, args);
      steps++;
      return new Promise((_, reject) => { rejectStep = reject; });
    };
    await h.ui.init();
    await h.ui.start();
    const event = h.listeners.get("debug-change"), paused = pausedState(h);
    event(paused);
    await tick();
    const step = h.ui.action("next");
    await h.ui.action("next");
    assert.equal(steps, 1);
    rejectStep(new Error("step failed"));
    await assert.rejects(step, /step failed/);
    await tick();
    assert.equal(h.calls.filter(call => call.a.action === "scopes").length, 2);
    assert.equal(h.root.querySelector(".debug-variables .debug-value").textContent, "7");
    event({ ...paused, phase: "terminated", active: false });
    event(paused);
    assert.equal(h.ui.active, false);
  } finally { h.dispose(); }
});

test("expanded variables reopen with fresh references after a step", async () => {
  const h = setup();
  try {
    const base = h.b.invoke.bind(h.b);
    h.b.invoke = async (c, a) => {
      if (a.action === "variables") {
        h.calls.push({ c, a });
        return a.args.reference === 1
          ? [{ name: "arr", value: "container", reference: a.args.stopId * 10 }]
          : [{ name: "[0]", value: `stop-${a.args.stopId}`, reference: 0 }];
      }
      return base(c, a);
    };
    await h.ui.init();
    await h.ui.start();
    h.listeners.get("debug-change")(pausedState(h));
    await tick();
    let array = h.root.querySelector(
      ".debug-variables .debug-variable details",
    );
    array.open = true;
    array.dispatchEvent(new Event("toggle"));
    await tick();
    assert.match(array.textContent, /stop-1/);
    h.listeners.get("debug-change")(pausedState(h, 2));
    await tick();
    array = h.root.querySelector(".debug-variables .debug-variable details");
    assert.equal(array.open, true);
    assert.match(array.textContent, /stop-2/);
    assert.ok(
      h.calls.some(
        (c) =>
          c.a.action === "variables" &&
          c.a.args.reference === 20 &&
          c.a.args.stopId === 2,
      ),
    );
    assert.ok(
      !h.calls.some(
        (c) =>
          c.a.action === "variables" &&
          c.a.args.reference === 10 &&
          c.a.args.stopId === 2,
      ),
    );
  } finally {
    h.dispose();
  }
});

test("Python globals are lazy and cannot replace a shadowing local hover value", async () => {
  const h = setup();
  try {
    const base = h.b.invoke.bind(h.b);
    h.b.invoke = async (c, a) => {
      if (a.action === "scopes")
        return [
          { name: "Locals", reference: 1 },
          { name: "Globals", reference: 2 },
        ];
      if (a.action === "variables") {
        h.calls.push({ c, a });
        return [
          {
            name: "n",
            value: a.args.reference === 1 ? "7" : "99",
            reference: 0,
          },
        ];
      }
      return base(c, a);
    };
    await h.ui.init();
    await h.ui.start();
    h.listeners.get("debug-change")(pausedState(h));
    await tick();
    assert.equal(h.ui.values.get("n"), "7");
    assert.ok(
      !h.calls.some(
        (c) => c.a.action === "variables" && c.a.args.reference === 2,
      ),
    );
    h.root.querySelector('.debug-scopes [data-value="Globals"]').click();
    await tick();
    const global = h.root.querySelector(".debug-scope:not([hidden])");
    assert.match(global.textContent, /99/);
    assert.equal(h.ui.values.get("n"), "7");
  } finally {
    h.dispose();
  }
});
test("a failed globals query can be retried in the variable view", async () => {
  const h = setup();
  let attempts = 0;
  try {
    const base = h.b.invoke.bind(h.b);
    h.b.invoke = async (c, a) => {
      if (a.action === "scopes")
        return [
          { name: "Locals", reference: 1 },
          { name: "Globals", reference: 2 },
        ];
      if (a.action === "variables" && a.args.reference === 2) {
        if (++attempts === 1) throw Error("fixture temporary query failure");
        return [{ name: "answer", value: "42", reference: 0 }];
      }
      return base(c, a);
    };
    await h.ui.init();
    await h.ui.start();
    h.listeners.get("debug-change")(pausedState(h));
    await tick();
    h.root.querySelector('.debug-scopes [data-value="Globals"]').click();
    await tick();
    const section = h.root.querySelector(".debug-scope:not([hidden])");
    assert.match(section.textContent, /temporary query failure/);
    section.querySelector("button").click();
    await tick();
    assert.equal(attempts, 2);
    assert.match(section.textContent, /42/);
    assert.doesNotMatch(section.textContent, /temporary query failure/);
  } finally {
    h.dispose();
  }
});

test("adding a watch does not steal focus and expandable watch results can be inspected", async () => {
  const h = setup();
  try {
    const base = h.b.invoke.bind(h.b);
    h.b.invoke = async (c, a) =>
      a.action === "evaluate"
        ? { value: "[1,2,3]", reference: 10 }
        : base(c, a);
    await h.ui.init();
    await h.ui.start();
    h.listeners.get("debug-change")(pausedState(h));
    await tick();
    const field = h.root.querySelector('[aria-label="Новое наблюдение"]');
    h.root.querySelector(".debug-inspector-actions button").click();
    assert.equal(document.activeElement, field);
    field.value = "arr";
    field.form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await tick();
    assert.equal(document.activeElement, field);
    assert.equal(field.value, "");
    assert.ok(h.root.querySelector(".debug-watch details"));
  } finally {
    h.dispose();
  }
});

test("the variable view filters by type and marks changes only within the same stack frame", async () => {
  const h = setup();
  try {
    const base = h.b.invoke.bind(h.b);
    h.b.invoke = async (command, args) => args.action === "variables" ? [
      { name: "n", value: String(args.args.stopId + args.args.frameId), type: "int", reference: 0 },
      { name: "label", value: '"ready"', type: "str", reference: 0 },
    ] : base(command, args);
    const sendStop = stop => {
      const state = pausedState(h, stop);
      state.frames.push({ id: 2, name: "caller", line: 11, source: "source.py", ownSource: true });
      h.listeners.get("debug-change")(state);
    };
    const rows = () => Array.from(h.root.querySelectorAll(".debug-scope:not([hidden]) .debug-variable"));
    const visibleNames = () => rows().filter(row => !row.hidden).map(row => row.querySelector(".debug-name").textContent);
    await h.ui.init();
    await h.ui.start();
    sendStop(1);
    await tick();
    assert.deepEqual(visibleNames(), ["n", "label"]);
    assert.equal(h.root.querySelector(".debug-value.is-changed"), null);

    const filter = h.root.querySelector('input[type="search"]');
    filter.value = "INT";
    filter.dispatchEvent(new Event("input"));
    assert.deepEqual(visibleNames(), ["n"]);
    sendStop(2);
    await tick();
    const change = h.root.querySelector(".debug-value.is-changed");
    assert.equal(change.textContent, "3");
    assert.match(change.title, /2/);
    assert.deepEqual(visibleNames(), ["n"]);

    const views = h.root.querySelectorAll(".debug-views button");
    views[1].click();
    assert.equal(views[1].getAttribute("aria-pressed"), "true");
    h.root.querySelector('.debug-frame-list [data-value="2"]').click();
    views[0].click();
    await tick();
    assert.equal(h.root.querySelector(".debug-value.is-changed"), null);
    assert.equal(rows()[0].querySelector(".debug-value").textContent, "4");
  } finally {
    h.dispose();
  }
});

test("Stop during automatic debugger tool discovery prevents a late launch", async () => {
  const h = setup();
  let resolve;
  try {
    h.settings.tools.python.executable = "";
    h.ui.options.discoverTools = () => new Promise((r) => (resolve = r));
    const start = h.ui.start();
    assert.equal(h.ui.active, true);
    await h.ui.action("stop");
    resolve([
      {
        language: "python",
        tool: { executable: "C:/python.exe", arguments: [] },
        error: null,
      },
    ]);
    await start;
    assert.ok(!h.calls.some((c) => c.a.action === "start"));
    assert.equal(h.editor.view.state.readOnly, false);
    assert.equal(h.root.querySelector(".check-panel").hidden, false);
  } finally {
    h.dispose();
  }
});

test("closing history cancels a pending restore after its safety snapshot", async () => {
  const h = setup();
  let history, resolve;
  try {
    const original = h.doc.text;
    h.b.invoke = async (c, a) => {
      if (a.action === "list") return [{ id: "old", time: 1, reason: "run" }];
      if (a.action === "read") return "old version";
      if (a.action === "record") return new Promise((r) => (resolve = r));
    };
    history = new CodeHistory(h.b, h.root);
    await history.open(h.doc, h.editor);
    const restore = [...h.root.querySelectorAll(".history-dialog button")].find(
      (b) => b.textContent === "Вернуть эту версию",
    );
    restore.click();
    h.root.querySelector(".history-dialog").close();
    resolve();
    await tick();
    assert.equal(h.doc.text, original);
  } finally {
    history?.dispose();
    h.dispose();
  }
});

test("history bounds the rendered diff and treats source text as inert text", async () => {
  const h = setup();
  let history;
  try {
    h.b.invoke = async (c, a) =>
      a.action === "list"
        ? [{ id: "big", time: 1, reason: "save" }]
        : a.action === "read"
          ? "<img src=x onerror=alert(1)>\n".repeat(2000)
          : null;
    history = new CodeHistory(h.b, h.root);
    await history.open(h.doc, h.editor);
    const diff = h.root.querySelector(".source-diff");
    assert.equal(diff.children.length, 400);
    assert.equal(diff.querySelector("img"), null);
    assert.match(diff.textContent, /<img src=x/);
    assert.match(
      h.root.querySelector(".history-content").textContent,
      /Восстановится полный текст/,
    );
  } finally {
    history?.dispose();
    h.dispose();
  }
});

test.after(() => dom.happyDOM.abort());
