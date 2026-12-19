import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const { availableCommand } = await frontend("commands");
const editing = {
  editing: true,
  busy: false,
  cpp: true,
  hasContest: false,
  hasFailedContest: false,
  hasRecovery: false,
  hasExpected: false,
  debugActive: false,
  debugPaused: false,
  transitioning: false,
  closing: false,
  sourceWrites: 0,
};
test("paused debugging permits Continue and Save while blocking source changes and navigation", () => {
  const paused = {
    ...editing,
    busy: true,
    debugActive: true,
    debugPaused: true,
  };
  for (const action of ["run", "save", "save-as", "stop", "print"])
    assert.equal(availableCommand(action, paused).enabled, true, action);
  for (const action of [
    "format",
    "history",
    "new",
    "open",
    "tasks",
    "templates",
  ])
    assert.equal(availableCommand(action, paused).enabled, false, action);
  for (const blocker of [
    { transitioning: true },
    { closing: true },
    { sourceWrites: 1 },
  ])
    assert.equal(
      availableCommand("run", { ...paused, ...blocker }).enabled,
      false,
    );
});
test("command visibility follows the current file, samples and contest context", () => {
  assert.equal(
    availableCommand("diagnostic", { ...editing, cpp: false }).visible,
    false,
  );
  assert.equal(
    availableCommand("compare", { ...editing, hasExpected: true }).visible,
    false,
  );
  assert.equal(availableCommand("new-file", editing).visible, false);
  assert.equal(
    availableCommand("attach-contest", { ...editing, hasContest: true })
      .visible,
    false,
  );
  for (const action of ["save", "run", "debug", "history", "print"])
    assert.equal(
      availableCommand(action, { ...editing, editing: false }).visible,
      false,
      action,
    );
  assert.equal(
    availableCommand("copy-contest", { ...editing, hasFailedContest: true })
      .visible,
    true,
  );
});
