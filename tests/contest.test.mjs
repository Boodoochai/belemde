import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const c = await frontend("contest"),
  m = await frontend("model"),
  draft = await frontend("draft");

test("attachment preserves occupied and customised tasks, all sample fields, source identity and file positions", () => {
  const base = c.newContest("Round", "cpp"),
    session = draft.freshDraft(m.defaults(), "python");
  c.standardFile(base.tasks[0], "cpp").text = "A code";
  base.tasks[1].examples.tests[0].notes = "custom task without files";
  base.tasks[3].solved = true;
  base.tasks[4].examples.tests[0].checker = "exact";
  session.docs[0].text = "print(42)";
  session.tasks[0].tests[0] = {
    ...session.tasks[0].tests[0],
    stdin: "\r\n",
    has_expected: true,
    expected: "",
    checker: "exact",
    notes: "note",
  };
  const old = JSON.stringify(base),
    plan = c.attachDocument(base, session, { anchor: 2, head: 4, scroll: 100 });
  assert.equal(JSON.stringify(base), old);
  assert.equal(plan.contest.tasks[2].files[0].text, "print(42)");
  assert.deepEqual(
    plan.contest.tasks[2].examples.tests,
    session.tasks[0].tests,
  );
  assert.equal(plan.contest.tasks[2].files[0].head, 4);
  assert.equal(plan.contest.tasks[2].files[0].scroll, 100);
  assert.equal(plan.contest.tasks[3].solved, true);
  assert.equal(plan.contest.tasks[4].examples.tests[0].checker, "exact");
});

test("attachment to the same linked task appends a distinct solution and deduplicates matching samples", () => {
  const base = c.newContest("Round", "cpp"),
    session = draft.freshDraft(m.defaults(), "cpp");
  session.tasks[0].source = {
    url: "https://codeforces.com/contest/1/problem/A",
    title: "A",
    group: "Round",
    problemCode: "A",
    interactive: false,
    inputMode: "stdin",
    outputMode: "stdout",
  };
  session.docs[0].name = "main.cpp";
  session.docs[0].text = "first";
  const one = c.attachDocument(base, session, {
    anchor: 0,
    head: 0,
    scroll: 0,
  });
  session.docs[0].text = "second";
  const two = c.attachDocument(one.contest, session, {
    anchor: 1,
    head: 2,
    scroll: 0,
  });
  assert.equal(two.taskId, one.taskId);
  assert.equal(c.solutionFiles(two.contest.tasks[0]).length, 2);
  assert.equal(two.contest.tasks[0].files[0].text, "first");
  assert.equal(two.contest.tasks[0].files[1].text, "second");
  assert.equal(two.contest.tasks[0].files[1].name, "main (2).cpp");
  assert.equal(two.contest.tasks[0].examples.tests.length, 1);
});
test("contest slots and newly added tasks keep sources lazy", () => {
  const book = c.newContest("Round", "cpp");
  assert.deepEqual(
    book.tasks.map((t) => t.label),
    "ABCDEFGHIJKLMNO".split(""),
  );
  for (const task of book.tasks) {
    assert.deepEqual(task.files, []);
    assert.equal(task.activeFile, null);
  }
  assert.equal(book.activeTask, null);
  const added = c.addTask(book);
  assert.equal(added.label, "P");
  assert.deepEqual(added.files, []);
  assert.equal(c.addFile(added, "check.cpp").text, "");
  assert.deepEqual(c.solutionFiles(added), []);
  assert.equal(c.taskLabel(25), "Z");
  assert.equal(c.taskLabel(26), "AA");
});
test("standard C++ and Python solutions are independent and language selection reopens the existing file", () => {
  const book = c.newContest("Round", "cpp"),
    task = book.tasks[0];
  const cpp = c.standardFile(task, "cpp");
  cpp.text = "cpp text";
  const py = c.standardFile(task, "python");
  py.text = "python text";
  assert.equal(c.solutionFiles(task).length, 2);
  assert.equal(c.standardFile(task, "cpp"), cpp);
  assert.equal(cpp.text, "cpp text");
  assert.equal(py.text, "python text");
  assert.equal(task.activeFile, cpp.id);
});
test("task sessions share examples only within their task and retain document identities", () => {
  const book = c.newContest("Round", "cpp"),
    task = book.tasks[0];
  const cpp = c.standardFile(task, "cpp"),
    py = c.standardFile(task, "python");
  c.standardFile(book.tasks[1], "cpp");
  const docs = new Map(),
    opened = { root: "C:\\Контест", contest: book };
  const session = c.taskSession(opened, task, m.defaults(), docs);
  assert.equal(session.activeId, py.id);
  assert.equal(session.tasks[0], task.examples);
  assert.equal(session.docs.length, 2);
  assert.equal(session.docs[0].path, "C:\\Контест\\A\\main.cpp");
  const doc = session.docs[0];
  doc.text = "unsaved";
  const next = c.taskSession(opened, task, m.defaults(), docs);
  assert.equal(next.docs[0], doc);
  assert.notEqual(task.examples, book.tasks[1].examples);
});
test("execution identity follows the selected file rather than the first file in a task", () => {
  const book = c.newContest("Round", "cpp"),
    task = book.tasks[0];
  c.standardFile(task, "cpp");
  c.standardFile(task, "python");
  const session = c.taskSession(
    { root: "C:\\round", contest: book },
    task,
    m.defaults(),
    new Map(),
  );
  const first = draft.programKey(session);
  session.docs[0].text = "cpp changed";
  assert.equal(draft.programKey(session), first);
  session.docs[1].text = "python changed";
  assert.notEqual(draft.programKey(session), first);
  session.activeId = session.docs[0].id;
  assert.notEqual(draft.programKey(session), first);
});
test("custom file names reject paths, Windows devices and case-insensitive duplicates", () => {
  const task = c.newContest("Round", "cpp").tasks[0];
  for (const name of [
    "../x.py",
    "x\\a.cpp",
    "CON.cpp",
    "nul.py",
    "COM1.py",
    "x.py ",
    "x.py.",
    "x:2.cpp",
  ]) {
    assert.equal(c.validFilename(name), false, name);
  }
  c.addFile(task, "brute.cpp");
  assert.throws(() => c.addFile(task, "BRUTE.cpp"), /уже есть/);
  assert.equal(c.addFile(task, "решение.py").language, "python");
});
