import assert from "node:assert/strict";
import test from "node:test";
import { frontend } from "./compile.mjs";

const { quickWarnings } = await frontend("editor-checks");
const { statementHints } = await frontend("statement-insights");
const { builtins, languageSnippets, validSnippets } = await frontend("snippets");
const { runtimeHint } = await frontend("runtime-hints");

test("quick warnings distinguish narrow multiplication from wide arithmetic and ignore comments and literals", () => {
  const code = `
int a = 100000;
int b = 100000;
long long product = a * b;
long long safe = 1LL * a * b;
long long small = 2 * 3;
long long mask = 1 << 40;
long long total = std::accumulate(v.begin(), v.end(), 0);
auto x = v[v.size()];
for (std::size_t i = v.size(); i >= 0; --i) {}
// 1 << 40
const char* s = R"demo(v[v.size()] 1 << 40)demo";
`;
  const notes = quickWarnings(code, "cpp");
  assert.equal(notes.length, 5);
  assert.deepEqual(notes.map(({ from, to }) => code.slice(from, to)), [
    "long long product = a * b;", "1 << 40", "long long total = std::accumulate(v.begin(), v.end(), 0)",
    "v[v.size()]", "for (std::size_t i = v.size(); i >= 0",
  ]);
  assert.deepEqual(quickWarnings("#define int long long\nint a; int b; long long x = a * b;", "cpp"), []);
  const python = 'grid = [[0] * m] * n\nvalue = a[len(a)]\nfor x in range(1, 10, 0): pass\ns = """[[0]] * n"""\n';
  assert.equal(quickWarnings(python, "python").length, 3);
});

test("statement hints handle TeX limits, multiple cases and approximate output conservatively", () => {
  const result = statementHints(String.raw`First comes the number of test cases. The sum of n over all test cases is bounded. 1\le n\le 2\cdot10^{5}. x \le 10^{18}.`,
    "The answer is accepted if the absolute or relative error is small enough.");
  assert.equal(result.length, 4);
  assert.match(result[0], /суммарное/);
  assert.match(result[1], /сложность/);
  assert.match(result[2], /превышает знаковый int/);
  assert.match(result[3], /погрешностью/);
  assert.deepEqual(statementHints("a <= 1.5 then read a name", "Print YES or NO."), []);
  assert.match(statementHints("x <= 10^20", "")[0], /long long/);
});

test("algorithm library contains reusable templates and local definitions can still override them", () => {
  const cpp = builtins("cpp"), python = builtins("python");
  assert.ok(cpp.length >= 25 && python.length >= 25);
  assert.equal(validSnippets({ cpp, python }), true);
  for (const entries of [cpp, python])
    for (const prefix of ["dsu", "fenwick", "dijkstra", "lca", "scc", "gen_array"])
      assert.ok(entries.some(item => item.prefix === prefix && item.body && item.tags.length && item.complexity));
  const custom = { prefix: "dsu", description: "", body: "own version" };
  assert.equal(languageSnippets("cpp", { cpp: [custom], python: [] }).filter(item => item.prefix === "dsu")[0], custom);
});

test("runtime hints identify concrete interpreter errors and sanitizer reports", () => {
  assert.match(runtimeHint("main.cpp:1:8: runtime error: signed integer overflow"), /Расширьте операнды/);
  assert.match(runtimeHint("ZeroDivisionError: integer division or modulo by zero"), /делитель/);
  assert.match(runtimeHint("Traceback (most recent call last):\nIndexError: list index out of range"), /границы/);
  assert.equal(runtimeHint("process stopped"), undefined);
});
