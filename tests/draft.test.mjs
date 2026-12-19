import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const model = await frontend("model"),
  draft = await frontend("draft");
test("focus clones selected code and its examples without changing legacy data", () => {
  const source = model.initialSession();
  const other = model.independentDocument(source, "python");
  other.text = "print(2)";
  source.activeId = other.id;
  source.folder = "C:\\work";
  const saved = JSON.stringify(source),
    focused = draft.focusDraft(source);
  assert.equal(focused.docs.length, 1);
  assert.equal(focused.docs[0].text, "print(2)");
  assert.equal(focused.tasks.length, 1);
  assert.equal(focused.docs[0].taskId, focused.tasks[0].id);
  assert.equal(focused.folder, null);
  focused.docs[0].text = "changed";
  focused.tasks[0].tests[0].stdin = "changed";
  assert.equal(JSON.stringify(source), saved);
});
test("disabled tests retain input and exclusion when the focused draft is restored", () => {
  const source = model.initialSession();
  source.tasks[0].tests[0].enabled = false;
  source.tasks[0].tests[0].stdin = "disabled";
  const focused = draft.focusDraft(source);
  assert.equal(focused.tasks[0].tests[0].enabled, false);
  assert.equal(focused.tasks[0].tests[0].stdin, "disabled");
  assert.equal(source.tasks[0].tests[0].stdin, "disabled");
});
test("New clones settings and language with a different empty draft identity", () => {
  const source = model.initialSession();
  source.settings.font_size = 18;
  const next = draft.freshDraft(source.settings, "python");
  assert.match(next.docs[0].text, /def solve/);
  assert.notEqual(next.docs[0].id, source.docs[0].id);
  assert.equal(next.docs[0].language, "python");
  assert.equal(next.lastLanguage, "python");
  assert.deepEqual(next.settings, source.settings);
  next.settings.font_size = 15;
  assert.equal(source.settings.font_size, 18);
});
test("execution identity ignores expected answers and theme but includes source, input and tool argv", () => {
  const source = model.initialSession(),
    key = draft.executionKey(source),
    program = draft.programKey(source);
  source.tasks[0].tests[0].has_expected = true;
  source.tasks[0].tests[0].expected = "answer";
  source.settings.theme = "dark";
  assert.equal(draft.executionKey(source), key);
  source.tasks[0].tests[0].stdin = "input";
  assert.notEqual(draft.executionKey(source), key);
  assert.equal(draft.programKey(source), program);
  source.settings.tools.cpp.arguments.push("-g");
  assert.notEqual(draft.programKey(source), program);
});
test("comparison identity includes epsilon and distinguishes absent from empty expected", () => {
  const source = model.initialSession(),
    test = source.tasks[0].tests[0];
  const key = draft.checkKey(test, source.settings);
  test.has_expected = true;
  test.expected = "";
  assert.notEqual(draft.checkKey(test, source.settings), key);
  const exact = draft.checkKey(test, source.settings);
  source.settings.absolute_epsilon = 0.1;
  assert.notEqual(draft.checkKey(test, source.settings), exact);
});
