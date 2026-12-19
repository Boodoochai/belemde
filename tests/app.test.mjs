// DOM/controller checks only. No browser, visible window, native input or screenshots.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Window } from "happy-dom";
import { frontend } from "./compile.mjs";

const dom = new Window({
  url: "http://localhost/",
  settings: { disableCSSFileLoading: true, disableJavaScriptFileLoading: true },
});
for (const name of [
  "window",
  "document",
  "navigator",
  "MutationObserver",
  "ResizeObserver",
  "DOMRect",
  "HTMLElement",
  "HTMLDialogElement",
  "Event",
  "KeyboardEvent",
  "InputEvent",
  "MouseEvent",
  "Node",
  "Element",
  "Text",
  "Range",
  "DocumentFragment",
  "CSSStyleSheet",
  "ShadowRoot",
]) {
  const value = name === "window" ? dom : dom[name];
  if (value)
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
}
for (const name of [
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
])
  globalThis[name] = dom[name].bind(dom);
if (!dom.HTMLDialogElement.prototype.showModal)
  dom.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
if (!dom.HTMLDialogElement.prototype.close)
  dom.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
const { createApplication } = await frontend("app");
const model = await frontend("model");
const { undo, redo } = await import("@codemirror/commands");
const templatesModel = await frontend("templates");
const snippetsModel = await frontend("snippets");
const blankTemplates = () => ({
  cpp: { text: "", anchor: 0, head: 0 },
  python: { text: "", anchor: 0, head: 0 },
});

test("settings keep Q4 available while installing and activating Q8", async () => {
  const bridge = fakeBridge();
  const base = bridge.invoke.bind(bridge);
  let install;
  let installed;
  bridge.invoke = async (command, args) => {
    if (command === "qwen_models") return [
      { id: "q4", label: "Qwen Q4", description: "Лёгкая модель", bytes: 406085048, installed: true },
      { id: "q8", label: "Qwen Q8", description: "Больше полезных подсказок", bytes: 539345152, installed: false, recommended: true },
    ];
    if (command === "choose_file" && args.kind === "archive-open") return { path: "C:/models/qwen.zip" };
    if (command === "qwen_install") {
      installed = args;
      if (args.archive) return;
      return new Promise((_, reject) => { install = reject; });
    }
    return base(command, args);
  };
  const h = await setup(bridge);
  try {
    await h.app.perform("settings");
    await tick();
    const select = $(h, "setting-qwen-model");
    assert.equal(select.value, "q4");
    assert.equal($(h, "setting-qwen-option").hidden, false);
    select.value = "q8";
    select.dispatchEvent(new Event("change"));
    assert.equal($(h, "qwen-install-download").disabled, false);
    assert.match($(h, "qwen-install-download").textContent, /539 МБ/);
    const loading = h.app.perform("qwen-install-download");
    await tick();
    bridge.emit("qwen-install-progress", { phase: "download", percent: 35 });
    assert.match($(h, "setting-qwen-status").textContent, /35%/);
    assert.equal($(h, "qwen-install-archive").disabled, true);
    assert.equal(select.disabled, true);
    install(new Error("Соединение прервано"));
    await loading;
    assert.match($(h, "setting-qwen-status").textContent, /Соединение прервано/);
    assert.equal($(h, "qwen-install-archive").disabled, false);

    await h.app.perform("qwen-install-archive");
    assert.deepEqual(installed, { model: "q8", archive: "C:/models/qwen.zip" });
    assert.equal(h.app.session.settings.qwen_model, "q8");
    assert.match(select.options[0].textContent, /Q4.*установлена/);
    assert.equal(h.app.session.settings.qwen_completion, true);
    assert.equal(h.app.session.settings.inline_completion, true);
    assert.equal($(h, "qwen-install-actions").hidden, true);
    assert.equal($(h, "setting-qwen-completion").checked, true);
    assert.equal($(h, "setting-qwen-parallel-option").hidden, false);
    assert.equal($(h, "setting-qwen-parallel").checked, false);
    $(h, "setting-qwen-parallel").checked = true;
    select.value = "q4";
    select.dispatchEvent(new Event("change"));
    $(h, "settings-form").dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    assert.equal(h.app.session.settings.qwen_model, "q4");
    assert.equal(h.app.session.settings.qwen_completion, true);
    assert.equal(h.app.session.settings.qwen_parallel, true);
    await h.app.perform("settings");
    assert.equal($(h, "setting-qwen-parallel").checked, true);
  } finally {
    h.cleanup();
  }
});

test("debugging integrates with the main Run button, blocks navigation and returns to samples on ordinary F5", async () => {
  const b = contestBridge(),
    base = b.invoke.bind(b);
  let debugState;
  b.invoke = async (command, args) => {
    if (command !== "debugger") return base(command, args);
    b.calls.push({ command, args: structuredClone(args) });
    if (args.action === "start")
      debugState = {
        id: args.spec.id,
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
    if (args.action === "scopes") return [];
    return debugState;
  };
  const h = await setup(b);
  try {
    const doc = h.app.session.docs[0],
      editor = h.app.getEditor(doc.id);
    editor.view.dispatch({
      changes: {
        from: 0,
        to: editor.view.state.doc.length,
        insert: "int main(){\n int n=7;\n return n;\n}",
      },
    });
    await h.app.perform("debug");
    assert.equal(editor.view.state.readOnly, true);
    await h.app.perform("new");
    assert.equal(h.app.session.docs[0].id, doc.id);
    debugState = {
      ...debugState,
      phase: "paused",
      stopId: 1,
      frames: [{ id: 1, line: 2, name: "main", ownSource: true }],
    };
    b.emit("debug-change", debugState);
    await tick();
    assert.equal($(h, "run-label").textContent, "Продолжить");
    await h.app.perform("run");
    assert.ok(
      b.calls.some(
        (c) => c.command === "debugger" && c.args.action === "continue",
      ),
    );
    b.emit("debug-change", {
      ...debugState,
      active: false,
      phase: "terminated",
      frames: [],
    });
    await tick();
    await h.app.perform("run");
    assert.ok(b.calls.some((c) => c.command === "run_batch"));
    assert.equal(h.root.querySelector(".check-panel").hidden, false);
    assert.equal(h.root.querySelector(".debug-panel").hidden, true);
    await h.app.perform("debug");
    b.emit("debug-change", {
      ...debugState,
      active: false,
      phase: "terminated",
      frames: [],
    });
    await tick();
    await h.app.perform("new");
    assert.notEqual(h.app.session.docs[0].id, doc.id);
    assert.equal(h.root.querySelector(".debug-panel").hidden, true);
    assert.equal(h.root.querySelector(".check-panel").hidden, false);
  } finally {
    h.cleanup();
  }
});

test("test toolbar runs and debugs only the chosen input while a checker is open", async () => {
  const b = contestBridge(), invoke = b.invoke.bind(b);
  b.invoke = async (command, args) => {
    if (command !== "debugger" || args.action !== "start") return invoke(command, args);
    b.calls.push({ command, args: structuredClone(args) });
    return {
      id: args.spec.id, phase: "starting", active: true, stopId: 0,
      frames: [], threads: [], breakpoints: [], stdout: "", stderr: "", reason: "Starting",
    };
  };
  const h = await setup(b);
  const waitFor = async predicate => {
    for (let i = 0; i < 100 && !predicate(); i++) await tick();
    assert.ok(predicate());
  };
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id, "python");
    const solution = h.app.session.activeId;
    edit(h, "print(input())");
    const input = $(h, "test-input");
    input.value = "first\n";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await h.app.perform("add-test");
    input.value = "second\n";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await h.app.perform("toggle-test");
    await h.app.perform("task-checker");
    assert.equal(h.app.session.docs.find(doc => doc.id === h.app.session.activeId).name, "check.cpp");

    const run = $(h, "run-one"), debug = $(h, "debug-test");
    assert.match($(h, "run-label").textContent, /Запустить все · main\.py/);
    assert.equal($(h, "run-one-label").textContent, "Запустить тест 2");
    assert.equal(run.closest("#test-execution"), debug.closest("#test-execution"));
    assert.equal(debug.disabled, false);
    b.deferRun = true;
    run.click();
    await waitFor(() => calls(h, "run_batch").length === 1);
    const batch = calls(h, "run_batch")[0].args.batch;
    assert.equal(batch.source, "print(input())");
    assert.deepEqual(batch.tests.map(test => test.stdin), ["second\n"]);
    assert.ok(run.disabled && debug.disabled);
    b.finishRun([response("executed", "second")]);
    await waitFor(() => !debug.disabled);

    debug.click();
    await waitFor(() => calls(h, "debugger").some(call => call.args.action === "start"));
    const spec = calls(h, "debugger").find(call => call.args.action === "start").args.spec;
    assert.equal(spec.input, "second\n");
    assert.equal(spec.source, "print(input())");
    assert.equal(h.app.session.activeId, solution);
    assert.match(h.root.querySelector(".debug-caption").textContent, /main\.py · Пример 2/);
    assert.equal(h.root.querySelector(".debug-panel").hidden, false);
    assert.ok(run.disabled && debug.disabled);
  } finally {
    b.finishRun([]);
    h.cleanup();
  }
});

function labBridge() {
  const b = contestBridge(),
    base = b.invoke.bind(b);
  b.labState = { active: false, result: null };
  b.failLab = false;
  b.finishLab = (result) => {
    b.labState.active = false;
    b.labState.result = result;
    b.emit("workbench-change", {});
  };
  b.invoke = async (command, args) => {
    if (command !== "workbench") return base(command, args);
    b.calls.push({ command, args: structuredClone(args) });
    if (args.action === "start") {
      if (b.failLab) throw new Error("fixture compiler missing");
      b.labState = {
        active: true,
        id: args.spec.id,
        kind: args.spec.kind,
        spec: structuredClone(args.spec),
        progress: {
          phase: "Fixture running",
          ready: args.spec.kind === "live" && !args.spec.inputFromField,
          stdout: "ready\n",
        },
        result: null,
      };
    }
    if (args.action === "stop")
      b.finishLab(
        b.labState.kind === "live"
          ? { status: "live", verdict: "cancelled", stdout: "stopped" }
          : { status: "cancelled" },
      );
    return structuredClone(b.labState);
  };
  return b;
}

test("a late notification from the last experiment cannot replace a new configuration screen", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    await h.app.perform("live");
    await h.app.workbench.startConsole();
    b.finishLab({ status: "live", verdict: "executed", stdout: "old" });
    await h.app.workbench.refresh();
    await h.app.workbench.action("close");
    await h.app.perform("stress");
    await h.app.workbench.refresh();
    assert.equal($(h, "lab-config").hidden, false);
    assert.equal($(h, "lab-title").textContent, "Стресс-тест");
    assert.equal($(h, "lab-start").disabled, true);
    assert.equal($(h, "lab-reference-name").textContent, "Нужен файл");
  } finally {
    h.cleanup();
  }
});

test("closing during tool discovery cancels a pending start before any native program can be created", async () => {
  const b = labBridge(),
    h = await setup(b),
    invoke = b.invoke.bind(b);
  let resolve;
  try {
    h.app.session.settings.tools.cpp.executable = "";
    b.invoke = (c, a) =>
      c === "discover_tools" ? new Promise((r) => (resolve = r)) : invoke(c, a);
    await h.app.perform("live");
    const start = h.app.workbench.startConsole().catch((e) => e);
    await tick();
    assert.equal(h.app.workbench.active, true);
    const close = h.app.closeApplication();
    await tick();
    resolve([
      {
        language: "cpp",
        tool: { executable: "C:\\tools\\g++.exe", arguments: [] },
        error: null,
      },
    ]);
    const result = await start;
    await close;
    assert.match(String(result), /отменён/);
    assert.equal(
      calls(h, "workbench").filter((c) => c.args.action === "start").length,
      0,
    );
    assert.equal(h.app.workbench.active, false);
    assert.equal(calls(h, "close_window").length, 1);
  } finally {
    h.cleanup();
  }
});

test("stress mode captures unsaved sources and checker options, excludes ordinary runs, and never changes code or Undo", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "solution unsaved");
    const solution = h.app.session.activeId,
      editor = h.app.getEditor(solution);
    await h.app.perform("file-python");
    edit(h, "generator unsaved");
    const other = h.app.session.activeId;
    await h.app.selectFile(solution);
    await h.app.perform("stress");
    assert.equal($(h, "lab-dialog").open, true);
    $(h, "lab-generator").value = other;
    $(h, "lab-reference").value = other;
    $(h, "lab-seed").value = "42";
    $(h, "lab-count").value = "3";
    pickChoice(h, "lab-checker", "exact");
    await h.app.workbench.action("start");
    const spec = calls(h, "workbench").find((c) => c.args.action === "start")
      .args.spec;
    assert.equal(spec.solution.source, "solution unsaved");
    assert.equal(spec.generator.source, "generator unsaved");
    assert.equal(spec.seed, "42");
    assert.equal(spec.count, 3);
    assert.equal(spec.checker.mode, "exact");
    const count = calls(h, "run_batch").length;
    await h.app.perform("run");
    assert.equal(calls(h, "run_batch").length, count);
    assert.equal($(h, "run-label").textContent, "Остановить");
    b.finishLab({
      status: "counterexample",
      failure: "mismatch",
      seed: "43",
      input: "2\n1 2\n",
      expected: "3\n",
      details: { solution: { stdout: "4\n" } },
    });
    await h.app.workbench.refresh();
    assert.equal(h.app.getEditor(solution), editor);
    assert.equal(editor.view.state.doc.toString(), "solution unsaved");
    assert.ok(undo(editor.view));
    await h.app.workbench.action("add-example");
    const test = h.app.session.tasks[0].tests.at(-1);
    assert.equal(test.stdin, "2\n1 2\n");
    assert.equal(test.expected, "3\n");
    assert.equal(test.checker, "exact");
    const tests = h.app.session.tasks[0].tests.length;
    await h.app.workbench.action("add-example");
    assert.equal(h.app.session.tasks[0].tests.length, tests);
  } finally {
    h.cleanup();
  }
});

test("built-in algorithms can be searched and previewed without changing the local library", async () => {
  const h = await setup();
  try {
    await h.app.perform("snippets");
    $(h, "snippet-algorithm-tab").click();
    $(h, "snippet-filter").value = "структуры fenwick";
    $(h, "snippet-filter").dispatchEvent(new Event("input"));
    assert.equal($(h, "snippet-algorithm-list").options.length, 1);
    assert.match($(h, "snippet-algorithm-code").textContent, /struct Fenwick/);
    await h.app.workbench.snippetAction("insert-algorithm");
    assert.equal($(h, "snippets-dialog").open, false);
    assert.equal($(h, "text-dialog").open, true);
    assert.equal($(h, "apply-text").hidden, false);
    assert.equal(h.app.session.settings.snippets?.cpp.length ?? 0, 0);
  } finally { h.cleanup(); }
});

test("failure hunt saves a generated input and rechecks it without an oracle", async () => {
  const bridge = labBridge(), h = await setup(bridge);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "solution");
    const solution = h.app.session.activeId;
    await h.app.perform("file-python");
    edit(h, "generator");
    const generator = h.app.session.activeId;
    await h.app.selectFile(solution);
    await h.app.perform("stress");
    pickChoice(h, "lab-stress-mode", "hunt");
    $(h, "lab-generator").value = generator;
    $(h, "lab-stress-mode").dispatchEvent(new Event("change"));
    assert.equal($(h, "lab-reference-row").hidden, true);
    assert.equal($(h, "lab-start").disabled, false);
    await h.app.workbench.action("start");
    const specs = () => calls(h, "workbench").filter(call => call.args.action === "start").map(call => call.args.spec);
    assert.equal(specs()[0].kind, "hunt");
    assert.equal(specs()[0].reference, null);
    bridge.finishLab({ status: "counterexample", failure: "runtime_error", input: "42\n", seed: "42", reproducible: true });
    await h.app.workbench.refresh();
    assert.equal($(h, "lab-add-example").hidden, false);
    await h.app.workbench.action("add-example");
    const saved = h.app.session.tasks[0].tests.at(-1);
    assert.equal(saved.stdin, "42\n");
    assert.equal(saved.has_expected, false);
    assert.equal(saved.expected, null);
    await h.app.workbench.action("recheck");
    assert.equal(specs().at(-1).kind, "recheck");
    assert.equal(specs().at(-1).generator, null);
    assert.equal(specs().at(-1).input, "42\n");
  } finally { h.cleanup(); }
});

test("stress benchmarks choose and launch a saved snapshot in the editor pane", async () => {
  const bridge = labBridge(), h = await setup(bridge);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "current solution");
    const solution = h.app.session.activeId;
    await h.app.perform("file-python");
    edit(h, "generator");
    const generator = h.app.session.activeId;
    await h.app.selectFile(solution);
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (command, args) => {
      if (command === "history" && args.action === "list")
        return [{ id: "fixture", time: 10000, reason: "Сохранение" }];
      if (command === "history" && args.action === "read") {
        assert.equal(args.revision, "fixture");
        return "saved solution";
      }
      return invoke(command, args);
    };
    await h.app.perform("stress");
    $(h, "lab-generator").value = generator;
    await h.app.workbench.action("page-benchmark");
    assert.equal($(h, "benchmark-versions").value, "fixture");
    assert.equal($(h, "lab-benchmark-run").disabled, false);
    assert.ok($(h, "benchmark-versions").closest(".editor-pane-body"));
    assert.equal(h.root.querySelector("#panel-dock > dialog[open]"), null);
    await h.app.workbench.action("benchmark");
    const spec = calls(h, "workbench").find(call => call.args.action === "start").args.spec;
    assert.equal(spec.kind, "benchmark");
    assert.equal(spec.solution.source, "current solution");
    assert.equal(spec.reference.source, "saved solution");
    assert.equal(spec.generator.source, "generator");
  } finally { h.cleanup(); }
});

test("stress creates files on demand, keeps their tabs and rechecks saved input using archived roles", async () => {
  const bridge = labBridge(), h = await setup(bridge);
  try {
    await createBook(h);
    const task = h.app.contest.contest.tasks[0];
    assert.deepEqual(task.files, []);
    await h.app.selectTask(task.id, "python");
    const solution = h.app.session.activeId;
    const file = name => h.app.session.docs.find(doc => doc.name === name).id;
    edit(h, "print(42)");
    await h.app.perform("run");
    assert.equal(calls(h, "run_batch").at(-1).args.batch.custom_checker, undefined);
    assert.equal($(h, "work-tab-stress"), null);
    assert.ok(tab(h, h.app.session.activeId));
    assert.equal($(h, "contest-strip").contains($(h, "contest-nav")), true);
    assert.ok(group(tab(h, h.app.session.activeId)));
    assert.equal($(h, "save-button").hidden, true);
    $(h, "test-tools-menu").open = true;
    $(h, "task-checker").click();
    await tick();
    assert.equal($(h, "test-tools-menu").open, false);
    assert.equal(h.app.session.activeId, file("check.cpp"));
    assert.equal(h.app.session.docs.find(doc => doc.id === file("check.cpp")).text, "");
    edit(h, "int main(){return 0;}");
    await h.app.perform("run-one");
    const batch = calls(h, "run_batch").at(-1).args.batch;
    assert.equal(h.app.session.activeId, file("check.cpp"));
    assert.equal(batch.language, "python");
    assert.equal(batch.source, "print(42)");
    assert.equal(batch.custom_checker.source, "int main(){return 0;}");
    assert.equal(batch.tests[0].expected, null);
    const comparisons = calls(h, "compare_output").length;
    await h.app.perform("compare");
    assert.equal(calls(h, "compare_output").length, comparisons);
    assert.equal($(h, "result-stale").hidden, false);

    await h.app.selectFile(solution);
    assert.ok(tab(h, file("check.cpp")));
    $(h, "test-tools-menu").open = true;
    $(h, "test-tools-menu").querySelector('[data-action="stress"]').click();
    await tick();
    assert.equal(group($(h, "work-tab-tests")), group($(h, "work-tab-stress")));
    assert.equal($(h, "lab-start").hidden, false);
    assert.equal($(h, "lab-start").disabled, true);
    assert.equal($(h, "lab-page-run").hidden, false);
    assert.equal($(h, "lab-seed").closest("[data-stress-page]").hidden, false);
    await h.app.workbench.action("page-sources");
    assert.equal($(h, "lab-page-sources").hidden, false);
    assert.ok(Number($(h, "lab-generator").getAttribute("size")) > 1);
    await h.app.workbench.action("page-benchmark");
    assert.equal($(h, "lab-page-benchmark").hidden, false);
    await h.app.workbench.action("page-run");
    assert.equal($(h, "lab-page-run").hidden, false);
    assert.equal($(h, "lab-prepare-stress").hidden, false);
    await h.app.workbench.action("prepare-stress");
    assert.equal($(h, "lab-prepare-stress").hidden, true);
    assert.equal(h.app.session.activeId, file("brute.py"));
    assert.equal($(h, "lab-start").disabled, true);
    await h.app.workbench.action("edit-generator");
    edit(h, "generator snapshot");
    await h.app.workbench.action("edit-reference");
    assert.equal(h.app.session.activeId, file("brute.py"));
    edit(h, "print(43)");
    await h.app.workbench.action("edit-comparator");
    edit(h, "comparator snapshot");
    assert.equal($(h, "lab-generator").value, file("gen_test.cpp"));
    assert.equal($(h, "lab-reference").value, file("brute.py"));
    assert.equal($(h, "lab-start").hidden, false);
    assert.equal($(h, "lab-start").disabled, false);
    await h.app.workbench.action("start");
    const starts = () => calls(h, "workbench").filter(call => call.args.action === "start");
    const spec = starts().at(-1).args.spec;
    assert.equal(spec.solution.source, "print(42)");
    assert.equal(spec.generator.source, "generator snapshot");
    assert.equal(spec.comparator.source, "comparator snapshot");
    assert.equal(spec.reference.source, "print(43)");
    bridge.finishLab({
      status: "counterexample", seed: "88", failure: "mismatch", input: "2\r\n",
      expected: "43", details: { solution: { stdout: "42" } },
    });
    await h.app.workbench.refresh();
    assert.equal($(h, "lab-recheck").hidden, false);
    const actions = $(h, "lab-result-actions");
    assert.equal(actions.hidden, false);
    assert.equal(actions.querySelector("summary"), null);
    assert.ok(actions.contains($(h, "lab-add-example")));
    assert.ok(actions.contains($(h, "lab-repeat")));
    assert.ok(actions.contains($(h, "lab-new-stress")));
    assert.ok(!actions.contains($(h, "lab-recheck")));
    assert.equal($(h, "lab-shrink-options").hidden, true);
    await h.app.selectFile(solution);
    edit(h, "print(43) # fixed");
    assert.ok(tab(h, file("brute.py")));
    await h.app.selectFile(file("gen_test.cpp"));
    edit(h, "changed generator");
    await h.app.workbench.action("recheck");
    assert.equal(actions.hidden, true);
    assert.equal($(h, "lab-stop").hidden, false);
    const check = starts().at(-1).args.spec;
    assert.equal(check.kind, "recheck");
    assert.equal(check.solution.source, "print(43) # fixed");
    assert.equal(check.input, "2\r\n");
    assert.equal(check.seed, "88");
    assert.equal(check.generator, null);
    assert.deepEqual(check.reference, spec.reference);
    assert.deepEqual(check.comparator, spec.comparator);
    assert.equal(bridge.books.get(h.app.contest.root).tasks[0].activeFile, solution);
    assert.equal(bridge.books.get(h.app.contest.root).tasks[0].files.find(doc => doc.id === file("brute.py")).stressRole, "reference");
    bridge.finishLab({ status: "counterexample", seed: "88", failure: "mismatch",
      input: "2\r\n", expected: "43", reproducible: true });
    await h.app.workbench.refresh();
    assert.equal($(h, "lab-edit-shrink").hidden, false);
    assert.equal($(h, "lab-shrink-options").hidden, true);
    await h.app.workbench.action("shrink-options");
    assert.equal($(h, "lab-shrink-options").hidden, false);
    assert.equal($(h, "lab-debug-input").hidden, false);
    const tests = structuredClone(h.app.contest.contest.tasks[0].tests);
    const invoke = bridge.invoke.bind(bridge);
    let debugSpec;
    bridge.invoke = (command, args) => {
      if (command !== "debugger" || args.action !== "start") return invoke(command, args);
      debugSpec = args.spec;
      return Promise.resolve({ id: debugSpec.id, active: true, phase: "starting", stopId: 0,
        frames: [], threads: [], breakpoints: [], stdout: "", stderr: "", reason: "Starting" });
    };
    await h.app.workbench.action("debug-input");
    assert.equal(h.app.session.activeId, solution);
    assert.equal(debugSpec.input, "2\r\n");
    assert.equal(debugSpec.source, "print(43) # fixed");
    assert.deepEqual(h.app.contest.contest.tasks[0].tests, tests);
  } finally {
    h.cleanup();
  }
});

test("a completed experiment cannot add its counterexample to another task, while replay uses the original snapshots", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "original");
    const task = h.app.contest.contest.tasks[0];
    await h.app.workbench.startInteractive(h.app.session.docs[0], task.examples.tests[0]);
    b.finishLab({
      status: "counterexample",
      failure: "mismatch",
      input: "case",
      expected: "answer",
      seed: "8",
    });
    await h.app.workbench.refresh();
    await h.app.workbench.action("close");
    await h.app.selectTask(h.app.contest.contest.tasks[1].id);
    edit(h, "other source");
    await assert.rejects(h.app.workbench.action("add-example"), /Вернитесь/);
    await h.app.perform("last-experiment");
    await h.app.workbench.action("repeat");
    const spec = calls(h, "workbench")
      .filter((c) => c.args.action === "start")
      .at(-1).args.spec;
    assert.equal(spec.solution.source, "original");
  } finally {
    h.cleanup();
  }
});

test("failed and invalid starts leave the editor usable and do not leave a phantom busy state", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    edit(h, "keep");
    await h.app.perform("live");
    b.failLab = true;
    $(h, "console-start").click();
    await tick();
    assert.match($(h, "console-error").textContent, /compiler missing/);
    assert.equal(h.app.workbench.active, false);
    assert.equal($(h, "run-label").textContent, "Запустить");
    assert.equal(h.app.session.docs[0].text, "keep");
    b.failLab = false;
    field(h, "console-stdin", "🐍".repeat(262145));
    $(h, "console-start").click();
    await tick();
    assert.match($(h, "console-error").textContent, /1 МиБ/);
    assert.equal(h.app.workbench.active, false);
  } finally {
    h.cleanup();
  }
});

test("live input sends exactly one trailing newline, preserves blank lines, sends EOF and stops before application close", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    field(h, "test-input", "selected example");
    await h.app.perform("live");
    h.root.querySelector('[data-console-mode="live"]').click();
    $(h, "console-start").click();
    await tick();
    $(h, "console-example").click();
    assert.equal($(h, "console-stdin").value, "selected example");
    $(h, "console-stdin").value = "hello 🐍";
    $(h, "console-send").click();
    await tick();
    assert.equal(
      calls(h, "workbench")
        .filter((c) => c.args.action === "input")
        .at(-1).args.text,
      "hello 🐍\n",
    );
    $(h, "console-stdin").value = "";
    $(h, "console-send").click();
    await tick();
    assert.equal(
      calls(h, "workbench")
        .filter((c) => c.args.action === "input")
        .at(-1).args.text,
      "\n",
    );
    $(h, "console-eof").click();
    await tick();
    assert.equal($(h, "console-send").disabled, true);
    assert.equal($(h, "console-stdin").readOnly, true);
    await h.app.closeApplication();
    assert.equal(h.app.workbench.active, false);
    const stop = b.calls.findIndex(
        (c) => c.command === "workbench" && c.args.action === "stop",
      ),
      close = b.calls.findIndex((c) => c.command === "close_window");
    assert.ok(stop >= 0 && close > stop);
  } finally {
    h.cleanup();
  }
});

test("external role selection reads a snapshot and reduction submits explicit format constraints", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    await h.app.perform("stress");
    for (const role of ["generator", "reference"]) {
      b.choices.push({ path: `C:\\fixtures\\${role}.py` });
      b.files.set(`C:\\fixtures\\${role}.py`, {
        path: `C:\\fixtures\\${role}.py`,
        text: `# ${role} snapshot`,
      });
      await h.app.workbench.action(`pick-${role}`);
    }
    await h.app.workbench.action("start");
    b.finishLab({
      status: "counterexample",
      failure: "mismatch",
      input: "4\n1 2 3 4\n",
      expected: "10\n",
    });
    await h.app.workbench.refresh();
    $(h, "lab-min-n").value = "2";
    $(h, "lab-min-value").value = "0";
    $(h, "lab-max-value").value = "9";
    await h.app.workbench.action("shrink");
    const spec = calls(h, "workbench")
      .filter((c) => c.args.action === "start")
      .at(-1).args.spec;
    assert.equal(spec.kind, "shrink");
    assert.equal(spec.reference.source, "# reference snapshot");
    assert.deepEqual(spec.format, {
      kind: "array",
      minN: 2,
      minValue: 0,
      maxValue: 9,
    });
    assert.equal(spec.input, "4\n1 2 3 4\n");
  } finally {
    h.cleanup();
  }
});

test("saving snippets is per language, leaves contest sources untouched and survives unrelated settings saves", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "code");
    await h.app.perform("save");
    const saves = b.calls.filter(
      (c) => c.command === "contest" && c.args.action === "save",
    ).length;
    await h.app.perform("snippets");
    await h.app.workbench.snippetAction("add");
    $(h, "snippet-prefix").value = "dsu";
    $(h, "snippet-description").value = "my DSU";
    const editor = h.app.workbench.getSnippetEditor();
    editor.view.dispatch({
      changes: {
        from: 0,
        to: editor.view.state.doc.length,
        insert: "struct ${name} { ${} };",
      },
    });
    await h.app.workbench.snippetAction("save");
    assert.equal($(h, "snippets-dialog").open, false);
    assert.equal(h.app.session.settings.snippets.cpp[0].prefix, "dsu");
    assert.deepEqual(h.app.session.settings.snippets.python, []);
    assert.equal(
      b.calls.filter((c) => c.command === "contest" && c.args.action === "save")
        .length,
      saves,
    );
    await h.app.perform("settings");
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal(h.app.session.settings.snippets.cpp[0].prefix, "dsu");
    assert.equal(h.app.session.docs[0].text, "code");
  } finally {
    h.cleanup();
  }
});

test("smart snippets stay beside the active editor, adapt to its language and insert in one undoable step", async () => {
  const bridge = fakeBridge();
  const h = await setup(bridge);
  try {
    const [cpp] = h.app.session.docs;
    const cppBefore = "// Шапка\n#include <iostream>\n#include <vector>\nusing namespace std;\nusing ll = long long;\nconstexpr int N = 200000;\n\nint main() { return 0; }\n";
    edit(h, cppBefore);
    await h.app.perform("snippets");
    $(h, "snippets-dialog").querySelector('[data-snippet="structures"]').click();
    await tick();
    const panel = $(h, "work-structures");
    assert.ok(panel);
    assert.equal($(h, "snippets-dialog").open, false);
    assert.equal(group(panel).dataset.active, "structures");
    assert.notEqual(group(panel), group(h.app.getEditor(cpp.id).container));
    assert.equal(panel.querySelectorAll("select, dialog").length, 0);
    assert.match(panel.querySelector(".structure-cost").textContent, /prefix_min\(r\)O\(log n\)/);
    assert.match(panel.querySelector(".structure-preview").textContent, /Почему этот вариант/);
    assert.match(panel.querySelector(".structure-code").textContent, /ds\.range_add\(1, 4, 2\);[\s\S]+ds\.prefix_min\(4\)/);
    panel.querySelector('[data-structure-view="code"]').click();
    assert.match(panel.querySelector(".structure-code").textContent, /struct ContestArray\b/);
    panel.querySelector('[data-operation="count_le"]').click();
    assert.equal(panel.querySelector('[data-plan="blocks"]').getAttribute("aria-pressed"), "true");
    panel.querySelector('[data-operation="count_le"]').click();
    panel.querySelector("[data-structure-insert]").click();
    assert.match(cpp.text, /^\/\/ Шапка\n#include <iostream>\n#include <vector>\n#include <algorithm>[\s\S]+using namespace std;\nusing ll = long long;\nconstexpr int N = 200000;\n\nstruct ContestArrayRange\b/);
    assert.equal(cpp.text.match(/#include <vector>/g).length, 1);
    assert.ok(cpp.text.endsWith("int main() { return 0; }\n"));
    assert.equal(undo(h.app.getEditor(cpp.id).view), true);
    assert.equal(cpp.text, cppBefore);
    panel.querySelector('[data-family="graph"]').click();
    panel.querySelector('[data-graph-profile="binary"]').click();
    assert.match(panel.querySelector(".structure-preview h3").textContent, /0–1 BFS/);
    panel.querySelector('[data-structure-view="example"]').click();
    assert.match(panel.querySelector(".structure-code").textContent, /ds\.from_source\(0\);[\s\S]+ds\.path_to\(3\)/);
    panel.querySelector('[data-operation="path_to"]').click();
    panel.querySelector('[data-graph-profile="directed"]').click();
    assert.ok(panel.querySelector('[data-operation="same_scc"]'));
    panel.querySelector('[data-graph-profile="binary"]').click();
    assert.equal(panel.querySelector('[data-operation="path_to"]').getAttribute("aria-pressed"), "false");
    panel.querySelector('[data-family="array"]').click();
    panel.querySelector('[data-structure-view="code"]').click();

    const prefix = '#!/usr/bin/env python\r\n# coding: utf-8\r\n"""Пример"""\r\nfrom __future__ import annotations\r\n';
    const pythonBefore = prefix + "print(1)\r\n";
    const file = "C:\\work\\example.py";
    bridge.choices.push({ path: file });
    bridge.files.set(file, { path: file, text: pythonBefore, hash: "python-test" });
    await h.app.perform("open-editor-tab");
    const python = h.app.session.docs.find(doc => doc.language === "python");
    assert.ok(python);
    assert.match(panel.querySelector(".structure-code").textContent, /class ContestArray:/);
    const editor = h.app.getEditor(python.id);
    panel.querySelector("[data-structure-insert]").click();
    assert.ok(python.text.startsWith(prefix + "\r\nclass ContestArrayRange:"));
    assert.ok(python.text.endsWith("print(1)\r\n"));
    assert.equal(python.text.split("\n").slice(0, -1).every(line => line.endsWith("\r")), true);
    assert.equal(undo(editor.view), true);
    assert.equal(python.text, pythonBefore);
    assert.equal(cpp.text, cppBefore);
  } finally {
    h.cleanup();
  }
});

test("invalid snippet definitions and failed preference saves preserve settings and keep the review editor open", async () => {
  const b = labBridge(),
    h = await setup(b),
    invoke = b.invoke.bind(b);
  try {
    await h.app.perform("snippets");
    await h.app.workbench.snippetAction("add");
    $(h, "snippet-prefix").value = "bad prefix";
    await assert.rejects(h.app.workbench.snippetAction("save"), /префиксы/);
    assert.equal($(h, "snippets-dialog").open, true);
    $(h, "snippet-prefix").value = "okay";
    b.invoke = (c, a) =>
      c === "persist" ? Promise.reject(new Error("disk full")) : invoke(c, a);
    await assert.rejects(h.app.workbench.snippetAction("save"), /disk full/);
    assert.equal(h.app.session.settings.snippets, undefined);
    assert.equal($(h, "snippets-dialog").open, true);
    b.invoke = invoke;
    await h.app.workbench.snippetAction("close");
    assert.equal(h.app.workbench.getSnippetEditor(), null);
  } finally {
    h.cleanup();
  }
});

test("snippet validation accepts Unicode text, rejects duplicate or executable-looking triggers and enforces independent languages", () => {
  const snippets = {
    cpp: [{ prefix: "dsu", description: "🐍", body: "${name} 🐍\r\n" }],
    python: [{ prefix: "dsu", description: "", body: "${1:x}" }],
  };
  assert.equal(snippetsModel.validSnippets(snippets), true);
  const duplicate = structuredClone(snippets);
  duplicate.cpp.push({ ...duplicate.cpp[0] });
  assert.equal(snippetsModel.validSnippets(duplicate), false);
  for (const prefix of ["1bad", "a b", "x;calc", "../x", ""]) {
    const value = structuredClone(snippets);
    value.cpp[0].prefix = prefix;
    assert.equal(snippetsModel.validSnippets(value), false);
  }
  const large = structuredClone(snippets);
  large.cpp[0].body = "x".repeat(65537);
  assert.equal(snippetsModel.validSnippets(large), false);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
const response = (verdict = "passed", stdout = "15\n") => ({
  verdict,
  stdout,
  stdout_utf8_valid: true,
  stderr: "",
  first_difference: null,
  compile_ms: null,
  run_ms: 10,
  captured_bytes: stdout.length,
  observed_output_bytes: stdout.length,
  truncated: false,
  exit_code: 0,
});

function fakeBridge(start = true, blank = false) {
  const saved = start ? model.initialSession() : null;
  if (saved) {
    // Explicit regression fixture: restored v0.3-style two-solution session.
    // Blank-first workflow tests use blank=true (or start=false).
    if (!blank) {
      saved.tasks[0] = model.newTask("Legacy samples", true);
      saved.docs = [
        model.newDocument("cpp", true, saved.tasks[0].id),
        model.newDocument("python", true, saved.tasks[0].id),
      ];
      saved.activeId = saved.docs[0].id;
    }
    saved.settings.templates = blankTemplates();
    saved.settings.onboarding_complete = true;
    saved.settings.tools.cpp.executable = "C:\\tools\\g++.exe";
    saved.settings.tools.python.executable = "C:\\tools\\python.exe";
  }
  const listeners = new Map(),
    calls = [],
    choices = [],
    files = new Map();
  let pendingRun,
    pendingSave,
    pendingWorkspace,
    previous = null,
    archive = null,
    profile;
  const bridge = {
    calls,
    choices,
    files,
    deferRun: false,
    deferSave: false,
    deferWorkspace: false,
    runRows: null,
    saved,
    inbox: {
      active: false,
      enabled: false,
      port: 27121,
      entries: [],
      error: null,
    },
    failAck: false,
    finishWorkspace() {
      pendingWorkspace?.("workspace-hash");
    },
    emit(name, payload) {
      for (const handler of listeners.get(name) ?? []) handler(payload);
    },
    finishRun(rows) {
      pendingRun?.(rows);
    },
    finishSave(hash = "saved-hash") {
      pendingSave?.(hash);
    },
    async on(name, handler) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(handler);
      return () => listeners.get(name).delete(handler);
    },
    async invoke(command, args) {
      calls.push({ command, args: structuredClone(args) });
      if (command === "history") return args.action === "list" ? [] : null;
      if (command === "companion") {
        if (args.action === "start") {
          bridge.inbox.active = true;
          bridge.inbox.enabled = true;
          bridge.inbox.port = args.port ?? 27121;
        }
        if (args.action === "stop") {
          bridge.inbox.active = false;
          bridge.inbox.enabled = false;
        }
        if (args.action === "ack") {
          if (bridge.failAck) throw new Error("inbox write failed");
          bridge.inbox.entries = bridge.inbox.entries.filter(
            (e) => !args.ids.includes(e.id),
          );
        }
        if (args.action === "clear") bridge.inbox.entries = [];
        return structuredClone(bridge.inbox);
      }
      if (command === "initial")
        return {
          version: "0.2.0",
          session: structuredClone(profile ?? saved),
          warning: null,
          theme: "light",
        };
      if (command === "contest" && args.action === "catalog")
        return { parent: "C:\\contests", lastRoot: null, entries: [] };
      if (command === "contest" && args.action === "draft") return null;
      if (command === "lsp_available") return false;
      if (command === "format_python") return { text: args.source, edits: [] };
      if (command === "persist") {
        profile = structuredClone(args.session);
        return null;
      }
      if (
        command === "set_theme" ||
        command === "cancel" ||
        command === "close_window" ||
        command === "lsp_shutdown" ||
        command === "print_document"
      )
        return null;
      if (command === "archive_recovery") {
        archive ??= structuredClone(args.session);
        return null;
      }
      if (command === "recovered_drafts") return structuredClone(archive);
      if (command === "compare_output") {
        const actual = args.row.stdout,
          expected = args.expected;
        return {
          verdict:
            expected == null
              ? "executed"
              : (
                    args.checker.mode === "tokens"
                      ? actual.trim().split(/\s+/).join(" ") ===
                        expected.trim().split(/\s+/).join(" ")
                      : actual === expected
                  )
                ? "passed"
                : "mismatch",
          first_difference: null,
        };
      }
      if (command === "checkpoint_draft") {
        previous = structuredClone(args.session);
        return null;
      }
      if (command === "previous_draft") return structuredClone(previous);
      if (command === "read_workspace")
        return structuredClone(files.get(args.path));
      if (command === "save_workspace") {
        if (bridge.deferWorkspace)
          return new Promise((resolve) => {
            pendingWorkspace = resolve;
          });
        return "workspace-hash";
      }
      if (command === "save_tests" || command === "save_output")
        return "export-hash";
      if (command === "choose_file" || command === "choose_folder")
        return choices.shift() ?? null;
      if (command === "read_folder")
        return structuredClone(files.get(args.path));
      if (command === "read_file") return structuredClone(files.get(args.path));
      if (command === "save_file") {
        if (bridge.deferSave)
          return new Promise((resolve) => {
            pendingSave = resolve;
          });
        return "saved-hash";
      }
      if (command === "run_batch") {
        if (bridge.deferRun)
          return new Promise((resolve) => {
            pendingRun = resolve;
          });
        return bridge.runRows ?? args.batch.tests.map(() => response());
      }
      if (command === "discover_tools")
        return ["cpp", "python"].map((language) => ({
          language,
          tool: {
            executable: `C:\\tools\\${language === "cpp" ? "g++" : "python"}.exe`,
            arguments: language === "cpp" ? ["-O0"] : [],
          },
          version: language === "cpp" ? "g++ 14.2.0" : "Python 3.11.9",
          error: null,
        }));
      if (command === "probe") return "Test tool 1.0";
      throw new Error(`Unexpected mock command ${command}`);
    },
  };
  return bridge;
}
async function setup(bridge = fakeBridge()) {
  const root = document.createElement("div");
  root.id = "app";
  document.body.append(root);
  const app = await createApplication(bridge, root);
  return {
    app,
    bridge,
    root,
    cleanup() {
      app.dispose();
      root.remove();
    },
  };
}

const $ = (h, id) => h.root.querySelector(`#${id}`);
const tab = (h, id) => h.root.querySelector(`[data-editor-tab="${id}"]`);
const group = node => node.closest(".editor-pane");
const codeTabs = h => [...h.root.querySelectorAll('[data-editor-tab]:not([data-editor-tab^="@"])')];
function dragTab(from, to, x, y) {
  const transfer = new window.DataTransfer();
  const send = (type, target) => {
    const event = new window.DragEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { dataTransfer: { value: transfer }, clientX: { value: x }, clientY: { value: y } });
    target.dispatchEvent(event);
  };
  send("dragstart", from);
  send("dragover", to);
  send("drop", to);
}
const choice = (h, id) => [...$(h, id).querySelectorAll("input")].find(input => input.checked)?.value;
function pickChoice(h, id, value) {
  $(h, id).querySelector(`input[value="${value}"]`).checked = true;
}
const edit = (h, text) => {
  const editor = h.app.getEditor(h.app.session.activeId);
  editor.view.dispatch({
    changes: { from: 0, to: editor.view.state.doc.length, insert: text },
  });
};
test("the manual update button checks and downloads, but refuses to install when saving fails", async () => {
  const bridge = fakeBridge();
  const invoke = bridge.invoke.bind(bridge);
  const steps = [];
  let failSave = true;
  bridge.invoke = async (command, args) => {
    if (command === "initial") return { ...await invoke(command, args), update_mode: "installed" };
    if (command === "check_update") {
      steps.push(command);
      return { version: "0.36.0", portableUrl: null };
    }
    if (command === "download_update" || command === "install_update") {
      assert.equal(args.version, "0.36.0");
      steps.push(command);
      return;
    }
    if (command === "persist") {
      steps.push(command);
      if (failSave) throw Error("Хранилище недоступно");
    }
    return invoke(command, args);
  };
  const h = await setup(bridge);
  try {
    assert.equal($(h, "header-update").hidden, true);
    edit(h, "draft for restart");
    await h.app.perform("settings");
    h.root.querySelector('[data-settings-tab="updates"]').click();
    const button = $(h, "check-update");
    assert.equal(button.textContent, "Проверить и обновить");
    button.click();
    await tick();
    assert.match($(h, "header-update").textContent, /0\.36\.0/);
    assert.deepEqual(steps.slice(-3), ["check_update", "download_update", "persist"]);
    assert.match($(h, "update-status").textContent, /Хранилище недоступно/);
    assert.equal(h.root.inert, false);

    await h.app.perform("close-settings");
    const stepsBeforeBadge = [...steps];
    $(h, "header-update").click();
    await tick();
    assert.equal(h.root.querySelector('[data-settings-page="updates"]').hidden, false);
    assert.deepEqual(steps, stepsBeforeBadge);
    failSave = false;
    await h.app.perform("check-update");
    assert.deepEqual(steps.slice(-4), ["check_update", "download_update", "persist", "install_update"]);
    assert.equal(calls(h, "persist").at(-1).args.session.docs[0].text, "draft for restart");
  } finally {
    h.cleanup();
  }
});

test("portable update opens the ZIP in the browser and leaves the session running", async () => {
  const bridge = fakeBridge();
  const invoke = bridge.invoke.bind(bridge);
  const url = "https://github.com/Boodoochai/belemde-releases/releases/download/v0.36.0/belemde-0.36.0-windows-x64-portable-review.zip";
  bridge.invoke = async (command, args) => {
    if (command === "initial") return { ...await invoke(command, args), update_mode: "portable" };
    if (command === "check_update") return { version: "0.36.0", portableUrl: url };
    if (command === "download_update" || command === "install_update") assert.fail(command);
    if (command === "open_location") assert.deepEqual(args, { kind: "url", target: url });
    return invoke(command, args);
  };
  const h = await setup(bridge);
  try {
    assert.equal($(h, "check-update").textContent, "Проверить и скачать ZIP");
    await h.app.perform("check-update");
    assert.equal($(h, "header-update").textContent, "Доступна 0.36.0");
    assert.equal($(h, "check-update").textContent, "Скачать ZIP 0.36.0");
    assert.equal(calls(h, "open_location").length, 1);
    assert.equal(h.root.inert, false);
  } finally {
    h.cleanup();
  }
});

test("a manual check with no update reports the current version and does not install", async () => {
  const bridge = fakeBridge();
  const invoke = bridge.invoke.bind(bridge);
  bridge.invoke = async (command, args) => {
    if (command === "initial") return { ...await invoke(command, args), update_mode: "installed" };
    if (command === "check_update") return null;
    if (command === "download_update" || command === "install_update") assert.fail(command);
    return invoke(command, args);
  };
  const h = await setup(bridge);
  try {
    await h.app.perform("check-update");
    assert.equal($(h, "update-status").textContent, "Установлена актуальная версия.");
    assert.equal($(h, "header-update").hidden, true);
    assert.equal($(h, "check-update").disabled, false);
  } finally {
    h.cleanup();
  }
});
const field = (h, id, value) => {
  $(h, id).value = value;
  $(h, id).dispatchEvent(new Event("input", { bubbles: true }));
};
const calls = (h, command) =>
  h.bridge.calls.filter((c) => c.command === command);

test("test editing, duplication and exclusion persist through restart without losing data", async () => {
  const b = fakeBridge(true,true); let h = await setup(b);
  try {
    field(h,"test-input","custom input");
    await h.app.perform("edit-test");
    $(h,"test-title-input").value = "Граница";
    $(h,"test-enabled-input").checked = false;
    $(h,"test-form").dispatchEvent(new Event("submit",{cancelable:true}));
    assert.equal(h.app.session.tasks[0].tests[0].name,"Граница");
    await h.app.perform("duplicate-test");
    const [a,b] = h.app.session.tasks[0].tests;
    assert.notEqual(a.id,b.id); assert.equal(b.stdin,"custom input");
    await h.app.closeApplication(); h.cleanup(); h = await setup(h.bridge);
    assert.equal(h.app.session.tasks[0].tests.length,2);
    assert.equal(h.app.session.tasks[0].tests[0].enabled,false);
    assert.equal(h.app.session.tasks[0].tests[0].stdin,"custom input");
  } finally { h.cleanup(); }
});

test("vertical error-only test navigation skips filtered successes", async () => {
  const h = await setup(fakeBridge(true,true));
  try {
    for (let i=0;i<8;i++) await h.app.perform("add-test");
    h.bridge.runRows = h.app.session.tasks[0].tests.map((_,i) => response(i===2 || i===7 ? "runtime_error" : "executed", String(i)));
    await h.app.perform("run");
    assert.equal($(h,"test-selector").hidden, false);
    assert.equal($(h,"test-selector").classList.contains("pane-tabs"), true);
    $(h,"test-selector").querySelector("[data-test]").click();
    $(h,"test-errors-only").checked=true; $(h,"test-errors-only").dispatchEvent(new Event("change"));
    const tabs = $(h,"test-selector").querySelectorAll("[data-test]"); assert.equal(tabs.length,2);
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(h.app.session.tasks[0].selectedTest, tabs[0].dataset.test);
    assert.equal($(h,"result-body").querySelector(".program-output").textContent, "2");
    tabs[0].focus(); tabs[0].dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}));
    assert.equal(h.app.session.tasks[0].selectedTest,h.app.session.tasks[0].tests[7].id);
    assert.equal(document.activeElement.dataset.test,h.app.session.tasks[0].tests[7].id);
  } finally {h.cleanup();}
});

test("excluded scores are removed from the batch total while the individual result remains available", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await h.app.perform("add-test");
    h.bridge.runRows = [3, 7].map(score => ({ ...response("scored"), score, score_max: 10 }));
    await h.app.perform("run");
    assert.match($(h, "batch-summary").textContent, /10 из 20 баллов/);
    await h.app.perform("toggle-test");
    assert.match($(h, "batch-summary").textContent, /3 из 10 баллов/);
    assert.match($(h, "result-time").textContent, /7 \/ 10/);
  } finally { h.cleanup(); }
});

test("disk conflict resolution preserves line endings and Undo restores the previous buffer", async () => {
  const b = fakeBridge(true, true);
  const path = "C:\\work\\main.cpp";
  const original = "local\r\nsecond";
  Object.assign(b.saved.docs[0], { path, text: original, savedText: original, hash: "old" });
  b.files.set(path, { path, text: "disk\nsecond\n", hash: "new" });
  const h = await setup(b);
  try {
    await h.app.perform("compare-source-conflict");
    $(h, "conflict-use-disk").click();
    await tick();
    const doc = h.app.session.docs[0];
    assert.equal(doc.text, b.files.get(path).text);
    const view = h.app.getEditor(doc.id).view;
    assert.equal(view.state.lineBreak, "\n");
    assert.equal(view.state.doc.lines, 3);
    assert.equal(doc.savedText, doc.text);
    assert.equal(doc.hash, "new");
    assert.ok(undo(view));
    assert.equal(doc.text, original);
    assert.equal(view.state.lineBreak, "\r\n");
  } finally { h.cleanup(); }
});

test("a delayed disk check cannot overwrite an edit made while conflict resolution is pending", async () => {
  const b = fakeBridge(true, true);
  const path = "C:\\work\\main.cpp";
  Object.assign(b.saved.docs[0], { path, text: "local", savedText: "base", hash: "old" });
  const disk = { path, text: "disk", hash: "new" };
  b.files.set(path, disk);
  const h = await setup(b);
  try {
    await h.app.perform("compare-source-conflict");
    const invoke = b.invoke.bind(b);
    let finish;
    b.invoke = (command, args) => command === "read_file"
      ? new Promise(resolve => { finish = resolve; }) : invoke(command, args);
    $(h, "conflict-use-disk").click();
    await tick();
    assert.equal(typeof finish, "function");
    edit(h, "typed during disk read");
    finish(disk);
    await tick();
    const doc = h.app.session.docs[0];
    assert.equal(doc.text, "typed during disk read");
    assert.equal(doc.savedText, "base");
    assert.equal(doc.hash, "old");
    assert.equal(calls(h, "save_file").length, 0);
  } finally { h.cleanup(); }
});

test("closing a pending keep-buffer confirmation cancels the write", async () => {
  const b = fakeBridge(true, true), path = "C:\\work\\main.cpp";
  Object.assign(b.saved.docs[0], { path, text: "local", savedText: "base", hash: "old" });
  const disk = { path, text: "disk", hash: "new" };
  b.files.set(path, disk);
  const h = await setup(b);
  try {
    await h.app.perform("compare-source-conflict");
    const invoke = b.invoke.bind(b);
    let finish;
    b.invoke = (command, args) => command === "read_file"
      ? new Promise(resolve => { finish = resolve; }) : invoke(command, args);
    $(h, "conflict-keep-buffer").click();
    assert.equal($(h, "conflict-use-disk").disabled, true);
    await h.app.perform("close-text");
    finish(disk);
    await tick();
    assert.equal(h.app.session.docs[0].hash, "old");
    assert.equal(calls(h, "save_file").length, 0);
  } finally { h.cleanup(); }
});

test("a timeout shows its original limit after the settings change and the result is reopened", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await h.app.perform("add-test");
    const task = h.app.session.tasks[0];
    task.localLimitMs = 1500;
    h.bridge.runRows = [response("timeout"), response("executed")];
    await h.app.perform("run");
    const tabs = $(h, "test-selector").querySelectorAll("[data-test]");
    tabs[1].click();
    task.localLimitMs = 6000;
    tabs[0].click();
    assert.match($(h, "result-body").textContent, /лимит 1,5 с/);
    assert.equal($(h, "result-stale").hidden, false);
  } finally { h.cleanup(); }
});

test("renaming targets the test that opened the form even if batch completion selects another failure", async () => {
  const h=await setup(fakeBridge(true,true)); let running;
  try {
    await h.app.perform("add-test");
    const [first,second]=h.app.session.tasks[0].tests, original=first.name;
    h.bridge.deferRun=true; running=h.app.perform("run"); await tick();
    await h.app.perform("edit-test"); $(h,"test-title-input").value="Renamed second";
    h.bridge.finishRun([response("runtime_error",""),response("executed","")]); await running;
    assert.equal(h.app.session.tasks[0].selectedTest,first.id);
    $(h,"test-form").dispatchEvent(new Event("submit",{cancelable:true}));
    assert.equal(first.name,original); assert.equal(second.name,"Renamed second");
  } finally {h.bridge.finishRun([]);await running;h.cleanup();}
});

test("source save failure remains visible when incoming import tasks update their separate indicator", async () => {
  const b = fakeBridge(true,true), h = await setup(b), base = b.invoke.bind(b);
  try {
    h.app.session.settings.format_on_save=false; edit(h,"keep this");
    b.invoke=(c,a)=> c==="save_file" ? Promise.reject(Error("disk write refused")) : base(c,a);
    b.choices.push({path:"C:\\work\\file.cpp",hash:null});
    await assert.rejects(h.app.perform("save"),/disk write refused/);
    assert.equal($(h,"save-state").textContent,"Не удалось сохранить");
    b.inbox.entries=[received()]; await h.app.refreshInbox(true);
    assert.match($(h,"save-state").title,/disk write refused/);
    assert.equal($(h,"inbox-status").hidden,false);
    b.invoke=base; b.choices.push({path:"C:\\work\\file.cpp",hash:null});
    await h.app.perform("save");
    assert.equal($(h,"save-state").textContent,"Сохранено в файл");
  } finally {h.cleanup();}
});

test("tool panes retain their contents and leave the editor and ordinary dialogs accessible", async () => {
  const h = await setup(labBridge());
  try {
    await h.app.perform("live");
    const pane = $(h, "run-console");
    assert.equal(group(pane), group($(h,"work-tab-run")));
    assert.equal(group(pane).dataset.active,"run");
    field(h, "console-stdin", "retained");
    $(h,"work-tab-tests").click();
    assert.equal(pane.hidden,true);
    $(h,"work-tab-run").click();
    assert.equal($(h,"console-stdin").value,"retained");
    edit(h,"source remains editable");
    assert.equal(h.app.session.docs[0].text,"source remains editable");
    await h.app.perform("settings");
    assert.equal($(h,"settings-dialog").open,true);
    await h.app.perform("close-settings");
    $(h, "work-tab-tests").click();
    assert.equal(group($(h,"work-tests")).dataset.active,"tests");
    assert.equal($(h,"run-console").hidden,true);
  } finally { h.cleanup(); }
});

test("expanded input refuses to overwrite a concurrent edit and diff navigation reaches later differences", async () => {
  const h = await setup(fakeBridge(true,true));
  try {
    field(h,"test-input","before"); await h.app.perform("expand-input");
    $(h,"expanded-text").value = "expanded edit";
    field(h,"test-input","concurrent"); await h.app.perform("apply-text");
    assert.equal(h.app.session.tasks[0].tests[0].stdin,"concurrent");
    assert.equal($(h,"text-error").hidden,false);
    await h.app.perform("close-text"); await h.app.perform("compare");
    field(h,"test-expected","a\n"+"same\n".repeat(150)+"b");
    h.bridge.runRows = [response("mismatch","x\n"+"same\n".repeat(150)+"y")];
    await h.app.perform("run"); await h.app.perform("expand-diff");
    assert.match($(h,"expanded-diff").textContent,/Различие 1 из 2/);
    const next = $(h, "expanded-diff").querySelector('[data-action="diff-next"]');
    next.focus();
    next.click();
    assert.match($(h,"expanded-diff").textContent,/Различие 2 из 2/);
    assert.match($(h,"expanded-diff").querySelector(".focused").textContent,/152by/);
    assert.equal(document.activeElement.dataset.action, "diff-previous");
  } finally { h.cleanup(); }
});

test("the task owns its limit and shared number tolerances are editable beside the test", async () => {
  const h = await setup(fakeBridge(true,true));
  try {
    await h.app.perform("task-run-settings");
    assert.equal($(h,"task-run-limit").closest("#test-settings-run"), $(h,"test-settings-run"));
    $(h,"task-run-limit").value="1.25"; $(h,"task-run-limit").dispatchEvent(new Event("change"));
    assert.equal(h.app.session.tasks[0].localLimitMs,1250);
    await h.app.perform("run"); assert.equal(calls(h,"run_batch").at(-1).args.batch.run_ms,1250);
    $(h,"task-run-limit").value="-1"; $(h,"task-run-limit").dispatchEvent(new Event("change"));
    assert.equal(h.app.session.tasks[0].localLimitMs,1250); assert.equal($(h,"limit-error").hidden,false);
    await h.app.perform("reset-task-limit"); assert.equal(h.app.session.tasks[0].localLimitMs,undefined);
    await h.app.perform("close-task-run-settings");
    await h.app.perform("compare");
    await h.app.perform("edit-test");
    pickChoice(h, "checker", "float");
    $(h, "checker").dispatchEvent(new Event("change"));
    await h.app.perform("comparison-settings");
    assert.equal($(h,"test-settings-test").hidden, false);
    assert.equal($(h, "settings-dialog").open, false);
    assert.ok(document.activeElement === $(h, "test-absolute"));
    $(h,"test-absolute").value="0.01";
    $(h,"test-form").dispatchEvent(new Event("submit", { cancelable:true }));
    await tick();
    assert.equal(h.app.session.settings.absolute_epsilon,0.01);
  } finally { h.cleanup(); }
});

test("import input and expected text preserve source and a recent file opens without another picker", async () => {
  const h = await setup(fakeBridge(true,true));
  try {
    edit(h,"int main(){}");
    for (const [action,path,text] of [["import-input","C:\\input.txt","1 2"],["import-expected","C:\\answer.txt","3"]]) {
      h.bridge.files.set(path,{path,text,hash:"test"}); h.bridge.choices.push({path}); await h.app.perform(action);
    }
    assert.equal(h.app.session.docs[0].text,"int main(){}");
    assert.equal(h.app.session.tasks[0].tests[0].stdin,"1 2");
    assert.equal(h.app.session.tasks[0].tests[0].expected,"3");
    const path = "C:\\recent.cpp"; h.bridge.files.set(path,{path,text:"recent",hash:"disk"});
    h.app.session.settings.recent_files=[path];
    const pickers = calls(h,"choose_file").length;
    await h.app.perform("recent"); $(h,"recent-content").querySelector("button").click(); await tick(); await tick();
    assert.equal(h.app.session.docs[0].text,"recent");
    assert.equal(calls(h,"choose_file").length,pickers);
  } finally { h.cleanup(); }
});

test("late console input acknowledgements cannot clear or close the next console", async () => {
  for (const action of ["send", "eof"]) {
    const b = labBridge(),
      h = await setup(b),
      base = b.invoke.bind(b);
    let resolve;
    try {
      await h.app.perform("live");
      h.root.querySelector('[data-console-mode="live"]').click();
      $(h, "console-start").click();
      await tick();
      b.invoke = (c, a) =>
        c === "workbench" && a.action === (action === "send" ? "input" : "eof")
          ? new Promise((r) => (resolve = r))
          : base(c, a);
      $(h, "console-stdin").value = "old";
      $(h, `console-${action}`).click();
      await tick();
      b.finishLab({ status: "live", verdict: "executed", stdout: "old" });
      await h.app.workbench.refresh();
      await h.app.perform("live");
      h.root.querySelector('[data-console-mode="live"]').click();
      $(h, "console-start").click();
      await tick();
      $(h, "console-stdin").value = "new";
      resolve({});
      await tick();
      assert.equal($(h, "console-stdin").value, "new");
      assert.equal($(h, "console-send").disabled, false);
      await h.app.perform("stop");
    } finally {
      resolve?.({});
      await tick();
      h.cleanup();
    }
  }
});
test("unchanged diagnostic reports preserve expanded details across refresh", async () => {
  const b = labBridge(),
    h = await setup(b);
  try {
    await h.app.perform("diagnostic");
    await h.app.workbench.action("start");
    b.finishLab({ status: "diagnostic", rows: [], flags: ["-g"], total: 0 });
    await h.app.workbench.refresh();
    const details = $(h, "lab-report").querySelector("details");
    details.open = true;
    await h.app.workbench.refresh();
    assert.ok($(h, "lab-report").querySelector("details") === details);
    assert.equal(details.open, true);
    assert.match($(h, "lab-progress").textContent, /Диагностика/);
  } finally {
    h.cleanup();
  }
});
test("the command palette can explicitly restart analysis without changing code", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await tick();
    edit(h, "keep code");
    const before = calls(h, "lsp_available").length;
    await h.app.perform("palette");
    assert.equal($(h, "command-restart-analysis"), null);
    $(h, "palette-input").value = "перезапустить подсказки";
    $(h, "palette-input").dispatchEvent(new Event("input"));
    const button = $(h, "palette-results").querySelector(
      '[data-action="restart-analysis"]',
    );
    assert.ok(button);
    button.click();
    await tick();
    assert.equal(calls(h, "lsp_available").length, before + 1);
    assert.equal(h.app.session.docs[0].text, "keep code");
  } finally {
    h.cleanup();
  }
});

test("preferences stay unchanged until the disk write succeeds and duplicate submits are ignored", async () => {
  const b = fakeBridge(true, true),
    h = await setup(b),
    base = b.invoke.bind(b);
  let reject,
    n = 0;
  try {
    await h.app.perform("settings");
    $(h, "setting-font").value = "20";
    b.invoke = (c, a) =>
      c === "persist" ? (n++, new Promise((_, r) => (reject = r))) : base(c, a);
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal(h.app.session.settings.font_size, 14);
    assert.equal(n, 1);
    const cancel = new Event("cancel", { cancelable: true });
    $(h, "settings-dialog").dispatchEvent(cancel);
    assert.equal(cancel.defaultPrevented, true);
    reject(Error("disk failed"));
    await tick();
    assert.equal(h.app.session.settings.font_size, 14);
    assert.equal($(h, "settings-dialog").open, true);
    assert.match($(h, "settings-error").textContent, /disk failed/);
  } finally {
    reject?.(Error("end"));
    h.cleanup();
  }
});

test("Stop during ordinary tool discovery prevents a late batch start", async () => {
  const b = fakeBridge(true, true),
    h = await setup(b),
    base = b.invoke.bind(b);
  let resolve,
    running,
    again,
    discoveries = 0;
  try {
    h.app.session.settings.tools.cpp.executable = "";
    b.invoke = (c, a) =>
      c === "discover_tools"
        ? (discoveries++, new Promise((r) => (resolve = r)))
        : base(c, a);
    running = h.app.perform("run");
    await tick();
    await h.app.perform("stop");
    again = h.app.perform("run");
    await tick();
    await h.app.perform("stop");
    resolve([
      {
        language: "cpp",
        tool: { executable: "C:\\tools\\g++.exe", arguments: [] },
        error: null,
      },
    ]);
    await running;
    await again;
    assert.equal(discoveries, 1);
    assert.equal(calls(h, "run_batch").length, 0);
    assert.equal($(h, "run-label").textContent, "Запустить");
  } finally {
    resolve?.([]);
    await running;
    await again;
    h.cleanup();
  }
});

test("background status and typing preserve task and example buttons, focus and inline navigation", async () => {
  const h = await setup(labBridge());
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    await h.app.perform("add-test");
    const taskButton = $(h, "contest-nav").querySelectorAll("button")[1],
      fileButton = codeTabs(h)[0],
      example = $(h, "test-selector").firstElementChild;
    taskButton.focus();
    await h.app.workbench.refresh();
    assert.ok(document.activeElement === taskButton);
    edit(h, "new text");
    assert.equal($(h, "contest-nav").querySelectorAll("button")[1], taskButton);
    assert.equal(codeTabs(h)[0], fileButton);
    assert.equal($(h, "test-selector").firstElementChild, example);
    assert.equal($(h, "contest-nav").hidden, false);
  } finally {
    h.cleanup();
  }
});

test("editing code preserves expanded output and translates Python syntax failures", async () => {
  const b = fakeBridge(true, true),
    h = await setup(b);
  try {
    b.runRows = [
      {
        ...response("syntax_error", ""),
        stderr: '  File "source-py.py", line 2\nSyntaxError: invalid syntax',
        exit_code: 1,
      },
    ];
    await h.app.perform("run");
    assert.equal($(h, "result-badge").textContent, "Ошибка синтаксиса");
    assert.equal(
      $(h, "result-body").querySelector(".diagnostic-link").dataset.line,
      "2",
    );
    const details = $(h, "result-body").querySelector("details");
    details.open = true;
    edit(h, "changed once");
    edit(h, "changed twice");
    assert.equal($(h, "result-body").querySelector("details"), details);
    assert.equal(details.open, true);
    assert.equal(
      $(h, "result-body").querySelector(".diagnostic-link").disabled,
      true,
    );
  } finally {
    h.cleanup();
  }
});

test("a formatter reply for the previous language cannot replace current code", async () => {
  const b = fakeBridge(true, true),
    h = await setup(b),
    base = b.invoke.bind(b);
  let resolve, pending;
  try {
    pickChoice(h, "language", "python");
    $(h, "language").dispatchEvent(new Event("change"));
    edit(h, "x=1\n");
    b.invoke = (c, a) =>
      c === "format_python" ? new Promise((r) => (resolve = r)) : base(c, a);
    pending = h.app.perform("format");
    await tick();
    pickChoice(h, "language", "cpp");
    $(h, "language").dispatchEvent(new Event("change"));
    resolve({
      text: "x = 1\n",
      edits: [{ from: 0, to: 4, insert: "x = 1\n" }],
    });
    await pending;
    assert.equal(h.app.session.docs[0].text, "x=1\n");
    assert.equal(h.app.session.docs[0].language, "cpp");
  } finally {
    resolve?.({ text: "", edits: [] });
    await pending;
    h.cleanup();
  }
});

test("legacy auto-format preferences do not change typed, pasted or saved code", async () => {
  const b = fakeBridge(true, true), invoke = b.invoke.bind(b);
  b.saved.settings.format_on_edit = true;
  b.saved.settings.format_on_save = true;
  let requests = 0;
  b.invoke = (command, args) => {
    if (command !== "format_python") return invoke(command, args);
    requests++;
    return Promise.resolve({
      text: "x = 2\n",
      edits: [{ from: 0, to: args.source.length, insert: "x = 2\n" }],
    });
  };
  const h = await setup(b);
  try {
    pickChoice(h, "language", "python");
    $(h, "language").dispatchEvent(new Event("change"));
    const view = h.app.getEditor(h.app.session.activeId).view;
    const write = (insert, userEvent) => view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert },
      userEvent,
    });
    write("x=1", "input.type");
    await new Promise(resolve => setTimeout(resolve, 1250));
    assert.equal(view.state.doc.toString(), "x=1");
    assert.equal(requests, 0);
    write("x=2  ", "input.paste");
    b.choices.push({ path: "C:\\work\\a.py", hash: null });
    await h.app.perform("save");
    assert.equal(requests, 0);
    assert.equal(calls(h, "save_file").at(-1).args.text, "x=2  ");
    assert.equal(view.state.doc.toString(), "x=2  ");
    await h.app.perform("format");
    assert.equal(requests, 1);
    assert.equal(view.state.doc.toString(), "x = 2\n");
    assert.ok(undo(view));
    assert.equal(view.state.doc.toString(), "x=2  ");
    await new Promise(resolve => setTimeout(resolve, 1250));
    assert.equal(requests, 1);
    assert.equal(view.state.doc.toString(), "x=2  ");
  } finally {
    h.cleanup();
  }
});

test("a slow autosave does not enqueue duplicate snapshots on every timer tick", async () => {
  const b = fakeBridge(true, true);
  b.saved.settings.autosave_ms = 500;
  const h = await setup(b),
    base = b.invoke.bind(b);
  let release,
    attempts = 0;
  try {
    b.invoke = async (c, a) => {
      if (c === "persist") {
        attempts++;
        if (attempts === 1) await new Promise((r) => (release = r));
      }
      return base(c, a);
    };
    edit(h, "autosaved");
    for (let i = 0; i < 100 && !release; i++) await tick();
    assert.ok(release);
    await new Promise((r) => setTimeout(r, 1100));
    release();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(attempts, 1);
    assert.equal(
      calls(h, "persist").at(-1).args.session.docs[0].text,
      "autosaved",
    );
  } finally {
    release?.();
    h.cleanup();
  }
});

test("the direct Save button saves and restores editing focus", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    h.app.session.settings.format_on_save = false;
    edit(h, "int main() {}\n");
    h.bridge.choices.push({ path: "C:\\work\\main.cpp", hash: null });
    const save = $(h, "save-button");
    save.focus();
    save.click();
    await tick();
    assert.equal(calls(h, "save_file").at(-1).args.text, "int main() {}\n");
    assert.equal(
      h.app
        .getEditor(h.app.session.activeId)
        .view.contentDOM.getAttribute("aria-label"),
      "Редактор main.cpp",
    );
    assert.equal(h.app.getEditor(h.app.session.activeId).view.hasFocus, true);
  } finally {
    h.cleanup();
  }
});

test("the inline task strip supports keyboard navigation and saves the preceding task", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    const run = $(h, "run-button");
    await createBook(h);
    const [a, second] = h.app.contest.contest.tasks;
    await h.app.selectTask(a.id);
    edit(h, "A unsaved");
    assert.equal($(h, "context-bar"), null);
    assert.ok(h.root.querySelector(".editor-pane-tabs"));
    assert.equal($(h, "run-button"), run);
    assert.equal(run.closest("#work-tests")?.id, "work-tests");
    assert.equal($(h, "contest-nav").closest(".app-header"), h.root.querySelector(".app-header"));
    const activeTask = $(h, "contest-nav").querySelector('[aria-current="true"]');
    assert.equal(activeTask.dataset.tone, "progress");
    assert.equal(activeTask.dataset.statusSymbol, "•");
    assert.equal(activeTask.hasAttribute("data-started"), false);
    assert.match(activeTask.getAttribute("aria-label"), /В работе/);
    activeTask.focus();
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(document.activeElement.dataset.task, second.id);
    document.activeElement.click();
    await tick();
    assert.equal($(h, "contest-nav").hidden, false);
    assert.equal(h.app.contest.contest.activeTask, second.id);
    assert.equal($(h, "contest-nav").querySelector('[aria-current="true"]').textContent, "B");
    assert.equal(
      b.books.get(h.app.contest.root).tasks[0].files[0].text,
      "A unsaved",
    );
    assert.equal(solutions(h.app.contest.contest.tasks[2]).length, 0);
    $(h, "contest-nav").querySelector('[aria-current="true"]').focus();
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "End",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(document.activeElement.dataset.task, h.app.contest.contest.tasks.at(-1).id);
    $(h, "work-tab-statement").click();
    await tick();
    assert.equal($(h, "mark-local-task").hidden, false);
    $(h, "mark-local-task").click();
    await tick();
    assert.equal(second.solved, true);
    assert.equal($(h, "next-editor-task"), null);
    $(h, "contest-title").click();
    await tick();
    assert.equal(h.app.screen, "tasks");
  } finally {
    h.cleanup();
  }
});

test("the home page returns to the current contest editor and recovery commands are searchable", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    const task = h.app.contest.contest.tasks[0];
    await h.app.selectTask(task.id);
    edit(h, "int main(){}");
    const tabId = h.app.session.activeId;
    await h.app.perform("recent");
    assert.equal(h.app.screen, "contests");
    assert.equal($(h, "home-workspace").hidden, false);
    assert.equal($(h, "home-return").textContent, "К редактору");
    await h.app.perform("resume-work");
    assert.equal(h.app.contest.contest.activeTask, task.id);
    assert.equal(h.app.session.activeId, tabId);
    assert.equal(h.app.getEditor(tabId).view.state.doc.toString(), "int main(){}");
    assert.equal(h.app.getEditor(tabId).view.hasFocus, true);
    await h.app.perform("palette");
    const search = $(h, "palette-input");
    for (const [action, query] of [
      ["copy-contest", "копию контеста"],
      ["reload-contest", "перечитать файлы"],
      ["recover-contest", "конфликта контест"],
      ["template-current", "файл шаблоном"],
      ["draft", "к отдельному файлу"],
    ]) {
      search.value = query;
      search.dispatchEvent(new Event("input"));
      assert.ok($(h, "palette-results").querySelector('[data-action="' + action + '"]'));
    }
    $(h, "palette-dialog").close();
    await h.app.perform("tasks");
    await h.app.perform("recent");
    assert.equal($(h, "home-return").textContent, "К задачам");
    await h.app.perform("resume-work");
    assert.equal(h.app.screen, "tasks");
  } finally {
    h.cleanup();
  }
});

test("creating a contest starts with its name while folder and initial language remain editable", async () => {
  const h = await setup(contestBridge());
  try {
    await h.app.perform("new-contest");
    assert.equal($(h, "new-contest-language").closest("details"), null);
    assert.equal(document.activeElement, $(h, "contest-name"));
    $(h, "contest-parent").value = "D:\\rounds";
    pickChoice(h, "new-contest-language", "python");
    $(h, "contest-name").value = "Small Round";
    await h.app.createContest();
    assert.equal(
      calls(h, "contest").find((c) => c.args.action === "create").args.parent,
      "D:\\rounds",
    );
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    assert.equal(h.app.session.docs[0].language, "python");
  } finally {
    h.cleanup();
  }
});

test("collapsed tool arguments still accept and persist exact compiler argv", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await h.app.perform("settings");
    assert.equal($(h, "settings-description").hidden, true);
    assert.equal($(h, "args-cpp").closest("details").open, false);
    $(h, "args-cpp").closest("details").open = true;
    $(h, "args-cpp").value = '-std=c++23 "-DHELLO=hello world"';
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal($(h, "settings-dialog").open, false);
    assert.deepEqual(h.app.session.settings.tools.cpp.arguments, [
      "-std=c++23",
      "-DHELLO=hello world",
    ]);
  } finally {
    h.cleanup();
  }
});

test("the Run tab sends the exact field without changing the selected test", async () => {
  const h = await setup(labBridge());
  try {
    assert.equal($(h, "run-console").hidden, true);
    field(h, "test-input", "test data");
    $(h, "work-tab-run").click();
    assert.equal($(h, "run-console").hidden, false);
    const input = $(h, "console-stdin");
    field(h, "console-stdin", "42 🐍\nlast line");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    await tick();
    const spec = calls(h, "workbench").find(call => call.args.action === "start").args.spec;
    assert.equal(spec.input, "42 🐍\nlast line");
    assert.equal(spec.inputFromField, true);
    assert.equal(input.readOnly, true);
    assert.equal($(h, "console-input-actions").hidden, true);
    assert.equal($(h, "run-group").hidden, true);
    await h.app.perform("toggle-panel");
    assert.equal($(h, "run-group").hidden, false);
    await h.app.perform("toggle-panel");
    assert.equal($(h, "run-group").hidden, true);
    h.bridge.finishLab({ status: "live", verdict: "executed", stdout: "42", stderr: "note" });
    await h.app.workbench.refresh();
    assert.equal($(h, "console-stdout").value, "42\n[stderr]\nnote");
    assert.equal(input.readOnly, false);
    assert.equal(input.value, spec.input);
    assert.equal($(h, "test-input").value, "test data");
    assert.equal(calls(h, "workbench").some(call => ["input", "eof"].includes(call.args.action)), false);
  } finally { h.cleanup(); }
});

test("the contest catalog shows paths only when names need disambiguation", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    b.catalog.entries = [
      { name: "Round", root: "C:\\rounds\\first" },
      { name: "Practice", root: "D:\\practice" },
    ];
    await h.app.perform("recent");
    assert.equal(
      $(h, "home-contests").querySelectorAll(".contest-path").length,
      0,
    );
    b.catalog.entries.push({ name: "Round", root: "D:\\rounds\\second" });
    await h.app.perform("recent");
    assert.deepEqual(
      Array.from(
        $(h, "home-contests").querySelectorAll(".contest-path"),
        (el) => el.textContent,
      ),
      ["C:\\rounds\\first", "D:\\rounds\\second"],
    );
    assert.equal($(h, "run-group").hidden, true);
  } finally {
    h.cleanup();
  }
});

test("home filters recent files and contests by path, clears empty results and keeps matching rows", async () => {
  const b = contestBridge(), h = await setup(b);
  try {
    b.catalog.entries = [{ name: "Тур", root: "D:\\Раунды\\Осень" }];
    h.app.session.settings.recent_files = ["C:\\Код\\main.cpp", "D:\\Архив\\main.cpp"];
    await h.app.perform("recent");
    const row = $(h, "recent-content").querySelector("button");
    assert.equal($(h, "home-current-name").textContent, h.app.session.docs.find(d => d.id === h.app.session.activeId).name);
    $(h, "home-return").dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    assert.equal(document.activeElement, $(h, "home-search"));
    field(h, "home-search", "код MAIN");
    assert.equal($(h, "recent-content").querySelector("button"), row);
    assert.equal($(h, "home-contest-group").hidden, true);
    field(h, "home-search", "осень");
    assert.equal($(h, "home-file-group").hidden, true);
    assert.match($(h, "home-contests").textContent, /Осень/);
    field(h, "home-search", "missing");
    assert.equal($(h, "home-empty").hidden, false);
    $(h, "home-clear-search").click();
    assert.equal(document.activeElement, $(h, "home-search"));
    assert.equal($(h, "recent-content").children.length, 2);
    assert.equal($(h, "home-contest-group").hidden, false);
  } finally { h.cleanup(); }
});

test("command search exposes the full catalog, wraps focus and closes on outside click", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    const opener = h.root.querySelector('.app-header [data-action="palette"]');
    opener.focus();
    opener.click();
    await tick();
    const search = $(h, "palette-input");
    assert.equal(document.activeElement, search);
    assert.equal($(h, "panel-dock").dataset.presentation, "palette");
    assert.equal($(h, "panel-backdrop").hidden, false);
    assert.equal($(h, "command-run"), null);
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    assert.equal(document.activeElement.dataset.action, "close-palette");
    field(h, "palette-input", "F5");
    assert.ok($(h, "command-run"));
    field(h, "palette-input", "несуществующая команда");
    assert.equal($(h, "palette-empty").hidden, false);
    $(h, "panel-backdrop").click();
    await tick();
    assert.equal($(h, "palette-dialog").open, false);
    assert.equal($(h, "main-surface").inert, false);
    assert.equal(document.activeElement, opener);
  } finally { h.cleanup(); }
});

test("success notices expire while import errors remain in their own indicator across successful saves", async () => {
  const b = fakeBridge(true, true),
    h = await setup(b);
  try {
    h.app.session.settings.format_on_save = false;
    b.choices.push({ path: "C:\\work\\main.cpp", hash: null });
    await h.app.perform("save");
    assert.equal($(h, "message").className, "quiet-notice");
    await new Promise((resolve) => setTimeout(resolve, 2900));
    assert.equal($(h, "message").hidden, true);
    await h.app.perform("save");
    b.inbox.error = "receiver failed";
    await h.app.refreshInbox(true);
    await h.app.perform("save");
    await new Promise((resolve) => setTimeout(resolve, 2900));
    assert.equal($(h, "inbox-status").hidden, false);
    assert.equal($(h, "inbox-status").classList.contains("danger"), true);
    assert.match($(h, "inbox-status").title, /receiver failed/);
    b.inbox.error = null; await h.app.refreshInbox(true);
    assert.equal($(h, "inbox-status").hidden, true);
  } finally {
    h.cleanup();
  }
});

test("legacy workspace is archived intact before focusing the active draft", async () => {
  const h = await setup();
  try {
    assert.equal(h.app.session.docs.length, 1);
    assert.equal(h.app.session.tasks.length, 1);
    assert.equal(h.app.session.recent.length, 0);
    assert.equal(h.app.session.folder, null);
    assert.equal(calls(h, "archive_recovery")[0].args.session.docs.length, 2);
    await h.app.perform("palette");
    $(h, "palette-input").value = "файлы из прежней версии";
    $(h, "palette-input").dispatchEvent(new Event("input"));
    assert.ok($(h, "command-recovery"));
    $(h, "palette-dialog").close();
    assert.equal($(h, "documents"), null);
    assert.equal(h.root.querySelector("footer"), null);
    assert.equal(h.root.querySelectorAll(".app-header details").length, 0);
    assert.equal($(h, "contest-strip").hidden, true);
  } finally {
    h.cleanup();
  }
});

test("home shows files and contests on the main page and keeps common test actions in the editor", async () => {
  const h = await setup(fakeBridge(false));
  try {
    assert.equal(h.app.screen, "editor");
    assert.ok(tab(h, h.app.session.activeId));
    $(h, "workspace-button").click();
    await tick();
    assert.equal(h.app.screen, "contests");
    const home = $(h, "home-workspace");
    assert.equal(home.hidden, false);
    assert.equal($(h, "new-button").closest("#home-workspace"), home);
    assert.equal($(h, "open-button").closest("#home-workspace"), home);
    assert.equal($(h, "context-bar"), null);
    assert.equal(h.root.querySelector("#panel-dock > dialog[open]"), null);
    home.querySelector('[data-action="settings"]').click();
    await tick();
    assert.equal($(h, "settings-dialog").open, true);
    await h.app.perform("close-settings");
    await h.app.perform("resume-work");
    assert.equal($(h, "run-button").closest("#work-tests")?.id, "work-tests");
    assert.equal($(h, "contest-strip").hidden, true);
    assert.equal($(h, "save-button").closest(".editor-pane"), group(tab(h, h.app.session.activeId)));
    assert.equal(tab(h, h.app.session.activeId).textContent, h.app.session.docs[0].name);
    assert.equal($(h, "contest-monitor").hidden, true);
    assert.equal($(h, "task-run-settings").closest("#work-tests"), $(h, "work-tests"));
    assert.equal(group($(h, "work-tab-tests")).querySelectorAll("[data-editor-tab]").length, 2);
    assert.equal($(h, "run-one").hidden, true);
    assert.equal($(h, "debug-test").hidden, false);
    assert.equal($(h, "test-selector").hidden, true);
    assert.equal($(h, "expected-controls").hidden, true);
    await h.app.perform("compare");
    assert.equal($(h, "expected-controls").hidden, false);
    assert.equal($(h, "checker").querySelectorAll('input[type="radio"]').length, 4);
    pickChoice(h, "checker", "exact");
    $(h, "checker").dispatchEvent(new Event("change"));
    assert.equal(h.app.session.tasks[0].tests[0].checker, "exact");
    await h.app.perform("add-test");
    assert.equal($(h, "test-selector").hidden, false);
    assert.equal($(h, "expected-controls").hidden, true);
    await h.app.perform("run");
    assert.equal(calls(h, "run_batch").at(-1).args.batch.tests.length, 2);
  } finally {
    h.cleanup();
  }
});

test("New always creates a standalone file and leaves contest code and the preceding standalone file recoverable", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    edit(h, "old standalone");
    field(h, "test-input", "old input");
    await createBook(h);
    const root = h.app.contest.root;
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "contest code");
    field(h, "test-input", "contest input");
    await h.app.perform("new");
    assert.equal(h.app.contest, null);
    assert.equal(h.app.screen, "editor");
    assert.equal($(h, "new-file-dialog").open, false);
    assert.equal(b.books.get(root).tasks[0].files[0].text, "contest code");
    assert.equal(
      b.books.get(root).tasks[0].examples.tests[0].stdin,
      "contest input",
    );
    await h.app.perform("restore");
    assert.equal(h.app.session.docs[0].text, "old standalone");
    assert.equal($(h, "test-input").value, "old input");
  } finally {
    h.cleanup();
  }
});

test("Open from a contest opens the original disk file and Save writes that path, while the contest remains intact", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const root = h.app.contest.root;
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "contest");
    b.choices.push({ path: "C:\\work\\scratch.py", hash: "original" });
    b.files.set("C:\\work\\scratch.py", {
      path: "C:\\work\\scratch.py",
      text: "print(2)",
      hash: "original",
    });
    await h.app.perform("open");
    assert.equal(h.app.contest, null);
    assert.equal(h.app.session.docs[0].path, "C:\\work\\scratch.py");
    edit(h, "print(3)");
    await h.app.perform("save");
    const saved = calls(h, "save_file").at(-1).args;
    assert.equal(saved.path, "C:\\work\\scratch.py");
    assert.equal(saved.expectedHash, "original");
    assert.equal(solutions(b.books.get(root).tasks[0]).length, 1);
    assert.equal(b.books.get(root).tasks[0].files[0].text, "contest");
  } finally {
    h.cleanup();
  }
});

test("cancelled and failed Open keep the contest context, current code, inputs and editor identity", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "keep contest");
    field(h, "test-input", "keep input");
    const root = h.app.contest.root,
      editor = h.app.getEditor(h.app.session.activeId);
    await h.app.perform("open");
    b.choices.push({ path: "C:\\missing.py", hash: null });
    const invoke = b.invoke.bind(b);
    b.invoke = (c, a) =>
      c === "read_file"
        ? Promise.reject(new Error("missing file"))
        : invoke(c, a);
    await assert.rejects(h.app.perform("open"), /missing file/);
    assert.equal(h.app.contest.root, root);
    assert.equal(h.app.getEditor(h.app.session.activeId), editor);
    assert.equal(editor.view.state.doc.toString(), "keep contest");
    assert.equal($(h, "test-input").value, "keep input");
    assert.equal(calls(h, "checkpoint_draft").length, 0);
  } finally {
    h.cleanup();
  }
});

function singleReceived(code = "A", n = 1) {
  const e = received(code, n);
  e.problem.batch.size = 1;
  return e;
}

test("single browser problem previews without a contest and opens a templated, durable standalone file", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    edit(h, "previous file");
    field(h, "test-input", "previous input");
    b.inbox.entries = [singleReceived()];
    await h.app.perform("browser-import");
    assert.equal(choice(h, "import-target"), "standalone");
    assert.equal($(h, "import-new-fields").hidden, true);
    assert.equal($(h, "import-rows").querySelector("select"), null);
    await h.app.perform("close-import");
    assert.equal(h.app.session.docs[0].text, "previous file");
    await h.app.perform("browser-import");
    await h.app.applyImport();
    assert.equal(b.books.size, 0);
    assert.equal(h.app.contest, null);
    assert.equal(h.app.screen, "editor");
    assert.equal($(h, "test-input").value, "1 2\r\n");
    assert.equal($(h, "test-expected").value, "3\r\n");
    assert.equal(h.app.session.docs[0].path, null);
    assert.equal(b.inbox.entries.length, 0);
    assert.ok(calls(h, "persist").some((c) => c.args.session.tasks[0].source));
    await h.app.perform("restore");
    assert.equal(h.app.session.docs[0].text, "previous file");
    assert.equal($(h, "test-input").value, "previous input");
  } finally {
    h.cleanup();
  }
});

test("single reimport and failed acknowledgement preserve source, undo, custom examples and the previous file", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    edit(h, "previous");
    b.inbox.entries = [singleReceived()];
    b.failAck = true;
    await h.app.perform("browser-import");
    await h.app.applyImport();
    assert.equal($(h, "import-dialog").open, true);
    assert.equal(b.inbox.entries.length, 1);
    const editor = h.app.getEditor(h.app.session.activeId);
    edit(h, "working solution");
    editor.view.dispatch({ selection: { anchor: 2, head: 4 } });
    await h.app.perform("add-test");
    field(h, "test-input", "custom");
    b.failAck = false;
    await h.app.applyImport();
    assert.equal(h.app.getEditor(h.app.session.activeId), editor);
    assert.equal(editor.view.state.selection.main.head, 4);
    assert.equal(h.app.session.tasks[0].tests.length, 2);
    assert.equal(b.inbox.entries.length, 0);
    assert.ok(undo(editor.view));
    assert.equal(editor.view.state.doc.toString(), "");
    await h.app.perform("restore");
    assert.equal(h.app.session.docs[0].text, "previous");
  } finally {
    h.cleanup();
  }
});

test("failed standalone import persistence leaves both the incoming packet and the current editable file intact", async () => {
  const b = contestBridge(),
    h = await setup(b),
    invoke = b.invoke.bind(b);
  try {
    edit(h, "keep file");
    const editor = h.app.getEditor(h.app.session.activeId);
    b.inbox.entries = [singleReceived()];
    await h.app.perform("browser-import");
    b.invoke = (c, a) =>
      c === "persist" && a.session.tasks[0].source
        ? Promise.reject(new Error("disk full"))
        : invoke(c, a);
    await h.app.applyImport();
    assert.equal(b.inbox.entries.length, 1);
    assert.equal(h.app.session.docs[0].text, "keep file");
    assert.equal(h.app.getEditor(h.app.session.activeId), editor);
    assert.equal($(h, "import-dialog").open, true);
    assert.match($(h, "import-error").textContent, /disk full/);
  } finally {
    h.cleanup();
  }
});

test("autosave cannot interleave an old profile while a standalone import commit is pending", async () => {
  const b = contestBridge();
  b.saved.settings.autosave_ms = 500;
  const h = await setup(b),
    invoke = b.invoke.bind(b);
  let finish;
  try {
    edit(h, "before");
    b.inbox.entries = [singleReceived()];
    await h.app.perform("browser-import");
    b.invoke = (c, a) =>
      c === "persist" && a.session.tasks[0].source
        ? new Promise((resolve) => {
            finish = async () => resolve(await invoke(c, a));
          })
        : invoke(c, a);
    const importing = h.app.applyImport();
    await tick();
    const count = calls(h, "persist").length;
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(calls(h, "persist").length, count);
    assert.equal(b.inbox.entries.length, 1);
    await finish();
    await importing;
    assert.equal(b.inbox.entries.length, 0);
    assert.ok(h.app.session.tasks[0].source);
  } finally {
    h.cleanup();
  }
});

test("a failed context detach restores the prior durable profile and keeps the incoming packet unacknowledged", async () => {
  const b = contestBridge(),
    h = await setup(b),
    invoke = b.invoke.bind(b);
  try {
    edit(h, "previous file");
    b.inbox.entries = [singleReceived()];
    await h.app.perform("browser-import");
    b.invoke = (c, a) =>
      c === "contest" && a.action === "draft"
        ? Promise.reject(new Error("catalog write failed"))
        : invoke(c, a);
    await h.app.applyImport();
    assert.equal(b.inbox.entries.length, 1);
    assert.equal(h.app.session.docs[0].text, "previous file");
    const persisted = calls(h, "persist").at(-1).args.session;
    assert.equal(persisted.docs[0].text, "previous file");
    assert.equal(persisted.tasks[0].source, undefined);
  } finally {
    h.cleanup();
  }
});

test("single import from a contest preserves its code and opens independently, while partial contest batches stay contests", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const root = h.app.contest.root;
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "contest stays");
    b.inbox.entries = [received()];
    await h.app.perform("browser-import");
    assert.notEqual(choice(h, "import-target"), "standalone");
    await h.app.perform("close-import");
    b.inbox.entries = [singleReceived()];
    await h.app.perform("browser-import");
    assert.equal(choice(h, "import-target"), "standalone");
    await h.app.applyImport();
    assert.equal(h.app.contest, null);
    assert.equal(b.books.get(root).tasks[0].files[0].text, "contest stays");
    assert.equal(b.catalog.lastRoot, null);
    assert.equal($(h, "standalone-round").hidden, false);
    assert.ok($(h, "work-tab-submissions"));
    await h.app.perform("codeforces-verdicts");
    assert.equal($(h, "cf-history-panel").hidden, false);
    assert.equal($(h, "cf-filter-task").getAttribute("aria-pressed"), "true");
  } finally {
    h.cleanup();
  }
});

test("the selected batch chooses standalone or contest by its declared size rather than arrival count", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    const single = singleReceived(),
      batch = received("B", 2);
    batch.problem.batch.id = "contest-batch";
    b.inbox.entries = [single, batch];
    await h.app.perform("browser-import");
    assert.equal(choice(h, "import-target"), "standalone");
    $(h, "import-batch").value = $(h, "import-batch").options[1].value;
    $(h, "import-batch").dispatchEvent(new Event("change"));
    assert.equal(choice(h, "import-target"), "new");
    assert.equal(
      $(h, "import-target").querySelector('[value="standalone"]').disabled,
      true,
    );
  } finally {
    h.cleanup();
  }
});

test("switching the language reseeds an untouched template and preserves user-written code", async () => {
  const h = await setup(fakeBridge(false));
  try {
    pickChoice(h, "language", "python");
    $(h, "language").dispatchEvent(new Event("change"));
    assert.equal(
      h.app.session.docs[0].text,
      templatesModel.defaultTemplates().python.text,
    );
    assert.match(h.app.session.docs[0].name, /\.py$/);
    edit(h, "my source");
    pickChoice(h, "language", "cpp");
    $(h, "language").dispatchEvent(new Event("change"));
    assert.equal(h.app.session.docs[0].text, "my source");
  } finally {
    h.cleanup();
  }
});

for (const view of ["editor", "tasks", "contests"])
  test(`restart restores the ${view} context without starting a run`, async () => {
    const b = contestBridge();
    let h = await setup(b);
    try {
      edit(h, "standalone");
      await createBook(h);
      await h.app.selectTask(h.app.contest.contest.tasks[2].id);
      edit(h, "C source");
      field(h, "test-input", "C input");
      if (view === "tasks") await h.app.perform("tasks");
      if (view === "contests") await h.app.perform("recent");
      await h.app.closeApplication();
      h.cleanup();
      h = await setup(b);
      assert.equal(h.app.screen, view);
      assert.equal(calls(h, "run_batch").length, 0);
      await h.app.selectTask(h.app.contest.contest.tasks[2].id);
      assert.equal(h.app.session.docs[0].text, "C source");
      assert.equal($(h, "test-input").value, "C input");
    } finally {
      h.cleanup();
    }
  });

test("adding an independent file to a new contest copies code, examples and cursor while retaining the original editor", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    edit(h, "my code");
    field(h, "test-input", "my input");
    await h.app.perform("compare");
    field(h, "test-expected", "my answer");
    const editor = h.app.getEditor(h.app.session.activeId);
    editor.view.dispatch({ selection: { anchor: 2, head: 5 } });
    await h.app.perform("attach-contest");
    $(h, "attach-name").value = "Saved as contest";
    await h.app.applyAttach();
    assert.equal(h.app.screen, "editor");
    assert.equal(h.app.contest.contest.name, "Saved as contest");
    assert.equal(h.app.session.docs[0].text, "my code");
    assert.equal($(h, "test-input").value, "my input");
    assert.equal($(h, "test-expected").value, "my answer");
    assert.equal(
      h.app.getEditor(h.app.session.activeId).view.state.selection.main.head,
      5,
    );
    await h.app.perform("draft");
    assert.equal(h.app.getEditor(h.app.session.activeId), editor);
    assert.ok(undo(editor.view));
    assert.equal(editor.view.state.doc.toString(), "");
  } finally {
    h.cleanup();
  }
});

test("adding to an existing contest uses a free task and never overwrites its existing file", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const root = h.app.contest.root;
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "A stays");
    await h.app.perform("draft");
    edit(h, "independent code");
    field(h, "test-input", "sample");
    await h.app.perform("attach-contest");
    $(h, "attach-target").value = root;
    await h.app.applyAttach();
    assert.equal(h.app.contest.root, root);
    assert.equal(h.app.contest.contest.tasks[0].files[0].text, "A stays");
    assert.equal(
      h.app.contest.contest.tasks[1].files[0].text,
      "independent code",
    );
    assert.equal(b.books.size, 1);
  } finally {
    h.cleanup();
  }
});

test("failed attachment retains the standalone editor and source, with an actionable error in the dialog", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const root = h.app.contest.root;
    await h.app.perform("draft");
    edit(h, "keep standalone");
    const editor = h.app.getEditor(h.app.session.activeId);
    await h.app.perform("attach-contest");
    $(h, "attach-target").value = root;
    b.failContest = true;
    await h.app.applyAttach();
    assert.equal(h.app.contest, null);
    assert.equal(h.app.getEditor(h.app.session.activeId), editor);
    assert.equal(h.app.session.docs[0].text, "keep standalone");
    assert.equal($(h, "attach-dialog").open, true);
    assert.equal($(h, "attach-error").hidden, false);
    assert.equal(b.catalog.lastRoot, null);
  } finally {
    h.cleanup();
  }
});

test("CodeMirror retains undo and redo across appearance changes", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    const doc = h.app.session.docs[0],
      editor = h.app.getEditor(doc.id);
    edit(h, "print(1)");
    await h.app.perform("settings");
    pickChoice(h, "setting-theme", "dark");
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal(h.app.getEditor(doc.id), editor);
    assert.ok(undo(editor.view));
    assert.equal(doc.text, "");
    assert.ok(redo(editor.view));
    assert.equal(doc.text, "print(1)");
  } finally {
    h.cleanup();
  }
});

test("first launch has one empty input, expected answer stays optional and no setup modal opens", async () => {
  const h = await setup(fakeBridge(false));
  try {
    assert.equal(
      h.app.session.docs[0].text,
      templatesModel.defaultTemplates().cpp.text,
    );
    assert.equal(h.app.session.tasks[0].tests.length, 1);
    assert.equal($(h, "expected-controls").hidden, true);
    assert.equal($(h, "settings-dialog").open, false);
    assert.equal($(h, "result-pane").hidden, true);
    await h.app.perform("run");
    assert.equal($(h, "result-pane").hidden, false);
    assert.equal(calls(h, "discover_tools").length, 1);
    assert.equal(calls(h, "run_batch").length, 1);
    assert.equal(calls(h, "run_batch")[0].args.batch.tests.length, 1);
  } finally {
    h.cleanup();
  }
});

test("New clears code and examples, retains language and settings, and previous draft is restorable", async () => {
  const h = await setup();
  try {
    const before = structuredClone(h.app.session);
    await h.app.perform("new");
    assert.equal(h.app.session.docs.length, 1);
    assert.equal(h.app.session.docs[0].text, "");
    assert.equal(h.app.session.tasks[0].tests.length, 1);
    assert.equal(h.app.session.tasks[0].tests[0].stdin, "");
    assert.deepEqual(h.app.session.settings, before.settings);
    assert.equal(h.app.session.docs[0].language, before.docs[0].language);
    await h.app.perform("restore");
    assert.equal(h.app.session.docs[0].text, before.docs[0].text);
    assert.deepEqual(h.app.session.tasks[0].tests, before.tasks[0].tests);
    assert.equal(h.app.session.docs.length, 1);
  } finally {
    h.cleanup();
  }
});

test("opening a file replaces one draft with clean input regardless of filename history", async () => {
  const h = await setup();
  try {
    const old = h.app.session.docs[0].text;
    h.bridge.choices.push({ path: "C:\\work\\a.py", hash: "disk" });
    h.bridge.files.set("C:\\work\\a.py", {
      path: "C:\\work\\a.py",
      text: "print(5)",
      hash: "disk",
    });
    await h.app.perform("open");
    assert.equal(h.app.session.docs.length, 1);
    assert.equal(h.app.session.docs[0].text, "print(5)");
    assert.equal(h.app.session.docs[0].language, "python");
    assert.equal(h.app.session.tasks[0].tests.length, 1);
    assert.equal(h.app.session.tasks[0].tests[0].stdin, "");
    await h.app.perform("restore");
    assert.equal(h.app.session.docs[0].text, old);
  } finally {
    h.cleanup();
  }
});

test("cancelling Open preserves code and previous checkpoint", async () => {
  const h = await setup();
  try {
    const before = JSON.stringify(h.app.session);
    await h.app.perform("open");
    assert.equal(JSON.stringify(h.app.session), before);
    assert.equal(calls(h, "checkpoint_draft").length, 0);
  } finally {
    h.cleanup();
  }
});

test("late Open cannot replace edits typed while native dialog is pending", async () => {
  const b = fakeBridge(true, true),
    invoke = b.invoke.bind(b);
  let choose;
  b.invoke = (command, args) =>
    command === "choose_file"
      ? new Promise((resolve) => (choose = resolve))
      : invoke(command, args);
  const h = await setup(b);
  try {
    const open = h.app.perform("open");
    edit(h, "new edit");
    b.files.set("C:\\work\\a.py", {
      path: "C:\\work\\a.py",
      text: "disk",
      hash: "disk",
    });
    choose({ path: "C:\\work\\a.py", hash: "disk" });
    await assert.rejects(open, /изменился/);
    assert.equal(h.app.session.docs[0].text, "new edit");
    assert.equal(calls(h, "checkpoint_draft").length, 0);
  } finally {
    h.cleanup();
  }
});

test("one Run always includes every added input; first failure becomes selected", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    field(h, "test-input", "first");
    await h.app.perform("add-test");
    field(h, "test-input", "second");
    h.bridge.runRows = [
      response("executed", "one"),
      response("mismatch", "two"),
    ];
    await h.app.perform("run");
    const batch = calls(h, "run_batch")[0].args.batch;
    assert.deepEqual(
      batch.tests.map((t) => t.stdin),
      ["first", "second"],
    );
    assert.equal(h.app.session.tasks[0].selectedTest, batch.tests[1].id);
    assert.match($(h, "result-body").textContent, /two/);
    assert.match($(h, "result-badge").textContent, /не совпал/);
  } finally {
    h.cleanup();
  }
});

test("run uses immutable source and input snapshots and shows stale output after edits", async () => {
  const b = fakeBridge(true, true);
  b.deferRun = true;
  const h = await setup(b);
  try {
    edit(h, "old source");
    field(h, "test-input", "old input");
    const running = h.app.perform("run");
    await tick();
    edit(h, "new source");
    field(h, "test-input", "new input");
    b.finishRun([response("executed", "old result")]);
    await running;
    const batch = calls(h, "run_batch")[0].args.batch;
    assert.equal(batch.source, "old source");
    assert.equal(batch.tests[0].stdin, "old input");
    assert.equal($(h, "result-badge").textContent, "Выполнено без проверки");
    assert.equal($(h, "result-stale").hidden, false);
    assert.match($(h, "result-stale").textContent, /Код изменён/);
    assert.match($(h, "result-body").textContent, /old result/);
  } finally {
    h.cleanup();
  }
});

test("Stop replaces Run and stale progress from an unrelated run is ignored", async () => {
  const b = fakeBridge(true, true);
  b.deferRun = true;
  const h = await setup(b);
  try {
    const running = h.app.perform("run");
    await tick();
    assert.equal($(h, "run-button").dataset.action, "stop");
    b.emit("test-complete", {
      id: "unrelated",
      test: 0,
      response: response("passed", "wrong"),
    });
    assert.doesNotMatch($(h, "result-body").textContent, /wrong/);
    await h.app.perform("stop");
    assert.equal(calls(h, "cancel").length, 1);
    b.finishRun([response("cancelled", "")]);
    await running;
    assert.equal($(h, "run-button").dataset.action, "run");
    const first = calls(h, "run_batch")[0].args.batch.id;
    b.deferRun = false;
    await h.app.perform("run");
    assert.notEqual(calls(h, "run_batch")[1].args.batch.id, first);
  } finally {
    h.cleanup();
  }
});

test("editing expected output rechecks stored stdout without executing code again", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    h.bridge.runRows = [response("executed", "15\n")];
    await h.app.perform("run");
    await h.app.perform("compare");
    field(h, "test-expected", "15\n");
    await new Promise((r) => setTimeout(r, 160));
    assert.equal($(h, "result-badge").textContent, "Пройден");
    assert.equal(calls(h, "run_batch").length, 1);
    assert.ok(calls(h, "compare_output").length >= 2);
    field(h, "test-expected", "16\n");
    await new Promise((r) => setTimeout(r, 160));
    assert.match($(h, "result-badge").textContent, /не совпал/);
    assert.equal(calls(h, "run_batch").length, 1);
    await h.app.perform("remove-expected");
    assert.equal($(h, "result-badge").textContent, "Выполнено без проверки");
    assert.equal($(h, "expected-controls").hidden, true);
  } finally {
    h.cleanup();
  }
});

test("expected empty string differs from no comparison", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    h.bridge.runRows = [response("executed", "")];
    await h.app.perform("run");
    await h.app.perform("compare");
    const request = calls(h, "compare_output").at(-1).args;
    assert.equal(request.expected, "");
    assert.equal(h.app.session.tasks[0].tests[0].has_expected, true);
    await h.app.perform("remove-expected");
    assert.equal(h.app.session.tasks[0].tests[0].expected, null);
  } finally {
    h.cleanup();
  }
});

test("changing checker rechecks the same output and retains selected input", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await h.app.perform("compare");
    field(h, "test-expected", "15");
    await h.app.perform("run");
    pickChoice(h, "checker", "exact");
    $(h, "checker").dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(calls(h, "compare_output").at(-1).args.checker.mode, "exact");
    assert.equal(calls(h, "run_batch").length, 1);
    assert.match($(h, "result-badge").textContent, /не совпал/);
  } finally {
    h.cleanup();
  }
});

test("adding an input retains results for unchanged inputs and deleting selects an existing input", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await h.app.perform("run");
    const first = h.app.session.tasks[0].tests[0].id;
    await h.app.perform("add-test");
    assert.equal($(h, "test-selector").hidden, false);
    $(h, "test-selector").querySelector(`[data-test="${first}"]`).click();
    assert.match($(h, "result-body").textContent, /15/);
    assert.equal($(h, "result-badge").textContent, "Пройден");
    await h.app.perform("edit-test");
    assert.equal($(h, "delete-test").closest("#test-settings-test"), $(h, "test-settings-test"));
    $(h, "delete-test").click();
    assert.equal(h.app.session.tasks[0].tests.length, 1);
    assert.equal($(h, "test-selector").hidden, true);
    assert.equal(
      h.app.session.tasks[0].selectedTest,
      h.app.session.tasks[0].tests[0].id,
    );
  } finally {
    h.cleanup();
  }
});

test("Save As cancellation preserves the buffer and skips formatting", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    edit(h, "int main(){}");
    await h.app.perform("save-as");
    assert.equal(h.app.session.docs[0].path, null);
    assert.equal(h.app.session.docs[0].text, "int main(){}");
    assert.equal(calls(h, "save_file").length, 0);
  } finally {
    h.cleanup();
  }
});

test("typing during a pending save remains dirty and a following save uses returned disk hash", async () => {
  const b = fakeBridge(true, true);
  b.deferSave = true;
  const h = await setup(b);
  try {
    h.app.session.settings.format_on_save = false;
    edit(h, "first");
    b.choices.push({ path: "C:\\work\\a.cpp", hash: "old" });
    const save = h.app.perform("save");
    await tick();
    edit(h, "later");
    b.finishSave("newhash");
    await save;
    const doc = h.app.session.docs[0];
    assert.equal(doc.savedText, "first");
    assert.equal(doc.text, "later");
    assert.equal(model.dirty(doc), true);
    b.deferSave = false;
    await h.app.perform("save");
    assert.equal(calls(h, "save_file")[1].args.expectedHash, "newhash");
    assert.equal(model.dirty(doc), false);
  } finally {
    h.cleanup();
  }
});

test("New cannot replace a buffer while its explicit save is pending", async () => {
  const b = fakeBridge(true, true);
  b.deferSave = true;
  const h = await setup(b);
  try {
    h.app.session.settings.format_on_save = false;
    edit(h, "keep");
    b.choices.push({ path: "C:\\work\\a.cpp", hash: null });
    const save = h.app.perform("save");
    await tick();
    await h.app.perform("new");
    assert.equal(h.app.session.docs[0].text, "keep");
    b.finishSave();
    await save;
  } finally {
    h.cleanup();
  }
});

test("Enter follows syntax indentation and expands matching curly braces in one step", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    const view = h.app.getEditor(h.app.session.activeId).view;
    const enter = (text, at = text.length) => {
      edit(h, text);
      view.dispatch({ selection: { anchor: at } });
      view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      return view.state.doc.toString();
    };
    assert.equal(enter("int main() {"), "int main() {\n    ");
    assert.equal(enter("int main() {\n\t  "), "int main() {\n\t  \n    ");
    assert.equal(enter("int main() {  }", 12), "int main() {\n    \n}");
    assert.equal(view.state.selection.main.head, "int main() {\n    ".length);
    assert.ok(undo(view));
    assert.equal(view.state.doc.toString(), "int main() {  }");
    const nestedPair = "int main() {\n    if (ok) { \t } // keep\n}";
    assert.equal(enter(nestedPair, nestedPair.indexOf("\t")),
      "int main() {\n    if (ok) {\n        \n    } // keep\n}");
    assert.equal(view.state.selection.main.head, "int main() {\n    if (ok) {\n        ".length);
    assert.equal(enter("int main() {\n    if (ok) {\n        f();\n    }"),
      "int main() {\n    if (ok) {\n        f();\n    }\n    ");
    assert.equal(enter("int main() {\n  work();  "), "int main() {\n  work();  \n    ");
    assert.equal(enter("// {  }", 5), "// { \n }");
    const crlf = "int main() {\r\n\tif (ok) {}\r\n}";
    const { replaceSource } = await frontend("source-text");
    replaceSource(view, crlf);
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to - 1 } });
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert.equal(view.state.sliceDoc(), "int main() {\r\n\tif (ok) {\r\n\t    \r\n\t}\r\n}");
    assert.equal(view.state.doc.lineAt(view.state.selection.main.head).number, 3);
    replaceSource(view, "int main() {\n}");
    edit(h, "int main() {\n  ");
    view.dispatch({ changes: { from: view.state.doc.length, insert: "}" }, userEvent: "input.type" });
    assert.equal(view.state.doc.toString(), "int main() {\n  }");
    pickChoice(h, "language", "python");
    $(h, "language").dispatchEvent(new Event("change"));
    assert.equal(enter("if ready:"), "if ready:\n    ");
    assert.equal(enter("if ready:\n  print(1)  "), "if ready:\n  print(1)  \n  ");
    assert.equal(enter("if ready:\n  foo(\n      arg)"), "if ready:\n  foo(\n      arg)\n  ");
    assert.equal(enter("if ready:\n  if other:"), "if ready:\n  if other:\n      ");
    const dictionary = "if ready:\n  values = {}";
    assert.equal(enter(dictionary, dictionary.indexOf("}")), "if ready:\n  values = {\n      \n  }");
    const fstring = "msg = f'{}'";
    assert.equal(enter(fstring, fstring.indexOf("}")), "msg = f'{\n}'");
  } finally {
    h.cleanup();
  }
});

test("save failure keeps path, hash and unsaved text intact", async () => {
  const b = fakeBridge(true, true),
    invoke = b.invoke.bind(b);
  b.invoke = (command, args) =>
    command === "save_file"
      ? Promise.reject(new Error("conflict"))
      : invoke(command, args);
  const h = await setup(b);
  try {
    h.app.session.settings.format_on_save = false;
    edit(h, "keep");
    b.choices.push({ path: "C:\\work\\a.cpp", hash: "old" });
    await assert.rejects(h.app.perform("save"), /conflict/);
    assert.equal(h.app.session.docs[0].path, null);
    assert.equal(h.app.session.docs[0].text, "keep");
    assert.equal(h.app.session.docs[0].hash, "");
  } finally {
    h.cleanup();
  }
});

test("unavailable history cannot prevent saving a solution or persisting its new path", async () => {
  const b = fakeBridge(true, true),
    base = b.invoke.bind(b);
  b.invoke = (command, args) =>
    command === "history"
      ? Promise.reject(new Error("fixture history unavailable"))
      : base(command, args);
  const h = await setup(b);
  try {
    h.app.session.settings.format_on_save = false;
    edit(h, "keep this code");
    b.choices.push({ path: "C:\\work\\saved.cpp", hash: null });
    await h.app.perform("save");
    assert.equal(calls(h, "save_file").at(-1).args.text, "keep this code");
    assert.equal(h.app.session.docs[0].savedText, "keep this code");
    assert.equal(
      calls(h, "persist").at(-1).args.session.docs[0].path,
      "C:\\work\\saved.cpp",
    );
    assert.match($(h, "message").textContent, /истори/i);
  } finally {
    h.cleanup();
  }
});

test("Save As remains persisted when history inheritance fails after the disk write", async () => {
  const b = fakeBridge(true, true),
    base = b.invoke.bind(b);
  b.invoke = (command, args) =>
    command === "history" && args.action === "inherit"
      ? Promise.reject(new Error("fixture inheritance failed"))
      : base(command, args);
  const h = await setup(b);
  try {
    h.app.session.settings.format_on_save = false;
    edit(h, "committed");
    b.choices.push({ path: "C:\\work\\new.cpp", hash: null });
    await h.app.perform("save-as");
    assert.equal(calls(h, "save_file").length, 1);
    const saved = calls(h, "persist").at(-1).args.session.docs[0];
    assert.equal(saved.path, "C:\\work\\new.cpp");
    assert.equal(saved.savedText, "committed");
    assert.equal(saved.hash, "saved-hash");
    assert.match($(h, "message").textContent, /истори/i);
  } finally {
    h.cleanup();
  }
});

test("Run and Debug still use the current source when history is unavailable", async () => {
  const b = labBridge(),
    base = b.invoke.bind(b);
  b.invoke = async (command, args) => {
    if (command === "history") throw Error("fixture damaged history");
    if (command === "debugger" && args.action === "start") {
      b.calls.push({ command, args: structuredClone(args) });
      return {
        id: args.spec.id,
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
    }
    return base(command, args);
  };
  const h = await setup(b);
  try {
    edit(h, "int main(){return 7;}");
    await h.app.perform("run");
    assert.equal(
      calls(h, "run_batch").at(-1).args.batch.source,
      "int main(){return 7;}",
    );
    assert.match($(h, "message").textContent, /истори/i);
    await h.app.perform("debug");
    assert.equal(
      calls(h, "debugger").find((c) => c.args.action === "start").args.spec
        .source,
      "int main(){return 7;}",
    );
    assert.equal(
      h.app.getEditor(h.app.session.activeId).view.state.readOnly,
      true,
    );
    assert.match($(h, "message").textContent, /истори/i);
  } finally {
    h.cleanup();
  }
});

test("compile errors are visible inline with inert raw text and a line action", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    edit(h, "int main() {\n  bad;\n}");
    const row = response("compile_error", "");
    row.stderr =
      "solution.cpp:2:3: error: <script>bad</script>\ncompile failed";
    h.bridge.runRows = [row];
    await h.app.perform("run");
    assert.match($(h, "result-badge").textContent, /компиляции/);
    assert.match($(h, "result-body").textContent, /<script>bad<\/script>/);
    assert.equal($(h, "result-body").querySelector("script"), null);
    assert.equal(
      $(h, "result-body").querySelector("[data-line]").dataset.line,
      "2",
    );
    assert.equal($(h, "result-body").querySelector("details").open, false);
    $(h, "result-body").querySelector("[data-line]").click();
    assert.equal(
      h.app
        .getEditor(h.app.session.activeId)
        .view.state.doc.lineAt(
          h.app.getEditor(h.app.session.activeId).view.state.selection.main
            .head,
        ).number,
      2,
    );
  } finally {
    h.cleanup();
  }
});

test("a mismatch shows the first difference immediately and keeps complete output and stderr accessible", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await h.app.perform("compare");
    field(h, "test-expected", "expected");
    const row = response("mismatch", "actual");
    row.stderr = "debug";
    h.bridge.runRows = [row];
    await h.app.perform("run");
    assert.equal(
      $(h, "result-body").querySelector(".diff-details").open,
      true,
    );
    assert.equal($(h, "result-body").querySelectorAll("details").length, 3);
    assert.match($(h, "result-body").querySelector(".diff-table").textContent, /actual/);
    assert.equal($(h, "result-body").querySelector(".empty-output"), null);
    assert.ok(
      [...$(h, "result-body").querySelectorAll("details:not(.diff-details)")].every(
        (d) => !d.open,
      ),
    );
    assert.equal(h.root.querySelector("[data-output]"), null);
  } finally {
    h.cleanup();
  }
});

test("Ctrl+P sends the complete source to printing; palette uses Ctrl+Shift+P", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    edit(h, "line\n".repeat(500));
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "p",
        ctrlKey: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal(calls(h, "print_document").length, 1);
    assert.equal($(h, "print-code").textContent, h.app.session.docs[0].text);
    assert.equal($(h, "palette-dialog").open, false);
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "P",
        ctrlKey: true,
        shiftKey: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal($(h, "palette-dialog").open, true);
  } finally {
    h.cleanup();
  }
});

test("Ctrl+N creates a clean draft; Ctrl+Enter runs the selected test and F5 runs all enabled tests", async () => {
  const h = await setup();
  try {
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "n",
        ctrlKey: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal(h.app.session.docs[0].text, "");
    assert.equal(h.app.session.tasks[0].tests.length, 1);
    await h.app.perform("add-test");
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal(calls(h, "run_batch").at(-1).args.batch.tests.length, 1);
    assert.equal(calls(h, "run_batch").at(-1).args.batch.tests[0].id, h.app.session.tasks[0].selectedTest);
    document.dispatchEvent(new KeyboardEvent("keydown", {key: "F5", cancelable: true}));
    await tick();
    assert.equal(calls(h, "run_batch").at(-1).args.batch.tests.length, 2);
  } finally {
    h.cleanup();
  }
});

test("invalid settings preserve the previous limits", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    const settings = structuredClone(h.app.session.settings);
    await h.app.perform("settings");
    $(h, "setting-run").value = "999999";
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.deepEqual(h.app.session.settings, settings);
    assert.equal($(h, "settings-error").hidden, false);
    assert.equal($(h, "settings-dialog").open, true);
  } finally {
    h.cleanup();
  }
});

test("epsilon changes invalidate previously computed verdicts without running again", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    await h.app.perform("compare");
    await h.app.perform("run");
    await h.app.perform("settings");
    $(h, "setting-absolute").value = "0.1";
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal(
      calls(h, "compare_output").at(-1).args.checker.absolute_epsilon,
      0.1,
    );
    assert.equal(calls(h, "run_batch").length, 1);
  } finally {
    h.cleanup();
  }
});

test("closing waits for cancellation and writes the current draft before closing the window", async () => {
  const b = fakeBridge(true, true);
  b.deferRun = true;
  const h = await setup(b);
  try {
    edit(h, "save me");
    const running = h.app.perform("run");
    await tick();
    const close = h.app.closeApplication();
    await tick();
    assert.equal(calls(h, "close_window").length, 0);
    assert.equal(calls(h, "cancel").length, 1);
    b.finishRun([response("cancelled", "")]);
    await running;
    await close;
    const persisted = calls(h, "persist").at(-1).args.session;
    assert.equal(persisted.docs[0].text, "save me");
    assert.equal(persisted.docs.length, 1);
    assert.ok(
      b.calls.findIndex((c) => c.command === "persist") <
        b.calls.findIndex((c) => c.command === "close_window"),
    );
  } finally {
    h.cleanup();
  }
});

test("failed legacy archive blocks overwriting the old persisted workspace", async () => {
  const b = fakeBridge(),
    invoke = b.invoke.bind(b);
  b.invoke = (command, args) =>
    command === "archive_recovery"
      ? Promise.reject(new Error("archive disk full"))
      : invoke(command, args);
  const h = await setup(b);
  try {
    await h.app.closeApplication();
    assert.equal(calls(h, "persist").length, 0);
    assert.equal(calls(h, "close_window").length, 0);
    assert.match($(h, "message-text").textContent, /archive disk full/);
  } finally {
    h.cleanup();
  }
});

test("recovering another legacy draft keeps only its code and inputs visible", async () => {
  const h = await setup();
  try {
    await h.app.perform("recovery");
    const buttons = $(h, "recovery-list").querySelectorAll("button");
    assert.equal(buttons.length, 2);
    buttons[1].click();
    await tick();
    assert.equal(h.app.session.docs.length, 1);
    assert.equal(h.app.session.docs[0].language, "python");
    assert.equal(h.app.session.tasks.length, 1);
    assert.match(h.app.session.docs[0].text, /import sys/);
  } finally {
    h.cleanup();
  }
});

test("failed checkpoint prevents New from discarding unsaved code", async () => {
  const b = fakeBridge(true, true),
    invoke = b.invoke.bind(b);
  b.invoke = (command, args) =>
    command === "checkpoint_draft"
      ? Promise.reject(new Error("disk full"))
      : invoke(command, args);
  const h = await setup(b);
  try {
    edit(h, "keep code");
    field(h, "test-input", "keep input");
    await assert.rejects(h.app.perform("new"), /disk full/);
    assert.equal(h.app.session.docs[0].text, "keep code");
    assert.equal(h.app.session.tasks[0].tests[0].stdin, "keep input");
  } finally {
    h.cleanup();
  }
});

test("physical Ctrl+N shortcut works with a Russian-layout key value", async () => {
  const h = await setup();
  try {
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "т",
        code: "KeyN",
        ctrlKey: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal(h.app.session.docs[0].text, "");
    assert.equal(calls(h, "checkpoint_draft").length, 1);
  } finally {
    h.cleanup();
  }
});

test("completion awaits an in-flight comparison before selecting the failed input", async () => {
  const b = fakeBridge(true, true),
    invoke = b.invoke.bind(b);
  let compare;
  b.deferRun = true;
  b.invoke = (command, args) =>
    command === "compare_output"
      ? new Promise((resolve) => (compare = resolve))
      : invoke(command, args);
  const h = await setup(b);
  try {
    await h.app.perform("add-test");
    const tests = h.app.session.tasks[0].tests;
    const running = h.app.perform("run");
    await tick();
    b.emit("test-complete", {
      id: calls(h, "run_batch")[0].args.batch.id,
      test: 0,
      response: response("executed", "actual"),
    });
    tests[0].has_expected = true;
    tests[0].expected = "different";
    h.root.querySelector(`[data-test="${tests[0].id}"]`).click();
    field(h, "test-expected", "different");
    await new Promise((r) => setTimeout(r, 150));
    h.root.querySelector(`[data-test="${tests[1].id}"]`).click();
    b.finishRun([
      response("executed", "actual"),
      response("executed", "second"),
    ]);
    await tick();
    assert.equal($(h, "run-button").dataset.action, "stop");
    compare({ verdict: "mismatch", first_difference: "changed answer" });
    await running;
    assert.equal(h.app.session.tasks[0].selectedTest, tests[0].id);
    assert.equal(calls(h, "run_batch").length, 1);
  } finally {
    h.cleanup();
  }
});

const contestModel = await frontend("contest");
const solutions = contestModel.solutionFiles;
const solutionDocs = h => h.app.session.docs.filter(doc => !contestModel.taskHelper(doc.name));

function contestBridge() {
  const b = fakeBridge(true, true),
    base = b.invoke.bind(b);
  b.books = new Map();
  b.catalog = { parent: "C:\\contests", lastRoot: null, entries: [] };
  b.failContest = false;
  b.deferNextContestSave = false;
  let pending;
  const commit = (root, book) => {
    const c = structuredClone(book);
    for (const task of c.tasks)
      for (const file of task.files)
        file.hash = createHash("sha256").update(file.text).digest("hex");
    b.books.set(root, c);
    return { root, contest: structuredClone(c) };
  };
  b.finishContestSave = () => pending?.();
  b.invoke = async (command, args) => {
    if (command !== "contest") return base(command, args);
    b.calls.push({ command, args: structuredClone(args) });
    switch (args.action) {
      case "catalog":
        return structuredClone(b.catalog);
      case "create": {
        let root = `C:\\contests\\${args.contest.name}`,
          i = 2;
        while (b.books.has(root))
          root = `C:\\contests\\${args.contest.name} (${i++})`;
        const saved = commit(root, args.contest);
        b.catalog.entries.unshift({ root, name: saved.contest.name });
        b.catalog.lastRoot = root;
        return saved;
      }
      case "open": {
        const book = b.books.get(args.root);
        if (!book) throw new Error("missing contest");
        b.catalog.lastRoot = args.root;
        return { root: args.root, contest: structuredClone(book) };
      }
      case "save":
        if (b.failContest) {
          b.recovery = {
            root: args.root,
            contest: structuredClone(args.contest),
          };
          throw new Error("CONFLICT: external edit");
        }
        if (b.deferNextContestSave) {
          b.deferNextContestSave = false;
          return new Promise(
            (resolve) =>
              (pending = () => resolve(commit(args.root, args.contest))),
          );
        }
        return commit(args.root, args.contest);
      case "backup":
        b.recovery = {
          root: args.root,
          contest: structuredClone(args.contest),
        };
        return null;
      case "recovery":
        return structuredClone(b.recovery);
      case "release":
        return null;
      case "draft":
        b.catalog.lastRoot = null;
        return null;
      default:
        throw new Error(args.action);
    }
  };
  return b;
}
async function createBook(h, name = "Round") {
  await h.app.perform("new-contest");
  $(h, "contest-name").value = name;
  await h.app.createContest();
}

test("new contest opens fifteen empty task choices, and first visit creates just the selected task file", async () => {
  const h = await setup(contestBridge());
  try {
    edit(h, "standalone stays");
    await createBook(h);
    assert.equal(h.app.screen, "tasks");
    assert.equal(
      $(h, "contest-content").querySelectorAll("[data-task]").length,
      15,
    );
    assert.ok(h.app.contest.contest.tasks.every((t) => !solutions(t).length));
    const task = h.app.contest.contest.tasks[2];
    await h.app.selectTask(task.id);
    assert.equal(h.app.screen, "editor");
    assert.equal(h.app.session.docs[0].name, "main.cpp");
    assert.equal(
      h.app.session.docs[0].path,
      "C:\\contests\\Round\\C\\main.cpp",
    );
    assert.equal(
      h.app.contest.contest.tasks.filter((t) => solutions(t).length).length,
      1,
    );
    assert.ok(tab(h, h.app.session.activeId));
    assert.deepEqual(codeTabs(h).map(tab => tab.textContent),
      ["main.cpp"]);
    assert.equal($(h, "language-dialog").open, false);
    await h.app.perform("draft");
    assert.equal(h.app.session.docs[0].text, "standalone stays");
  } finally {
    h.cleanup();
  }
});

test("task and file switching keeps separate text, cursor and undo while examples stay shared inside a task", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    const [a, b] = h.app.contest.contest.tasks;
    await h.app.selectTask(a.id);
    edit(h, "cpp code");
    field(h, "test-input", "input A");
    const cpp = h.app.session.docs[0],
      editor = h.app.getEditor(cpp.id);
    editor.view.dispatch({ selection: { anchor: 3 } });
    await h.app.perform("file-python");
    edit(h, "python code");
    const py = h.app.session.docs.find((d) => d.language === "python");
    assert.equal($(h, "test-input").value, "input A");
    await h.app.selectTask(b.id);
    edit(h, "B code");
    field(h, "test-input", "input B");
    await h.app.selectTask(a.id);
    assert.equal(h.app.session.activeId, py.id);
    assert.equal(
      h.app.session.docs.find((d) => d.id === py.id).text,
      "python code",
    );
    await h.app.selectFile(cpp.id);
    assert.equal(h.app.getEditor(cpp.id), editor);
    assert.equal(editor.view.state.selection.main.head, 3);
    assert.equal($(h, "test-input").value, "input A");
    assert.ok(undo(editor.view));
    assert.equal(cpp.text, "");
    assert.equal(py.text, "python code");
  } finally {
    h.cleanup();
  }
});

test("language action reopens an existing standard file and custom files have their own buffers", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "cpp");
    await h.app.perform("file-python");
    edit(h, "python");
    await h.app.perform("file-cpp");
    assert.equal(solutionDocs(h).length, 2);
    assert.equal(
      h.app.session.docs.find((d) => d.id === h.app.session.activeId).text,
      "cpp",
    );
    await h.app.perform("new-file");
    $(h, "new-file-name").value = "brute.cpp";
    $(h, "new-file-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal(solutionDocs(h).length, 3);
    assert.equal(
      h.app.session.docs.find((d) => d.id === h.app.session.activeId).name,
      "brute.cpp",
    );
    assert.equal($(h, "new-file-dialog").open, false);
  } finally {
    h.cleanup();
  }
});

test("task default language affects only first creation and additional slots remain empty", async () => {
  const h = await setup(contestBridge());
  try {
    await h.app.perform("new-contest");
    pickChoice(h, "new-contest-language", "python");
    await h.app.createContest();
    await tick();
    await h.app.perform("add-task");
    assert.equal(h.app.contest.contest.tasks.at(-1).label, "P");
    assert.equal(solutions(h.app.contest.contest.tasks.at(-1)).length, 0);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    assert.equal(h.app.session.docs[0].language, "python");
    await h.app.perform("file-cpp");
    assert.equal(solutionDocs(h).length, 2);
  } finally {
    h.cleanup();
  }
});

test("Run uses the active language file and a background result cannot steal another task's selection", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const [a, other] = h.app.contest.contest.tasks;
    await h.app.selectTask(a.id);
    await h.app.perform("file-python");
    edit(h, "print('A')");
    b.deferRun = true;
    const running = h.app.perform("run");
    await tick();
    const run = calls(h, "run_batch").at(-1).args.batch;
    assert.equal(run.language, "python");
    assert.equal(run.source, "print('A')");
    await h.app.selectTask(other.id);
    edit(h, "B source");
    b.emit("test-complete", {
      id: run.id,
      test: 0,
      response: response("runtime_error", "A output"),
    });
    assert.doesNotMatch($(h, "result-body").textContent, /A output/);
    b.finishRun([response("runtime_error", "A output")]);
    await running;
    assert.equal(h.app.contest.contest.activeTask, other.id);
    assert.equal(h.app.session.docs[0].text, "B source");
    await h.app.selectTask(a.id);
    assert.match($(h, "result-body").textContent, /A output/);
  } finally {
    h.cleanup();
  }
});

test("results stay separate between C++ and Python files of one task", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    const cpp = h.app.session.activeId;
    h.bridge.runRows = [response("executed", "cpp output")];
    await h.app.perform("run");
    await h.app.perform("file-python");
    h.bridge.runRows = [response("executed", "py output")];
    await h.app.perform("run");
    await h.app.selectFile(cpp);
    assert.match($(h, "result-body").textContent, /cpp output/);
    assert.doesNotMatch($(h, "result-body").textContent, /py output/);
  } finally {
    h.cleanup();
  }
});

test("switching autosaves actual file text and examples; late edits during a save remain in the next snapshot", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const [a, other] = h.app.contest.contest.tasks;
    await h.app.selectTask(a.id);
    h.app.session.settings.format_on_save = false;
    edit(h, "first");
    b.deferNextContestSave = true;
    const saving = h.app.perform("save");
    await tick();
    edit(h, "later");
    b.finishContestSave();
    await saving;
    const doc = h.app.session.docs[0];
    assert.equal(doc.savedText, "first");
    assert.equal(doc.text, "later");
    assert.equal(model.dirty(doc), true);
    field(h, "test-input", "sample");
    await h.app.selectTask(other.id);
    const saved = b.books.get(h.app.contest.root).tasks[0];
    assert.equal(saved.files[0].text, "later");
    assert.equal(saved.examples.tests[0].stdin, "sample");
  } finally {
    h.cleanup();
  }
});

test("successful local examples do not mark the task solved; the explicit marker persists", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    await h.app.perform("run");
    assert.equal(h.app.contest.contest.tasks[0].solved, false);
    await h.app.perform("solved");
    assert.equal(h.bridge.books.get(h.app.contest.root).tasks[0].solved, true);
    $(h, "work-tab-statement").click();
    await tick();
    assert.equal($(h, "mark-local-task").getAttribute("aria-pressed"), "true");
    $(h, "mark-local-task").click();
    await tick();
    assert.equal(h.bridge.books.get(h.app.contest.root).tasks[0].solved, false);
  } finally {
    h.cleanup();
  }
});

test("reopening the app restores the last editor, file content and task choice", async () => {
  const b = contestBridge();
  let h = await setup(b);
  await createBook(h);
  const task = h.app.contest.contest.tasks[3];
  await h.app.selectTask(task.id);
  edit(h, "saved D");
  field(h, "test-input", "D input");
  await h.app.closeApplication();
  const root = h.app.contest.root;
  h.cleanup();
  h = await setup(b);
  try {
    assert.equal(h.app.screen, "editor");
    assert.equal(h.app.contest.root, root);
    assert.equal(h.app.contest.contest.activeTask, task.id);
    await h.app.selectTask(task.id);
    assert.equal(h.app.session.docs[0].text, "saved D");
    assert.equal($(h, "test-input").value, "D input");
  } finally {
    h.cleanup();
  }
});

test("save conflicts keep the current code, prevent leaving and allow a complete new contest copy", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const [a, other] = h.app.contest.contest.tasks;
    await h.app.selectTask(a.id);
    edit(h, "keep unsaved");
    b.failContest = true;
    await assert.rejects(h.app.selectTask(other.id), /CONFLICT/);
    assert.equal(h.app.contest.contest.activeTask, a.id);
    assert.equal(h.app.session.docs[0].text, "keep unsaved");
    await h.app.perform("copy-contest");
    $(h, "contest-name").value = "Recovery copy";
    await h.app.createContest();
    assert.equal(h.app.contest.contest.name, "Recovery copy");
    assert.equal(h.app.contest.contest.tasks[0].files[0].text, "keep unsaved");
    assert.equal(b.books.size, 2);
  } finally {
    h.cleanup();
  }
});

test("Ctrl+Tab selects another task file and Ctrl+P keeps printing that active source", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "cpp");
    await h.app.perform("file-python");
    edit(h, "python");
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        ctrlKey: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal(
      h.app.session.docs.find((d) => d.id === h.app.session.activeId).language,
      "cpp",
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "p",
        ctrlKey: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal($(h, "print-code").textContent, "cpp");
  } finally {
    h.cleanup();
  }
});

test("import copies a source into the task and Save As exports without replacing its contest identity", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    b.choices.push({ path: "C:\\external\\solve.py", hash: "original" });
    b.files.set("C:\\external\\solve.py", {
      path: "C:\\external\\solve.py",
      text: "print(7)",
      hash: "original",
    });
    await h.app.perform("import-solution");
    const doc = h.app.session.docs.find((d) => d.id === h.app.session.activeId);
    assert.equal(doc.name, "solve.py");
    assert.equal(doc.text, "print(7)");
    const path = doc.path;
    b.choices.push({ path: "C:\\external\\submit.py", hash: null });
    await h.app.perform("save-as");
    assert.equal(doc.path, path);
    assert.equal(calls(h, "save_file").at(-1).args.text, "print(7)");
    assert.equal(
      calls(h, "save_file").at(-1).args.path,
      "C:\\external\\submit.py",
    );
  } finally {
    h.cleanup();
  }
});

test("explicit reload backs up unsaved buffers before adopting disk and can restore them into a new contest", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    const a = h.app.contest.contest.tasks[0];
    await h.app.selectTask(a.id);
    edit(h, "local pending");
    b.books.get(h.app.contest.root).tasks[0].files[0].text = "external";
    await h.app.perform("reload-contest");
    assert.equal(b.recovery.contest.tasks[0].files[0].text, "local pending");
    await h.app.selectTask(a.id);
    assert.equal(h.app.session.docs[0].text, "external");
    await h.app.perform("recover-contest");
    $(h, "contest-name").value = "Recovered before reload";
    await h.app.createContest();
    assert.equal(h.app.contest.contest.tasks[0].files[0].text, "local pending");
  } finally {
    h.cleanup();
  }
});

test("opening a broken pending contest keeps the standalone draft and offers a recoverable copy", async () => {
  const b = contestBridge(),
    book = contestModel.newContest("Broken", "cpp");
  contestModel.standardFile(book.tasks[0], "cpp").text = "recover me";
  book.activeTask = book.tasks[0].id;
  b.catalog.lastRoot = "C:\\contests\\Broken";
  b.recovery = { root: b.catalog.lastRoot, contest: book };
  const invoke = b.invoke.bind(b);
  b.invoke = (command, args) =>
    command === "contest" &&
    args.action === "open" &&
    args.root === "C:\\contests\\Broken"
      ? Promise.reject(new Error("CONFLICT: interrupted save"))
      : invoke(command, args);
  const h = await setup(b);
  try {
    assert.equal(h.app.contest, null);
    assert.equal($(h, "conflict-copy").hidden, false);
    await h.app.perform("copy-contest");
    $(h, "contest-name").value = "Recovered pending";
    await h.app.createContest();
    assert.equal(h.app.contest.contest.tasks[0].files[0].text, "recover me");
  } finally {
    h.cleanup();
  }
});

test("one click on a task choice or header letter opens it without another dialog", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    const [a, b] = h.app.contest.contest.tasks;
    $(h, "contest-content").querySelector(`[data-task="${a.id}"]`).click();
    await tick();
    assert.equal(h.app.screen, "editor");
    assert.equal(h.app.contest.contest.activeTask, a.id);
    $(h, "contest-nav").querySelector(`[data-task="${b.id}"]`).click();
    await tick();
    assert.equal(h.app.contest.contest.activeTask, b.id);
    assert.equal(h.root.querySelector("dialog[open]"), null);
  } finally {
    h.cleanup();
  }
});

test("saved scroll is retained while a reopened editor waits for its first layout", async () => {
  const b = contestBridge();
  let h = await setup(b);
  await createBook(h);
  const task = h.app.contest.contest.tasks[0];
  await h.app.selectTask(task.id);
  edit(h, "line\n".repeat(200));
  await tick();
  h.app.getEditor(h.app.session.activeId).view.scrollDOM.scrollTop = 314;
  await h.app.closeApplication();
  h.cleanup();
  h = await setup(b);
  try {
    await h.app.selectTask(task.id);
    assert.equal(h.app.contest.contest.tasks[0].files[0].scroll, 314);
    await tick();
    assert.equal(
      h.app.getEditor(h.app.session.activeId).view.scrollDOM.scrollTop,
      314,
    );
  } finally {
    h.cleanup();
  }
});

async function templateText(h, language, text, anchor = 0, head = anchor) {
  if (!$(h, "templates-dialog").open) await h.app.perform("templates");
  h.root.querySelector(`[data-template-language="${language}"]`).click();
  const editor = h.app.getTemplateEditor();
  editor.view.dispatch({
    changes: { from: 0, to: editor.view.state.doc.length, insert: text },
    selection: { anchor, head },
  });
  return editor;
}
test("stress templates and language choices persist independently and preserve both versions", async () => {
  const bridge = labBridge(), h = await setup(bridge);
  try {
    await h.app.perform("templates");
    const role = name => h.root.querySelector(`[data-template-role="${name}"]`).click();
    role("generator");
    await templateText(h, "cpp", "generator cpp", 0, 9);
    await templateText(h, "python", "generator python", 0, 9);
    $(h, "template-default").click();
    role("reference");
    await templateText(h, "cpp", "reference cpp");
    role("comparator");
    await templateText(h, "python", "comparator python");
    $(h, "template-default").click();
    await h.app.perform("save-templates");
    const saved = calls(h, "persist").at(-1).args.session.settings.stress_templates;
    assert.deepEqual(Object.values(saved).map(entry => entry.language), ["python", "cpp", "python"]);
    assert.equal(saved.generator.templates.cpp.text, "generator cpp");
    assert.equal(saved.generator.templates.python.text, "generator python");

    await createBook(h);
    const task = h.app.contest.contest.tasks[0];
    await h.app.selectTask(task.id, "cpp");
    const solution = h.app.session.activeId;
    edit(h, "candidate");
    await h.app.perform("stress");
    await h.app.workbench.action("edit-generator");
    const doc = name => h.app.session.docs.find(file => file.name === name);
    assert.equal(doc("gen_test.py").text, "generator python");
    edit(h, "edited Python generator");
    await h.app.workbench.action("language-generator-cpp");
    assert.equal(doc("gen_test.cpp").text, "generator cpp");
    await h.app.workbench.action("edit-reference");
    assert.equal(doc("brute.cpp").text, "reference cpp");
    await h.app.workbench.action("edit-comparator");
    assert.equal(doc("compare.py").text, "comparator python");
    await h.app.workbench.action("language-generator-python");
    assert.equal(doc("gen_test.py").text, "edited Python generator");
    await h.app.selectFile(solution);
    assert.equal(codeTabs(h).length, 5);
    const stored = bridge.books.get(h.app.contest.root).tasks[0];
    assert.deepEqual(stored.stressFiles, {
      generator: doc("gen_test.py").id,
      reference: doc("brute.cpp").id,
      comparator: doc("compare.py").id,
    });
    await h.app.workbench.action("start");
    const started = () => calls(h, "workbench").filter(call => call.args.action === "start").at(-1).args.spec;
    assert.deepEqual([started().generator.language, started().reference.language, started().comparator.language],
      ["python", "cpp", "python"]);
    assert.equal(started().generator.source, "edited Python generator");
    bridge.finishLab({ status: "passed", tested: 1 });
    await h.app.workbench.refresh();
    await h.app.workbench.action("new-stress");
    await h.app.workbench.action("builtin-comparison");
    await h.app.workbench.action("start");
    assert.equal(started().comparator, undefined);
    assert.equal(doc("compare.py").text, "comparator python");
  } finally {
    h.cleanup();
  }
});
test("a task offers language choices in its actions panel without creating files on open", async () => {
  const h = await setup(contestBridge());
  try {
    h.app.session.settings.templates = {
      cpp: { text: "C++ starter", anchor: 4, head: 4 },
      python: { text: "print(123)\n", anchor: 6, head: 9 },
    };
    await createBook(h);
    const task = h.app.contest.contest.tasks[3];
    const row = $(h, "contest-content").querySelector(
      `[data-row="${task.id}"]`,
    );
    assert.equal(row.querySelector("[data-task-language]"), null);
    row.querySelector("[data-row-more]").click();
    const options = $(h, "task-files-dialog");
    assert.equal(options.open, true);
    assert.equal(solutions(task).length, 0);
    options.querySelector('[data-task-language="python"]').click();
    await tick();
    assert.equal(solutions(task).length, 1);
    assert.equal(task.files[0].name, "main.py");
    assert.equal(task.files[0].text, "print(123)\n");
    assert.equal(
      h.app.getEditor(task.files[0].id).view.state.selection.main.from,
      6,
    );
    assert.equal(
      h.app.getEditor(task.files[0].id).view.state.selection.main.to,
      9,
    );
    await h.app.perform("tasks");
    const reopened = $(h, "contest-content").querySelector(`[data-row="${task.id}"]`);
    assert.equal(reopened.querySelector("[data-task-language]"), null);
    reopened.querySelector("[data-task]").click();
    await tick();
    assert.equal(h.app.session.activeId, task.files[0].id);
    $(h, "active-task-options").click();
    await tick();
    assert.equal(options.open, false);
    assert.equal($(h, "work-tab-task-files").getAttribute("aria-selected"), "true");
    assert.equal($(h, "active-task-options").hidden, true);
    const button = $(h, "task-files-tool").querySelector('[data-row-file="' + task.files[0].id + '"]');
    assert.equal(button.textContent, "main.py");
    assert.equal(button.closest(".task-file").querySelector("details").open, false);
    $(h, "work-tab-statement").click();
    await tick();
    assert.equal($(h, "task-note-dialog").open, false);
    assert.equal($(h, "work-tab-statement").getAttribute("aria-selected"), "true");
    assert.equal($(h, "statement-note").open, true);
    assert.equal($(h, "task-note-title").textContent, "Заметка · " + task.label);
    field(h, "task-note-text", "Проверить крайний случай");
    const other = h.app.contest.contest.tasks.find(item => item.id !== task.id);
    await h.app.selectTask(other.id);
    $(h, "work-tab-statement").click();
    await tick();
    assert.equal($(h, "task-note-text").value, "");
    await h.app.selectTask(task.id);
    $(h, "work-tab-statement").click();
    await tick();
    assert.equal($(h, "task-note-text").value, "Проверить крайний случай");
    assert.equal(task.examples.note, "Проверить крайний случай");
    await h.app.perform("toggle-panel");
    assert.equal($(h, "panel-toggle").getAttribute("aria-expanded"), "false");
    await h.app.perform("show-tests");
    assert.equal($(h, "panel-toggle").getAttribute("aria-expanded"), "true");
    assert.equal($(h, "work-tab-tests").getAttribute("aria-selected"), "true");
    await h.app.perform("toggle-panel");
    const count = task.examples.tests.length;
    await h.app.perform("add-test");
    assert.equal(task.examples.tests.length, count + 1);
    assert.equal($(h, "work-tab-tests").getAttribute("aria-selected"), "true");
    assert.equal(document.activeElement, $(h, "test-input"));
  } finally {
    h.cleanup();
  }
});
test("templates save both languages and selections, and existing empty files stay empty", async () => {
  const h = await setup(contestBridge());
  try {
    await templateText(h, "cpp", "cpp template", 4);
    await templateText(h, "python", "python template", 0, 6);
    await h.app.perform("save-templates");
    assert.equal($(h, "templates-dialog").open, false);
    const saved = calls(h, "persist").at(-1).args.session.settings.templates;
    assert.equal(saved.cpp.text, "cpp template");
    assert.deepEqual(saved.python, {
      text: "python template",
      anchor: 0,
      head: 6,
    });
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id, "cpp");
    const doc = h.app.session.docs[0];
    assert.equal(doc.text, "cpp template");
    edit(h, "");
    await h.app.perform("tasks");
    await h.app.selectTask(h.app.contest.contest.tasks[0].id, "cpp");
    assert.equal(doc.text, "");
    assert.equal(solutionDocs(h).length, 1);
  } finally {
    h.cleanup();
  }
});
test("cancelling template edits keeps preferences and the current solution untouched", async () => {
  const h = await setup(contestBridge());
  try {
    edit(h, "solution text");
    const before = structuredClone(h.app.session.settings.templates);
    await templateText(h, "cpp", "discard me", 3);
    await h.app.perform("close-templates");
    assert.deepEqual(h.app.session.settings.templates, before);
    assert.equal(h.app.session.docs[0].text, "solution text");
    await h.app.perform("templates");
    const reopened = h.app.getTemplateEditor();
    $(h, "templates-dialog").dispatchEvent(new Event("close"));
    assert.equal(h.app.getTemplateEditor(), reopened);
  } finally {
    h.cleanup();
  }
});
test("current-file template starts in a review editor and is committed only by Save", async () => {
  const h = await setup(contestBridge());
  try {
    edit(h, "solution 🐍");
    const editor = h.app.getEditor(h.app.session.activeId);
    editor.view.dispatch({ selection: { anchor: 2, head: 5 } });
    await h.app.perform("template-current");
    assert.equal(
      h.app.getTemplateEditor().view.state.doc.toString(),
      "solution 🐍",
    );
    assert.equal(h.app.session.settings.templates.cpp.text, "");
    await h.app.perform("save-templates");
    assert.deepEqual(h.app.session.settings.templates.cpp, {
      text: "solution 🐍",
      anchor: 2,
      head: 5,
    });
    assert.equal(h.app.session.docs[0].text, "solution 🐍");
    await h.app.perform("new");
    assert.equal(h.app.session.docs[0].text, "solution 🐍");
    assert.equal(
      h.app.getEditor(h.app.session.activeId).view.state.selection.main.to,
      5,
    );
  } finally {
    h.cleanup();
  }
});
test("template preference save does not write contest sources or rerun the program", async () => {
  const b = contestBridge();
  b.saved.settings.autosave_ms = 500;
  const h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    await h.app.perform("run");
    b.failContest = true;
    const saves = b.calls.filter(
      (c) => c.command === "contest" && c.args.action === "save",
    ).length;
    await templateText(h, "cpp", "future source", 4);
    await h.app.perform("save-templates");
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.equal($(h, "templates-dialog").open, false);
    assert.equal(h.app.session.settings.templates.cpp.text, "future source");
    assert.equal(
      b.calls.filter((c) => c.command === "contest" && c.args.action === "save")
        .length,
      saves,
    );
    assert.equal(calls(h, "run_batch").length, 1);
    assert.equal($(h, "result-badge").textContent, "Пройден");
  } finally {
    h.cleanup();
  }
});
test("failed template persistence keeps the dialog and restores the previous active preferences", async () => {
  const b = contestBridge(),
    invoke = b.invoke.bind(b),
    h = await setup(b);
  try {
    const before = structuredClone(h.app.session.settings.templates);
    b.invoke = (command, args) =>
      command === "persist"
        ? Promise.reject(new Error("disk full"))
        : invoke(command, args);
    await templateText(h, "cpp", "not saved", 3);
    await h.app.perform("save-templates");
    assert.equal($(h, "templates-dialog").open, true);
    assert.equal($(h, "templates-error").hidden, false);
    assert.deepEqual(h.app.session.settings.templates, before);
    assert.equal(
      h.app.getTemplateEditor().view.state.doc.toString(),
      "not saved",
    );
  } finally {
    h.cleanup();
  }
});
test("additional files can start an untouched task with or without its language template", async () => {
  const h = await setup(contestBridge());
  try {
    h.app.session.settings.templates.python = {
      text: "python seed",
      anchor: 0,
      head: 6,
    };
    await createBook(h);
    const task = h.app.contest.contest.tasks[1];
    $(h, "contest-content")
      .querySelector(`[data-row-more="${task.id}"]`)
      .click();
    await h.app.perform("new-task-file");
    $(h, "new-file-name").value = "empty.py";
    $(h, "new-file-template").checked = false;
    $(h, "new-file-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal(solutions(task).length, 1);
    assert.equal(task.files[0].name, "empty.py");
    assert.equal(task.files[0].text, "");
    await h.app.perform("new-file");
    $(h, "new-file-name").value = "gen.py";
    assert.equal($(h, "new-file-template").checked, true);
    $(h, "new-file-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal(task.files[1].text, "python seed");
  } finally {
    h.cleanup();
  }
});
test("importing an existing short or empty file never applies a template selection to it", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    h.app.session.settings.templates = {
      cpp: { text: "long cpp body", anchor: 13, head: 13 },
      python: { text: "long python body", anchor: 16, head: 16 },
    };
    h.bridge.choices.push({ path: "C:\\external\\short.py", hash: "x" });
    h.bridge.files.set("C:\\external\\short.py", {
      path: "C:\\external\\short.py",
      text: "x",
      hash: "x",
    });
    await h.app.perform("open");
    assert.equal(h.app.session.docs[0].text, "x");
    assert.equal(
      h.app.getEditor(h.app.session.activeId).view.state.selection.main.head,
      0,
    );
  } finally {
    h.cleanup();
  }
});
test("row solved controls update the counter and filtering without creating source files", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    const task = h.app.contest.contest.tasks[0];
    $(h, "contest-content")
      .querySelector(`[data-row-solved="${task.id}"]`)
      .click();
    await tick();
    assert.equal(task.solved, true);
    assert.equal(solutions(task).length, 0);
    assert.equal($(h, "contest-solved-count").textContent, "Решено 1 из 15");
    assert.equal($(h, "contest-progress").value, 1);
    assert.equal($(h, "contest-resume").hidden, true);
    await h.app.perform("filter-unsolved");
    assert.equal(
      $(h, "contest-content").querySelectorAll("[data-row]").length,
      14,
    );
    assert.equal(
      $(h, "contest-content").querySelector(`[data-row="${task.id}"]`),
      null,
    );
    await h.app.perform("filter-unsolved");
    assert.equal(
      $(h, "contest-content").querySelectorAll("[data-row]").length,
      15,
    );
    await h.app.selectTask(task.id, "cpp");
    await h.app.perform("tasks");
    assert.equal($(h, "contest-resume").textContent, "Продолжить · A");
    $(h, "contest-resume").click();
    await tick();
    assert.equal(h.app.screen, "editor");
    assert.equal(h.app.contest.contest.activeTask, task.id);
  } finally {
    h.cleanup();
  }
});
test("arrow navigation reaches the main action on the following task row", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    const rows = $(h, "contest-content").querySelectorAll("[data-row]");
    const first = rows[0].querySelector("[data-task]"),
      second = rows[1].querySelector("[data-task]");
    first.focus();
    first.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(document.activeElement, second);
    second.click();
    await tick();
    assert.equal(
      h.app.contest.contest.activeTask,
      h.app.contest.contest.tasks[1].id,
    );
    assert.equal(h.app.session.docs[0].language, h.app.contest.contest.language);
  } finally {
    h.cleanup();
  }
});
test("task page returns to the previous scroll position and keeps its filter", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    await h.app.perform("filter-unsolved");
    await tick();
    await tick();
    $(h, "contest-screen").scrollTop = 320;
    $(h, "contest-screen").dispatchEvent(new Event("scroll"));
    await h.app.selectTask(h.app.contest.contest.tasks[5].id);
    await h.app.perform("tasks");
    await tick();
    await tick();
    assert.equal($(h, "contest-screen").scrollTop, 320);
    assert.equal($(h, "filter-unsolved").getAttribute("aria-pressed"), "true");
  } finally {
    h.cleanup();
  }
});

test("language appearance settings persist independently and apply to existing files and template editors", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id, "cpp");
    edit(h, "cpp source");
    const cpp = h.app.getEditor(h.app.session.activeId);
    await h.app.perform("file-python");
    edit(h, "python source");
    const py = h.app.getEditor(h.app.session.activeId);
    py.view.dispatch({ selection: { anchor: 3 } });
    await h.app.perform("settings");
    pickChoice(h, "setting-theme", "dark");
    pickChoice(h, "setting-theme-cpp", "light");
    pickChoice(h, "setting-theme-python", "dark");
    pickChoice(h, "setting-palette", "teal");
    $(h, "setting-palette").dispatchEvent(new Event("change"));
    pickChoice(h, "palette-mode", "dark");
    $(h, "palette-mode").dispatchEvent(new Event("change"));
    $(h, "palette-selection").value = "#3c4963";
    $(h, "palette-selection").dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal($(h, "palette-preview").style.getPropertyValue("--selection"), "#3c4963");
    assert.notEqual(py.container.style.getPropertyValue("--selection"), "#3c4963");
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal($(h, "settings-dialog").open, false);
    assert.deepEqual(
      calls(h, "persist").at(-1).args.session.settings.editor_themes,
      { cpp: "light", python: "dark" },
    );
    assert.deepEqual(calls(h, "persist").at(-1).args.session.settings.palette,
      { preset: "teal", dark: { selection: "#3c4963" } });
    assert.deepEqual(calls(h, "set_theme").at(-1).args,
      { theme: "dark", surface: "#112421", text: "#c8d3e3", followSystem: false });
    assert.equal(document.documentElement.dataset.theme, "dark");
    assert.equal(cpp.container.dataset.editorTheme, "light");
    assert.equal(py.container.dataset.editorTheme, "dark");
    assert.equal(py.container.style.getPropertyValue("--selection"), "#3c4963");
    assert.equal(cpp.container.style.getPropertyValue("--selection"), "#d5ece6");
    assert.equal(py.view.state.selection.main.head, 3);
    assert.ok(undo(py.view));
    assert.ok(redo(py.view));
    await h.app.perform("templates");
    assert.equal(
      h.app.getTemplateEditor().container.dataset.editorTheme,
      "dark",
    );
    h.root.querySelector('[data-template-language="cpp"]').click();
    assert.equal(
      h.app.getTemplateEditor().container.dataset.editorTheme,
      "light",
    );
    await h.app.perform("close-templates");
    await h.app.perform("settings");
    assert.equal(choice(h, "setting-theme-cpp"), "light");
    assert.equal($(h, "palette-selection").value, "#3c4963");
    $(h, "palette-reset").click();
    assert.equal($(h, "palette-selection").value, "#26433f");
    pickChoice(h, "setting-theme-cpp", "dark");
    await h.app.perform("close-settings");
    assert.equal(py.container.style.getPropertyValue("--selection"), "#3c4963");
    assert.equal(cpp.container.dataset.editorTheme, "light");
    assert.equal(py.view.state.doc.toString(), "python source");
  } finally {
    h.cleanup();
  }
});
test("standalone language choice follows its editor theme while the interface stays unchanged", async () => {
  const b = fakeBridge(true, true);
  b.saved.settings.editor_themes = { cpp: "dark", python: "light" };
  const h = await setup(b);
  try {
    const editor = h.app.getEditor(h.app.session.activeId);
    edit(h, "abc");
    assert.equal(editor.container.dataset.editorTheme, "dark");
    pickChoice(h, "language", "python");
    $(h, "language").dispatchEvent(new Event("change"));
    assert.equal(editor.container.dataset.editorTheme, "light");
    assert.equal(document.documentElement.dataset.theme, "light");
    assert.equal(editor.view.state.doc.toString(), "abc");
    assert.ok(undo(editor.view));
  } finally {
    h.cleanup();
  }
});
test("failed appearance preference save preserves active themes, source and the editable settings dialog", async () => {
  const b = fakeBridge(true, true),
    invoke = b.invoke.bind(b),
    h = await setup(b);
  try {
    edit(h, "my source");
    const before = structuredClone(h.app.session.settings),
      editor = h.app.getEditor(h.app.session.activeId);
    await h.app.perform("settings");
    pickChoice(h, "setting-theme-cpp", "dark");
    b.invoke = (command, args) =>
      command === "persist"
        ? Promise.reject(new Error("disk full"))
        : invoke(command, args);
    $(h, "settings-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await tick();
    assert.equal($(h, "settings-dialog").open, true);
    assert.equal($(h, "settings-error").hidden, false);
    assert.deepEqual(h.app.session.settings, before);
    assert.equal(editor.container.dataset.editorTheme, "light");
    assert.equal(editor.view.state.doc.toString(), "my source");
  } finally {
    h.cleanup();
  }
});

function received(code = "A", n = 1, group = "Round") {
  return {
    id: n.toString(16).padStart(64, "0"),
    problem: {
      name: `${code}. Imported 🐍`,
      source: {
        url: `https://codeforces.com/contest/123/problem/${code}`,
        title: `${code}. Imported 🐍`,
        group,
        problemCode: code,
        timeLimitMs: 2500,
        memoryLimitMb: 256,
        interactive: false,
        inputMode: "stdin",
        outputMode: "stdout",
      },
      tests: [{ input: "1 2\r\n", output: "3\r\n" }],
      batch: { id: "batch", size: 2 },
    },
  };
}
test("incoming contest preview is lazy and cancellation leaves existing code and queue unchanged", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "existing source");
    b.inbox.entries = [received("B", 2), received()];
    const before = structuredClone(h.app.contest.contest);
    await h.app.perform("browser-import");
    assert.equal(choice(h, "import-target"), "current");
    assert.equal($(h, "import-rows").children.length, 2);
    assert.equal(b.inbox.active, true);
    assert.deepEqual(h.app.contest.contest, before);
    await h.app.perform("close-import");
    assert.equal(b.inbox.entries.length, 2);
    assert.equal(h.app.session.docs[0].text, "existing source");
  } finally {
    h.cleanup();
  }
});
test("import into an open contest preserves the editor, source and undo, adds samples once and copies the whole active source", async () => {
  const b = contestBridge(),
    h = await setup(b),
    writes = [],
    oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text) => writes.push(text) },
  });
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "int main(){}\n");
    const editor = h.app.getEditor(h.app.session.activeId);
    editor.view.dispatch({ selection: { anchor: 4, head: 8 } });
    b.inbox.entries = [received()];
    await h.app.perform("browser-import");
    await h.app.applyImport();
    assert.equal($(h, "import-dialog").open, false);
    assert.equal(b.inbox.entries.length, 0);
    assert.equal(h.app.getEditor(h.app.session.activeId), editor);
    assert.equal(editor.view.state.selection.main.anchor, 4);
    assert.equal($(h, "test-input").value, "1 2\r\n");
    assert.equal(h.app.session.docs[0].text, "int main(){}\n");
    assert.equal(solutions(h.app.contest.contest.tasks[1]).length, 0);
    b.inbox.entries = [received()];
    await h.app.perform("browser-import");
    await h.app.applyImport();
    assert.equal(h.app.contest.contest.tasks[0].examples.tests.length, 1);
    const saves = calls(h, "persist").length,
      runCount = calls(h, "run_batch").length;
    await h.app.perform("copy-source");
    assert.deepEqual(writes, ["int main(){}\n"]);
    assert.equal(calls(h, "persist").length, saves);
    assert.equal(calls(h, "run_batch").length, runCount);
    assert.ok(undo(editor.view));
    assert.equal(editor.view.state.doc.toString(), "");
  } finally {
    if (oldClipboard)
      Object.defineProperty(navigator, "clipboard", oldClipboard);
    else delete navigator.clipboard;
    h.cleanup();
  }
});
test("a received contest can create a new named contest without creating source files", async () => {
  const b = contestBridge();
  b.inbox.entries = [received("C", 3), received("A", 1)];
  const h = await setup(b);
  try {
    edit(h, "standalone stays");
    await h.app.perform("browser-import");
    assert.equal(choice(h, "import-target"), "new");
    $(h, "import-name").value = "New imported round";
    await h.app.applyImport();
    assert.equal(h.app.contest.contest.name, "New imported round");
    assert.equal(h.app.screen, "tasks");
    assert.ok(h.app.contest.contest.tasks.every((t) => !solutions(t).length));
    assert.match($(h, "contest-content").textContent, /Imported/);
    await h.app.perform("draft");
    assert.equal(h.app.session.docs[0].text, "standalone stays");
  } finally {
    h.cleanup();
  }
});
test("failed contest save never acknowledges incoming tasks, while a failed acknowledgement can be retried without another contest", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    b.inbox.entries = [received()];
    await h.app.perform("browser-import");
    b.failContest = true;
    await h.app.applyImport();
    assert.equal(b.inbox.entries.length, 1);
    assert.equal($(h, "import-dialog").open, true);
    assert.equal($(h, "import-error").hidden, false);
    b.failContest = false;
    pickChoice(h, "import-target", "new");
    $(h, "import-target").dispatchEvent(new Event("change"));
    b.failAck = true;
    await h.app.applyImport();
    const root = h.app.contest.root,
      count = b.books.size;
    assert.equal(choice(h, "import-target"), "current");
    assert.equal(b.inbox.entries.length, 1);
    b.failAck = false;
    await h.app.applyImport();
    assert.equal(h.app.contest.root, root);
    assert.equal(b.books.size, count);
    assert.equal(h.app.contest.contest.tasks[0].examples.tests.length, 1);
    assert.equal(b.inbox.entries.length, 0);
  } finally {
    h.cleanup();
  }
});
test("receiving tasks updates only the inbox button and notification, without switching the active task or opening a modal", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[2].id);
    const active = h.app.session.activeId;
    b.inbox.entries = [received()];
    b.emit("companion-change", { pending: 1 });
    await new Promise((r) => setTimeout(r, 190));
    assert.equal(h.app.session.activeId, active);
    assert.equal($(h, "import-dialog").open, false);
    assert.equal($(h, "inbox-status").hidden, false);
    assert.match($(h, "inbox-status").textContent, /1/);
    assert.equal($(h, "inbox-status").hidden, false);
  } finally {
    h.cleanup();
  }
});
test("an imported Codeforces task exposes the statement beside code and copies the unsaved buffer for submission", async () => {
  const bridge = contestBridge();
  const h = await setup(bridge);
  const invoke = bridge.invoke.bind(bridge);
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const copied = [];
  const opened = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true, value: { writeText: async (text) => copied.push(text) },
  });
  try {
    const entry = { ...received(), hasStatement: true };
    entry.problem.source.statementMedia = { saved: 1, total: 2 };
    bridge.inbox.entries = [entry];
    bridge.invoke = async (command, args) => {
      if (command === "codeforces_statement") {
        assert.equal(args.url, entry.problem.source.url);
        return { html: '<div class="problem-statement"><p>Read next to the code</p></div>', images: [] };
      }
      if (command === "open_location") {
        opened.push(args.target);
        return null;
      }
      if (command === "codeforces_submissions") {
        assert.equal(args.handle, "example-user");
        return [{ id: 42, index: "A", verdict: "OK", testset: "PRETESTS", language: "Python 3" }];
      }
      return invoke(command, args);
    };
    await h.app.perform("browser-import");
    assert.match($(h, "import-progress").textContent, /с условиями: 1/);
    assert.match($(h, "import-progress").textContent, /иллюстрации: 1\/2/);
    await h.app.applyImport();
    const task = h.app.contest.contest.tasks.find(task => task.examples.source?.url === entry.problem.source.url);
    assert.equal(h.app.contest.contest.tasks.length, 2);
    assert.match($(h, "contest-import-summary").textContent, /Получено задач: 1 из 2.*Иллюстрации: 1 из 2/);
    assert.equal($(h, "home-import").hidden, false);
    h.root.querySelector(`[data-task-statement="${task.id}"]`).click();
    await tick();
    assert.match($(h, "contest-statement-body").textContent, /Read next to the code/);
    assert.equal(task.files.length, 0);
    assert.equal($(h, "solve-from-statement").textContent, "Решать " + task.label);
    $(h, "solve-from-statement").click();
    await tick();
    assert.equal(h.app.screen, "editor");
    assert.equal(h.app.contest.contest.activeTask, task.id);
    assert.equal(h.app.getEditor(h.app.session.activeId).view.hasFocus, true);
    const solution = h.app.session.activeId;
    assert.equal($(h, "work-tab-statement").getAttribute("aria-selected"), "true");
    await h.app.perform("task-checker");
    await h.app.perform("tasks");
    h.root.querySelector(`[data-task-statement="${task.id}"]`).click();
    await tick();
    assert.equal($(h, "solve-from-statement").textContent, "Продолжить " + task.label);
    await h.app.perform("solve-from-statement");
    assert.equal(h.app.session.activeId, solution);
    assert.equal(h.app.getEditor(solution).view.hasFocus, true);
    assert.ok($(h, "work-tab-statement"));
    assert.equal($(h, "problem-info"), null);
    $(h, "work-tab-statement").click();
    await tick();
    assert.equal($(h, "cf-statement").hidden, false);
    assert.match($(h, "cf-statement-body").textContent, /Read next to the code/);
    assert.ok($(h, "work-tab-submissions"));
    assert.equal($(h, "cf-history-panel").hidden, true);
    h.app.getEditor(solution).focus();
    await h.app.perform("codeforces-verdicts");
    assert.equal($(h, "cf-history-panel").hidden, false);
    assert.equal($(h, "cf-history-panel").parentElement.id, "submissions-tool");
    assert.equal($(h, "work-tab-submissions").getAttribute("aria-selected"), "true");
    assert.equal($(h, "main-surface").inert, false);
    assert.equal(h.app.getEditor(solution).view.hasFocus, true);
    assert.equal($(h, "statement-tool").hidden, true);
    $(h, "work-tab-statement").click();
    assert.equal($(h, "submissions-tool").hidden, true);
    assert.equal($(h, "work-tab-submissions").getAttribute("aria-selected"), "false");
    h.app.getEditor(solution).focus();
    await h.app.perform("codeforces-verdicts");
    assert.equal($(h, "submissions-tool").hidden, false);
    await h.app.perform("codeforces-verdicts");
    assert.equal($(h, "submissions-tool").hidden, false);
    assert.equal(h.app.getEditor(solution).view.hasFocus, true);
    await h.app.perform("close-cf-history");
    const submissions = $(h, "work-tab-submissions");
    assert.equal(document.activeElement, $(h, "work-tab-tests"));
    submissions.click();
    await tick();
    assert.equal($(h, "cf-history-panel").hidden, false);
    $(h, "cf-history-title").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal($(h, "cf-history-panel").hidden, true);
    assert.equal(document.activeElement, $(h, "work-tab-tests"));
    submissions.click();
    await tick();
    await h.app.perform("cf-connection");
    $(h, "cf-handle").value = "example-user";
    $(h, "cf-handle-form").dispatchEvent(new Event("submit", { cancelable: true }));
    for (let i = 0; i < 60 && !$(h, "cf-verdict-list").children.length; i++) await tick();
    assert.match($(h, "cf-verdict-list").textContent, /Претесты пройдены.*#42/);
    edit(h, "unsaved source");
    await h.app.perform("codeforces-submit");
    assert.deepEqual(copied, ["unsaved source"]);
    assert.match(opened[0], /^https:\/\/codeforces\.com\/contest\/\d+\/submit\?submittedProblemIndex=A$/);
  } finally {
    if (oldClipboard) Object.defineProperty(navigator, "clipboard", oldClipboard);
    else delete navigator.clipboard;
    h.cleanup();
  }
});
test("the Codeforces monitor uses the workspace, preserves the current page and searches the full board", async () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const press = (el, key, options = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  const bridge = contestBridge();
  const h = await setup(bridge);
  const invoke = bridge.invoke.bind(bridge);
  const requests = [], urls = [];
  try {
    await createBook(h);
    const [a, b, c] = h.app.contest.contest.tasks;
    a.examples.source = received("A").problem.source;
    b.examples.source = received("B").problem.source;
    c.examples.source = { ...received("A").problem.source, url: "https://codeforces.com/contest/999/problem/A" };
    const contest = { id: 123, name: "Live round", type: "CF", phase: "CODING",
      frozen: true, startTimeSeconds: Math.floor(Date.now() / 1000) - 60, durationSeconds: 7200 };
    const board = {
      contest, problems: [{ index: "A", name: "First", points: 500, rating: null }],
      counts: [{ finalResults: 70, preliminaryResults: 21, participantsWithAttempts: 110, rejectedAttempts: 38, fullScores: 10 }],
      participants: 190, matched: 190, updatedAt: Math.floor(Date.now() / 1000), hasMore: true,
      rows: [{
        rank: 1, points: 490, penalty: 0, successfulHackCount: 1, unsuccessfulHackCount: 0,
        party: { members: [{ handle: "first" }], teamName: null },
        problemResults: [{ points: 490, rejectedAttemptCount: 0, type: "PRELIMINARY", bestSubmissionTimeSeconds: 100 }],
      }],
    };
    bridge.invoke = async (command, args) => {
      if (command === "open_location") { urls.push(args.target); return null; }
      if (command !== "codeforces_monitor") return invoke(command, args);
      const request = args.request;
      requests.push(request);
      if (request.view === "submissions") return { rows: [{
        id: 42, time: board.updatedAt, index: "A", author: "first", participantType: "CONTESTANT",
        verdict: "OK", testset: "PRETESTS", language: "C++20", timeMs: 10, memoryKb: 256,
      }], hasMore: false };
      if (request.query) return { ...board, matched: 1, hasMore: false,
        rows: [{ ...board.rows[0], rank: 151, party: { members: [{ handle: "outside-top-100" }], teamName: null } }] };
      return board;
    };
    await h.app.selectTask(a.id);
    const launcher = $(h, "contest-monitor");
    assert.equal(launcher.hidden, false);
    launcher.focus();
    await h.app.perform("standings");
    await settle();
    const monitor = $(h, "cf-monitor");
    assert.equal(monitor.hidden, false);
    assert.equal(monitor.parentElement.id, "main-surface");
    assert.equal(monitor.tagName, "SECTION");
    assert.equal($(h, "panel-dock").querySelector("dialog[open]"), null);
    assert.equal(launcher.hidden, true);
    assert.equal(document.activeElement, $(h, "cf-monitor-contest"));
    assert.equal($(h, "cf-monitor-back-label").textContent, "К редактору");
    assert.equal($(h, "cf-monitor-frozen").hidden, false);
    assert.match($(h, "cf-monitor-updated").textContent, /190 в таблице/);
    assert.match($(h, "cf-monitor-table").querySelector(".monitor-preliminary").textContent, /490/);
    $(h, "cf-monitor-next").click();
    await settle();
    assert.equal(requests.at(-1).page, 1);
    const standings = $(h, "cf-monitor-tab-standings"), problems = $(h, "cf-monitor-tab-problems");
    standings.focus();
    press(standings, "ArrowRight");
    await settle();
    assert.equal(document.activeElement, problems);
    assert.equal(problems.getAttribute("aria-selected"), "true");
    assert.equal(standings.tabIndex, -1);
    assert.equal($(h, "cf-monitor-search").hidden, true);
    press(problems, "Home");
    assert.equal($(h, "cf-monitor-table").hidden, false);
    await settle();
    assert.equal(requests.at(-1).page, 1);
    press(standings, "f", { ctrlKey: true, code: "KeyF" });
    assert.equal(document.activeElement, $(h, "cf-monitor-query"));
    $(h, "cf-monitor-query").value = "outside";
    $(h, "cf-monitor-search").dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    assert.equal(requests.at(-1).query, "outside");
    assert.match($(h, "cf-monitor-table").textContent, /151.*outside-top-100/);
    h.root.querySelector('[data-monitor-view="problems"]').click();
    await settle();
    assert.deepEqual(Array.from($(h, "cf-monitor-table").querySelectorAll("td"), cell => cell.firstChild.textContent),
      ["A. First", "110", "70", "21", "38"]);
    await h.app.selectTask(b.id);
    assert.equal(monitor.hidden, false);
    h.root.querySelector('[data-monitor-view="submissions"]').click();
    await settle();
    assert.match($(h, "cf-monitor-table").textContent, /Претесты пройдены/);
    const submission = Array.from($(h, "cf-monitor-table").querySelectorAll("button"))
      .find(button => button.textContent === "Претесты пройдены");
    submission.click();
    assert.deepEqual(urls, ["https://codeforces.com/contest/123/submission/42"]);
    const editor = h.app.getEditor(h.app.session.activeId);
    press($(h, "cf-monitor-tab-submissions"), "Escape");
    assert.equal(monitor.hidden, true);
    assert.equal(h.root.hasAttribute("data-monitor-active"), false);
    assert.equal(launcher.hidden, false);
    assert.equal(document.activeElement, launcher);
    assert.ok(h.app.getEditor(h.app.session.activeId) === editor, "returning keeps the current editor instance");
    await h.app.perform("standings");
    assert.equal($(h, "cf-monitor-tab-submissions").getAttribute("aria-selected"), "true");
    const count = requests.length;
    $(h, "cf-monitor-mode").click();
    assert.equal(monitor.parentElement.id, "monitor-tool");
    assert.equal(h.root.hasAttribute("data-monitor-active"), false);
    assert.equal($(h, "work-tab-monitor").getAttribute("aria-selected"), "true");
    assert.equal(editor.container.hidden, false);
    assert.equal($(h, "cf-monitor-tab-submissions").getAttribute("aria-selected"), "true");
    assert.equal($(h, "cf-monitor-mode").hidden, true);
    launcher.click();
    assert.equal(monitor.parentElement.id, "main-surface");
    assert.equal(h.root.hasAttribute("data-monitor-active"), true);
    assert.equal(requests.length, count);
    $(h, "cf-monitor-close").click();
    assert.equal(monitor.parentElement.id, "monitor-tool");
    assert.equal($(h, "work-tab-monitor").getAttribute("aria-selected"), "true");
    $(h, "work-tab-tests").click();
    assert.equal($(h, "monitor-tool").hidden, true);
    $(h, "work-tab-monitor").click();
    assert.equal($(h, "monitor-tool").hidden, false);
    assert.equal($(h, "cf-monitor-tab-submissions").getAttribute("aria-selected"), "true");
    $(h, "cf-monitor-tab-standings").click();
    await settle();
    assert.equal(requests.at(-1).view, "standings");
    assert.match($(h, "cf-monitor-table").textContent, /outside-top-100/);
    await h.app.selectTask(c.id);
    assert.equal(monitor.hidden, true);
    assert.equal($(h, "work-tab-monitor"), null);
    await h.app.perform("dock-monitor");
    await settle();
    assert.equal(requests.at(-1).contest, "999");
    assert.equal($(h, "cf-monitor-table").hidden, false);
  } finally { h.cleanup(); }
});

test("Codeforces monitor opens a group by URL and reads browser pages through the paired relay", async () => {
  const bridge = contestBridge(), h = await setup(bridge);
  const invoke = bridge.invoke.bind(bridge);
  const scope = "https://codeforces.com/group/Team42/contest/456";
  const status = { paired: true, connected: true, protocol: 5, code: null, port: 27121, job: null, result: null };
  const requests = [], urls = [];
  const until = async condition => {
    for (let i = 0; i < 140 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(condition(), true);
  };
  try {
    bridge.invoke = async (command, args) => {
      if (command === "open_location") { urls.push(args.target); return null; }
      assert.notEqual(command, "codeforces_monitor");
      if (command !== "codeforces_link") return invoke(command, args);
      if (args.action === "status") return structuredClone(status);
      assert.equal(args.action, "queue");
      const request = structuredClone(args.request);
      requests.push(request);
      const id = String(requests.length), { view, offset } = request.monitor, page = request.page;
      const handle = page === 2 ? "Other" : offset === 1 ? "Next player" : "Tester";
      status.result = { id, outcome: page === 2 && requests.filter(item => item.page === 2).length === 1
        ? { state: "error", message: "HTTP 503" } : { state: "ok", account: "Tester", monitor: {
        contest: "Group round", view, page, offset, totalRows: page === 1 ? 2 : 1, frozen: true, hasMore: page === 1,
        columns: [{ text: "Who" }, { text: "A", problem: "A" }],
        rows: [[{ text: handle, tone: offset || page > 1 ? undefined : "own" }, { text: "+", tone: "positive" }]],
      } } };
      return { ...status, job: { id, delivered: false }, result: null };
    };
    await h.app.perform("standings");
    assert.equal($(h, "cf-monitor").hidden, false);
    assert.equal(document.activeElement, $(h, "cf-monitor-round-url"));
    $(h, "cf-monitor-round-url").value = scope + "/standings";
    $(h, "cf-monitor-round-picker").dispatchEvent(new Event("submit", { cancelable: true }));
    await until(() => $(h, "cf-monitor-status").textContent.includes("1.6.0"));
    assert.equal($(h, "cf-monitor-connect").hidden, false);
    assert.equal(requests.length, 0);
    status.protocol = 6;
    $(h, "cf-monitor-refresh").click();
    await until(() => $(h, "cf-monitor-table").textContent.includes("Tester"));
    assert.equal($(h, "cf-monitor-contest").textContent, "Group round");
    assert.match($(h, "cf-monitor-source").textContent, /Tester/);
    assert.deepEqual(requests[0], { kind: "monitor", url: scope, page: 1, monitor: { view: "standings", unofficial: false, offset: 0 } });
    assert.match($(h, "cf-monitor-page").textContent, /1–1 из 2/);
    assert.equal($(h, "cf-monitor-legend").hidden, false);
    const change = $(h, "cf-monitor-change-round");
    change.click();
    assert.equal(change.getAttribute("aria-expanded"), "true");
    assert.equal(document.activeElement, $(h, "cf-monitor-round-url"));
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(change.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, change);
    assert.equal($(h, "cf-monitor-table").hidden, false);
    $(h, "cf-monitor-next").click();
    await until(() => $(h, "cf-monitor-table").textContent.includes("Next player"));
    assert.equal(requests.at(-1).monitor.offset, 1);
    assert.equal(requests.at(-1).page, 1);
    $(h, "cf-monitor-next").click();
    await until(() => $(h, "cf-monitor-status").textContent.includes("HTTP 503"));
    assert.equal($(h, "cf-monitor-feedback").dataset.tone, "warning");
    assert.equal($(h, "cf-monitor-table").hidden, false);
    assert.match($(h, "cf-monitor-table").textContent, /Next player/);
    $(h, "cf-monitor-retry").click();
    await until(() => $(h, "cf-monitor-table").textContent.includes("Other"));
    assert.equal(requests.at(-1).page, 2);
    $(h, "cf-monitor-query").value = "Tester";
    $(h, "cf-monitor-search").dispatchEvent(new Event("submit", { cancelable: true }));
    assert.match($(h, "cf-monitor-note").textContent, /Среди показанных строк/);
    assert.equal(requests.length, 4);
    $(h, "cf-monitor-site").click();
    assert.deepEqual(urls, [scope + "/standings/page/2"]);
    $(h, "cf-monitor-query").value = "";
    $(h, "cf-monitor-search").dispatchEvent(new Event("submit", { cancelable: true }));
    $(h, "cf-monitor-prev").click();
    await until(() => $(h, "cf-monitor-table").textContent.includes("Next player"));
    assert.equal(requests.at(-1).monitor.offset, 1);
    $(h, "cf-monitor-all").checked = true;
    $(h, "cf-monitor-all").dispatchEvent(new Event("change"));
    await until(() => requests.length === 6);
    assert.equal(requests.at(-1).monitor.unofficial, true);
    assert.equal(requests.at(-1).page, 1);
    $(h, "cf-monitor-close").click();
    assert.equal($(h, "cf-monitor").hidden, true);
  } finally { h.cleanup(); }
});

test("the editor countdown ticks and opens the large monitor for the current Codeforces round", async (t) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now });
  const bridge = contestBridge();
  const h = await setup(bridge);
  const invoke = bridge.invoke.bind(bridge);
  const monitors = [];
  try {
    bridge.invoke = async (command, args) => {
      if (command === "codeforces_round") {
        assert.equal(args.contest, "123");
        return { start: now / 1000 - 60, duration: 65, phase: "CODING" };
      }
      if (command === "codeforces_monitor") {
        monitors.push(args.request);
        return { contest: { id: 123, name: "Live round", type: "CF", phase: "CODING", frozen: false,
          startTimeSeconds: now / 1000 - 60, durationSeconds: 65 },
          problems: [], counts: [], participants: 0, matched: 0, updatedAt: now / 1000, hasMore: false, rows: [] };
      }
      return invoke(command, args);
    };
    await createBook(h);
    const task = h.app.contest.contest.tasks[0];
    task.examples.source = received().problem.source;
    await h.app.selectTask(task.id);
    await new Promise(resolve => setImmediate(resolve));
    const clock = $(h, "contest-round-clock");
    assert.equal(clock.hidden, false);
    assert.equal($(h, "contest-monitor").hidden, true);
    assert.equal(clock.querySelector("span").textContent, "00:00:05");
    t.mock.timers.tick(1000);
    assert.equal(clock.querySelector("span").textContent, "00:00:04");
    clock.focus();
    clock.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.root.hasAttribute("data-monitor-active"), true);
    assert.equal($(h, "cf-monitor").parentElement.id, "main-surface");
    assert.equal(monitors[0]?.contest, "123");
    await h.app.perform("standings");
    assert.equal(document.activeElement?.id, clock.id);
    t.mock.timers.tick(4000);
    assert.equal(clock.hidden, true);
    assert.equal($(h, "contest-monitor").hidden, false);
  } finally { h.cleanup(); }
});

test("Codeforces sends the snapshot in one click and marks an older Accepted but not pretests", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  const until = async (condition, message) => {
    for (let i = 0; i < 40 && !condition(); i++) await advance(250);
    assert.ok(condition(), message);
  };
  const bridge = contestBridge();
  const h = await setup(bridge);
  const invoke = bridge.invoke.bind(bridge);
  const requests = [];
  const status = { paired: true, connected: true, code: null, port: 27121, job: null, result: null };
  const entry = received();
  const second = received("B", 2);
  const rows = [
    { id: 110, index: "A", verdict: "OK", testset: "PRETESTS", language: "Python 3" },
    { id: 109, index: "B", verdict: "WRONG_ANSWER", language: "GNU C++23" },
  ];
  const attempts = [
    { id: "sent-A", url: entry.problem.source.url, language: "python", account: "Tester",
      submissionId: 112, state: "submitted", verdict: null, program: "Python", createdAt: 1, source: "print('unsaved')\n" },
    { id: "sent-B", url: second.problem.source.url, language: "cpp", account: "Tester",
      submissionId: 109, state: "submitted", verdict: "WRONG_ANSWER", program: "GNU C++23", createdAt: 0,
      source: "int main() { return 0; }\n" },
  ];
  try {
    bridge.invoke = async (command, args) => {
      if (command !== "codeforces_link") return invoke(command, args);
      if (args.action === "status") return structuredClone(status);
      if (args.action === "attempts") return { rows: attempts.map(({ source, ...row }) => row), error: null };
      if (args.action === "attempt") return structuredClone(attempts.find(row => row.id === args.request.id));
      assert.equal(args.action, "queue");
      requests.push(structuredClone(args.request));
      const id = String(requests.length);
      const outcome = args.request.kind === "submit"
        ? { state: "ok", account: "Tester", submissionId: 112, nextPage: 2, rows }
        : args.request.page === 2
          ? { state: "ok", account: "Tester", nextPage: null, rows: [{ id: 101, index: "B", verdict: "OK", language: "GNU C++23" }] }
          : { state: "ok", account: "Tester", rows, nextPage: 2 };
      status.result = { id, outcome };
      return { ...status, job: { id, delivered: false }, result: null };
    };
    bridge.inbox.entries = [entry, second];
    await h.app.perform("browser-import");
    await h.app.applyImport();
    const task = h.app.contest.contest.tasks.find(task => task.examples.source?.url === entry.problem.source.url);
    const taskB = h.app.contest.contest.tasks.find(task => task.examples.source?.url === second.problem.source.url);
    await h.app.selectTask(task.id, "python");
    edit(h, "print('unsaved')\n");
    assert.equal($(h, "cf-direct-submit").hidden, false);
    assert.ok($(h, "cf-direct-submit").closest(".app-header"));
    $(h, "cf-direct-submit").click();
    await advance(0);
    assert.equal($(h, "cf-direct-submit").disabled, true);
    assert.equal($(h, "cf-direct-submit").textContent, "Отправка…");
    $(h, "cf-direct-submit").click();
    await until(() => !$(h, "cf-direct-submit").disabled, "Submission should finish");
    assert.equal($(h, "cf-history-panel").hidden, true);
    assert.match($(h, "current-task-verdict").textContent, /Проверяется/);
    assert.equal($(h, "current-task-verdict").dataset.tone, "warning");
    $(h, "work-tab-submissions").click();
    await until(() => $(h, "cf-verdict-list").textContent.includes("#112"), "History should show the new submission");
    assert.equal($(h, "cf-filter-task").getAttribute("aria-pressed"), "true");
    assert.doesNotMatch($(h, "cf-verdict-list").textContent, /#101|#109/);
    $(h, "cf-filter-round").click();
    await advance(0);
    assert.equal($(h, "cf-direct-submit").disabled, false);
    const latestLink = $(h, "cf-verdict-list").querySelector("button");
    latestLink.focus();
    assert.equal($(h, "cf-link-dialog").open, false);
    assert.equal($(h, "cf-history-panel").hidden, false);
    assert.equal(requests.some(request => request.kind === "prepare"), false);
    const submits = requests.filter(request => request.kind === "submit");
    assert.equal(submits.length, 1);
    assert.equal(submits[0].source, "print('unsaved')\n");
    assert.equal(submits[0].url, entry.problem.source.url);
    assert.equal(submits[0].language, "python");
    assert.equal(submits[0].program, undefined);
    assert.equal(task.solved, false);
    assert.doesNotMatch($(h, "cf-verdict-list").textContent, /#101/);
    await until(() => taskB.examples.acceptedAccounts?.includes("tester"), "Automatic history pagination should mark task B");
    assert.ok(requests.some(request => request.kind === "history" && request.page === 2));
    assert.equal(taskB.solved, false);
    assert.equal($(h, "cf-verdict-list").querySelector("button"), latestLink);
    assert.equal(document.activeElement, latestLink);
    assert.match($(h, "cf-verdict-list").textContent, /#101/);
    assert.match($(h, "cf-verdict-list").textContent, /#109/);
    const sentA = h.root.querySelector('[data-key$="/112"]');
    const sentB = h.root.querySelector('[data-key$="/109"]');
    const older = h.root.querySelector('[data-key$="/101"]');
    assert.equal(older.querySelector(".cf-row-tools").hidden, true);
    assert.equal($(h, "cf-attempts").hidden, true);
    edit(h, "print('edited after submission')\n");
    sentA.querySelector(".cf-row-actions button").click();
    await until(() => $(h, "text-dialog").open, "The submission diff should open");
    assert.match($(h, "expanded-diff").textContent, /unsaved/);
    assert.match($(h, "expanded-diff").textContent, /edited after submission/);
    await h.app.perform("close-text");
    await h.app.perform("run");
    const currentOutput = $(h, "result-body").textContent;
    const originalFileCount = taskB.files.length;
    bridge.runRows = taskB.examples.tests.filter(test => test.enabled).map(() => ({
      ...response("mismatch"), first_difference: "Ожидалось 2, получено 0",
    }));
    sentB.querySelector("[data-snapshot-run]").click();
    await until(() => sentB.querySelector(".cf-row-report")?.textContent.includes("Ожидалось 2"), "Replay results should appear in the saved row");
    const batch = calls(h, "run_batch").at(-1).args.batch;
    assert.equal(batch.source, attempts[1].source);
    assert.equal(batch.language, "cpp");
    assert.deepEqual(batch.tests.map(test => test.id), taskB.examples.tests.filter(test => test.enabled).map(test => test.id));
    assert.equal(h.app.contest.contest.activeTask, task.id);
    assert.equal(h.app.getEditor(h.app.session.activeId).view.state.doc.toString(), "print('edited after submission')\n");
    assert.equal(taskB.files.length, originalFileCount);
    assert.equal($(h, "result-body").textContent, currentOutput);
    await h.app.perform("cf-filter-task");
    assert.doesNotMatch($(h, "cf-verdict-list").textContent, /#101|#109/);
    await h.app.selectTask(taskB.id);
    assert.equal($(h, "submissions-tool").hidden, false);
    assert.equal($(h, "cf-filter-task").getAttribute("aria-pressed"), "true");
    assert.equal($(h, "cf-history-title").textContent, "Посылки · " + taskB.label);
    assert.match($(h, "cf-verdict-list").textContent, /#101/);
    assert.doesNotMatch($(h, "cf-verdict-list").textContent, /#112/);
    assert.equal($(h, "current-task-verdict").textContent, "Неверный ответ");
    assert.match($(h, "work-tab-submissions").title, /Неверный ответ/);
    assert.equal($(h, "contest-nav").querySelector(`[data-task="${taskB.id}"]`).dataset.tone, "success");
    await h.app.perform("cf-filter-round");
    $(h, "contest-nav").querySelector(`[data-task="${task.id}"]`).click();
    await until(() => h.app.contest.contest.activeTask === task.id, "The task strip should select task A");
    assert.equal(h.app.getEditor(h.app.session.activeId).view.hasFocus, true);
    assert.equal($(h, "submissions-tool").hidden, false);
    assert.equal($(h, "cf-filter-round").getAttribute("aria-pressed"), "true");
    assert.match($(h, "cf-verdict-list").textContent, /#112/);
    await h.app.perform("tasks");
    assert.equal($(h, "cf-history-panel").hidden, true);
    const solved = h.root.querySelector(`[data-row="${taskB.id}"] .cf-task-verdict`);
    assert.equal(solved.dataset.tone, "success");
    assert.equal(solved.textContent, "Решено");
    $(h, "overview-submissions").click();
    await advance(0);
    assert.equal($(h, "cf-history-panel").hidden, false);
    assert.equal($(h, "cf-filter-round").getAttribute("aria-pressed"), "true");
    const savedTaskB = bridge.books.get(h.app.contest.root).tasks.find(item => item.id === taskB.id);
    assert.deepEqual(savedTaskB.examples.acceptedAccounts, ["tester"]);
  } finally {
    h.cleanup();
  }
});
test("interactive imports open the live console from Run and keep local input available", async () => {
  const bridge = labBridge(), h = await setup(bridge);
  try {
    const entry = received();
    entry.problem.source.interactive = true;
    bridge.inbox.entries = [entry];
    await h.app.perform("browser-import");
    await h.app.applyImport();
    const task = h.app.contest.contest.tasks.find(task => task.examples.source?.interactive);
    await h.app.selectTask(task.id, "python");
    assert.equal($(h, "run-label").textContent, "Запуск");
    assert.equal($(h, "work-tab-stress"), null);
    assert.equal($(h, "run-one").hidden, true);
    await h.app.perform("run-one");
    assert.equal(h.root.querySelector('[data-console-mode="live"]').getAttribute("aria-pressed"), "true");
    await h.app.perform("run");
    assert.equal($(h, "run-console").hidden, false);
    assert.equal(h.root.querySelector('[data-console-mode="live"]').getAttribute("aria-pressed"), "true");
    assert.equal(calls(h, "run_batch").length, 0);
    assert.equal(calls(h, "workbench").some(call => call.args.action === "start"), false);
  } finally {
    h.cleanup();
  }
});
test("copy solution hotkey respects the active language and does not intercept ordinary Ctrl+C", async () => {
  const h = await setup(fakeBridge(true, true)),
    writes = [],
    old = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t) => writes.push(t) },
  });
  try {
    edit(h, "print('🐍')\n");
    const event = new KeyboardEvent("keydown", {
      key: "C",
      code: "KeyC",
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
      bubbles: true,
    });
    document.dispatchEvent(event);
    await tick();
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(writes, ["print('🐍')\n"]);
    const ordinary = new KeyboardEvent("keydown", {
      key: "c",
      code: "KeyC",
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    document.dispatchEvent(ordinary);
    await tick();
    assert.equal(ordinary.defaultPrevented, false);
    assert.equal(writes.length, 1);
  } finally {
    if (old) Object.defineProperty(navigator, "clipboard", old);
    else delete navigator.clipboard;
    h.cleanup();
  }
});

test("import from the task page updates the hidden active session so later autosave cannot erase the imported samples", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id);
    edit(h, "existing A");
    await h.app.perform("tasks");
    b.inbox.entries = [received()];
    await h.app.perform("browser-import");
    await h.app.applyImport();
    assert.equal(h.app.screen, "tasks");
    assert.equal(
      h.app.session.tasks[0].source.url,
      received().problem.source.url,
    );
    await h.app.selectTask(h.app.contest.contest.tasks[1].id);
    const disk = b.books.get(h.app.contest.root);
    assert.equal(
      disk.tasks[0].examples.source.url,
      received().problem.source.url,
    );
    assert.equal(disk.tasks[0].examples.tests[0].stdin, "1 2\r\n");
  } finally {
    h.cleanup();
  }
});
test("manual task mapping survives an updated receipt and a known URL takes precedence over a changed group name", async () => {
  const b = contestBridge(),
    h = await setup(b);
  try {
    await createBook(h);
    b.inbox.entries = [received()];
    await h.app.perform("browser-import");
    assert.equal($(h, "import-rows").querySelector("select"), null);
    assert.equal($(h, "import-rows").querySelector(".task-letter-badge").textContent, "A");
    $(h, "import-mapping").click();
    const target = h.app.contest.contest.tasks[3].id,
      select = $(h, "import-rows").querySelector("select");
    select.value = target;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    b.inbox.entries = [received("A", 10)];
    await h.app.refreshInbox();
    assert.equal($(h, "import-rows").querySelector("select").value, target);
    $(h, "import-mapping").click();
    assert.equal($(h, "import-rows").querySelector(".task-letter-badge").textContent, "D");
    await h.app.applyImport();
    assert.ok(h.app.contest.contest.tasks[3].examples.source);
    assert.equal(h.app.contest.contest.tasks[0].examples.source, undefined);
    b.inbox.entries = [received("A", 11, "renamed upstream group")];
    await h.app.perform("browser-import");
    assert.equal(choice(h, "import-target"), "current");
    await h.app.applyImport();
    assert.equal(h.app.contest.contest.tasks[3].examples.tests.length, 1);
    assert.equal(
      h.app.contest.contest.tasks[3].examples.source.group,
      "renamed upstream group",
    );
  } finally {
    h.cleanup();
  }
});

test.after(async () => {
  await dom.happyDOM.abort();
  dom.close();
});

test("palette arrows choose the highlighted command and shortcut search is available", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    const doc = h.app.session.docs[0];
    doc.path = "C:\\work\\a.cpp";
    doc.hash = "disk";
    await h.app.perform("palette");
    const search = $(h, "palette-input");
    search.value = "сохранить";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal($(h, "palette-results").querySelectorAll("button").length, 2);
    search.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(
      search.getAttribute("aria-activedescendant"),
      "command-save-as",
    );
    search.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await tick();
    assert.equal(calls(h, "choose_file").length, 1);
    assert.equal($(h, "palette-dialog").open, false);
    await h.app.perform("palette");
    search.value = "F6";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal(
      $(h, "palette-results").querySelector("button").dataset.action,
      "debug",
    );
    search.value = "no_such_command";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal($(h, "palette-empty").hidden, false);
    search.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal($(h, "palette-dialog").open, true);
  } finally {
    h.cleanup();
  }
});

test("example switching retains the input selection and deletion can be undone without hiding a save error", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    const first = h.app.session.tasks[0].selectedTest;
    field(h, "test-input", "abcdef");
    const input = $(h, "test-input");
    input.setSelectionRange(2, 4);
    await h.app.perform("add-test");
    const second = h.app.session.tasks[0].selectedTest;
    field(h, "test-input", "second");
    $(h, "test-selector").querySelector(`[data-test="${first}"]`).click();
    assert.equal(input.value, "abcdef");
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 4);
    const message = $(h, "message");
    message.hidden = false;
    message.className = "danger";
    $(h, "message-text").textContent = "Файл изменён на диске";
    const tab = $(h, "test-selector").querySelector(`[data-test="${first}"]`);
    tab.focus();
    tab.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Delete",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(h.app.session.tasks[0].selectedTest, second);
    assert.equal($(h, "example-undo-notice").hidden, false);
    assert.equal(message.hidden, false);
    assert.equal($(h, "message-text").textContent, "Файл изменён на диске");
    await h.app.perform("undo-example");
    assert.equal(h.app.session.tasks[0].selectedTest, first);
    assert.equal(input.value, "abcdef");
    assert.equal(input.selectionStart, 2);
    assert.equal(h.app.session.tasks[0].tests.length, 2);
    assert.equal($(h, "example-undo-notice").hidden, true);
  } finally {
    h.cleanup();
  }
});

test("example tabs support arrows and context-only commands disappear from the contest list", async () => {
  const h = await setup(contestBridge());
  try {
    await h.app.perform("add-test");
    const [a, b] = h.app.session.tasks[0].tests;
    const tab = $(h, "test-selector").querySelector(`[data-test="${b.id}"]`);
    tab.focus();
    tab.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(h.app.session.tasks[0].selectedTest, a.id);
    assert.equal(document.activeElement.dataset.test, a.id);
    await h.app.perform("recent");
    assert.equal($(h, "context-bar"), null);
    await h.app.perform("palette");
    assert.equal($(h, "command-history"), null);
    assert.equal($(h, "command-format"), null);
    assert.equal($(h, "run-group").hidden, true);
  } finally {
    h.cleanup();
  }
});

test("contest search filters lazy task rows without creating files and Ctrl+F focuses it", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    const tasks = h.app.contest.contest.tasks;
    tasks[1].examples.name = "B. Longest path";
    await h.app.perform("tasks");
    const filter = $(h, "task-filter");
    filter.value = "longest";
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal(
      $(h, "contest-content").querySelectorAll("[data-row]").length,
      1,
    );
    assert.equal(
      $(h, "contest-content").querySelector("[data-row]").dataset.row,
      tasks[1].id,
    );
    assert.ok(tasks.every((t) => !solutions(t).length));
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "f",
        code: "KeyF",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(document.activeElement, filter);
    filter.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(
      $(h, "contest-content").querySelectorAll("[data-row]").length,
      15,
    );
    assert.equal(filter.value, "");
  } finally {
    h.cleanup();
  }
});

test("saving during a debug pause keeps the editor locked and skips formatting", async () => {
  const b = contestBridge(),
    base = b.invoke.bind(b);
  let state;
  b.invoke = async (c, a) => {
    if (c !== "debugger") return base(c, a);
    b.calls.push({ command: c, args: a });
    if (a.action === "start")
      state = {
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
    if (a.action === "scopes") return [];
    return state;
  };
  const h = await setup(b);
  try {
    edit(h, "int main(){return 0;}");
    await h.app.perform("debug");
    b.emit("debug-change", {
      ...state,
      phase: "paused",
      stopId: 1,
      frames: [{ id: 1, name: "main", line: 1, ownSource: true }],
    });
    const editor = h.app.getEditor(h.app.session.activeId);
    b.choices.push({ path: "C:\\work\\debug.cpp", hash: null });
    await h.app.perform("save");
    assert.ok(calls(h, "save_file").length);
    assert.equal(editor.view.state.readOnly, true);
    assert.equal(h.app.session.docs[0].text, "int main(){return 0;}");
    assert.equal(
      $(h, "save-button").disabled,
      false,
    );
    assert.equal($(h, "new-button").disabled, true);
    assert.equal(calls(h, "format_python").length, 0);
  } finally {
    h.cleanup();
  }
});

test("a pass keeps tools collapsed, while unchecked output and the first failure open next to the editor", async () => {
  const bridge = fakeBridge(true, true);
  bridge.saved.settings.keymap = { run: "F8", "run-one": "Ctrl+F8", "add-test": "Ctrl+F7" };
  const h = await setup(bridge);
  try {
    const toggle = $(h, "panel-toggle");
    const panel = group($(h, "work-tests"));
    assert.equal(panel.contains(toggle), false);
    $(h, "test-input").focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true }));
    assert.equal($(h, "panel-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, toggle);
    assert.equal(panel.isConnected, false);
    const editor = h.app.getEditor(h.app.session.activeId);
    editor.focus();
    assert.equal($(h, "run-key").textContent, "F8");
    assert.match($(h, "add-test").title, /Ctrl\+F7/);
    await h.app.perform("run");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal($(h, "run-outcome").textContent, "✓ Пройдено 1 из 1");
    assert.equal(editor.view.hasFocus, true);
    toggle.click();
    assert.equal($(h, "work-tab-tests").dataset.status, "✓");
    assert.match($(h, "work-tab-tests").title, /Пройдено 1 из 1/);
    toggle.click();
    edit(h, "changed");
    assert.match($(h, "run-outcome").textContent, /до изменений/);
    bridge.runRows = [response("executed", "42")];
    await h.app.perform("run");
    assert.equal($(h, "panel-toggle").getAttribute("aria-expanded"), "true");
    assert.equal(editor.view.hasFocus, true);
    assert.equal($(h, "result-badge").textContent, "Выполнено без проверки");
    assert.match($(h, "result-body").textContent, /42/);
    await h.app.perform("add-test");
    assert.equal($(h, "run-one-key").textContent, "Ctrl+F8");
    bridge.runRows = [response("passed"), { ...response("mismatch", "41"),
      first_difference: 'Token 1: actual "41"; expected "42" (context capped at 120 bytes; finite decimal required for float)' }];
    toggle.click();
    await h.app.perform("run");
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal($(h, "result-test").textContent, "Тест 2");
    assert.match($(h, "result-body").firstElementChild.textContent, /ожидалось "42", получено "41"/);
    assert.equal($(h, "result-pane").nextElementSibling.className, "test-fields");
  } finally {
    h.cleanup();
  }
});

test("tools and code share groups, empty origins collapse and the layout survives restart", async () => {
  const bridge = contestBridge();
  let h = await setup(bridge);
  try {
    await createBook(h);
    const task = h.app.contest.contest.tasks[0];
    task.examples.source = received().problem.source;
    await h.app.selectTask(task.id, "cpp");
    const file = h.app.session.activeId;
    const editor = h.app.getEditor(file);
    const code = group(tab(h, file));
    const origin = group($(h, "work-tab-tests"));
    code.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
    dragTab($(h, "work-tab-tests"), code.querySelector(".editor-pane-body"), 200, 375);
    const tests = group($(h, "work-tab-tests"));
    assert.notEqual(code, tests);
    assert.equal(tests.parentElement.dataset.axis, "rows");
    const divider = tests.parentElement.querySelector(":scope > .editor-divider");
    divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    assert.equal(divider.getAttribute("aria-valuenow"), "54");
    field(h, "test-input", "retained input");
    for (const id of ["work-tab-run", "work-tab-statement", "work-tab-submissions"]) {
      dragTab($(h, id), code.querySelector(".editor-pane-heading"), 200, 20);
      assert.equal(group($(h, id)), code);
    }
    assert.equal(origin.isConnected, false);
    assert.equal(h.app.getEditor(file), editor);
    dragTab($(h, "work-tab-tests"), code.querySelector(".editor-pane-heading"), 200, 20);
    assert.equal(tests.isConnected, false);
    assert.equal(h.root.querySelectorAll(".editor-pane").length, 1);
    assert.equal($(h, "test-input").value, "retained input");
    await h.app.perform("codeforces-verdicts");
    dragTab($(h, "work-tab-submissions"), code.querySelector(".editor-pane-heading"), 200, 20);
    assert.equal(group($(h, "work-tab-submissions")).dataset.editorGroup, code.dataset.editorGroup);
    $(h, "work-tab-tests").click();
    const groupId = code.dataset.editorGroup;
    await tick();
    await h.app.closeApplication();
    h.cleanup();
    h = await setup(bridge);
    assert.equal(h.root.querySelectorAll(".editor-pane").length, 1);
    assert.equal(group(tab(h, file)).dataset.editorGroup, groupId);
    for (const id of ["work-tab-tests", "work-tab-run", "work-tab-statement", "work-tab-submissions"])
      assert.equal(group($(h, id)), group(tab(h, file)));
    assert.equal($(h, "work-tests").hidden, false);
    assert.equal($(h, "test-input").value, "retained input");
    await h.app.perform("codeforces-verdicts");
    assert.equal(group($(h, "work-tab-submissions")).dataset.editorGroup, groupId);
    $(h, "work-tab-tests").click();
    const tablist = tab(h, file).closest('[role="tablist"]');
    const current = tablist.querySelector('[aria-selected="true"]');
    const first = tablist.querySelector('[role="tab"]');
    current.focus();
    current.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    assert.equal(document.activeElement, first);
    assert.equal(first.getAttribute("aria-selected"), "true",
      `expected ${first.dataset.editorTab}, selected ${tablist.querySelector('[aria-selected="true"]')?.dataset.editorTab}`);
    assert.equal(h.root.querySelector(".editor-pane-body").getAttribute("aria-labelledby"), first.id);
    tab(h, file).click();
    assert.equal(h.app.getEditor(file).container.hidden, false);
    await h.app.perform("reset-layout");
    assert.notEqual(group($(h, "work-tab-tests")), group(tab(h, file)));
  } finally {
    h.cleanup();
  }
});

test("contest files keep live editors through nested drops, resize, focus, restart and merge", async () => {
  const bridge = contestBridge();
  let h = await setup(bridge);
  try {
    await createBook(h);
    const [a, b] = h.app.contest.contest.tasks;
    await h.app.selectTask(a.id);
    const cpp = h.app.session.docs[0], cppEditor = h.app.getEditor(cpp.id);
    edit(h, "cpp pane");
    cppEditor.view.dispatch({ selection: { anchor: 3 } });
    field(h, "test-input", "shared examples");
    await h.app.perform("file-python");
    edit(h, "python pane");
    const py = h.app.session.docs.find(doc => doc.language === "python");
    const pyEditor = h.app.getEditor(py.id);
    await h.app.perform("split-editor-right");
    assert.equal(h.root.querySelectorAll(".editor-pane-body > .editor-instance").length, 2);
    assert.notEqual(group(tab(h, cpp.id)), group(tab(h, py.id)));
    assert.equal(cppEditor.container.hidden, false);
    assert.equal(pyEditor.container.hidden, false);
    cppEditor.focus();
    assert.equal(h.app.session.activeId, cpp.id);
    assert.equal($(h, "test-input").value, "shared examples");
    assert.equal(cppEditor.view.state.selection.main.head, 3);

    const left = cppEditor.container.closest(".editor-pane");
    const right = pyEditor.container.closest(".editor-pane");
    left.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
    const transfer = new window.DataTransfer();
    const drag = (type, target, x, y) => {
      const event = new window.DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
      Object.defineProperties(event, { dataTransfer: { value: transfer }, clientX: { value: x }, clientY: { value: y } });
      return target.dispatchEvent(event);
    };
    drag("dragstart", right.querySelector("[data-editor-tab]"), 500, 15);
    assert.equal(transfer.getData("application/x-belemde-editor"), py.id);
    drag("dragover", left.querySelector(".editor-pane-body"), 210, 375);
    assert.equal(left.dataset.editorDrop, "bottom");
    drag("drop", left.querySelector(".editor-pane-body"), 210, 375);
    assert.equal(h.root.querySelectorAll(".editor-split").length, 2);
    assert.equal(h.root.querySelectorAll(".editor-split[data-axis=rows]").length, 1);
    assert.equal(left.hasAttribute("data-editor-drop"), false);
    assert.equal(h.app.getEditor(py.id), pyEditor);
    assert.equal(pyEditor.view.state.sliceDoc(), "python pane");
    const external = new window.DragEvent("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(external, "dataTransfer", { value: { types: ["Files"] } });
    assert.equal(left.dispatchEvent(external), false);
    assert.ok(undo(cppEditor.view));
    assert.equal(cpp.text, "");
    const divider = h.root.querySelector(".editor-split[data-axis=rows] > .editor-divider");
    divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    assert.equal(divider.getAttribute("aria-valuenow"), "54");
    divider.parentElement.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
    const resize = (type, target, y) => target.dispatchEvent(new window.PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 2, button: 0, clientY: y,
    }));
    resize("pointerdown", divider, 216);
    resize("pointermove", window, 248);
    resize("pointerup", window, 248);
    assert.equal(divider.getAttribute("aria-valuenow"), "62");
    await h.app.selectTask(b.id);
    assert.equal(h.root.querySelectorAll(".editor-split").length, 1);
    await h.app.selectTask(a.id);
    assert.equal(h.app.getEditor(cpp.id), cppEditor);
    assert.equal(h.root.querySelectorAll(".editor-split").length, 2);
    await h.app.closeApplication();
    h.cleanup();
    h = await setup(bridge);
    assert.equal(h.app.session.activeId, py.id);
    assert.equal(h.root.querySelector(".editor-split[data-axis=rows] > .editor-divider").getAttribute("aria-valuenow"), "62");
    assert.equal(h.app.getEditor(py.id).view.state.sliceDoc(), "python pane");
    await h.app.perform("merge-editor-groups");
    assert.equal(h.root.querySelectorAll(".editor-split").length, 0);
    assert.equal(codeTabs(h).length, 2);
  } finally {
    h.cleanup();
  }
});

test("standalone groups open local tabs, keep their own tests and recover a closed draft", async () => {
  const bridge = fakeBridge(true, true);
  let h = await setup(bridge);
  try {
    const first = h.app.session.docs[0];
    edit(h, "first draft");
    field(h, "test-input", "first input");
    await h.app.perform("split-editor-down");
    const path = "C:\\work\\other.py";
    bridge.files.set(path, { path, text: "print(1)", hash: "original" });
    bridge.choices.push({ path, hash: null });
    h.root.querySelector(".editor-pane-empty:not([hidden])").click();
    await tick();
    const second = h.app.session.docs.find(doc => doc.path === path);
    assert.ok(second);
    assert.equal(h.app.session.activeId, second.id);
    assert.equal($(h, "test-input").value, "");
    field(h, "test-input", "second input");
    assert.notEqual(h.app.getEditor(first.id).container.parentElement, h.app.getEditor(second.id).container.parentElement);
    h.app.getEditor(first.id).focus();
    assert.equal($(h, "test-input").value, "first input");
    await h.app.perform("run");
    assert.equal(calls(h, "run_batch").at(-1).args.batch.tests[0].stdin, "first input");
    bridge.choices.push({ path, hash: "original" });
    await assert.rejects(h.app.perform("save-as"), /уже открыт/);
    await h.app.closeApplication();
    h.cleanup();
    h = await setup(bridge);
    assert.equal(h.app.session.docs.length, 2);
    assert.ok(h.root.querySelector(".editor-split[data-axis=rows]"));
    assert.equal($(h, "test-input").value, "first input");
    h.app.getEditor(second.id).focus();
    assert.equal($(h, "test-input").value, "second input");
    await h.app.perform("close-editor-tab");
    assert.equal(h.app.session.docs.length, 1);
    await h.app.perform("restore");
    assert.equal(h.app.session.docs.length, 2);
    assert.equal(h.app.getEditor(second.id).view.state.sliceDoc(), "print(1)");
    assert.equal($(h, "test-input").value, "second input");
  } finally {
    h.cleanup();
  }
});

test("settings have their own view and the new file form opens at the group without resizing it", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    await h.app.selectTask(h.app.contest.contest.tasks[0].id, "cpp");
    const pane = group(tab(h, h.app.session.activeId));
    const divider = h.root.querySelector(".editor-divider");
    const dock = $(h, "panel-dock");
    await h.app.perform("settings");
    assert.equal(dock.dataset.presentation, "settings");
    assert.equal($(h, "settings-dialog").parentElement, dock);
    assert.equal($(h, "main-surface").inert, true);
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick();
    assert.equal($(h, "settings-dialog").open, false);
    const opener = pane.querySelector('[aria-label="Добавить файл в группу"]');
    opener.focus();
    opener.click();
    assert.equal(dock.dataset.presentation, "compact");
    assert.equal($(h, "new-file-dialog").open, true);
    assert.equal(h.root.querySelector(".editor-divider"), divider);
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick();
    assert.equal($(h, "new-file-dialog").open, false);
    assert.equal(document.activeElement, opener);
  } finally {
    h.cleanup();
  }
});

test("test settings stay beside the input and expose categories as direct choices", async () => {
  const h = await setup(fakeBridge(true, true));
  try {
    const main = $(h, "main-surface");
    const options = $(h, "edit-test");
    options.focus();
    options.click();
    await tick();
    assert.equal($(h, "test-settings").hidden, false);
    assert.equal($(h, "test-data-view").hidden, false);
    assert.equal(options.getAttribute("aria-expanded"), "true");
    assert.equal($(h, "test-input").closest("#test-data-view").hidden, false);
    pickChoice(h, "test-category", "boundary");
    $(h, "test-form").dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    assert.equal(h.app.session.tasks[0].tests[0].category, "boundary");
    options.click();
    await tick();
    assert.equal(main.inert, false);
    assert.equal(h.root.querySelector("#panel-dock > dialog[open]"), null);
    $(h, "task-run-settings").click();
    await tick();
    assert.equal($(h, "test-settings-run").hidden, false);
    assert.equal($(h, "test-settings-test").hidden, true);
    assert.equal($(h, "task-run-settings").getAttribute("aria-pressed"), "true");
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    await tick();
    assert.equal($(h, "test-settings").hidden, true);
    assert.equal(options.getAttribute("aria-expanded"), "false");
    assert.equal($(h, "test-data-view").hidden, false);
    assert.equal(document.activeElement, options);
    await h.app.perform("test-sets");
    assert.equal($(h, "test-settings-sets").hidden, false);
    await h.app.perform("run");
    assert.equal($(h, "test-settings").hidden, true);
    assert.equal($(h, "result-pane").hidden, false);
  } finally {
    h.cleanup();
  }
});

test("editable forms keep their draft on backdrop click and settings reveal the invalid field's section", async () => {
  const h = await setup(contestBridge());
  try {
    await h.app.perform("recent");
    const opener = $(h, "home-create");
    opener.focus();
    opener.click();
    await tick();
    const form = $(h, "new-contest-dialog"), name = $(h, "contest-name");
    assert.equal(form.open, true);
    assert.equal(form.getAttribute("aria-labelledby"), "new-contest-title");
    assert.equal($(h, "panel-dock").dataset.presentation, "form");
    assert.equal(document.activeElement, name);
    name.value = "Новый тур";
    $(h, "panel-backdrop").click();
    assert.equal(form.open, true);
    assert.equal(name.value, "Новый тур");
    await h.app.perform("close-new-contest");
    await tick();
    assert.equal(document.activeElement, opener);
    const settings = $(h, "home-workspace").querySelector('[data-action="settings"]');
    settings.focus();
    settings.click();
    await tick();
    const field = $(h, "setting-autosave");
    field.value = "0";
    $(h, "settings-tab-tools").click();
    field.dispatchEvent(new Event("invalid", { cancelable: true }));
    assert.equal($(h, "settings-tab-editor").getAttribute("aria-selected"), "true");
    assert.equal(field.closest("details").open, true);
    await h.app.perform("close-settings");
    await tick();
    assert.equal(document.activeElement, settings);
  } finally { h.cleanup(); }
});

test("returning to a contest focuses the current task and filtering solved tasks retains a nearby keyboard target", async () => {
  const h = await setup(contestBridge());
  try {
    await createBook(h);
    const [a, b, c] = h.app.contest.contest.tasks;
    await h.app.selectTask(c.id);
    await h.app.perform("tasks");
    assert.equal(document.activeElement.dataset.task, c.id);
    await h.app.perform("filter-unsolved");
    const solved = $(h, "contest-content").querySelector(
      `[data-row-solved="${b.id}"]`,
    );
    solved.focus();
    solved.click();
    await tick();
    await tick();
    assert.equal(b.solved, true);
    assert.equal(
      $(h, "contest-content").querySelector(`[data-row="${b.id}"]`),
      null,
    );
    assert.equal(document.activeElement.dataset.rowSolved, c.id);
    assert.equal(solutions(a).length, 0);
  } finally {
    h.cleanup();
  }
});
