import type { Language } from "./model";
import { maxSums, rangeCore, rangeFields, rangeIndex } from "./structure-range";
import type { Aggregate, Edit, RangeMethod, RangeNeeds } from "./structure-range";

export type RangeOperation = { id: string; aggregate?: Aggregate; edit?: Edit; scope?: string };
export const operationMethod = (id: string) => ["xor", "and", "or"].includes(id) ? "query_" + id : id;
export const joinMethods = (methods: string[]) => methods.join("\n\n").split("\n")
  .map(line => line ? "    " + line : "").join("\n");

function orderedPathMethods(cpp: boolean, core: string, fields: Aggregate[]) {
  const left = fields.indexOf("max_prefix"), right = fields.indexOf("max_suffix");
  return cpp ? `static CORE::Node reversed(CORE::Node value) {
    std::swap(value.max_prefix, value.max_suffix);
    return value;
}

CORE::Node ordered_path(int u, int v) {
    auto left = CORE::identity(), right = CORE::identity();
    while (head[u] != head[v]) {
        if (depth[head[u]] >= depth[head[v]]) {
            left = CORE::merge(left, reversed(data.fold(pos[head[u]], pos[u]+1)));
            u = parent[head[u]];
        } else {
            right = CORE::merge(data.fold(pos[head[v]], pos[v]+1), right);
            v = parent[head[v]];
        }
    }
    auto middle = pos[u] <= pos[v] ? data.fold(pos[u], pos[v]+1)
                                  : reversed(data.fold(pos[v], pos[u]+1));
    return CORE::merge(CORE::merge(left, middle), right);
}`.replaceAll("CORE", core) : `@staticmethod
def _reversed(value):
    return (FIELDS)

def _ordered_path(self, u, v):
    data, pos, head, depth, parent = self.data, self.pos, self.head, self.depth, self.parent
    left = right = data.identity()
    while head[u] != head[v]:
        if depth[head[u]] >= depth[head[v]]:
            left = data.merge(left, self._reversed(data.fold(pos[head[u]], pos[u]+1)))
            u = parent[head[u]]
        else:
            right = data.merge(data.fold(pos[head[v]], pos[v]+1), right)
            v = parent[head[v]]
    middle = (data.fold(pos[u], pos[v]+1) if pos[u] <= pos[v]
              else self._reversed(data.fold(pos[v], pos[u]+1)))
    return data.merge(data.merge(left, middle), right)`.replace("FIELDS", fields.map((_, i) =>
    "value[" + (i === left ? right : i === right ? left : i) + "]").join(", "));
}

export function arrayCode(language: Language, method: RangeMethod, needs: RangeNeeds, operations: RangeOperation[]) {
  const cpp = language === "cpp", name = "ContestArray", core = "ContestArrayRange";
  const fields = rangeFields(method, needs), methods: string[] = [];
  const access = cpp ? "data." : "self.data.", n = cpp ? "n" : "self.n";
  for (const { id, aggregate, scope, edit } of operations) {
    if (aggregate) {
      const bounds = scope === "prefix" ? "0, r" : scope === "suffix" ? "l, " + n : "l, r";
      const args = scope === "prefix" ? ["r"] : scope === "suffix" ? ["l"] : ["l", "r"];
      const value = rangeIndex(fields, access + "fold(" + bounds + ")", aggregate, cpp);
      const name = operationMethod(id);
      methods.push(cpp ? "Int " + name + "(" + args.map(arg => "int " + arg).join(", ") + ") { return " + value + "; }" :
        "def " + name + "(self, " + args.join(", ") + "):\n    return " + value);
      continue;
    }
    const args = id === "get" ? ["i"] : id === "kth_prefix" ? ["k"] : id === "first_ge" || id === "first_le" ? ["l", "x"] :
      id === "kth" ? ["l", "r", "k"] : edit === "set" || edit === "add" ? ["i", "x"] : ["l", "r", "x"];
    const result = edit ? "void" : id === "get" || id === "kth" ? "Int" : "int";
    const call = access + id + "(" + args.join(", ") + ")";
    methods.push(cpp ? result + " " + id + "(" + args.map(arg => (arg === "x" || id === "kth_prefix" ? "Int " : "int ") + arg).join(", ") +
      ") { " + (edit ? "" : "return ") + call + "; }" :
      "def " + id + "(self, " + args.join(", ") + "):\n    " + (edit ? "" : "return ") + call);
  }
  const body = cpp ? [
    "using Int = long long;",
    core + " data;",
    "int n;",
    "explicit " + name + "(const std::vector<Int>& a) : data(a), n((int)a.size()) {}",
    ...methods,
  ] : [
    "def __init__(self, a):\n    self.data = " + core + "(a)\n    self.n = len(a)",
    ...methods,
  ];
  return rangeCore(language, method, needs, core) + "\n\n" +
    (cpp ? "struct " + name + " {\n" + joinMethods(body) + "\n};" : "class " + name + ":\n" + joinMethods(body));
}

const cppDecompose = `using Int = long long;
std::vector<int> parent, depth, size, head, pos, vertex;

void decompose(const std::vector<std::vector<int>>& g, int root) {
    int n = (int)g.size();
    parent.assign(n, -1); depth.assign(n, 0); size.assign(n, 1);
    head.resize(n); pos.resize(n); vertex.resize(n);
    std::vector<int> order{root}, heavy(n, -1);
    order.reserve(n);
    for (int i = 0; i < n; ++i) {
        int u = order[i];
        for (int v : g[u]) if (v != parent[u]) {
            parent[v] = u; depth[v] = depth[u] + 1;
            order.push_back(v);
        }
    }
    for (int i = n-1; i > 0; --i) {
        int u = order[i], p = parent[u];
        size[p] += size[u];
        if (heavy[p] < 0 || size[u] > size[heavy[p]]) heavy[p] = u;
    }
    std::vector<int> pending{root};
    int timer = 0;
    while (!pending.empty()) {
        int h = pending.back(); pending.pop_back();
        for (int u = h; u >= 0; u = heavy[u]) {
            head[u] = h; pos[u] = timer; vertex[timer++] = u;
            for (int v : g[u]) if (parent[v] == u && v != heavy[u]) pending.push_back(v);
        }
    }
}`;
const pythonDecompose = `def _decompose(self, graph, root):
    n = len(graph)
    parent, depth, size = [-1]*n, [0]*n, [1]*n
    head, pos, vertex = [0]*n, [0]*n, [0]*n
    order, heavy = [root], [-1]*n
    for u in order:
        for v in graph[u]:
            if v != parent[u]:
                parent[v], depth[v] = u, depth[u] + 1
                order.append(v)
    for i in range(n-1, 0, -1):
        u = order[i]
        p = parent[u]
        size[p] += size[u]
        if heavy[p] < 0 or size[u] > size[heavy[p]]:
            heavy[p] = u
    pending, timer = [root], 0
    while pending:
        h = u = pending.pop()
        while u >= 0:
            head[u], pos[u], vertex[timer] = h, timer, u
            timer += 1
            for v in graph[u]:
                if parent[v] == u and v != heavy[u]:
                    pending.append(v)
            u = heavy[u]
    self.parent, self.depth, self.size = parent, depth, size
    self.head, self.pos, self.vertex = head, pos, vertex`;
const cppNavigation: Record<string, string> = {
  parent_of: "int parent_of(int u) const { return parent[u]; }",
  depth_of: "int depth_of(int u) const { return depth[u]; }",
  subtree_size: "int subtree_size(int u) const { return size[u]; }",
  is_ancestor: `bool is_ancestor(int u, int v) const {
    return pos[u] <= pos[v] && pos[v] < pos[u] + size[u];
}`,
  lca_root: `int lca_root(int u, int v, int root) const {
    int a = lca(u, v), b = lca(u, root), c = lca(v, root);
    return a == b ? c : a == c ? b : a;
}`,
  subtree_size_root: `int subtree_size_root(int u, int root) const {
    if (u == root) return (int)size.size();
    if (!is_ancestor(u, root)) return size[u];
    return (int)size.size() - size[ancestor(root, depth[root] - depth[u] - 1)];
}`,
  on_path: `bool on_path(int u, int v, int x) const {
    int w = lca(u, v);
    return is_ancestor(w, x) && (is_ancestor(x, u) || is_ancestor(x, v));
}`,
  path_vertices: `std::vector<int> path_vertices(int u, int v) const {
    std::vector<int> left, right;
    while (u != v) {
        if (depth[u] >= depth[v]) { left.push_back(u); u = parent[u]; }
        else { right.push_back(v); v = parent[v]; }
    }
    left.push_back(u);
    left.insert(left.end(), right.rbegin(), right.rend());
    return left;
}`,
  lca: `int lca(int u, int v) const {
    while (head[u] != head[v]) {
        if (depth[head[u]] < depth[head[v]]) std::swap(u, v);
        u = parent[head[u]];
    }
    return depth[u] < depth[v] ? u : v;
}`,
  ancestor: `int ancestor(int u, int k) const {
    if (k < 0 || k > depth[u]) return -1;
    while (k > depth[u] - depth[head[u]]) {
        k -= depth[u] - depth[head[u]] + 1;
        u = parent[head[u]];
    }
    return vertex[pos[u] - k];
}`,
  distance: `int distance(int u, int v) const { return depth[u] + depth[v] - 2*depth[lca(u, v)]; }`,
  kth_path: `int kth_path(int u, int v, int k) const {
    int w = lca(u, v), up = depth[u]-depth[w], down = depth[v]-depth[w];
    if (k < 0 || k > up+down) return -1;
    return k <= up ? ancestor(u, k) : ancestor(v, up+down-k);
}`,
};
const pythonNavigation: Record<string, string> = {
  parent_of: "def parent_of(self, u):\n    return self.parent[u]",
  depth_of: "def depth_of(self, u):\n    return self.depth[u]",
  subtree_size: "def subtree_size(self, u):\n    return self.size[u]",
  is_ancestor: `def is_ancestor(self, u, v):
    pos = self.pos
    return pos[u] <= pos[v] < pos[u] + self.size[u]`,
  lca_root: `def lca_root(self, u, v, root):
    a, b, c = self.lca(u, v), self.lca(u, root), self.lca(v, root)
    return c if a == b else b if a == c else a`,
  subtree_size_root: `def subtree_size_root(self, u, root):
    if u == root:
        return len(self.size)
    if not self.is_ancestor(u, root):
        return self.size[u]
    child = self.ancestor(root, self.depth[root] - self.depth[u] - 1)
    return len(self.size) - self.size[child]`,
  on_path: `def on_path(self, u, v, x):
    return self.is_ancestor(self.lca(u, v), x) and (self.is_ancestor(x, u) or self.is_ancestor(x, v))`,
  path_vertices: `def path_vertices(self, u, v):
    parent, depth = self.parent, self.depth
    left, right = [], []
    while u != v:
        if depth[u] >= depth[v]:
            left.append(u)
            u = parent[u]
        else:
            right.append(v)
            v = parent[v]
    left.append(u)
    left.extend(reversed(right))
    return left`,
  lca: `def lca(self, u, v):
    head, depth, parent = self.head, self.depth, self.parent
    while head[u] != head[v]:
        if depth[head[u]] < depth[head[v]]:
            u, v = v, u
        u = parent[head[u]]
    return u if depth[u] < depth[v] else v`,
  ancestor: `def ancestor(self, u, k):
    head, depth, parent = self.head, self.depth, self.parent
    if k < 0 or k > depth[u]:
        return -1
    while k > depth[u] - depth[head[u]]:
        k -= depth[u] - depth[head[u]] + 1
        u = parent[head[u]]
    return self.vertex[self.pos[u] - k]`,
  distance: `def distance(self, u, v):
    return self.depth[u] + self.depth[v] - 2*self.depth[self.lca(u, v)]`,
  kth_path: `def kth_path(self, u, v, k):
    w = self.lca(u, v)
    up, down = self.depth[u]-self.depth[w], self.depth[v]-self.depth[w]
    if k < 0 or k > up+down:
        return -1
    return self.ancestor(u, k) if k <= up else self.ancestor(v, up+down-k)`,
};

const cppTreeShape = `std::vector<int> distances_from(const std::vector<std::vector<int>>& g, int root) {
    std::vector<int> dist(g.size(), -1), queue{root};
    dist[root] = 0;
    for (std::size_t i = 0; i < queue.size(); ++i) {
        int u = queue[i];
        for (int v : g[u]) if (dist[v] < 0) {
            dist[v] = dist[u] + 1;
            queue.push_back(v);
        }
    }
    return dist;
}

void build_shape(const std::vector<std::vector<int>>& g) {
    end_a = (int)(std::max_element(depth.begin(), depth.end()) - depth.begin());
    auto from_a = distances_from(g, end_a);
    end_b = (int)(std::max_element(from_a.begin(), from_a.end()) - from_a.begin());
    diameter = from_a[end_b];
    if (keep_eccentricity) {
        auto from_b = distances_from(g, end_b);
        for (int u = 0; u < (int)g.size(); ++u) from_a[u] = std::max(from_a[u], from_b[u]);
        farthest = std::move(from_a);
    }
}`;

const pyTreeShape = `@staticmethod
def _distances_from(graph, root):
    dist, queue = [-1]*len(graph), [root]
    dist[root] = 0
    for u in queue:
        for v in graph[u]:
            if dist[v] < 0:
                dist[v] = dist[u] + 1
                queue.append(v)
    return dist

def _build_shape(self, graph):
    self.end_a = max(range(len(graph)), key=self.depth.__getitem__)
    from_a = self._distances_from(graph, self.end_a)
    self.end_b = max(range(len(graph)), key=from_a.__getitem__)
    self.diameter = from_a[self.end_b]
    if self.keep_eccentricity:
        from_b = self._distances_from(graph, self.end_b)
        self.farthest = [max(a, b) for a, b in zip(from_a, from_b)]`;

export const shapeQueries = ["diameter_length", "diameter_endpoints", "eccentricity"];

function treeShapeMethods(cpp: boolean, queries: ReadonlySet<string>) {
  const members: Record<string, [string, string]> = {
    diameter_length: ["int diameter_length() const { return diameter; }",
      "def diameter_length(self):\n    return self.diameter"],
    diameter_endpoints: ["std::vector<int> diameter_endpoints() const { return {end_a, end_b}; }",
      "def diameter_endpoints(self):\n    return [self.end_a, self.end_b]"],
    eccentricity: ["int eccentricity(int u) const { return farthest[u]; }",
      "def eccentricity(self, u):\n    return self.farthest[u]"],
  };
  const keep = queries.has("eccentricity");
  const common = cpp
    ? ["int end_a, end_b, diameter;", "std::vector<int> farthest;", "static constexpr bool keep_eccentricity = " + keep + ";", cppTreeShape]
    : ["keep_eccentricity = " + (keep ? "True" : "False"), pyTreeShape];
  return [...common, ...shapeQueries.filter(id => queries.has(id)).map(id => members[id][cpp ? 0 : 1])];
}

export function treeCode(language: Language, method: RangeMethod | null, needs: RangeNeeds, operations: RangeOperation[]) {
  const cpp = language === "cpp", name = "ContestTree", core = "ContestTreeRange";
  const methods = [cpp ? cppDecompose : pythonDecompose];
  const fields = method ? rangeFields(method, needs) : [];
  const selected = new Set(operations.map(op => op.id));
  const shape = shapeQueries.some(id => selected.has(id));
  const cppShape = shape ? " build_shape(graph); " : "";
  const pyShape = shape ? "\n    self._build_shape(graph)" : "";
  if (cpp) {
    methods.push(method ? [
      core + " data;",
      name + "(const std::vector<std::vector<int>>& graph, const std::vector<Int>& a, int root = 0)",
      "    : data(reorder(graph, a, root)) {" + cppShape + "}",
      "std::vector<Int> reorder(const std::vector<std::vector<int>>& graph, const std::vector<Int>& a, int root) {",
      "    decompose(graph, root);",
      "    std::vector<Int> order(a.size());",
      "    for (int i = 0; i < (int)a.size(); ++i) order[pos[i]] = a[i];",
      "    return order;",
      "}",
    ].join("\n") : "explicit " + name + "(const std::vector<std::vector<int>>& graph, int root = 0) { decompose(graph, root);" +
      (shape ? cppShape : " ") + "}");
  } else {
    methods.push(method ? "def __init__(self, graph, a, root=0):\n    self._decompose(graph, root)\n    self.data = " + core + "([a[u] for u in self.vertex])"
      + pyShape : "def __init__(self, graph, root=0):\n    self._decompose(graph, root)" + pyShape);
  }
  if (shape) methods.push(...treeShapeMethods(cpp, selected));
  const rooted = operations.some(op => op.scope === "rooted");
  if (["distance", "kth_path", "lca_root", "on_path"].some(id => selected.has(id))) selected.add("lca");
  if (rooted || ["kth_path", "subtree_size_root"].some(id => selected.has(id))) selected.add("ancestor");
  if (rooted || ["on_path", "subtree_size_root"].some(id => selected.has(id))) selected.add("is_ancestor");
  for (const [id, body] of Object.entries(cpp ? cppNavigation : pythonNavigation))
    if (selected.has(id)) methods.push(body);

  const usesOrderedPath = operations.some(op => op.scope === "path" && maxSums.some(a => op.aggregate === a));
  if (usesOrderedPath) methods.push(orderedPathMethods(cpp, core, fields));
  if (operations.some(op => op.scope === "path" && !maxSums.some(a => op.aggregate === a))) methods.push(cpp ? `template<class F>
void path_parts(int u, int v, F apply) const {
    while (head[u] != head[v]) {
        if (depth[head[u]] < depth[head[v]]) std::swap(u, v);
        apply(pos[head[u]], pos[u] + 1);
        u = parent[head[u]];
    }
    if (pos[u] > pos[v]) std::swap(u, v);
    apply(pos[u], pos[v] + 1);
}` : `def _path_parts(self, u, v):
    head, pos, depth, parent = self.head, self.pos, self.depth, self.parent
    while head[u] != head[v]:
        if depth[head[u]] < depth[head[v]]:
            u, v = v, u
        yield pos[head[u]], pos[u] + 1
        u = parent[head[u]]
    if pos[u] > pos[v]:
        u, v = v, u
    yield pos[u], pos[v] + 1`);
  if (rooted) methods.push(cpp ? `template<class F>
void rooted_parts(int u, int root, F apply) const {
    int n = (int)size.size();
    if (u == root) {
        apply(0, n);
    } else if (!is_ancestor(u, root)) {
        apply(pos[u], pos[u] + size[u]);
    } else {
        int child = ancestor(root, depth[root] - depth[u] - 1);
        int l = pos[child], r = l + size[child];
        if (l > 0) apply(0, l);
        if (r < n) apply(r, n);
    }
}` : `def _rooted_parts(self, u, root):
    pos, size = self.pos, self.size
    n = len(size)
    if u == root:
        yield 0, n
    elif not self.is_ancestor(u, root):
        yield pos[u], pos[u] + size[u]
    else:
        child = self.ancestor(root, self.depth[root] - self.depth[u] - 1)
        l, r = pos[child], pos[child] + size[child]
        if l > 0:
            yield 0, l
        if r < n:
            yield r, n`);
  const access = cpp ? "data." : "self.data.";
  const bounds = cpp ? "pos[u], pos[u] + size[u]" : "self.pos[u], self.pos[u] + self.size[u]";
  for (const { scope, aggregate, id, edit } of operations) {
    const split = scope === "path" || scope === "rooted";
    const parts = scope === "path" ? "path_parts" : "rooted_parts";
    const other = scope === "path" ? "v" : "root";
    if (aggregate && scope === "path" && maxSums.some(a => aggregate === a)) {
      const value = rangeIndex(fields, (cpp ? "ordered_path" : "self._ordered_path") + "(u, v)", aggregate, cpp);
      methods.push(cpp ? "Int " + id + "(int u, int v) { return " + value + "; }" :
        "def " + id + "(self, u, v):\n    return " + value);
    } else if (aggregate && split) {
      const value = rangeIndex(fields, "answer", aggregate, cpp);
      methods.push(cpp ? "Int " + id + "(int u, int " + other + ") {\n    auto answer = " + core + "::identity();\n" +
        "    " + parts + "(u, " + other + ", [&](int l, int r) { answer = " + core + "::merge(answer, data.fold(l, r)); });\n    return " + value + ";\n}" :
        "def " + id + "(self, u, " + other + "):\n    data = self.data\n    answer = data.identity()\n    for l, r in self._" + parts + "(u, " + other + "):\n" +
        "        answer = data.merge(answer, data.fold(l, r))\n    return " + value);
    } else if (aggregate) {
      const value = rangeIndex(fields, access + "fold(" + bounds + ")", aggregate, cpp);
      methods.push(cpp ? "Int " + id + "(int u) { return " + value + "; }" :
        "def " + id + "(self, u):\n    return " + value);
    } else if (edit) {
      if (split) {
        methods.push(cpp ? "void " + id + "(int u, int " + other + ", Int x) { " + parts + "(u, " + other + ", [&](int l, int r) { data." + edit + "(l, r, x); }); }" :
          "def " + id + "(self, u, " + other + ", x):\n    for l, r in self._" + parts + "(u, " + other + "):\n        self.data." + edit + "(l, r, x)");
      } else {
        const args = scope === "subtree" ? bounds : cpp ? "pos[u]" : "self.pos[u]";
        const call = access + edit + "(" + args + ", x)";
        methods.push(cpp ? "void " + id + "(int u, Int x) { " + call + "; }" :
          "def " + id + "(self, u, x):\n    " + call);
      }
    } else if (id === "get_vertex") {
      methods.push(cpp ? "Int get_vertex(int u) { return data.get(pos[u]); }" :
        "def get_vertex(self, u):\n    return self.data.get(self.pos[u])");
    }
  }
  let base = method ? rangeCore(language, method, needs, core) + "\n\n" :
    cpp ? "#include <algorithm>\n#include <utility>\n#include <vector>\n\n" : "";
  if (cpp && !base.includes("#include <utility>") && methods.some(body => /\bstd::(?:move|swap)\b/.test(body))) {
    base = "#include <utility>\n" + base;
  }
  if (cpp && !base.includes("#include <algorithm>") && shape) base = "#include <algorithm>\n" + base;
  return base + (cpp ? "struct " + name + " {\n" + joinMethods(methods) + "\n};" : "class " + name + ":\n" + joinMethods(methods));
}

export function matrixRowsCode(language: Language, method: "static" | "segment" | "lazy", needs: RangeNeeds, ids: string[]) {
  const cpp = language === "cpp", name = "ContestMatrixRow";
  const fields = rangeFields(method, needs);
  const methods: string[] = cpp ? [
    "using Int = long long;\nstd::vector<" + name + "> rows;",
    "explicit ContestMatrix(const std::vector<std::vector<Int>>& a) {\n    rows.reserve(a.size());\n    for (auto &row : a) rows.emplace_back(row);\n}",
  ] : ["def __init__(self, a):\n    self.rows = [" + name + "(row) for row in a]"];
  for (const id of ids) {
    if (id === "get") {
      methods.push(cpp ? "Int get(int x, int y) { return rows[x].get(y); }" :
        "def get(self, x, y):\n    return self.rows[x].get(y)");
    } else if (id === "add" || id === "set") {
      methods.push(cpp ? "void " + id + "(int x, int y, Int v) { rows[x]." + id + "(y,v); }" :
        "def " + id + "(self, x, y, v):\n    self.rows[x]." + id + "(y,v)");
    } else if (id === "rect_add" || id === "rect_set") {
      const edit = "range_" + id.slice(5);
      methods.push(cpp ? "void " + id + "(int x1,int y1,int x2,int y2,Int v) {\n" +
        "    for (int x=x1; x<x2; ++x) rows[x]." + edit + "(y1,y2,v);\n}" :
        "def " + id + "(self,x1,y1,x2,y2,v):\n    for x in range(x1,x2):\n        self.rows[x]." + edit + "(y1,y2,v)");
    } else {
      const val = rangeIndex(fields, "out", id as Aggregate, cpp);
      methods.push(cpp ? "Int " + id + "(int x1,int y1,int x2,int y2) {\n    auto out = " + name + "::identity();\n" +
        "    for (int x=x1; x<x2; ++x) out = " + name + "::merge(out, rows[x].fold(y1,y2));\n    return " + val + ";\n}" :
        "def " + id + "(self,x1,y1,x2,y2):\n    out = " + name + ".identity()\n    combine = " + name + ".merge\n" +
        "    for x in range(x1,x2):\n        out = combine(out,self.rows[x].fold(y1,y2))\n    return " + val);
    }
  }
  return rangeCore(language, method, needs, name) + "\n\n" +
    (cpp ? "struct ContestMatrix {\n" + joinMethods(methods) + "\n};" : "class ContestMatrix:\n" + joinMethods(methods));
}
