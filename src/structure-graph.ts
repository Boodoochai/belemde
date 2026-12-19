import type { Language } from "./model";
import { joinMethods } from "./structure-tree";

export type GraphProfile = "online" | "undirected" | "directed" | "binary" | "weighted";
export const graphProfiles: readonly { id: GraphProfile; label: string; contract: string }[] = [
  { id: "online", label: "Добавление рёбер", contract: "Неориентированный граф. Изначально рёбер нет." },
  { id: "undirected", label: "Без направлений", contract: "Неориентированные рёбра (u, v). Передайте каждое ребро один раз." },
  { id: "directed", label: "Ориентированный", contract: "Дуги (u, v) направлены от u к v." },
  { id: "binary", label: "Веса 0 и 1", contract: "Дуги (u, v, w), вес 0 или 1. Для неориентированного ребра передайте обе дуги." },
  { id: "weighted", label: "Взвешенный", contract: "Рёбра (u, v, w). По умолчанию граф неориентированный." },
];

export const graphFeatures = {
  shortest: ["from_source", "from_sources", "distance_to", "reachable", "path_to"],
  components: ["component_id", "connected", "component_size", "component_count", "is_bipartite"],
  cuts: ["is_bridge", "bridge_ids", "is_articulation", "articulation_points"],
  topo: ["is_dag", "topological_order"],
  scc: ["scc_id", "same_scc", "scc_size", "scc_count"],
  mst: ["mst_weight", "mst_edges", "mst_components"],
};

const componentsCpp = `void build_components() {
    int n = (int)g.size();
    component.assign(n, -1);
    std::vector<int> color(check_color ? n : 0), queue;
    for (int start = 0; start < n; ++start) if (component[start] < 0) {
        int id = (int)sizes.size();
        component[start] = id;
        queue.assign(1, start);
        for (std::size_t i = 0; i < queue.size(); ++i) {
            int u = queue[i];
            for (auto [v, edge] : g[u]) {
                if (component[v] < 0) {
                    component[v] = id;
                    if (check_color) color[v] = color[u] ^ 1;
                    queue.push_back(v);
                } else if (check_color && color[v] == color[u]) bipartite = false;
            }
        }
        sizes.push_back((int)queue.size());
    }
}`;
const componentsPy = `def _build_components(self):
    g, component, sizes = self.g, self.component, self.sizes
    color = [0]*len(g) if self.check_color else None
    for start in range(len(g)):
        if component[start] >= 0:
            continue
        cid = len(sizes)
        component[start] = cid
        queue = [start]
        for u in queue:
            for v, _ in g[u]:
                if component[v] < 0:
                    component[v] = cid
                    if color is not None:
                        color[v] = color[u] ^ 1
                    queue.append(v)
                elif color is not None and color[v] == color[u]:
                    self.bipartite = False
        sizes.append(len(queue))`;

const cutsCpp = `void build_cuts(int m) {
    int n = (int)g.size(), timer = 0;
    std::vector<int> tin(n, -1), low(n), parent(n, -1), incoming(n, -1), children(n), stack;
    std::vector<std::size_t> next(n);
    cut_edge.assign(m, false);
    cut_vertex.assign(n, false);
    for (int start = 0; start < n; ++start) if (tin[start] < 0) {
        tin[start] = low[start] = timer++;
        stack.push_back(start);
        while (!stack.empty()) {
            int u = stack.back();
            if (next[u] < g[u].size()) {
                auto [v, id] = g[u][next[u]++];
                if (id == incoming[u]) continue;
                if (tin[v] >= 0) low[u] = std::min(low[u], tin[v]);
                else {
                    parent[v] = u;
                    incoming[v] = id;
                    ++children[u];
                    tin[v] = low[v] = timer++;
                    stack.push_back(v);
                }
            } else {
                stack.pop_back();
                int p = parent[u];
                if (p < 0) cut_vertex[u] = children[u] > 1;
                else {
                    low[p] = std::min(low[p], low[u]);
                    if (low[u] > tin[p]) cut_edge[incoming[u]] = true;
                    if (parent[p] >= 0 && low[u] >= tin[p]) cut_vertex[p] = true;
                }
            }
        }
    }
    if (list_bridges) {
        for (int id = 0; id < m; ++id) if (cut_edge[id]) bridges.push_back(id);
    }
    if (list_articulation) {
        for (int u = 0; u < n; ++u) if (cut_vertex[u]) articulation.push_back(u);
    }
}`;
const cutsPy = `def _build_cuts(self, m):
    g, n = self.g, len(self.g)
    tin, low = [-1]*n, [0]*n
    parent, incoming, children, cursor = [-1]*n, [-1]*n, [0]*n, [0]*n
    edge, vertex = bytearray(m), bytearray(n)
    timer = 0
    for start in range(n):
        if tin[start] >= 0:
            continue
        tin[start] = low[start] = timer
        timer += 1
        stack = [start]
        while stack:
            u = stack[-1]
            if cursor[u] < len(g[u]):
                v, eid = g[u][cursor[u]]
                cursor[u] += 1
                if eid == incoming[u]:
                    continue
                if tin[v] >= 0:
                    low[u] = min(low[u], tin[v])
                else:
                    parent[v], incoming[v] = u, eid
                    children[u] += 1
                    tin[v] = low[v] = timer
                    timer += 1
                    stack.append(v)
            else:
                stack.pop()
                p = parent[u]
                if p < 0:
                    vertex[u] = children[u] > 1
                else:
                    low[p] = min(low[p], low[u])
                    if low[u] > tin[p]:
                        edge[incoming[u]] = 1
                    if parent[p] >= 0 and low[u] >= tin[p]:
                        vertex[p] = 1
    self.cut_edge, self.cut_vertex = edge, vertex
    if self.list_bridges:
        self.bridges = [i for i, flag in enumerate(edge) if flag]
    if self.list_articulation:
        self.articulation = [u for u, flag in enumerate(vertex) if flag]`;

const topoCpp = `void build_topology() {
    int n = (int)g.size();
    std::vector<int> indegree(n);
    for (const auto& row : g) for (auto [v, edge] : row) ++indegree[v];
    for (int u = 0; u < n; ++u) if (!indegree[u]) order.push_back(u);
    for (std::size_t i = 0; i < order.size(); ++i)
        for (auto [v, edge] : g[order[i]]) if (!--indegree[v]) order.push_back(v);
    dag = (int)order.size() == n;
    if (!dag) order.clear();
}`;
const topoPy = `def _build_topology(self):
    g, n = self.g, len(self.g)
    indegree = [0]*n
    for row in g:
        for v, _ in row:
            indegree[v] += 1
    order = [u for u in range(n) if not indegree[u]]
    for u in order:
        for v, _ in g[u]:
            indegree[v] -= 1
            if not indegree[v]:
                order.append(v)
    self.dag = len(order) == n
    self.order = order if self.dag else []`;

const sccCpp = `void build_scc() {
    int n = (int)g.size();
    std::vector<std::vector<int>> reverse(n);
    for (int u = 0; u < n; ++u) for (auto [v, edge] : g[u]) reverse[v].push_back(u);
    std::vector<char> seen(n);
    std::vector<std::size_t> next(n);
    std::vector<int> stack, finish;
    for (int start = 0; start < n; ++start) if (!seen[start]) {
        stack.push_back(start);
        seen[start] = true;
        while (!stack.empty()) {
            int u = stack.back();
            if (next[u] == g[u].size()) {
                finish.push_back(u);
                stack.pop_back();
            } else {
                int v = g[u][next[u]++].first;
                if (!seen[v]) { seen[v] = true; stack.push_back(v); }
            }
        }
    }
    component.assign(n, -1);
    for (auto it = finish.rbegin(); it != finish.rend(); ++it) if (component[*it] < 0) {
        int id = (int)sizes.size(), count = 0;
        stack.push_back(*it);
        component[*it] = id;
        while (!stack.empty()) {
            int u = stack.back();
            stack.pop_back();
            ++count;
            for (int v : reverse[u]) if (component[v] < 0) { component[v] = id; stack.push_back(v); }
        }
        sizes.push_back(count);
    }
}`;
const sccPy = `def _build_scc(self):
    g, n = self.g, len(self.g)
    reverse = [[] for _ in g]
    for u, row in enumerate(g):
        for v, _ in row:
            reverse[v].append(u)
    seen, cursor, finish = bytearray(n), [0]*n, []
    for start in range(n):
        if seen[start]:
            continue
        stack, seen[start] = [start], 1
        while stack:
            u = stack[-1]
            if cursor[u] == len(g[u]):
                finish.append(stack.pop())
            else:
                v = g[u][cursor[u]][0]
                cursor[u] += 1
                if not seen[v]:
                    seen[v] = 1
                    stack.append(v)
    component, sizes = self.component, self.sizes
    for start in reversed(finish):
        if component[start] >= 0:
            continue
        cid = len(sizes)
        queue, component[start] = [start], cid
        for u in queue:
            for v in reverse[u]:
                if component[v] < 0:
                    component[v] = cid
                    queue.append(v)
        sizes.append(len(queue))`;

const mstCpp = `void build_mst(int n, const std::vector<Edge>& edges) {
    std::vector<int> order(edges.size()), parent(n, -1);
    std::iota(order.begin(), order.end(), 0);
    std::sort(order.begin(), order.end(), [&](int a, int b) {
        auto x = std::get<2>(edges[a]), y = std::get<2>(edges[b]);
        return x == y ? a < b : x < y;
    });
    auto find = [&](int u) {
        while (parent[u] >= 0) {
            if (parent[parent[u]] >= 0) parent[u] = parent[parent[u]];
            u = parent[u];
        }
        return u;
    };
    forest_components = n;
    for (int id : order) {
        auto [u, v, w] = edges[id];
        u = find(u); v = find(v);
        if (u == v) continue;
        if (parent[u] > parent[v]) std::swap(u, v);
        parent[u] += parent[v]; parent[v] = u;
        if (keep_weight) forest_weight += w;
        if (keep_edges) forest_edges.push_back(id);
        if (--forest_components == 1) break;
    }
}`;
const mstPy = `def _build_mst(self, n, edges):
    parent = [-1]*n
    def find(u):
        while parent[u] >= 0:
            if parent[parent[u]] >= 0:
                parent[u] = parent[parent[u]]
            u = parent[u]
        return u
    self.forest_components = n
    for eid in sorted(range(len(edges)), key=lambda i: edges[i][2]):
        u, v, w = edges[eid]
        u, v = find(u), find(v)
        if u == v:
            continue
        if parent[u] > parent[v]:
            u, v = v, u
        parent[u] += parent[v]
        parent[v] = u
        if self.keep_weight:
            self.forest_weight += w
        if self.keep_edges:
            self.forest_edges.append(eid)
        self.forest_components -= 1
        if self.forest_components == 1:
            break`;

type StaticProfile = Exclude<GraphProfile, "online">;

function cppShortest(profile: StaticProfile, path: boolean, multi: boolean) {
  const init = "dist.assign(g.size(), inf);" + (multi ? "" : "\n    dist[source] = 0;") +
    (path ? "\n    previous.assign(g.size(), -1);" : "");
  const remember = path ? "\n            previous[v] = u;" : "";
  const header = multi ? "void from_sources(const std::vector<int>& sources)" : "void from_source(int source)";
  const seed = (one: string, many: string) => multi
    ? "for (int source : sources) if (dist[source] != 0) {\n        dist[source] = 0;\n        " + many + ";\n    }"
    : one;
  if (profile === "weighted") return `${header} {
    ${init}
    using Item = std::pair<long long, int>;
    ${multi
      ? "std::vector<Item> initial;\n    " + seed("", "initial.emplace_back(0, source)") +
        "\n    std::priority_queue<Item, std::vector<Item>, std::greater<Item>> queue(std::greater<Item>{}, std::move(initial));"
      : "std::priority_queue<Item, std::vector<Item>, std::greater<Item>> queue;\n    queue.emplace(0, source);"}
    while (!queue.empty()) {
        auto [d, u] = queue.top(); queue.pop();
        if (d != dist[u]) continue;
        for (auto [v, w] : g[u]) {
            if (w >= inf - d || d + w >= dist[v]) continue;
            dist[v] = d + w;${remember}
            queue.emplace(dist[v], v);
        }
    }
}`;
  if (profile === "binary") return `${header} {
    ${init}
    std::deque<std::pair<int, long long>> queue;
    ${seed("queue.emplace_back(source, 0);", "queue.emplace_back(source, 0)")}
    while (!queue.empty()) {
        auto [u, d] = queue.front(); queue.pop_front();
        if (d != dist[u]) continue;
        for (auto [v, w] : g[u]) {
            if (d + w >= dist[v]) continue;
            dist[v] = d + w;${remember}
            if (w == 0) queue.emplace_front(v, dist[v]);
            else queue.emplace_back(v, dist[v]);
        }
    }
}`;
  return `${header} {
    ${init}
    std::vector<int> queue;
    ${seed("queue.push_back(source);", "queue.push_back(source)")}
    for (std::size_t i = 0; i < queue.size(); ++i) {
        int u = queue[i];
        for (auto [v, edge] : g[u]) {
            if (dist[v] != inf) continue;
            dist[v] = dist[u] + 1;${remember}
            queue.push_back(v);
        }
    }
}`;
}

function pyShortest(profile: StaticProfile, path: boolean, multi: boolean) {
  const init = "g = self.g\n    dist = self.dist = [None]*len(g)" + (multi ? "" : "\n    dist[source] = 0") +
    (path ? "\n    previous = self.previous = [-1]*len(g)" : "");
  const remember = path ? "\n            previous[v] = u" : "";
  const header = "def " + (multi ? "from_sources(self, sources)" : "from_source(self, source)") + ":";
  const seed = (value: string, deque = false) => multi
    ? (deque ? "queue = deque()" : "queue = []") + "\n    for source in sources:\n        if dist[source] is None:\n            dist[source] = 0\n            queue.append(" + value + ")"
    : "queue = " + (deque ? "deque([" + value + "])" : "[" + value + "]");
  if (profile === "weighted" || profile === "binary") {
    const heap = profile === "weighted";
    return `${header}
    ${init}
    ${seed("(0, source)", !heap)}${heap && multi ? "\n    heapify(queue)" : ""}
    while queue:
        d, u = ${heap ? "heappop(queue)" : "queue.popleft()"}
        if d != dist[u]:
            continue
        for v, w in g[u]:
            candidate = d + w
            if dist[v] is not None and dist[v] <= candidate:
                continue
            dist[v] = candidate${remember}
            ${heap ? "heappush(queue, (candidate, v))" :
                "if w == 0:\n                queue.appendleft((candidate, v))\n            else:\n                queue.append((candidate, v))"}`;
  }
  return `${header}
    ${init}
    ${seed("source")}
    for u in queue:
        for v, _ in g[u]:
            if dist[v] is not None:
                continue
            dist[v] = dist[u] + 1${remember}
            queue.append(v)`;
}

type Accessor = [id: string, cpp: string, py: string];
const accessors: Accessor[] = [
  ["distance_to", "long long distance_to(int v) const { return dist[v] == inf ? -1 : dist[v]; }",
    "def distance_to(self, v):\n    return -1 if self.dist[v] is None else self.dist[v]"],
  ["reachable", "bool reachable(int v) const { return dist[v] != inf; }", "def reachable(self, v):\n    return self.dist[v] is not None"],
  ["path_to", `std::vector<int> path_to(int v) const {
    if (dist[v] == inf) return {};
    std::vector<int> path;
    for (; v >= 0; v = previous[v]) path.push_back(v);
    std::reverse(path.begin(), path.end());
    return path;
}`, `def path_to(self, v):
    if self.dist[v] is None:
        return []
    path = []
    while v >= 0:
        path.append(v)
        v = self.previous[v]
    path.reverse()
    return path`],
  ["component_id", "int component_id(int u) const { return component[u]; }", "def component_id(self, u):\n    return self.component[u]"],
  ["connected", "bool connected(int u, int v) const { return component[u] == component[v]; }",
    "def connected(self, u, v):\n    return self.component[u] == self.component[v]"],
  ["component_size", "int component_size(int u) const { return sizes[component[u]]; }", "def component_size(self, u):\n    return self.sizes[self.component[u]]"],
  ["component_count", "int component_count() const { return (int)sizes.size(); }", "def component_count(self):\n    return len(self.sizes)"],
  ["is_bipartite", "bool is_bipartite() const { return bipartite; }", "def is_bipartite(self):\n    return self.bipartite"],
  ["is_bridge", "bool is_bridge(int edge_id) const { return cut_edge[edge_id]; }", "def is_bridge(self, edge_id):\n    return bool(self.cut_edge[edge_id])"],
  ["is_articulation", "bool is_articulation(int u) const { return cut_vertex[u]; }", "def is_articulation(self, u):\n    return bool(self.cut_vertex[u])"],
  ["bridge_ids", "std::vector<int> bridge_ids() const { return bridges; }",
    "def bridge_ids(self):\n    return self.bridges.copy()"],
  ["articulation_points", "std::vector<int> articulation_points() const { return articulation; }",
    "def articulation_points(self):\n    return self.articulation.copy()"],
  ["is_dag", "bool is_dag() const { return dag; }", "def is_dag(self):\n    return self.dag"],
  ["topological_order", "std::vector<int> topological_order() const { return order; }", "def topological_order(self):\n    return self.order.copy()"],
  ["scc_id", "int scc_id(int u) const { return component[u]; }", "def scc_id(self, u):\n    return self.component[u]"],
  ["same_scc", "bool same_scc(int u, int v) const { return component[u] == component[v]; }",
    "def same_scc(self, u, v):\n    return self.component[u] == self.component[v]"],
  ["scc_size", "int scc_size(int u) const { return sizes[component[u]]; }", "def scc_size(self, u):\n    return self.sizes[self.component[u]]"],
  ["scc_count", "int scc_count() const { return (int)sizes.size(); }", "def scc_count(self):\n    return len(self.sizes)"],
  ["mst_weight", "long long mst_weight() const { return forest_weight; }", "def mst_weight(self):\n    return self.forest_weight"],
  ["mst_edges", "std::vector<int> mst_edges() const { return forest_edges; }", "def mst_edges(self):\n    return self.forest_edges.copy()"],
  ["mst_components", "int mst_components() const { return forest_components; }", "def mst_components(self):\n    return self.forest_components"],
];

export function staticGraphCode(language: Language, profile: StaticProfile, operations: ReadonlySet<string>): string {
  const cpp = language === "cpp", has = (id: string) => operations.has(id);
  const enabled = (ids: string[]) => ids.some(has);
  const shortest = enabled(graphFeatures.shortest), components = enabled(graphFeatures.components);
  const cuts = enabled(graphFeatures.cuts), topo = enabled(graphFeatures.topo);
  const scc = enabled(graphFeatures.scc), mst = enabled(graphFeatures.mst);
  const weighted = profile === "binary" || profile === "weighted";
  const selectableDirection = profile === "weighted" && !mst;
  const fields: string[] = [], setup: string[] = [], methods: string[] = [];
  const headers = new Set(["utility", "vector"]);
  const imports: string[] = [];
  if (shortest || components || cuts || topo || scc) {
    fields.push("std::vector<std::vector<std::pair<int, " + (weighted ? "long long" : "int") + ">>> g;");
    const edge = weighted ? "w" : cpp ? "id" : "eid";
    if (cpp) {
      setup.push("g.resize(n);", weighted ? "for (auto [u, v, w] : edges) {" :
        "for (int id = 0; id < (int)edges.size(); ++id) {\n    auto [u, v] = edges[id];",
      "    g[u].emplace_back(v, " + edge + ");");
      if (profile === "undirected" || profile === "weighted")
        setup.push("    " + (selectableDirection ? "if (!directed) " : "") + "g[v].emplace_back(u, " + edge + ");");
      setup.push("}");
    } else {
      setup.push("self.g = [[] for _ in range(n)]", weighted ? "for u, v, w in edges:" : "for eid, (u, v) in enumerate(edges):",
        "    self.g[u].append((v, " + edge + "))");
      if (profile === "undirected" || profile === "weighted") setup.push(selectableDirection ?
        "    if not directed:\n            self.g[v].append((u, " + edge + "))" : "    self.g[v].append((u, " + edge + "))");
    }
  }
  if (components || scc) {
    fields.push("std::vector<int> component, sizes;");
    if (!cpp) setup.push("self.component, self.sizes = [-1]*n, []");
  }
  if (components) {
    fields.push("bool bipartite = true;", "static constexpr bool check_color = " + has("is_bipartite") + ";");
    setup.push(...(cpp ? ["build_components();"] : ["self.bipartite = True",
      "self.check_color = " + (has("is_bipartite") ? "True" : "False"), "self._build_components()"]));
    methods.push(cpp ? componentsCpp : componentsPy);
  }
  if (cuts) {
    headers.add("algorithm");
    fields.push("std::vector<char> cut_edge, cut_vertex;", "std::vector<int> bridges, articulation;",
      "static constexpr bool list_bridges = " + has("bridge_ids") + ";",
      "static constexpr bool list_articulation = " + has("articulation_points") + ";");
    if (cpp) setup.push("build_cuts((int)edges.size());");
    else setup.push("self.list_bridges = " + (has("bridge_ids") ? "True" : "False"),
      "self.list_articulation = " + (has("articulation_points") ? "True" : "False"), "self._build_cuts(len(edges))");
    methods.push(cpp ? cutsCpp : cutsPy);
  }
  if (topo) {
    fields.push("bool dag = true;", "std::vector<int> order;");
    setup.push(cpp ? "build_topology();" : "self._build_topology()");
    methods.push(cpp ? topoCpp : topoPy);
  }
  if (scc) {
    setup.push(cpp ? "build_scc();" : "self._build_scc()");
    methods.push(cpp ? sccCpp : sccPy);
  }
  if (!shortest && (components || cuts || topo || scc))
    setup.push(cpp ? "decltype(g)().swap(g);" : "del self.g");
  if (mst) {
    for (const header of ["algorithm", "numeric"]) headers.add(header);
    fields.push("long long forest_weight = 0;", "int forest_components;", "std::vector<int> forest_edges;",
      "static constexpr bool keep_weight = " + has("mst_weight") + ";",
      "static constexpr bool keep_edges = " + has("mst_edges") + ";");
    setup.push(...(cpp ? ["build_mst(n, edges);"] : ["self.forest_weight, self.forest_edges = 0, []",
      "self.keep_weight = " + (has("mst_weight") ? "True" : "False"),
      "self.keep_edges = " + (has("mst_edges") ? "True" : "False"), "self._build_mst(n, edges)"]));
    methods.push(cpp ? mstCpp : mstPy);
  }
  if (shortest) {
    headers.add("limits");
    if (profile === "binary") { headers.add("deque"); imports.push("from collections import deque"); }
    if (profile === "weighted") {
      headers.add("queue"); headers.add("functional");
      imports.push("from heapq import " + (has("from_sources") ? "heapify, " : "") + "heappop, heappush");
    }
    fields.push("static constexpr long long inf = std::numeric_limits<long long>::max();", "std::vector<long long> dist;");
    // Queries before the first source safely report unreachable.
    setup.push(cpp ? "dist.assign(n, inf);" : "self.dist = [None]*n");
    if (has("path_to")) { headers.add("algorithm"); fields.push("std::vector<int> previous;"); }
    const multi = has("from_sources");
    methods.push(cpp ? cppShortest(profile, has("path_to"), multi) : pyShortest(profile, has("path_to"), multi));
    if (multi && has("from_source")) methods.push(cpp ? "void from_source(int source) { from_sources({source}); }" :
      "def from_source(self, source):\n    self.from_sources((source,))");
  }
  methods.push(...accessors.filter(([id]) => has(id)).map(entry => entry[cpp ? 1 : 2]));
  if (cpp) {
    if (weighted) headers.add("tuple");
    const edge = weighted ? "std::tuple<int, int, long long>" : "std::pair<int, int>";
    const args = "int n, const std::vector<Edge>& edges" + (selectableDirection ? ", bool directed = false" : "");
    return [...headers].map(h => "#include <" + h + ">").join("\n") + "\n\nstruct ContestGraph {\n" +
      joinMethods(["using Edge = " + edge + ";", ...fields,
        "ContestGraph(" + args + ") {\n    " + setup.join("\n    ") + "\n}", ...methods]) + "\n};";
  }
  const args = "self, n, edges" + (selectableDirection ? ", directed=False" : "");
  return (imports.length ? imports.join("\n") + "\n\n\n" : "") + "class ContestGraph:\n" +
    joinMethods(["def __init__(" + args + "):\n    " + setup.join("\n    "), ...methods]);
}
