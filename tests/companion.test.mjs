import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const c = await frontend("contest"),
  m = await frontend("model"),
  i = await frontend("companion"),
  d = await frontend("draft");
function entry(
  code = "A",
  tests = [{ input: "1 2\r\n", output: "3\r\n" }],
  number = 1,
) {
  const url = `https://codeforces.com/contest/123/problem/${code}`;
  return {
    id: number.toString(16).padStart(64, "0"),
    problem: {
      name: `${code}. Сумма 🐍`,
      source: {
        url,
        title: `${code}. Сумма 🐍`,
        group: "Round",
        problemCode: code,
        timeLimitMs: 2500,
        memoryLimitMb: 256,
        interactive: false,
        inputMode: "stdin",
        outputMode: "stdout",
      },
      tests,
      batch: { id: "batch", size: 3 },
    },
  };
}

test("standalone planning is immutable, uses the language template and merges repeated samples without replacing code", () => {
  const base = d.freshDraft(m.defaults(), "python"),
    original = JSON.stringify(base),
    e = entry();
  const first = i.planStandalone(base, e);
  assert.equal(JSON.stringify(base), original);
  assert.equal(first.session.docs[0].path, null);
  assert.equal(first.session.docs[0].language, "python");
  assert.match(first.session.docs[0].text, /def solve/);
  first.session.docs[0].text = "working code";
  first.session.tasks[0].tests.push({ ...m.newTest(1), stdin: "custom" });
  const next = i.planStandalone(first.session, e);
  assert.equal(next.same, true);
  assert.equal(next.session.docs[0].id, first.session.docs[0].id);
  assert.equal(next.session.docs[0].text, "working code");
  assert.equal(next.session.tasks[0].tests.length, 2);
  assert.equal(next.row.duplicates, 1);
  assert.ok(m.validSession(next.session));
});
test("out-of-order batch maps onto existing letters and creates no solutions", () => {
  const base = c.newContest("Round", "cpp"),
    before = structuredClone(base),
    entries = [entry("C", undefined, 3), entry("A"), entry("B", undefined, 2)];
  const plan = i.planImport(base, entries);
  assert.deepEqual(base, before);
  assert.deepEqual(
    plan.rows.map((r) => r.label),
    ["A", "B", "C"],
  );
  assert.equal(plan.contest.tasks[0].examples.tests[0].stdin, "1 2\r\n");
  assert.equal(plan.contest.tasks[0].examples.tests[0].expected, "3\r\n");
  assert.ok(plan.contest.tasks.every((t) => c.solutionFiles(t).length === 0));
  assert.ok(m.validProblemSource(plan.contest.tasks[0].examples.source));
});
test("reimport matches canonical URL, preserves code, undo positions, solved marks and custom test settings", () => {
  const base = c.newContest("Round", "cpp"),
    file = c.standardFile(base.tasks[0], "cpp");
  file.text = "unsaved cpp";
  file.anchor = 2;
  base.tasks[0].solved = true;
  const custom = base.tasks[0].examples.tests[0];
  custom.stdin = "my case";
  custom.enabled = false;
  custom.notes = "keep";
  const first = i.planImport(base, [entry()]).contest;
  assert.equal(first.tasks[0].files[0].text, "unsaved cpp");
  assert.equal(first.tasks[0].files[0].anchor, 2);
  assert.equal(first.tasks[0].solved, true);
  const again = i.planImport(first, [entry("A", undefined, 2)]);
  assert.equal(again.added, 0);
  assert.equal(again.rows[0].duplicates, 1);
  assert.deepEqual(again.contest.tasks[0].examples.tests[0], custom);
  assert.equal(again.contest.tasks[0].examples.tests.length, 2);
});
test("a letter linked to another problem is never overwritten, and duplicate manual assignments fail atomically", () => {
  const base = i.planImport(c.newContest("Round", "cpp"), [entry()]).contest;
  const foreign = entry();
  foreign.problem.source.url = "https://codeforces.com/contest/999/problem/A";
  const p = i.planImport(base, [foreign]);
  assert.equal(p.rows[0].label, "B");
  assert.equal(
    p.contest.tasks[0].examples.source.url,
    entry().problem.source.url,
  );
  const before = structuredClone(base);
  assert.throws(
    () =>
      i.planImport(
        base,
        [entry(), entry("B", undefined, 2)],
        new Map([
          [entry().id, base.tasks[0].id],
          [entry("B", undefined, 2).id, base.tasks[0].id],
        ]),
      ),
    /Две/,
  );
  assert.deepEqual(base, before);
  assert.throws(
    () =>
      i.planImport(base, [foreign], new Map([[foreign.id, base.tasks[0].id]])),
    /другой/,
  );
});
test("unknown and subdivided labels have visible sequential mappings; a large alphabet index stays within 128 tasks", () => {
  const base = c.newContest("Round", "python");
  const p = i.planImport(base, [
    entry("A2", undefined, 2),
    entry("A1"),
    entry("AA", undefined, 3),
  ]);
  assert.deepEqual(
    p.rows.map((r) => r.entry.problem.source.problemCode),
    ["A1", "A2", "AA"],
  );
  assert.deepEqual(
    p.rows.map((r) => r.label),
    ["A", "B", "AA"],
  );
  assert.equal(p.contest.tasks.length, 27);
});
test("empty expected output is kept, zero-sample problems remain usable, and overflow cannot partially mutate the contest", () => {
  const base = c.newContest("Round", "cpp");
  const p = i.planImport(base, [entry("A", [{ input: "", output: "" }])]);
  assert.equal(p.contest.tasks[0].examples.tests[0].has_expected, true);
  assert.equal(p.contest.tasks[0].examples.tests[0].expected, "");
  const zero = i.planImport(base, [entry("A", [])]).contest.tasks[0].examples
    .tests;
  assert.equal(zero.length, 1);
  assert.equal(zero[0].stdin, "");
  assert.equal(zero[0].has_expected, false);
  base.tasks[0].examples.tests = Array.from({ length: 64 }, (_, n) => ({
    ...m.newTest(n),
    stdin: String(n),
  }));
  base.tasks[0].examples.selectedTest = base.tasks[0].examples.tests[0].id;
  const before = structuredClone(base);
  assert.throws(() => i.planImport(base, [entry()]), /64/);
  assert.deepEqual(base, before);
});
test("metadata URL validation rejects executable schemes and task time limits affect only their own execution identity", () => {
  assert.equal(
    m.canonicalProblemUrl(
      "http://www.codeforces.com/problemset/problem/123/A#x",
    ),
    entry().problem.source.url,
  );
  assert.throws(() => m.canonicalProblemUrl("file:///x"));
  const s = m.initialSession(),
    old = d.programKey(s);
  s.tasks[0].source = entry().problem.source;
  assert.ok(m.validSession(s));
  assert.equal(m.runLimit(s.settings, s.tasks[0]), 2500);
  assert.notEqual(d.programKey(s), old);
  const changed = d.programKey(s);
  s.settings.problem_time_limits = false;
  assert.equal(m.runLimit(s.settings, s.tasks[0]), s.settings.run_ms);
  assert.notEqual(d.programKey(s), changed);
  s.settings.problem_time_limits = true;
  s.tasks[0].source = {
    ...s.tasks[0].source,
    title: "new title",
    memoryLimitMb: 512,
  };
  assert.equal(d.programKey(s), changed);
  s.tasks[0].source.url = "javascript:alert(1)";
  assert.equal(m.validSession(s), false);
});
test("received batches keep separate groups and reject malformed normalized data", () => {
  const a = entry(),
    b = entry("B", undefined, 2);
  b.problem.batch.id = "other";
  assert.equal(i.batches([a, b]).length, 2);
  for (const bad of [
    null,
    { ...a, id: "bad" },
    {
      ...a,
      problem: {
        ...a.problem,
        source: { ...a.problem.source, timeLimitMs: -1 },
      },
    },
  ])
    assert.equal(i.validIncoming(bad), false);
  assert.equal(i.shorten("a".repeat(119) + "🐍"), "a".repeat(119));
});
