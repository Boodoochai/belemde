import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const m = await frontend("model"),
  w = await frontend("workspace");

test("v2 migration preserves separate tests, unsaved buffers and original input", () => {
  const now = m.initialSession();
  m.independentDocument(now, "python");
  const legacy = {
    version: 2,
    activeId: now.activeId,
    settings: now.settings,
    docs: now.docs.map((d, i) => {
      const { taskId, ...doc } = d;
      return {
        ...doc,
        text: doc.text + "\n// unsaved",
        tests: [
          {
            id: "old-test",
            name: "different " + i,
            stdin: String(i),
            has_expected: false,
            expected: null,
            checker: "tokens",
          },
        ],
        selectedTest: "old-test",
      };
    }),
  };
  const before = structuredClone(legacy),
    restored = m.restoreSession(legacy);
  assert.equal(m.validSession(restored), true);
  assert.equal(restored.tasks.length, 2);
  assert.notEqual(restored.docs[0].taskId, restored.docs[1].taskId);
  assert.deepEqual(
    restored.tasks.map((t) => t.tests[0].stdin),
    ["0", "1"],
  );
  assert.ok(restored.docs.every(m.dirty));
  assert.deepEqual(legacy, before);
  const invalid = structuredClone(legacy);
  invalid.docs[0].selectedTest = "missing";
  assert.equal(m.restoreSession(invalid), null);
});
test("portable workspaces share tests, omit machine paths and preserve configured tools on load", () => {
  const session = m.initialSession();
  const second = m.independentDocument(session, "python");
  m.linkExamples(session, second, session.docs[0]);
  session.tasks[0].tests[0].has_expected = true;
  session.tasks[0].tests[0].expected = "";
  session.docs[0].path = "C:\\private\\source.cpp";
  session.settings.tools.cpp.executable = "C:\\compiler\\g++.exe";
  session.tasks[0].contest = "Round 1";
  session.tasks[0].tests[0].notes = "Граница";
  session.tasks[0].tests[0].enabled = false;
  const text = w.workspaceText(session);
  assert.doesNotMatch(text, /private|compiler|savedText|executable/);
  const data = JSON.parse(text);
  data.docs[0].path = "C:\\Windows\\secret";
  data.settings = { tools: "untrusted" };
  const loaded = w.readWorkspace(JSON.stringify(data), session.settings);
  assert.equal(loaded.docs[0].path, null);
  assert.equal(loaded.docs[0].taskId, loaded.docs[1].taskId);
  assert.equal(
    loaded.settings.tools.cpp.executable,
    session.settings.tools.cpp.executable,
  );
  assert.equal(loaded.tasks[0].tests[0].enabled, false);
  assert.equal(loaded.tasks[0].tests[0].notes, "Граница");
  data.tasks[0].tests[0].expected = null;
  assert.throws(() => w.readWorkspace(JSON.stringify(data), session.settings));
});
test("file import pairs names naturally and preserves CRLF, Unicode, empty versus absent expected", () => {
  const files = [
    { name: "10.in", text: "\uFEFFПривет\r\n" },
    { name: "2.IN", text: "2\n" },
    { name: "2.out", text: "" },
  ];
  const imported = w.importTestFiles(files);
  assert.deepEqual(
    imported.map((t) => t.name),
    ["2", "10"],
  );
  assert.equal(imported[0].has_expected, true);
  assert.equal(imported[0].expected, "");
  assert.equal(imported[1].has_expected, false);
  assert.equal(imported[1].expected, null);
  assert.equal(imported[1].stdin, "\uFEFFПривет\r\n");
  for (const bad of [
    [{ name: "1.out", text: "x" }],
    [
      { name: "1.in", text: "" },
      { name: "1.txt", text: "" },
    ],
    [{ name: "../1.in", text: "" }],
    [{ name: "code.py", text: "" }],
  ])
    assert.throws(() => w.importTestFiles(bad));
  const copy = w.duplicateTest(imported[0]);
  assert.notEqual(copy.id, imported[0].id);
  assert.equal(copy.expected, "");
});
test("execution fingerprints ignore notes and names but include enabled state and shared test input", () => {
  const session = m.initialSession(),
    doc = session.docs[0],
    task = session.tasks[0];
  const before = m.fingerprint(doc, session.settings, task);
  task.name = "Renamed";
  task.tests[0].notes = "A note";
  task.tests[0].name = "Other label";
  assert.equal(m.fingerprint(doc, session.settings, task), before);
  task.tests[0].enabled = false;
  assert.notEqual(m.fingerprint(doc, session.settings, task), before);
});
test("comparison distinguishes CRLF and absent lines, bounds huge views and finds later differences", () => {
  const lines = w.indexTextComparison("a\r\nb\nx\n", "a\nb\ny\n")(1);
  assert.equal(lines.differences, 2);
  assert.equal(lines.selected, 1);
  assert.equal(w.visibleWhitespace(" \t\r\n"), "·⇥␍⏎");
  const empty = w.indexTextComparison("a\n", "a")();
  assert.equal(empty.differences, 2);
  const big = w.indexTextComparison(
    "same\n".repeat(50000) + "expected\n",
    "same\n".repeat(50000) + "actual\n",
  )();
  assert.ok(big.from > 49990);
  assert.ok(big.rows.length <= 80);
  const wide = w.indexTextComparison(
    "x".repeat(100000) + "a",
    "x".repeat(100000) + "b",
  )();
  assert.ok(wide.rows[0].expected.length < 4200);
  assert.match(wide.rows[0].expected, /a/);
});
test("diff navigation reaches every mismatch across block boundaries and reuses an index in either direction", () => {
  const prefix = "same\r".repeat(515), gap = "same\r\n".repeat(1600);
  const page = w.indexTextComparison(prefix + "a\n".repeat(1024) + gap + "end", prefix + "b\n".repeat(1024) + gap);
  for (const index of [0, 255, 256, 1000, 1024, 3]) {
    const diff = page(index);
    assert.equal(diff.differences, 1025);
    assert.equal(diff.rows.find(row => row.focused).line, 516 + index + (index === 1024 ? 1600 : 0));
    assert.ok(diff.rows.length <= 80);
  }
  assert.deepEqual(w.firstDifferenceRows("a\rb\rc\rd\re", "a\rX\rc\rd\re").map(row => row.line), [1, 2, 3, 4]);
  assert.deepEqual(w.firstDifferenceRows("same", "same"), []);
  assert.equal(w.indexTextComparison("a\n", "a\nb\nc")(1).rows.at(-1).expected, null);
});
test("compiler/Python diagnostics parse drive-letter paths, ANSI, warnings and safe source mapping", () => {
  const parsed = w.diagnostics(
    '\u001b[31mC:\\dir with space\\source-cpp.cpp:12:7: error: bad\u001b[0m\nheader.hpp:2: warning: note\n  File "C:\\Пример\\source-py.py", line 3, in solve\n',
  );
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].line, 12);
  assert.equal(parsed[0].column, 7);
  assert.equal(w.ownDiagnostic(parsed[0], "solution.cpp"), true);
  assert.equal(w.ownDiagnostic(parsed[1], "solution.cpp"), false);
  assert.equal(parsed[2].line, 3);
});

test("v3 migration preserves shared examples, labels and code without mutating the previous session", async () => {
  const { readFile } = await import("node:fs/promises");
  const fixture = JSON.parse(
    await readFile("tests/fixtures/product-0.3.json", "utf8"),
  );
  const old = fixture.session,
    before = structuredClone(old),
    restored = m.restoreSession(old);
  assert.equal(restored.version, 4);
  assert.deepEqual(restored.docs, old.docs);
  assert.deepEqual(restored.tasks, old.tasks);
  assert.equal(restored.docs[0].taskId, restored.docs[1].taskId);
  assert.deepEqual(old, before);
  assert.equal(m.validSession(restored), true);
  const v4 = JSON.parse(
    await readFile("tests/fixtures/product-0.4.json", "utf8"),
  );
  assert.equal(m.validSession(v4.session), true);
  assert.equal(
    m.validSession(
      w.readWorkspace(JSON.stringify(v4.workspace), restored.settings),
    ),
    true,
  );
});
