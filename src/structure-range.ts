import type { Language } from "./model";

export const aggregates = ["sum", "min", "max", "gcd", "xor", "and", "or"] as const;
export const maxSums = ["max_prefix", "max_suffix", "max_subarray"] as const;
export type Aggregate = typeof aggregates[number] | typeof maxSums[number];
export type Edit = "set" | "add" | "range_set" | "range_add" | "range_xor" | "range_and" | "range_or";
export type Search = "first_ge" | "first_le" | "kth_prefix";
export type Order = "kth" | "count_le" | "count_eq";
export type RangeMethod = "static" | "disjoint" | "fenwick" | "differences" | "gcd_diff" | "gcd_lazy" | "segment" | "lazy" | "blocks" | "scan";
export type RangeNeeds = {
  aggregates: readonly Aggregate[];
  edits: ReadonlySet<Edit>;
  get: boolean;
  searches: ReadonlySet<Search>;
  order: ReadonlySet<Order>;
};

const identities: Record<Aggregate, [string, string]> = {
  sum: ["0", "0"], min: ["LLONG_MAX", 'float("inf")'], max: ["LLONG_MIN", 'float("-inf")'],
  gcd: ["0", "0"], xor: ["0", "0"], and: ["-1", "-1"], or: ["0", "0"],
  max_prefix: ["0", "0"], max_suffix: ["0", "0"], max_subarray: ["0", "0"],
};
export const idempotent = (a: Aggregate) => a !== "sum" && a !== "xor" && !maxSums.some(field => field === a);
const tab = (text: string, spaces = 4) => text.split("\n").map(line => line ? " ".repeat(spaces) + line : line).join("\n");
const concat = (pieces: string[]) => pieces.filter(Boolean).join("\n\n");

function merge(a: Aggregate, x: string, y: string, cpp: boolean) {
  if (a === "sum" || a === "xor" || a === "and" || a === "or")
    return x + { sum: " + ", xor: " ^ ", and: " & ", or: " | " }[a] + y;
  return (cpp ? "std::" : "") + a + "(" + x + ", " + y + ")";
}

export function rangeFields(method: RangeMethod, needs: RangeNeeds) {
  const fields = new Set(needs.aggregates);
  if (needs.searches.has("first_ge")) fields.add("max");
  if (needs.searches.has("first_le")) fields.add("min");
  if (needs.searches.has("kth_prefix") || method === "fenwick") fields.add("sum");
  if (maxSums.some(a => fields.has(a))) {
    fields.add("sum");
    fields.add("max_prefix");
    fields.add("max_suffix");
  }
  if (method === "lazy") {
    if (needs.edits.has("range_xor") && (fields.has("and") || fields.has("or"))) {
      fields.add("and");
      fields.add("or");
    }
    // From a single element any aggregate except gcd gives the original value.
    if ((needs.get || needs.edits.has("add")) && fields.size === 1 && fields.has("gcd")) fields.add("sum");
  }
  const bitwise = needs.edits.has("range_xor") || needs.edits.has("range_and") || needs.edits.has("range_or");
  if (!fields.size) fields.add(method === "lazy" && bitwise ? "xor" : "sum");
  return [...fields];
}

const member = (a: Aggregate) => a === "and" || a === "or" || a === "xor" ? "bit_" + a : a;
const cppNode = (fields: readonly Aggregate[]) => fields.length === 1 ? "using Node = Int;" :
  "struct Node { Int " + fields.map(member).join(", ") + "; };";

export function rangeIndex(fields: readonly Aggregate[], value: string, aggregate: Aggregate, cpp = false) {
  if (fields.length === 1) return value;
  return cpp ? value + "." + member(aggregate) : value + "[" + fields.indexOf(aggregate) + "]";
}

export function rangeCore(language: Language, method: RangeMethod, needs: RangeNeeds, name: string): string {
  if (method === "gcd_diff") return gcdDifferences(language, name);
  if (method === "gcd_lazy") return gcdWithValues(language, needs, name);
  const cpp = language === "cpp", fields = rangeFields(method, needs), scalar = fields.length === 1;
  const tuple = (items: string[]) => scalar ? items[0] : cpp ? "Node{" + items.join(", ") + "}" : "(" + items.join(", ") + ")";
  const field = (value: string, a: Aggregate) => rangeIndex(fields, value, a, cpp);
  const neutral = tuple(fields.map(a => identities[a][cpp ? 0 : 1]));
  const max = cpp ? "std::max" : "max";
  const leaf = (value: string) => tuple(fields.map(a => a === "gcd" ? merge(a, value, "0", cpp) :
    maxSums.some(name => name === a) ? max + "(" + (cpp ? "0LL" : "0") + ", " + value + ")" : value));
  const merged = tuple(fields.map(a => {
    const left = field("a", a), right = field("b", a);
    if (a === "max_prefix") return max + "(" + left + ", " + field("a", "sum") + " + " + right + ")";
    if (a === "max_suffix") return max + "(" + right + ", " + left + " + " + field("b", "sum") + ")";
    if (a === "max_subarray") {
      const crossing = field("a", "max_suffix") + " + " + field("b", "max_prefix");
      return cpp ? max + "({" + left + ", " + right + ", " + crossing + "})" :
        max + "(" + left + ", " + right + ", " + crossing + ")";
    }
    return merge(a, left, right, cpp);
  }));
  const common = cpp ? [
    "using Int = long long;",
    cppNode(fields),
    "static Node identity() { return " + neutral + "; }",
    "static Node merge(Node a, Node b) { return " + merged + "; }",
    ...(["disjoint", "segment", "lazy", "blocks"].includes(method) ? ["static Node make_node(Int x) { return " + leaf("x") + "; }"] : []),
  ].join("\n") : [
    "@staticmethod\ndef identity():\n    return " + neutral,
    "@staticmethod\ndef merge(a, b):\n    return " + merged,
    ...(["disjoint", "segment", "lazy", "blocks"].includes(method) ? ["@staticmethod\ndef make_node(x):\n    return " + leaf("x")] : []),
  ].join("\n\n");
  let body: string;
  switch (method) {
    case "static": body = staticCore(cpp, name, fields, tuple); break;
    case "disjoint": body = disjointSparseTable(cpp, name); break;
    case "fenwick": body = fenwickCore(cpp, name, needs.edits.has("range_add")); break;
    case "differences": body = differenceFenwick(cpp, name); break;
    case "segment": body = segmentCore(cpp, name, needs, field); break;
    case "lazy": body = lazyCore(cpp, name, needs, fields, tuple, field); break;
    case "blocks": body = blocksCore(cpp, name, fields, tuple); break;
    case "scan": body = scanCore(cpp, name, needs, fields, tuple, leaf); break;
  }
  const implementation = concat([common, body]);
  const headers = ([
    ["algorithm", /\bstd::(?:min|max|fill|sort|nth_element|partition_point)\b/],
    ["array", /\bstd::array\b/], ["bit", /\bstd::bit_width\b/], ["climits", /\bLLONG_(?:MIN|MAX)\b/],
    ["cmath", /\bstd::sqrt\b/], ["cstddef", /\bstd::size_t\b/],
    ["numeric", /\bstd::(?:gcd|midpoint|accumulate)\b/], ["optional", /\bstd::optional\b/],
    ["stdexcept", /\bstd::out_of_range\b/], ["utility", /\bstd::move\b/], ["vector", /\bstd::vector\b/],
  ] as const).filter(([, dependency]) => dependency.test(implementation)).map(([name]) => "#include <" + name + ">");
  return cpp ? headers.join("\n") + "\n\nstruct " + name + " {\n" + tab(implementation) + "\n};"
    : (fields.includes("gcd") ? "from math import gcd\n\n\n" : "") +
    (method === "blocks" ? "from bisect import bisect_left, bisect_right\nfrom math import isqrt\n\n\n" : "") +
    "class " + name + ":\n" + tab(implementation);
}

function disjointSparseTable(cpp: boolean, name: string) {
  return cpp ? `std::vector<Int> values;
std::vector<std::vector<Node>> table;

explicit NAME(const std::vector<Int>& a) : values(a) {
    int n = (int)a.size();
    for (int half = 1; half < n; half *= 2) {
        auto& row = table.emplace_back(n);
        for (int l = 0; l < n; l += 2*half) {
            int mid = std::min(l + half, n), r = std::min(mid + half, n);
            row[mid-1] = make_node(a[mid-1]);
            for (int i = mid-2; i >= l; --i) row[i] = merge(make_node(a[i]), row[i+1]);
            if (mid == r) continue;
            row[mid] = make_node(a[mid]);
            for (int i = mid+1; i < r; ++i) row[i] = merge(row[i-1], make_node(a[i]));
        }
    }
}

Int get(int i) const { return values[i]; }

Node fold(int l, int r) const {
    if (l == r) return identity();
    if (l == --r) return make_node(values[l]);
    // The highest differing bit splits the endpoints between two halves.
    int level = std::bit_width(unsigned(l ^ r)) - 1;
    return merge(table[level][l], table[level][r]);
}`.replace("NAME", name) : `def __init__(self, a):
    self.values = list(a)
    self.table = []
    merge, node = self.merge, self.make_node
    n, half = len(a), 1
    while half < n:
        row = [None]*n
        self.table.append(row)
        for l in range(0, n, 2*half):
            mid = min(l + half, n)
            r = min(mid + half, n)
            row[mid-1] = node(a[mid-1])
            for i in range(mid-2, l-1, -1):
                row[i] = merge(node(a[i]), row[i+1])
            if mid < r:
                row[mid] = node(a[mid])
                for i in range(mid+1, r):
                    row[i] = merge(row[i-1], node(a[i]))
        half *= 2

def get(self, i):
    return self.values[i]

def fold(self, l, r):
    if l == r:
        return self.identity()
    r -= 1
    if l == r:
        return self.make_node(self.values[l])
    row = self.table[(l ^ r).bit_length() - 1]
    return self.merge(row[l], row[r])`;
}

function staticCore(cpp: boolean, name: string, fields: Aggregate[], tuple: (values: string[]) => string) {
  const prefix = fields.filter(a => !idempotent(a));
  const tables = fields.filter(idempotent);
  if (cpp) return [
    "std::vector<Int> values;",
    ...prefix.map(a => "std::vector<Int> p_" + a + ";"),
    ...tables.map(a => "std::vector<std::vector<Int>> t_" + a + ";"),
    "\nexplicit " + name + "(const std::vector<Int>& a) : values(a) {",
    ...prefix.flatMap(a => [
      "    p_" + a + ".resize(a.size() + 1);",
      "    for (int i = 0; i < (int)a.size(); ++i) p_" + a + "[i + 1] = " + merge(a, "p_" + a + "[i]", "a[i]", true) + ";",
    ]),
    ...tables.flatMap(a => {
      const t = "t_" + a;
      return [
        "    " + t + ".push_back(a);",
        ...(a === "gcd" ? ["    for (Int &x : " + t + "[0]) x = std::gcd(x, 0LL);"] : []),
        "    for (std::size_t half = 1; half <= a.size() / 2; half *= 2) {",
        "        const auto &prev = " + t + ".back();",
        "        std::vector<Int> row(a.size() - 2 * half + 1);",
        "        for (std::size_t i = 0; i < row.size(); ++i) row[i] = " + merge(a, "prev[i]", "prev[i + half]", true) + ";",
        "        " + t + ".push_back(std::move(row));",
        "    }",
      ];
    }),
    "}", "Int get(int i) const { return values[i]; }",
    "Node fold(int l, int r) const {", "    if (l == r) return identity();",
    ...(tables.length ? ["    int k = std::bit_width(unsigned(r - l)) - 1, j = r - (1 << k);"] : []),
    "    return " + tuple(fields.map(a => a === "sum" ? "p_sum[r] - p_sum[l]" : a === "xor" ? "p_xor[r] ^ p_xor[l]"
      : merge(a, "t_" + a + "[k][l]", "t_" + a + "[k][j]", true))) + ";", "}",
  ].join("\n");
  return [
    "def __init__(self, a):", "    a = self.values = list(a)",
    ...prefix.flatMap(a => [
      "    p = self.p_" + a + " = [0]",
      "    for x in a:",
      "        p.append(" + merge(a, "p[-1]", "x", false) + ")",
    ]),
    ...tables.flatMap(a => [
      "    rows = self.t_" + a + " = [" + (a === "gcd" ? "[abs(x) for x in a]" : "a") + "]",
      "    half = 1", "    while 2 * half <= len(a):", "        prev = rows[-1]",
      "        rows.append([" + merge(a, "prev[i]", "prev[i + half]", false) + " for i in range(len(a) - 2 * half + 1)])",
      "        half *= 2",
    ]),
    "\ndef get(self, i):\n    return self.values[i]",
    "\ndef fold(self, l, r):", "    if l == r:\n        return self.identity()",
    ...(tables.length ? ["    k = (r - l).bit_length() - 1", "    j = r - (1 << k)"] : []),
    "    return " + tuple(fields.map(a => a === "sum" ? "self.p_sum[r] - self.p_sum[l]" : a === "xor" ? "self.p_xor[r] ^ self.p_xor[l]"
      : merge(a, "self.t_" + a + "[k][l]", "self.t_" + a + "[k][j]", false))),
  ].join("\n");
}

function fenwickCore(cpp: boolean, name: string, range: boolean) {
  if (!range) return cpp ? [
    "std::vector<Int> values, bit;",
    "explicit " + name + "(const std::vector<Int>& a) : values(a), bit(a.size() + 1) {",
    "    for (int i = 1; i < (int)bit.size(); ++i) {",
    "        bit[i] += a[i - 1];",
    "        int p = i + (i & -i);",
    "        if (p < (int)bit.size()) bit[p] += bit[i];",
    "    }", "}",
    "Int prefix(int r) const { Int s = 0; for (; r; r -= r & -r) s += bit[r]; return s; }",
    "Int fold(int l, int r) const { return prefix(r) - prefix(l); }",
    "Int get(int i) const { return values[i]; }",
    "void add(int i, Int x) {",
    "    values[i] += x;",
    "    for (++i; i < (int)bit.size(); i += i & -i) bit[i] += x;",
    "}", "void set(int i, Int x) { add(i, x - get(i)); }",
  ].join("\n") : `def __init__(self, a):
    self.values = list(a)
    bit = self.bit = [0] + self.values
    for i in range(1, len(bit)):
        p = i + (i & -i)
        if p < len(bit):
            bit[p] += bit[i]

def prefix(self, r):
    s, bit = 0, self.bit
    while r:
        s += bit[r]
        r -= r & -r
    return s

def fold(self, l, r):
    return self.prefix(r) - self.prefix(l)

def get(self, i):
    return self.values[i]

def add(self, i, x):
    self.values[i] += x
    bit = self.bit
    i += 1
    while i < len(bit):
        bit[i] += x
        i += i & -i

def set(self, i, x):
    self.add(i, x - self.get(i))`;
  return cpp ? [
    "std::vector<Int> bit, weight;",
    "explicit " + name + "(const std::vector<Int>& a) : bit(a.size() + 1), weight(a.size() + 1) {",
    "    Int prev = 0;",
    "    for (int i = 1; i < (int)bit.size(); ++i) {",
    "        Int d = a[i - 1] - prev; prev = a[i - 1];",
    "        bit[i] += d; weight[i] += d * (i - 1);",
    "        int p = i + (i & -i);",
    "        if (p < (int)bit.size()) { bit[p] += bit[i]; weight[p] += weight[i]; }",
    "    }", "}",
    "void mark(int i, Int x) {",
    "    Int w = x * i;",
    "    for (++i; i < (int)bit.size(); i += i & -i) { bit[i] += x; weight[i] += w; }",
    "}",
    "Int prefix(int r) const {",
    "    Int a = 0, b = 0;",
    "    for (int i = r; i; i -= i & -i) { a += bit[i]; b += weight[i]; }",
    "    return a * r - b;",
    "}",
    "Int fold(int l, int r) const { return prefix(r) - prefix(l); }",
    "Int get(int i) const { Int s = 0; for (++i; i; i -= i & -i) s += bit[i]; return s; }",
    "void range_add(int l, int r, Int x) { if (l != r) { mark(l, x); mark(r, -x); } }",
    "void add(int i, Int x) { range_add(i, i + 1, x); }",
    "void set(int i, Int x) { add(i, x - get(i)); }",
  ].join("\n") : `def __init__(self, a):
    bit = self.bit = [0] * (len(a) + 1)
    weight = self.weight = [0] * len(bit)
    prev = 0
    for i, x in enumerate(a, 1):
        d, prev = x - prev, x
        bit[i] += d
        weight[i] += d * (i - 1)
        p = i + (i & -i)
        if p < len(bit):
            bit[p] += bit[i]
            weight[p] += weight[i]

def _mark(self, i, x):
    w, bit, weight = x * i, self.bit, self.weight
    i += 1
    while i < len(bit):
        bit[i] += x
        weight[i] += w
        i += i & -i

def prefix(self, r):
    a = b = 0
    bit, weight, i = self.bit, self.weight, r
    while i:
        a += bit[i]
        b += weight[i]
        i -= i & -i
    return a * r - b

def fold(self, l, r):
    return self.prefix(r) - self.prefix(l)

def get(self, i):
    s, bit = 0, self.bit
    i += 1
    while i:
        s += bit[i]
        i -= i & -i
    return s

def range_add(self, l, r, x):
    if l != r:
        self._mark(l, x)
        self._mark(r, -x)

def add(self, i, x):
    self.range_add(i, i + 1, x)

def set(self, i, x):
    self.add(i, x - self.get(i))`;
}

function segmentCore(cpp: boolean, name: string, needs: RangeNeeds, field: (value: string, a: Aggregate) => string) {
  const finders: string[] = [];
  for (const [method, a, op] of [["first_ge", "max", ">="], ["first_le", "min", "<="]] as const) {
    if (!needs.searches.has(method)) continue;
    finders.push(cpp ? `int METHOD(int l, Int x) const {
    if (l == (int)values.size()) return -1;
    int p = l + base;
    do {
        while (!(p & 1)) p >>= 1;
        if (VALUE OP x) {
            while (p < base) {
                p <<= 1;
                if (!(VALUE OP x)) ++p;
            }
            return p - base < (int)values.size() ? p - base : -1;
        }
        ++p;
    } while ((p & -p) != p);
    return -1;
}`.replaceAll("METHOD", method).replaceAll("VALUE", field("t[p]", a)).replaceAll("OP", op) :
    `def METHOD(self, l, x):
    if l == len(self.values):
        return -1
    p, base, t = l + self.base, self.base, self.t
    while True:
        while not p & 1:
            p >>= 1
        if VALUE OP x:
            while p < base:
                p <<= 1
                if not VALUE OP x:
                    p += 1
            i = p - base
            return i if i < len(self.values) else -1
        p += 1
        if p & -p == p:
            return -1`.replaceAll("METHOD", method).replaceAll("VALUE", field("t[p]", a)).replaceAll("OP", op));
  }
  if (needs.searches.has("kth_prefix")) finders.push(cpp ? `int kth_prefix(Int k) const {
    if (k < 0 || k >= TOTAL) return -1;
    int p = 1;
    while (p < base) {
        p <<= 1;
        if (k >= LEFT) { k -= LEFT; ++p; }
    }
    return p - base;
}`.replaceAll("TOTAL", field("t[1]", "sum")).replaceAll("LEFT", field("t[p]", "sum")) :
    `def kth_prefix(self, k):
    t, p = self.t, 1
    if k < 0 or k >= TOTAL:
        return -1
    while p < self.base:
        p <<= 1
        if k >= LEFT:
            k -= LEFT
            p += 1
    return p - self.base`.replaceAll("TOTAL", field("t[1]", "sum")).replaceAll("LEFT", field("t[p]", "sum")));
  const impl = cpp ? `int base = 1;
std::vector<Int> values;
std::vector<Node> t;

explicit NAME(const std::vector<Int>& a) : values(a) {
    while (base < (int)a.size()) base *= 2;
    t.assign(2 * base, identity());
    for (int i = 0; i < (int)a.size(); ++i) t[base + i] = make_node(a[i]);
    for (int i = base - 1; i > 0; --i) t[i] = merge(t[2*i], t[2*i+1]);
}

Int get(int i) const { return values[i]; }
void set(int i, Int x) {
    values[i] = x;
    t[i += base] = make_node(x);
    for (i >>= 1; i; i >>= 1) t[i] = merge(t[2*i], t[2*i+1]);
}
void add(int i, Int x) { set(i, get(i) + x); }

Node fold(int l, int r) const {
    Node left = identity(), right = identity();
    for (l += base, r += base; l < r; l >>= 1, r >>= 1) {
        if (l & 1) left = merge(left, t[l++]);
        if (r & 1) right = merge(t[--r], right);
    }
    return merge(left, right);
}`.replaceAll("NAME", name) :
  `def __init__(self, a):
    self.values = list(a)
    self.base = base = 1 << max(0, (len(a)-1).bit_length()) if a else 1
    t = self.t = [self.identity()] * (2 * base)
    t[base:base + len(a)] = [self.make_node(x) for x in a]
    for i in range(base - 1, 0, -1):
        t[i] = self.merge(t[2*i], t[2*i+1])

def get(self, i):
    return self.values[i]

def set(self, i, x):
    self.values[i] = x
    t, combine = self.t, self.merge
    i += self.base
    t[i] = self.make_node(x)
    i >>= 1
    while i:
        t[i] = combine(t[2*i], t[2*i+1])
        i >>= 1

def add(self, i, x):
    self.set(i, self.get(i) + x)

def fold(self, l, r):
    left = right = self.identity()
    t, combine = self.t, self.merge
    l += self.base
    r += self.base
    while l < r:
        if l & 1:
            left = combine(left, t[l])
            l += 1
        if r & 1:
            r -= 1
            right = combine(t[r], right)
        l >>= 1
        r >>= 1
    return combine(left, right)`;
  return concat([impl, ...finders]);
}

function lazyCore(cpp: boolean, name: string, needs: RangeNeeds, fields: Aggregate[], tuple: (values: string[]) => string,
  at: (value: string, a: Aggregate) => string) {
  const bitEdits = (["range_xor", "range_and", "range_or"] as const).filter(edit => needs.edits.has(edit));
  const bitwise = bitEdits.length > 0, increment = needs.edits.has("range_add");
  const bitTags = bitwise ? {
    cppFields: "std::vector<Int> keep, flip;\n",
    cppInit: ", keep(t.size(), -1), flip(t.size())",
    pyInit: "    self.keep = [-1] * cap\n    self.flip = [0] * cap\n",
  } : { cppFields: "", cppInit: "", pyInit: "" };
  const useSet = needs.edits.has("range_set") || needs.edits.has("set") || needs.edits.has("add");
  const get = needs.get || needs.edits.has("add");
  const init = cpp ? "int n;\nstd::vector<Node> t;\n" +
    (useSet ? "std::vector<Int> assigned;\nstd::vector<unsigned char> has;\n" : "") +
    (increment ? "std::vector<Int> delta;\n" : "") + bitTags.cppFields +
    "explicit " + name + "(const std::vector<Int>& a) : n((int)a.size()), t(4ULL*n+4)" +
    (useSet ? ", assigned(t.size()), has(t.size())" : "") + (increment ? ", delta(t.size())" : "") + bitTags.cppInit +
    " { if (n) build(1, 0, n, a); }" :
    "def __init__(self, a):\n    self.n = n = len(a)\n    cap = 4*n+4\n    self.t = [None] * cap\n" +
    (useSet ? "    self.assigned = [None] * cap\n" : "") +
    (increment ? "    self.delta = [0] * cap\n" : "") + bitTags.pyInit +
    "    if n:\n        self._build(1, 0, n, a)";
  const assignment = tuple(fields.map(a => {
    if (a === "sum") return "x * length";
    if (maxSums.some(name => name === a)) return (cpp ? "std::max(0LL, x * length)" : "max(0, x * length)");
    if (a === "gcd") return cpp ? "std::gcd(x, 0LL)" : "abs(x)";
    if (a === "xor") return cpp ? "((length & 1) ? x : 0)" : "x if length & 1 else 0";
    return "x";
  }));
  const incremented = tuple(fields.map(a => {
    const x = at(cpp ? "t[p]" : "self.t[p]", a);
    if (a === "sum") return x + " + x * length";
    return x + " + x";
  }));
  // Each bit is either kept, inverted or set to a constant by (value & mask) ^ bits.
  const transformed = tuple(fields.map(a => {
    const node = cpp ? "t[p]" : "self.t[p]";
    if (a === "xor") return "(" + at(node, "xor") + " & mask) ^ " +
      (cpp ? "((length & 1) ? bits : 0)" : "(bits if length & 1 else 0)");
    const always = at(node, a);
    if (!needs.edits.has("range_xor")) return "(" + always + " & mask) | bits";
    const inverted = at(node, a === "and" ? "or" : "and");
    return "(((" + always + " & ~bits) | (~" + inverted + " & bits)) & mask) | (bits & ~mask)";
  }));
  const build = cpp ? `void build(int p, int a, int b, const std::vector<Int>& values) {
    if (b-a == 1) { t[p] = make_node(values[a]); return; }
    int m = a + (b-a)/2;
    build(2*p, a, m, values); build(2*p+1, m, b, values);
    t[p] = merge(t[2*p], t[2*p+1]);
}` : `def _build(self, p, a, b, values):
    if b-a == 1:
        self.t[p] = self.make_node(values[a])
        return
    m = (a+b)//2
    self._build(2*p, a, m, values)
    self._build(2*p+1, m, b, values)
    self.t[p] = self.merge(self.t[2*p], self.t[2*p+1])`;
  const usesLength = fields.includes("sum") || fields.includes("xor");
  const setNode = !useSet ? "" : cpp ? [
    "void assign(int p, " + (usesLength ? "" : "[[maybe_unused]] ") + "int length, Int x) {",
    "    t[p] = " + assignment + ";", "    has[p] = true; assigned[p] = x;",
    ...(increment ? ["    delta[p] = 0;"] : []),
    ...(bitwise ? ["    keep[p] = -1; flip[p] = 0;"] : []), "}",
  ].join("\n") : "def _assign(self, p, length, x):\n    self.t[p] = " + assignment + "\n    self.assigned[p] = x" +
    (increment ? "\n    self.delta[p] = 0" : "") + (bitwise ? "\n    self.keep[p], self.flip[p] = -1, 0" : "");
  const alterNode = !increment ? "" : cpp ? [
    "void increment(int p, " + (usesLength ? "" : "[[maybe_unused]] ") + "int length, Int x) {",
    "    t[p] = " + incremented + ";",
    useSet ? "    if (has[p]) assigned[p] += x; else delta[p] += x;" : "    delta[p] += x;", "}",
  ].join("\n") : "def _increment(self, p, length, x):\n    self.t[p] = " + incremented + "\n" +
    (useSet ? "    if self.assigned[p] is not None:\n        self.assigned[p] += x\n    else:\n        self.delta[p] += x"
      : "    self.delta[p] += x");
  const bitNode = !bitwise ? "" : cpp ? [
    "// Apply x -> (x & mask) ^ bits, then compose with the pending transform.",
    "void apply_bits(int p, " + (usesLength ? "" : "[[maybe_unused]] ") + "int length, Int mask, Int bits) {",
    "    t[p] = " + transformed + ";",
    ...(useSet ? ["    if (has[p]) { assigned[p] = (assigned[p] & mask) ^ bits; return; }"] : []),
    "    keep[p] &= mask;", "    flip[p] = (flip[p] & mask) ^ bits;", "}",
  ].join("\n") : "# Apply x -> (x & mask) ^ bits, then compose pending transforms.\n" +
    "def _apply_bits(self, p, length, mask, bits):\n    self.t[p] = " + transformed + "\n" +
    (useSet ? "    if self.assigned[p] is not None:\n        self.assigned[p] = (self.assigned[p] & mask) ^ bits\n        return\n" : "") +
    "    self.keep[p] &= mask\n    self.flip[p] = (self.flip[p] & mask) ^ bits";
  const push = cpp ? [
    "void push(int p, int a, int m, int b) {",
    ...(useSet ? ["    if (has[p]) { assign(2*p, m-a, assigned[p]); assign(2*p+1, b-m, assigned[p]); has[p] = false; }"] : []),
    ...(increment ? ["    if (delta[p]) { increment(2*p, m-a, delta[p]); increment(2*p+1, b-m, delta[p]); delta[p] = 0; }"] : []),
    ...(bitwise ? ["    if (keep[p] != -1 || flip[p]) {", "        apply_bits(2*p, m-a, keep[p], flip[p]);",
      "        apply_bits(2*p+1, b-m, keep[p], flip[p]);", "        keep[p] = -1; flip[p] = 0;", "    }"] : []),
    "}",
  ].join("\n") : [
    "def _push(self, p, a, m, b):",
    ...(useSet ? ["    x = self.assigned[p]", "    if x is not None:", "        self._assign(2*p, m-a, x)", "        self._assign(2*p+1, b-m, x)", "        self.assigned[p] = None"] : []),
    ...(increment ? ["    x = self.delta[p]", "    if x:", "        self._increment(2*p, m-a, x)", "        self._increment(2*p+1, b-m, x)", "        self.delta[p] = 0"] : []),
    ...(bitwise ? ["    mask, bits = self.keep[p], self.flip[p]", "    if mask != -1 or bits:",
      "        self._apply_bits(2*p, m-a, mask, bits)", "        self._apply_bits(2*p+1, b-m, mask, bits)",
      "        self.keep[p], self.flip[p] = -1, 0"] : []),
  ].join("\n");
  const updates = [];
  const updateKinds = [
    ...(useSet ? [["range_set", "assign"]] : []),
    ...(increment ? [["range_add", "increment"]] : []),
    ...(bitwise ? [["", "apply_bits"]] : []),
  ];
  for (const [method, action] of updateKinds) {
    const bits = action === "apply_bits", params = bits ? "mask, bits" : "x";
    updates.push(cpp ? `void update_ACTION(int p, int a, int b, int l, int r, PARAMS) {
    if (l <= a && b <= r) { ACTION(p, b-a, ARGS); return; }
    int m = a + (b-a)/2;
    push(p, a, m, b);
    if (l < m) update_ACTION(2*p, a, m, l, r, ARGS);
    if (m < r) update_ACTION(2*p+1, m, b, l, r, ARGS);
    t[p] = merge(t[2*p], t[2*p+1]);
}`.replaceAll("ACTION", action).replaceAll("PARAMS", bits ? "Int mask, Int bits" : "Int x").replaceAll("ARGS", params) :
    `def _update_ACTION(self, p, a, b, l, r, PARAMS):
    if l <= a and b <= r:
        self._ACTION(p, b-a, PARAMS)
        return
    m = (a+b)//2
    self._push(p, a, m, b)
    if l < m:
        self._update_ACTION(2*p, a, m, l, r, PARAMS)
    if m < r:
        self._update_ACTION(2*p+1, m, b, l, r, PARAMS)
    self.t[p] = self.merge(self.t[2*p], self.t[2*p+1])`.replaceAll("ACTION", action).replaceAll("PARAMS", params));
    const wrapper = (id: string, args: string) => cpp
      ? "void " + id + "(int l, int r, Int x) { if (l < r) update_" + action + "(1, 0, n, l, r, " + args + "); }"
      : "def " + id + "(self, l, r, x):\n    if l < r:\n        self._update_" + action + "(1, 0, self.n, l, r, " + args + ")";
    if (bits) {
      const operands = { range_xor: "-1, x", range_and: "x, 0", range_or: "~x, x" };
      for (const edit of bitEdits) updates.push(wrapper(edit, operands[edit]));
    } else updates.push(wrapper(method, "x"));
  }
  const fold = cpp ? `Node query(int p, int a, int b, int l, int r) {
    if (l <= a && b <= r) return t[p];
    int m = a + (b-a)/2;
    push(p, a, m, b);
    if (r <= m) return query(2*p, a, m, l, r);
    if (l >= m) return query(2*p+1, m, b, l, r);
    return merge(query(2*p, a, m, l, r), query(2*p+1, m, b, l, r));
}
Node fold(int l, int r) { return l == r ? identity() : query(1, 0, n, l, r); }`
  : `def _query(self, p, a, b, l, r):
    if l <= a and b <= r:
        return self.t[p]
    m = (a+b)//2
    self._push(p, a, m, b)
    if r <= m:
        return self._query(2*p, a, m, l, r)
    if l >= m:
        return self._query(2*p+1, m, b, l, r)
    return self.merge(self._query(2*p, a, m, l, r), self._query(2*p+1, m, b, l, r))

def fold(self, l, r):
    return self.identity() if l == r else self._query(1, 0, self.n, l, r)`;
  const value = fields.find(a => a !== "gcd" && !maxSums.some(name => name === a))!;
  const points = [
    get ? cpp ? "Int get(int i) { return " + at("fold(i, i+1)", value) + "; }"
      : "def get(self, i):\n    return " + at("self.fold(i, i+1)", value) : "",
    useSet ? cpp ? "void set(int i, Int x) { range_set(i, i+1, x); }"
      : "def set(self, i, x):\n    self.range_set(i, i+1, x)" : "",
    needs.edits.has("add") ? cpp ? "void add(int i, Int x) { set(i, get(i) + x); }"
      : "def add(self, i, x):\n    self.set(i, self.get(i) + x)" : "",
  ];
  const search: string[] = [];
  for (const [method, a, fail] of [["first_ge", "max", "<"], ["first_le", "min", ">"]] as const) {
    if (!needs.searches.has(method)) continue;
    search.push(cpp ? `int find_METHOD(int p, int a, int b, int l, Int x) {
    if (b <= l || VALUE FAIL x) return -1;
    if (b-a == 1) return a;
    int m = a + (b-a)/2;
    push(p, a, m, b);
    int hit = find_METHOD(2*p, a, m, l, x);
    return hit >= 0 ? hit : find_METHOD(2*p+1, m, b, l, x);
}
int METHOD(int l, Int x) { return l < n ? find_METHOD(1, 0, n, l, x) : -1; }`
    .replaceAll("METHOD", method).replaceAll("VALUE", at("t[p]", a)).replaceAll("FAIL", fail)
    : `def _find_METHOD(self, p, a, b, l, x):
    if b <= l or VALUE FAIL x:
        return -1
    if b-a == 1:
        return a
    m = (a+b)//2
    self._push(p, a, m, b)
    hit = self._find_METHOD(2*p, a, m, l, x)
    return hit if hit >= 0 else self._find_METHOD(2*p+1, m, b, l, x)

def METHOD(self, l, x):
    return self._find_METHOD(1, 0, self.n, l, x) if l < self.n else -1`
    .replaceAll("METHOD", method).replaceAll("VALUE", at("self.t[p]", a)).replaceAll("FAIL", fail));
  }
  if (needs.searches.has("kth_prefix")) search.push(cpp ? `int kth_prefix(Int k) {
    if (!n || k < 0 || k >= TOTAL) return -1;
    int p = 1, a = 0, b = n;
    while (b-a > 1) {
        int m = a + (b-a)/2;
        push(p, a, m, b);
        Int left = LEFT;
        if (k < left) { p *= 2; b = m; }
        else { k -= left; p = 2*p+1; a = m; }
    }
    return a;
}`.replaceAll("TOTAL", at("t[1]", "sum")).replaceAll("LEFT", at("t[2*p]", "sum")) :
    `def kth_prefix(self, k):
    if not self.n or k < 0 or k >= TOTAL:
        return -1
    p, a, b = 1, 0, self.n
    while b-a > 1:
        m = (a+b)//2
        self._push(p, a, m, b)
        left = LEFT
        if k < left:
            p, b = 2*p, m
        else:
            k -= left
            p, a = 2*p+1, m
    return a`.replaceAll("TOTAL", at("self.t[1]", "sum")).replaceAll("LEFT", at("self.t[2*p]", "sum")));
  return concat([init, build, setNode, alterNode, bitNode, push, ...updates, fold, ...points, ...search]);
}

function scanCore(cpp: boolean, name: string, needs: RangeNeeds, fields: Aggregate[], tuple: (values: string[]) => string,
  leaf: (value: string) => string) {
  const edit = cpp ? `Int get(int i) const { return values[i]; }
void set(int i, Int x) { values[i] = x; }
void add(int i, Int x) { values[i] += x; }
void range_set(int l, int r, Int x) { std::fill(values.begin()+l, values.begin()+r, x); }
void range_add(int l, int r, Int x) { for (; l < r; ++l) values[l] += x; }
void range_xor(int l, int r, Int x) { for (; l < r; ++l) values[l] ^= x; }` :
    `def get(self, i):
    return self.values[i]

def set(self, i, x):
    self.values[i] = x

def add(self, i, x):
    self.values[i] += x

def range_set(self, l, r, x):
    for i in range(l, r):
        self.values[i] = x

def range_add(self, l, r, x):
    values = self.values
    for i in range(l, r):
        values[i] += x

def range_xor(self, l, r, x):
    values = self.values
    for i in range(l, r):
        values[i] ^= x`;
  const order = [
    needs.order.has("kth") ? cpp ? `Int kth(int l, int r, int k) const {
    std::vector<Int> part(values.begin()+l, values.begin()+r);
    std::nth_element(part.begin(), part.begin()+k, part.end());
    return part[k];
}` : "def kth(self, l, r, k):\n    return sorted(self.values[l:r])[k]" : "",
    ...(["count_le", "count_eq"] as const).filter(s => needs.order.has(s)).map(s => {
      const op = s === "count_le" ? "<=" : "==";
      return cpp ? "int " + s + "(int l, int r, Int x) const { int n = 0; for (; l < r; ++l) n += values[l] " + op + " x; return n; }"
        : "def " + s + "(self, l, r, x):\n    return sum(self.values[i] " + op + " x for i in range(l, r))";
    }),
  ];
  const searches = [
    ...(["first_ge", "first_le"] as const).filter(s => needs.searches.has(s)).map(s => {
      const op = s === "first_ge" ? ">=" : "<=";
      return cpp ? "int " + s + "(int l, Int x) const { for (; l < (int)values.size(); ++l) if (values[l] " + op + " x) return l; return -1; }"
        : "def " + s + "(self, l, x):\n    return next((i for i in range(l, len(self.values)) if self.values[i] " + op + " x), -1)";
    }),
    needs.searches.has("kth_prefix") ? cpp ? `int kth_prefix(Int k) const {
    if (k < 0) return -1;
    for (int i = 0; i < (int)values.size(); ++i) {
        if (k < values[i]) return i;
        k -= values[i];
    }
    return -1;
}` : `def kth_prefix(self, k):
    if k >= 0:
        for i, x in enumerate(self.values):
            if k < x:
                return i
            k -= x
    return -1` : "",
  ];
  const folds = cpp ? `Node fold(int l, int r) const {
    Node result = identity();
    for (; l < r; ++l) result = merge(result, LEAF);
    return result;
}`.replace("LEAF", leaf("values[l]")) : maxSums.some(a => fields.includes(a)) ? [
    "def fold(self, l, r):",
    "    result, combine, values = self.identity(), self.merge, self.values",
    "    for i in range(l, r):",
    "        result = combine(result, " + leaf("values[i]") + ")",
    "    return result",
  ].join("\n") : [
    "def fold(self, l, r):",
    "    values = self.values",
    ...fields.map(a => {
      const q = "values[l:r]";
      if (a === "sum") return "    s_sum = sum(" + q + ")";
      if (a === "max" || a === "min") return "    s_" + a + " = " + a + "(" + q + ", default=" + identities[a][1] + ")";
      return "    s_" + a + " = " + identities[a][1] + "\n    for i in range(l, r):\n        s_" + a + " = " + merge(a, "s_" + a, "values[i]", false);
    }),
    "    return " + tuple(fields.map(a => "s_" + a)),
  ].join("\n");
  return concat([
    cpp ? "std::vector<Int> values;\nexplicit " + name + "(const std::vector<Int>& a) : values(a) {}"
      : "def __init__(self, a):\n    self.values = list(a)",
    edit,
    ...([["range_and", "&"], ["range_or", "|"]] as const).filter(([id]) => needs.edits.has(id)).map(([id, symbol]) =>
      cpp ? "void " + id + "(int l, int r, Int x) { for (; l < r; ++l) values[l] " + symbol + "= x; }"
        : "def " + id + "(self, l, r, x):\n    for i in range(l, r):\n        self.values[i] " + symbol + "= x"),
    folds, ...searches, ...order,
  ]);
}

function differenceFenwick(cpp: boolean, name: string) {
  return cpp ? `std::vector<Int> bit;
explicit NAME(const std::vector<Int>& a) : bit(a.size()+1) {
    for (int i=1; i<(int)bit.size(); ++i) {
        bit[i] += a[i-1] - (i > 1 ? a[i-2] : 0);
        int p = i+(i&-i);
        if (p < (int)bit.size()) bit[p] += bit[i];
    }
}
void mark(int i, Int x) { for (++i; i < (int)bit.size(); i += i&-i) bit[i] += x; }
Int get(int i) const { Int s = 0; for (++i; i; i -= i&-i) s += bit[i]; return s; }
void range_add(int l, int r, Int x) { if (l < r) { mark(l,x); mark(r,-x); } }
void add(int i, Int x) { range_add(i,i+1,x); }
void set(int i, Int x) { add(i,x-get(i)); }`.replace("NAME", name) :
    `def __init__(self, a):
    bit = self.bit = [0]*(len(a)+1)
    previous = 0
    for i,x in enumerate(a,1):
        bit[i] += x-previous
        previous = x
        p = i+(i&-i)
        if p < len(bit):
            bit[p] += bit[i]

def _mark(self,i,x):
    bit = self.bit
    i += 1
    while i < len(bit):
        bit[i] += x
        i += i&-i

def get(self,i):
    bit, s = self.bit, 0
    i += 1
    while i:
        s += bit[i]
        i -= i&-i
    return s

def range_add(self,l,r,x):
    if l < r:
        self._mark(l,x)
        self._mark(r,-x)

def add(self,i,x):
    self.range_add(i,i+1,x)

def set(self,i,x):
    self.add(i,x-self.get(i))`;
}

function gcdDifferences(language: Language, name: string) {
  const part = name + "Delta";
  const base = rangeCore(language, "segment", {
    aggregates: ["sum", "gcd"], edits: new Set(["add"]), get: true, searches: new Set(), order: new Set(),
  }, part);
  const wrapper = language === "cpp" ? `struct NAME {
    using Int = long long;
    using Node = Int;
    PART diff;
    int n;

    static Node identity() { return 0; }
    static Node merge(Node x, Node y) { return std::gcd(x, y); }
    static std::vector<Int> differences(const std::vector<Int>& values) {
        auto d = values;
        for (int i = (int)d.size()-1; i > 0; --i) d[i] -= d[i-1];
        return d;
    }
    explicit NAME(const std::vector<Int>& values) : diff(differences(values)), n((int)values.size()) {}
    Int get(int i) const { return diff.fold(0, i+1).sum; }
    Node fold(int l, int r) const { return l == r ? 0 : merge(get(l), diff.fold(l+1, r).gcd); }
    void range_add(int l,int r,Int x) {
        if (l >= r) return;
        diff.add(l,x);
        if (r < n) diff.add(r,-x);
    }
    void add(int i,Int x) { range_add(i,i+1,x); }
    void set(int i,Int x) { add(i,x-get(i)); }
};` : `class NAME:
    def __init__(self, values):
        self.n = len(values)
        self.diff = PART([x - (values[i-1] if i else 0) for i,x in enumerate(values)])

    @staticmethod
    def identity():
        return 0

    merge = staticmethod(gcd)

    def get(self,i):
        return self.diff.fold(0,i+1)[0]

    def fold(self,l,r):
        return 0 if l == r else gcd(self.get(l),self.diff.fold(l+1,r)[1])

    def range_add(self,l,r,x):
        if l < r:
            self.diff.add(l,x)
            if r < self.n:
                self.diff.add(r,-x)

    def add(self,i,x):
        self.range_add(i,i+1,x)

    def set(self,i,x):
        self.add(i,x-self.get(i))`;
  return base + "\n\n" + wrapper.replaceAll("NAME",name).replaceAll("PART",part);
}

function gcdWithValues(language: Language, needs: RangeNeeds, name: string) {
  const { aggregates, edits, searches } = needs;
  const cpp = language === "cpp", core = name + "Values", diffs = name + "Diff";
  const fields = rangeFields("gcd_lazy", needs);
  const coreNeeds = { ...needs, aggregates: aggregates.filter(a => a !== "gcd"), get: true };
  const coreFields = rangeFields("lazy", coreNeeds);
  const prefix = rangeCore(language, "lazy", coreNeeds, core);
  const gcdTree = rangeCore(language, "lazy", {
    aggregates: ["gcd"], edits: new Set(["range_set"]), get: false, searches: new Set(), order: new Set(),
  }, diffs);
  let base: string;
  if (cpp) {
    const [a, ...values] = prefix.split("\n\n"), [b, ...diff] = gcdTree.split("\n\n");
    const includes = (a + "\n" + b).split("\n");
    base = [...new Set(includes)].sort().join("\n") + "\n\n" + values.join("\n\n") + "\n\n" + diff.join("\n\n");
  } else {
    base = "from math import gcd\n\n\n" + prefix + "\n\n" + gcdTree.replace(/^from math import gcd\n+/, "");
  }
  const tuple = (values: string[]) => fields.length === 1 ? values[0] :
    cpp ? "Node{" + values.join(", ") + "}" : "(" + values.join(", ") + ")";
  const identity = tuple(fields.map(a => identities[a][cpp ? 0 : 1]));
  const merged = tuple(fields.map(a => merge(a, rangeIndex(fields, "a", a, cpp), rangeIndex(fields, "b", a, cpp), cpp)));
  const result = tuple(fields.map(a => a === "gcd" ? "g" : rangeIndex(coreFields, "node", a, cpp)));
  const updates: string[] = [];
  if (edits.has("range_add")) updates.push(cpp ? `// Only the differences at the two ends change.
void range_add(int l, int r, Int x) {
    if (l == r) return;
    Int left = data.get(l) - (l ? data.get(l-1) : 0) + x;
    diff.range_set(l, l+1, left);
    if (r < n) diff.range_set(r, r+1, data.get(r) - data.get(r-1) - x);
    data.range_add(l, r, x);
}` : `# Only the differences at the two ends change.
def range_add(self, l, r, x):
    if l == r:
        return
    data, diff = self.data, self.diff
    left = data.get(l) - (data.get(l-1) if l else 0) + x
    diff.range_set(l, l+1, left)
    if r < self.n:
        diff.range_set(r, r+1, data.get(r) - data.get(r-1) - x)
    data.range_add(l, r, x)`);
  if (edits.has("range_set") || edits.has("set") || edits.has("add")) updates.push(cpp ? `// Inside an assigned interval all consecutive differences are zero.
void range_set(int l, int r, Int x) {
    if (l == r) return;
    diff.range_set(l, l+1, x - (l ? data.get(l-1) : 0));
    diff.range_set(l+1, r, 0);
    if (r < n) diff.range_set(r, r+1, data.get(r) - x);
    data.range_set(l, r, x);
}` : `# Inside an assigned interval all consecutive differences are zero.
def range_set(self, l, r, x):
    if l == r:
        return
    data, diff = self.data, self.diff
    diff.range_set(l, l+1, x - (data.get(l-1) if l else 0))
    diff.range_set(l+1, r, 0)
    if r < self.n:
        diff.range_set(r, r+1, data.get(r) - x)
    data.range_set(l, r, x)`);
  if (edits.has("set")) updates.push(cpp ? "void set(int i, Int x) { range_set(i, i+1, x); }" :
    "def set(self, i, x):\n    self.range_set(i, i+1, x)");
  if (edits.has("add")) updates.push(cpp ? "void add(int i, Int x) { range_set(i, i+1, data.get(i) + x); }" :
    "def add(self, i, x):\n    self.range_set(i, i+1, self.data.get(i) + x)");
  for (const id of searches) {
    const args = id === "kth_prefix" ? "k" : "l, x";
    updates.push(cpp ? "int " + id + "(" + (id === "kth_prefix" ? "Int k" : "int l, Int x") +
      ") { return data." + id + "(" + args + "); }" :
      "def " + id + "(self, " + args + "):\n    return self.data." + id + "(" + args + ")");
  }
  if (cpp) return base + "\n\nstruct " + name + " {\n" + tab(concat([
    "using Int = long long;\n" + cppNode(fields),
    "int n;\n" + core + " data;\n" + diffs + " diff;",
    `static std::vector<Int> differences(const std::vector<Int>& a) {
    auto d = a;
    for (int i = (int)d.size() - 1; i > 0; --i) d[i] -= a[i-1];
    return d;
}`,
    "explicit " + name + "(const std::vector<Int>& a) : n((int)a.size()), data(a), diff(differences(a)) {}",
    "static Node identity() { return " + identity + "; }\nstatic Node merge(Node a, Node b) { return " + merged + "; }",
    "Int get(int i) { return data.get(i); }",
    "Node fold(int l, int r) {\n    if (l == r) return identity();\n" +
      (fields.length > 1 ? "    auto node = data.fold(l, r);\n" : "") +
      "    Int g = std::gcd(data.get(l), diff.fold(l+1, r));\n    return " + result + ";\n}",
    ...updates,
  ])) + "\n};";
  return base + "\n\nclass " + name + ":\n" + tab(concat([
    "def __init__(self, a):\n    self.n = len(a)\n    self.data = " + core + "(a)\n" +
      "    self.diff = " + diffs + "([x - (a[i-1] if i else 0) for i, x in enumerate(a)])",
    "@staticmethod\ndef identity():\n    return " + identity + "\n\n@staticmethod\ndef merge(a, b):\n    return " + merged,
    "def get(self, i):\n    return self.data.get(i)",
    "def fold(self, l, r):\n    if l == r:\n        return self.identity()\n" +
      (fields.length > 1 ? "    node = self.data.fold(l, r)\n" : "") +
      "    g = gcd(self.data.get(l), self.diff.fold(l+1, r))\n    return " + result,
    ...updates,
  ]));
}

function blocksCore(cpp: boolean, name: string, fields: Aggregate[], tuple: (values: string[]) => string) {
  const length = cpp ? "(b.r-b.l)" : "(r-l)";
  const full = tuple(fields.map(a => a === "sum" ? (cpp ? "b.total" : "self.sums[b]") : cpp ?
    "(b.uniform ? *b.uniform : b.sorted." + (a === "min" ? "front" : "back") + "() + b.delta)"
    : "self.edge(b, " + (a === "min" ? "0" : "-1") + ")"));
  return cpp ? `struct Block {
    int l = 0, r = 0;
    Int delta = 0, total = 0;
    std::optional<Int> uniform;
    std::vector<Int> sorted;
};
int width;
std::vector<Int> a;
std::vector<Block> blocks;

explicit NAME(const std::vector<Int>& values)
    : width(std::max(1, (int)std::sqrt(values.size()))), a(values) {
    for (int l = 0; l < (int)a.size(); l += width) {
        blocks.emplace_back();
        auto &b = blocks.back();
        b.l = l; b.r = std::min((int)a.size(), l+width);
        rebuild(b);
    }
}

void rebuild(Block &b) {
    b.sorted.assign(a.begin()+b.l, a.begin()+b.r);
    b.total = std::accumulate(b.sorted.begin(), b.sorted.end(), 0LL);
    std::sort(b.sorted.begin(), b.sorted.end());
}
void push(Block &b) {
    if (b.uniform) std::fill(a.begin()+b.l, a.begin()+b.r, *b.uniform);
    else if (b.delta) for (int i = b.l; i < b.r; ++i) a[i] += b.delta;
    b.uniform.reset(); b.delta = 0;
}
Int get(int i) const {
    const auto &b = blocks[i/width];
    return b.uniform ? *b.uniform : a[i]+b.delta;
}

void change(int l, int r, Int x, bool assign) {
    while (l < r) {
        auto &b = blocks[l/width];
        int end = std::min(r, b.r);
        if (l == b.l && end == b.r) {
            if (assign) { b.uniform = x; b.delta = 0; b.total = x*LEN; }
            else {
                if (b.uniform) *b.uniform += x; else b.delta += x;
                b.total += x*LEN;
            }
        } else {
            push(b);
            for (int i=l; i<end; ++i) {
                if (assign) a[i] = x; else a[i] += x;
            }
            rebuild(b);
        }
        l = end;
    }
}
void range_set(int l,int r,Int x) { change(l,r,x,true); }
void range_add(int l,int r,Int x) { change(l,r,x,false); }
void set(int i,Int x) { range_set(i,i+1,x); }
void add(int i,Int x) { range_add(i,i+1,x); }

Node fold(int l, int r) const {
    Node out = identity();
    while (l < r) {
        const auto &b = blocks[l/width];
        int end = std::min(r, b.r);
        if (l == b.l && end == b.r) { out = merge(out, FULL); l = end; }
        else for (; l < end; ++l) out = merge(out, make_node(b.uniform ? *b.uniform : a[l]+b.delta));
    }
    return out;
}
int count(int l, int r, Int x, bool inclusive) const {
    int result = 0;
    auto test = [&](Int value) { return value < x || (inclusive && value == x); };
    while (l < r) {
        const auto &b = blocks[l/width];
        int end = std::min(r, b.r);
        if (l == b.l && end == b.r) {
            if (b.uniform) result += test(*b.uniform) ? LEN : 0;
            else result += int(std::partition_point(b.sorted.begin(), b.sorted.end(),
                [&](Int v) { return test(v+b.delta); })-b.sorted.begin());
            l = end;
        } else for (; l < end; ++l) result += test(b.uniform ? *b.uniform : a[l]+b.delta);
    }
    return result;
}
int count_le(int l,int r,Int x) const { return count(l,r,x,true); }
int count_eq(int l,int r,Int x) const { return count(l,r,x,true)-count(l,r,x,false); }
Int kth(int l,int r,int k) const {
    if (k < 0 || k >= r-l) throw std::out_of_range("k");
    Int low = LLONG_MIN, high = LLONG_MAX;
    while (low < high) {
        Int mid = std::midpoint(low,high);
        if (count_le(l,r,mid) > k) high = mid;
        else low = mid+1;
    }
    return low;
}`.replaceAll("NAME", name).replaceAll("LEN", length).replaceAll("FULL", full)
  : `def __init__(self, values):
    self.a = list(values)
    n = len(self.a)
    self.width = w = max(1, isqrt(n))
    self.rows = [sorted(self.a[l:l+w]) for l in range(0,n,w)]
    self.sums = list(map(sum,self.rows))
    self.uniform = [None]*len(self.rows)
    self.delta = [0]*len(self.rows)

def get(self, i):
    b = i//self.width
    x = self.uniform[b]
    return x if x is not None else self.a[i]+self.delta[b]

def edge(self, b, index):
    x = self.uniform[b]
    return x if x is not None else self.rows[b][index]+self.delta[b]

def _parts(self, l, r):
    w, n = self.width, len(self.a)
    while l < r:
        b = l//w
        start, stop = b*w, min(n,(b+1)*w)
        end = min(r,stop)
        yield b,l,end,start,stop
        l = end

def _change(self, l, r, x, assign):
    a, rows = self.a, self.rows
    for b,l,r,start,stop in self._parts(l,r):
        uniform, delta = self.uniform[b], self.delta[b]
        if l == start and r == stop:
            if assign:
                self.uniform[b], self.delta[b], self.sums[b] = x, 0, x*LEN
            else:
                if uniform is not None:
                    self.uniform[b] = uniform+x
                else:
                    self.delta[b] += x
                self.sums[b] += x*LEN
        else:
            if uniform is not None:
                a[start:stop] = [uniform]*(stop-start)
            elif delta:
                a[start:stop] = [v+delta for v in a[start:stop]]
            self.uniform[b], self.delta[b] = None,0
            a[l:r] = [x]*(r-l) if assign else [v+x for v in a[l:r]]
            rows[b] = sorted(a[start:stop])
            self.sums[b] = sum(rows[b])

def range_set(self,l,r,x):
    self._change(l,r,x,True)

def range_add(self,l,r,x):
    self._change(l,r,x,False)

def set(self,i,x):
    self.range_set(i,i+1,x)

def add(self,i,x):
    self.range_add(i,i+1,x)

def fold(self,l,r):
    out, combine = self.identity(), self.merge
    for b,l,r,start,stop in self._parts(l,r):
        if l == start and r == stop:
            out = combine(out,FULL)
        else:
            for i in range(l,r):
                out = combine(out,self.make_node(self.get(i)))
    return out

def _count(self,l,r,x,inclusive):
    result = 0
    for b,l,r,start,stop in self._parts(l,r):
        uniform, delta = self.uniform[b], self.delta[b]
        if l == start and r == stop and uniform is None:
            locate = bisect_right if inclusive else bisect_left
            result += locate(self.rows[b], x-delta)
        elif uniform is not None:
            result += (r-l)*(uniform < x or (inclusive and uniform == x))
        elif inclusive:
            result += sum(v+delta <= x for v in self.a[l:r])
        else:
            result += sum(v+delta < x for v in self.a[l:r])
    return result

def count_le(self,l,r,x):
    return self._count(l,r,x,True)

def count_eq(self,l,r,x):
    return self._count(l,r,x,True)-self._count(l,r,x,False)

def kth(self,l,r,k):
    if not 0 <= k < r-l:
        raise IndexError("k")
    low = high = self.get(l)
    for b,i,j,start,stop in self._parts(l,r):
        if i == start and j == stop:
            low, high = min(low,self.edge(b,0)), max(high,self.edge(b,-1))
        else:
            for p in range(i,j):
                v = self.get(p)
                low, high = min(low,v), max(high,v)
    while low < high:
        mid = (low+high)//2
        if self.count_le(l,r,mid) > k:
            high = mid
        else:
            low = mid+1
    return low`.replaceAll("LEN", length).replaceAll("FULL", full);
}
