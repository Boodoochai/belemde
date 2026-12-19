import test from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { python } from "@codemirror/lang-python";
import { frontend } from "./compile.mjs";

const { families, structureOptions, structurePlans } = await frontend("structure-catalog");
const { graphProfiles } = await frontend("structure-graph");
const { workspaceLayout, editorGroups } = await frontend("editor-layout");
const { readDockLayout } = await frontend("dock-layout");
const { structureInsertion } = await frontend("structure-insertion");

const plans = (family, ops, language = "cpp") => structurePlans(family, language, new Set(ops));

test("structure planning ranks complete implementations and shows their operation-specific costs", () => {
  for (const language of ["cpp", "python"]) {
    const [lazy, direct] = plans("array", ["range_add", "prefix_min"], language);
    assert.equal(lazy.id, "lazy");
    assert.deepEqual(lazy.rows.map(row => row.cost), ["O(log n)", "O(log n)"]);
    assert.equal(lazy.build, "O(n)");
    assert.equal(direct.id, "scan");
    assert.deepEqual(direct.rows.map(row => row.cost), ["O(k)", "O(k)"]);
    assert.equal(plans("array", ["min"], language)[0].id, "static");
    assert.equal(plans("array", ["range_add", "sum"], language)[0].id, "fenwick");
    assert.equal(plans("array", ["range_add", "get"], language)[0].id, "differences");
    assert.equal(plans("array", ["range_add", "gcd"], language)[0].id, "gcd_diff");
    assert.equal(plans("array", ["range_xor", "sum"], language)[0].id, "scan");
    assert.equal(plans("array", ["range_xor", "range_and", "range_or", "and", "or"], language)[0].id, "lazy");
    assert.equal(plans("array", ["range_set", "range_add", "min", "gcd"], language)[0].id, "gcd_lazy");
    assert.equal(plans("array", ["set", "max_subarray"], language)[0].id, "segment");
    assert.equal(plans("array", ["max_subarray"], language)[0].rows[0].cost, "O(1)");
    assert.equal(plans("array", ["range_set", "max_subarray"], language)[0].id, "lazy");
    assert.equal(plans("array", ["range_add", "max_subarray"], language)[0].id, "scan");
    assert.equal(plans("array", ["kth", "count_le"], language)[0].id, "wavelet");
    assert.equal(plans("array", ["range_set", "kth"], language)[0].id, "blocks");
    assert.equal(plans("array", ["kth_prefix"], language)[0].note.includes("неотрицательными"), true);
    const [tree] = plans("tree", ["path_add", "path_min", "subtree_max", "lca"], language);
    assert.deepEqual(tree.rows.map(row => [row.id, row.cost]), [
      ["path_min","O(log² n)"], ["subtree_max","O(log n)"], ["path_add","O(log² n)"], ["lca","O(log n)"],
    ]);
    assert.equal(plans("matrix", ["rect_add", "sum"], language)[0].id, "fenwick2d");
    assert.equal(plans("matrix", ["rect_add", "min"], language)[0].id, "matrix_rows");
    assert.equal(plans("graph", ["unite", "rollback"], language)[0].id, "rollback");
    const [reroot] = plans("tree", ["rooted_add", "rooted_min", "subtree_size", "lca_root"], language);
    assert.equal(reroot.id, "lazy");
    assert.equal(reroot.rows.find(row => row.id === "rooted_min").cost, "O(log n)");
    assert.equal(reroot.rows.find(row => row.id === "subtree_size").cost, "O(1)");
    assert.match(reroot.why, /двумя отрезками/);
    assert.match(reroot.example, /ds\.rooted_min\(1, 3\)/);
    const [binary] = structurePlans("graph", language, new Set(["distance_to", "path_to", "mst_weight"]), "binary");
    assert.equal(binary.title, "0–1 BFS");
    assert.deepEqual(binary.rows.map(row => [row.id, row.cost]), [
      ["from_source", "O(n + m)"], ["distance_to", "O(1)"], ["path_to", "O(k)"],
    ]);
    assert.match(binary.example, /ds\.from_source\(0\)[\s\S]+ds\.path_to\(3\)/);
    const [multi] = structurePlans("graph", language, new Set(["from_sources", "distance_to"]), "weighted");
    assert.ok(!multi.rows.some(row => row.id === "from_source"));
    assert.match(multi.example, /ds\.from_sources\(sources\)[\s\S]+ds\.distance_to\(3\)/);
    assert.deepEqual(plans("multiset", ["insert","kth"], language).map(plan => plan.id), ["compressed","treap"]);
    assert.equal(plans("trie", ["insert","count_prefix"], language)[0].typeName, "ContestTrie");
    assert.deepEqual(plans("tree", [], language), []);
  }
});

test("insertion merges C++ headers without relying on inactive directives and keeps the file preamble", () => {
  const code = "#include <vector>\n#include <numeric>\n\nstruct ContestSample {};";
  const insert = (doc, language = "cpp", snippet = code) => {
    const state = EditorState.create({ doc, extensions: language === "python" ? [python()] : [] });
    const { anchor, changes } = structureInsertion(state, language, snippet);
    const next = state.update({ changes, selection: { anchor } }).state;
    assert.match(next.doc.sliceString(anchor, next.doc.length), /^(struct |class )/);
    return next.doc.toString();
  };
  const umbrella = insert("\uFEFF// setup\n# include <bits/stdc++.h>\nusing namespace std; // ok\nusing ll = long long;\n// main comment\nint main() {}");
  assert.equal(umbrella, "\uFEFF// setup\n# include <bits/stdc++.h>\nusing namespace std; // ok\nusing ll = long long;\n\n" +
    "struct ContestSample {};\n\n// main comment\nint main() {}");
  const conditional = insert("#if DEBUG\n#include <vector>\nint debug();\n#endif\n#include <numeric>\nusing std::vector; int main() {}");
  assert.equal((conditional.match(/#include <vector>/g) ?? []).length, 2);
  assert.equal((conditional.match(/#include <numeric>/g) ?? []).length, 1);
  assert.match(conditional, /#endif\n#include <numeric>\n#include <vector>\nusing std::vector;\n\nstruct ContestSample/);
  const guard = insert("#ifndef SOLUTION_H\n#define SOLUTION_H\n#include <vector>\nusing std::vector;\nint helper();\n#endif\n");
  assert.match(guard, /^#ifndef SOLUTION_H\n#define SOLUTION_H\n#include <vector>\n#include <numeric>\nusing std::vector;\n\nstruct ContestSample/);
  assert.match(guard, /int helper\(\);\n#endif\n$/);
  const macros = insert("#include <vector>\n#define int long long\nusing namespace std;\nsigned main() {}");
  assert.match(macros, /^#include <vector>\n#include <numeric>\n#define int long long\nusing namespace std;\n\nstruct ContestSample/);
  const pythonDoc = insert("#!/usr/bin/env python\n('module doc')\nfrom __future__ import annotations\nimport sys\nprint('hello')",
    "python", "class ContestSample:\n    pass");
  assert.match(pythonDoc, /import sys\n\nclass ContestSample:\n    pass\n\nprint/);
  const imports = insert('"""\nfrom heapq import heappush\n"""\nfrom heapq import heappop\nprint(1)', "python",
    "from heapq import heappop, heappush\n\n\nclass ContestSample:\n    pass");
  assert.match(imports, /from heapq import heappop\n\nfrom heapq import heappush\n\n\nclass/);
});

test("every selectable operation has a compatible plan in C++ and Python", () => {
  for (const [family, spec] of Object.entries(families)) {
    const ids = spec.groups.flatMap(group => group.operations.map(op => op.id));
    assert.equal(new Set(ids).size, ids.length);
    for (const language of ["cpp", "python"]) {
      for (const id of ids) assert.ok(plans(family, [id], language).length, family + "/" + id);
      assert.equal(plans(family, ids, language)[0].rows.length, ids.length);
    }
  }
  for (const { id: profile } of graphProfiles) {
    const { groups } = structureOptions("graph", profile);
    const ids = groups.flatMap(group => group.operations.map(op => op.id));
    assert.equal(new Set(ids).size, ids.length);
    for (const language of ["cpp", "python"]) {
      for (const id of ids) assert.ok(structurePlans("graph", language, new Set([id]), profile).length);
      assert.equal(structurePlans("graph", language, new Set(ids), profile)[0].rows.length, ids.length);
    }
  }
});

test("older user layouts keep their tabs and gain optional tool panels beside tests", () => {
  const old = { workspace: true, focused: "source", root: {
    id: "split", axis: "columns", ratio: 72,
    first: { id: "source", tabs: ["file"], active: "file" },
    second: { id: "tools", tabs: ["@tests", "@stress"], active: "@tests" },
  } };
  const next = workspaceLayout(old, ["file"], "file", readDockLayout(), 1000, 700);
  assert.equal(next.focused, "source");
  assert.deepEqual(editorGroups(next.root)[1].tabs,
    ["@tests", "@run", "@stress", "@statement", "@submissions", "@monitor", "@notes", "@task-files", "@debug", "@structures"]);
  assert.deepEqual(old.root.second.tabs, ["@tests", "@stress"]);
});
