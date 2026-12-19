import type { Language } from "./model";
import type { StructureFamily } from "./structure-catalog";
import type { GraphProfile } from "./structure-graph";
import { operationMethod } from "./structure-tree";
import type { RangeOperation } from "./structure-tree";

const inputs = {
  tree: "graph = [[1, 2], [0, 3, 4], [0], [1], [1]]",
  array: "values = [4, 1, 7, 3, 6]",
  treeValues: "values = [4, 1, 7, 3, 6]",
  matrix: "values = [[4, 1, 7], [3, 6, 2]]",
  multiset: "domain = [1, 3, 4]",
  edges: {
    undirected: "[[0, 1], [1, 2], [2, 0], [1, 3]]",
    directed: "[[0, 1], [1, 2], [0, 2], [2, 3]]",
    binary: "[[0, 1, 1], [0, 2, 0], [2, 1, 0], [1, 3, 1]]",
    weighted: "[[0, 1, 8], [0, 2, 2], [2, 1, 1], [1, 3, 4]]",
  },
};

function sampleArgs(family: StructureFamily, op: RangeOperation) {
  const { id, scope, edit } = op;
  if (family === "tree") {
    if (scope === "path") return edit ? "3, 2, 2" : "3, 2";
    if (scope === "rooted") return edit ? "1, 3, 2" : "1, 3";
    if (scope === "subtree" || scope === "vertex") return edit ? "1, 2" : "1";
    const nav: Record<string, string> = {
      lca: "3, 4", lca_root: "3, 2, 4", distance: "3, 2", ancestor: "3, 1",
      kth_path: "3, 2, 2", on_path: "3, 2, 0", is_ancestor: "1, 3", subtree_size_root: "1, 3",
      path_vertices: "3, 2", diameter_length: "", diameter_endpoints: "",
    };
    return nav[id] ?? "1";
  }
  if (family === "graph") {
    const args: Record<string, string> = {
      unite: "0, 1", same: "0, 1", size: "0", rollback: "mark", from_source: "0", from_sources: "sources", distance_to: "3",
      reachable: "3", path_to: "3", connected: "0, 3", component_id: "1", component_size: "1",
      is_bridge: "3", is_articulation: "1", scc_id: "1", same_scc: "0, 1", scc_size: "1",
    };
    return args[id] ?? "";
  }
  if (family === "array") {
    if (edit === "set" || edit === "add") return "1, 2";
    if (edit) return "1, 4, 2";
    if (scope === "prefix") return "4";
    if (scope === "suffix") return "1";
    if (scope === "range") return "1, 4";
    const args: Record<string, string> = {
      get: "1", first_ge: "1, 6", first_le: "1, 4", kth_prefix: "5",
      kth: "1, 4, 1", count_le: "1, 4, 4", count_eq: "1, 4, 3",
    };
    return args[id];
  }
  if (family === "matrix") {
    if (id.startsWith("rect_")) return "0, 1, 2, 3, 2";
    if (id === "get") return "0, 1";
    if (id === "set" || id === "add") return "0, 1, 2";
    return "0, 1, 2, 3";
  }
  if (family === "trie") return id.includes("prefix") || id === "starts_with" ? '"al"' : '"alpha"';
  return id === "size" ? "" : id === "kth" ? "0" : id === "count_range" ? "1, 4" : "3";
}

export function structureExample(family: StructureFamily, language: Language, profile: GraphProfile,
  operations: readonly RangeOperation[], typeName: string, args: string) {
  const cpp = language === "cpp", lines: string[] = [];
  const data = (input: string, type: string) => lines.push(cpp ?
    type + " " + input.replaceAll("[", "{").replaceAll("]", "}") + ";" : input);
  if (family === "tree") {
    data(inputs.tree, "std::vector<std::vector<int>>");
    if (args.includes("values")) data(inputs.treeValues, "std::vector<long long>");
  } else if (family === "array") data(inputs.array, "std::vector<long long>");
  else if (family === "matrix") data(inputs.matrix, "std::vector<std::vector<long long>>");
  else if (family === "multiset" && args) data(inputs.multiset, "std::vector<long long>");
  else if (family === "graph" && profile !== "online") data("edges = " + inputs.edges[profile], "std::vector<ContestGraph::Edge>");
  lines.push(cpp ? typeName + " ds{" + args + "};" : "ds = " + typeName + "(" + args + ")");

  const change = (op: RangeOperation) => Boolean(op.edit) ||
    ["set", "add", "rect_add", "rect_set", "unite", "insert", "erase", "rollback", "from_source", "from_sources"].includes(op.id);
  const queries = operations.filter(op => !change(op)), changes = operations.filter(change);
  const multi = changes.findIndex(op => op.id === "from_sources");
  if (multi > 0) changes.unshift(...changes.splice(multi, 1));
  const picked = [...changes.slice(0, queries.length ? 1 : 3), ...queries.slice(0, 2)];
  const rooted = queries.find(op => op.scope === "rooted");
  if (rooted && !picked.includes(rooted)) picked[picked.length - 1] = rooted;
  if (picked.some(op => op.id === "from_sources")) data("sources = [0, 2]", "std::vector<int>");
  if (family === "multiset" && picked.some(op => op.id === "kth") && !picked.some(op => op.id === "insert")) {
    lines.push("ds.insert(3)" + (cpp ? ";" : ""));
  }
  if (picked.some(op => op.id === "rollback")) lines.push(cpp ? "auto mark = ds.snapshot();" : "mark = ds.snapshot()");
  for (const op of picked) {
    const api = operationMethod(op.id), call = "ds." + api + "(" + sampleArgs(family, op) + ")";
    if (change(op)) lines.push(call + (cpp ? ";" : ""));
    else lines.push((cpp ? "[[maybe_unused]] auto " : "") + api + "_result = " + call + (cpp ? ";" : ""));
  }
  return cpp ? "void example() {\n" + lines.map(line => "    " + line).join("\n") + "\n}" : lines.join("\n");
}
