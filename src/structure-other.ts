import type { Language } from "./model";

export function dsuCode(language: Language, rollback: boolean) {
  if (language === "cpp") return rollback ? `#include <algorithm>
#include <array>
#include <vector>

struct ContestDSU {
    std::vector<int> parent;
    std::vector<std::array<int, 4>> history;
    int groups;

    explicit ContestDSU(int n) : parent(n, -1), groups(n) {}
    int find(int x) const { while (parent[x] >= 0) x = parent[x]; return x; }
    bool unite(int x, int y) {
        x = find(x); y = find(y);
        if (x == y) return false;
        if (parent[x] > parent[y]) std::swap(x, y);
        history.push_back({x, y, parent[x], parent[y]});
        parent[x] += parent[y]; parent[y] = x; --groups;
        return true;
    }
    bool same(int x, int y) const { return find(x) == find(y); }
    int size(int x) const { return -parent[find(x)]; }
    int components() const { return groups; }
    std::size_t snapshot() const { return history.size(); }
    void rollback(std::size_t mark) {
        while (history.size() > mark) {
            auto [x, y, old_x, old_y] = history.back();
            history.pop_back();
            parent[x] = old_x; parent[y] = old_y; ++groups;
        }
    }
};` : `#include <algorithm>
#include <vector>

struct ContestDSU {
    std::vector<int> parent;
    int groups;

    explicit ContestDSU(int n) : parent(n, -1), groups(n) {}
    int find(int x) {
        while (parent[x] >= 0) {
            int p = parent[x];
            if (parent[p] >= 0) parent[x] = parent[p];
            x = parent[x];
        }
        return x;
    }
    bool unite(int x, int y) {
        x = find(x); y = find(y);
        if (x == y) return false;
        if (parent[x] > parent[y]) std::swap(x, y);
        parent[x] += parent[y]; parent[y] = x; --groups;
        return true;
    }
    bool same(int x, int y) { return find(x) == find(y); }
    int size(int x) { return -parent[find(x)]; }
    int components() const { return groups; }
};`;
  return `class ContestDSU:
    def __init__(self, n):
        self.parent = [-1] * n
        self.groups = nHISTORY

    def find(self, x):
        p = self.parent
        while p[x] >= 0:
            STEP
        return x

    def unite(self, x, y):
        x, y = self.find(x), self.find(y)
        if x == y:
            return False
        p = self.parent
        if p[x] > p[y]:
            x, y = y, x
        RECORDp[x] += p[y]
        p[y] = x
        self.groups -= 1
        return True

    def same(self, x, y):
        return self.find(x) == self.find(y)

    def size(self, x):
        return -self.parent[self.find(x)]

    def components(self):
        return self.groupsEXTRA`
    .replace("HISTORY", rollback ? "\n        self.history = []" : "")
    .replace("STEP", rollback ? "x = p[x]" : "if p[p[x]] >= 0:\n                p[x] = p[p[x]]\n            x = p[x]")
    .replace("RECORD", rollback ? "self.history.append((x, y, p[x], p[y]))\n        " : "")
    .replace("EXTRA", rollback ? `

    def snapshot(self):
        return len(self.history)

    def rollback(self, mark):
        while len(self.history) > mark:
            x, y, old_x, old_y = self.history.pop()
            self.parent[x], self.parent[y] = old_x, old_y
            self.groups += 1` : "");
}

export type MatrixMethod = "prefix" | "fenwick" | "range_fenwick" | "scan";

function matrixScan(language: Language) {
  return language === "cpp" ? `#include <algorithm>
#include <climits>
#include <vector>

struct ContestMatrix {
    using Int = long long;
    std::vector<std::vector<Int>> a;
    explicit ContestMatrix(const std::vector<std::vector<Int>>& values) : a(values) {}
    Int get(int x, int y) const { return a[x][y]; }
    void set(int x, int y, Int v) { a[x][y] = v; }
    void add(int x, int y, Int v) { a[x][y] += v; }
    void rect_add(int x1, int y1, int x2, int y2, Int v) {
        for (int x = x1; x < x2; ++x) for (int y = y1; y < y2; ++y) a[x][y] += v;
    }
    void rect_set(int x1, int y1, int x2, int y2, Int v) {
        for (int x = x1; x < x2; ++x) std::fill(a[x].begin()+y1, a[x].begin()+y2, v);
    }
    Int sum(int x1, int y1, int x2, int y2) const {
        Int result = 0;
        for (int x = x1; x < x2; ++x) for (int y = y1; y < y2; ++y) result += a[x][y];
        return result;
    }
    Int min(int x1, int y1, int x2, int y2) const {
        Int result = LLONG_MAX;
        for (int x = x1; x < x2; ++x) for (int y = y1; y < y2; ++y) result = std::min(result, a[x][y]);
        return result;
    }
    Int max(int x1, int y1, int x2, int y2) const {
        Int result = LLONG_MIN;
        for (int x = x1; x < x2; ++x) for (int y = y1; y < y2; ++y) result = std::max(result, a[x][y]);
        return result;
    }
};` : `class ContestMatrix:
    def __init__(self, values):
        self.a = [list(row) for row in values]

    def get(self, x, y):
        return self.a[x][y]

    def set(self, x, y, v):
        self.a[x][y] = v

    def add(self, x, y, v):
        self.a[x][y] += v

    def rect_add(self, x1, y1, x2, y2, v):
        for x in range(x1, x2):
            row = self.a[x]
            for y in range(y1, y2):
                row[y] += v

    def rect_set(self, x1, y1, x2, y2, v):
        for x in range(x1, x2):
            self.a[x][y1:y2] = [v] * (y2-y1)

    def sum(self, x1, y1, x2, y2):
        return sum(sum(self.a[x][y1:y2]) for x in range(x1, x2))

    def min(self, x1, y1, x2, y2):
        return min((self.a[x][y] for x in range(x1, x2) for y in range(y1, y2)), default=float("inf"))

    def max(self, x1, y1, x2, y2):
        return max((self.a[x][y] for x in range(x1, x2) for y in range(y1, y2)), default=float("-inf"))`;
}

export function matrixCode(language: Language, method: MatrixMethod) {
  if (method === "scan") return matrixScan(language);
  const cpp = language === "cpp", prefix = method === "prefix", range = method === "range_fenwick";
  const weight = range ? 4 : 1;
  const init = cpp ? [
    "using Int = long long;",
    "using Cell = std::array<Int, " + weight + ">;",
    "int n, m;",
    "std::vector<Cell> t;",
    "Cell& cell(int i, int j) { return t[std::size_t(i)*(m+1)+j]; }",
    "const Cell& cell(int i, int j) const { return t[std::size_t(i)*(m+1)+j]; }",
    "ContestMatrix(const std::vector<std::vector<Int>>& a) : n((int)a.size()), m(n ? (int)a[0].size() : 0),",
    "    t(std::size_t(n+1)*(m+1)) {",
    "    for (int i = 1; i <= n; ++i) for (int j = 1; j <= m; ++j) {",
    ...(prefix ? ["        cell(i,j)[0] = a[i-1][j-1] + cell(i-1,j)[0] + cell(i,j-1)[0] - cell(i-1,j-1)[0];"]
      : range ? [
        "        int x = i-1, y = j-1;",
        "        Int d = a[x][y] - (x ? a[x-1][y] : 0) - (y ? a[x][y-1] : 0) + (x && y ? a[x-1][y-1] : 0);",
        "        cell(i,j) = {d, d*x, d*y, d*x*y};",
      ] : ["        cell(i,j)[0] = a[i-1][j-1];"]),
    "    }",
    ...(!prefix ? [
      "    for (int i = 1; i <= n; ++i) for (int j = 1; j <= m; ++j) {",
      "        int p = j + (j & -j);",
      "        if (p <= m) for (int k = 0; k < " + weight + "; ++k) cell(i,p)[k] += cell(i,j)[k];",
      "    }",
      "    for (int i = 1; i <= n; ++i) {",
      "        int p = i + (i & -i);",
      "        if (p <= n) for (int j = 1; j <= m; ++j)",
      "            for (int k = 0; k < " + weight + "; ++k) cell(p,j)[k] += cell(i,j)[k];",
      "    }",
    ] : []), "}",
  ].join("\n") : [
    "def __init__(self, a):",
    "    self.n = n = len(a)", "    self.m = m = len(a[0]) if n else 0",
    "    self.t = t = " + (range ? "[[0] * ((n+1)*(m+1)) for _ in range(4)]" : "[0] * ((n+1)*(m+1))"),
    "    stride = m+1",
    "    for i in range(1, n+1):", "        row = i*stride", "        for j in range(1, m+1):",
    ...(prefix ? ["            t[row+j] = a[i-1][j-1] + t[row-stride+j] + t[row+j-1] - t[row-stride+j-1]"]
      : range ? [
        "            x, y = i-1, j-1",
        "            d = a[x][y] - (a[x-1][y] if x else 0) - (a[x][y-1] if y else 0) + (a[x-1][y-1] if x and y else 0)",
        "            q = row+j", "            t[0][q], t[1][q], t[2][q], t[3][q] = d, d*x, d*y, d*x*y",
      ] : ["            t[row+j] = a[i-1][j-1]"]),
    ...(!prefix ? [
      "    for bit in " + (range ? "t:" : "(t,):"),
      "        for i in range(1, n+1):", "            row = i*stride",
      "            for j in range(1, m+1):", "                p = j + (j & -j)",
      "                if p <= m:", "                    bit[row+p] += bit[row+j]",
      "        for i in range(1, n+1):", "            p = i + (i & -i)", "            if p <= n:",
      "                src, dst = i*stride, p*stride", "                for j in range(1, m+1):",
      "                    bit[dst+j] += bit[src+j]",
    ] : []),
  ].join("\n");
  const query = cpp ? prefix ? "Int prefix(int x, int y) const { return cell(x,y)[0]; }" : [
    "Int prefix(int x, int y) const {", "    Cell s{};",
    "    for (int i = x; i; i -= i & -i) for (int j = y; j; j -= j & -j)",
    "        for (int k = 0; k < " + weight + "; ++k) s[k] += cell(i,j)[k];",
    "    return " + (range ? "s[0]*x*y - s[1]*y - s[2]*x + s[3]" : "s[0]") + ";", "}",
  ].join("\n") : prefix ? "def _prefix(self, x, y):\n    return self.t[x*(self.m+1)+y]" : [
    "def _prefix(self, x, y):", "    stride, t = self.m+1, self.t",
    "    s = 0", ...(range ? ["    a, b, c, d = t", "    s1 = s2 = s3 = 0"] : []),
    "    i = x", "    while i:", "        row, j = i*stride, y", "        while j:",
    ...(range ? ["            q = row+j", "            s += a[q]", "            s1 += b[q]", "            s2 += c[q]", "            s3 += d[q]"] : ["            s += t[row+j]"]),
    "            j -= j & -j", "        i -= i & -i",
    "    return " + (range ? "s*x*y - s1*y - s2*x + s3" : "s"),
  ].join("\n");
  const mark = prefix ? "" : cpp ? [
    "void mark(int x, int y, Int d) {",
    ...(range ? ["    if (x == n || y == m) return;", "    Cell v{d, d*x, d*y, d*x*y};"] : ["    Cell v{d};"]),
    "    for (int i=x+1; i<=n; i+=i&-i) for (int j=y+1; j<=m; j+=j&-j)",
    "        for (int k = 0; k < " + weight + "; ++k) cell(i,j)[k] += v[k];", "}",
  ].join("\n") : [
    "def _mark(self, x, y, v):", "    t, stride, n, m = self.t, self.m+1, self.n, self.m",
    ...(range ? ["    if x == n or y == m:\n        return", "    a, b, c, d = t", "    vx, vy, vxy = v*x, v*y, v*x*y"] : []),
    "    i = x+1", "    while i <= n:", "        row, j = i*stride, y+1", "        while j <= m:",
    ...(range ? ["            q = row+j", "            a[q] += v", "            b[q] += vx", "            c[q] += vy", "            d[q] += vxy"] : ["            t[row+j] += v"]),
    "            j += j & -j", "        i += i & -i",
  ].join("\n");
  const publicMethods = cpp ? [
    "Int sum(int x1, int y1, int x2, int y2) const { return prefix(x2,y2)-prefix(x1,y2)-prefix(x2,y1)+prefix(x1,y1); }",
    "Int get(int x, int y) const { return sum(x,y,x+1,y+1); }",
    ...(range ? [
      "void rect_add(int x1, int y1, int x2, int y2, Int d) {",
      "    if (x1 == x2 || y1 == y2) return;",
      "    mark(x1,y1,d); mark(x1,y2,-d); mark(x2,y1,-d); mark(x2,y2,d);", "}",
    ] : []),
    ...(!prefix ? ["void add(int x, int y, Int d) { " + (range ? "rect_add(x,y,x+1,y+1,d)" : "mark(x,y,d)") + "; }",
      "void set(int x, int y, Int v) { add(x,y,v-get(x,y)); }"] : []),
  ] : [
    "def sum(self, x1, y1, x2, y2):\n    p = self._prefix\n    return p(x2,y2)-p(x1,y2)-p(x2,y1)+p(x1,y1)",
    "def get(self, x, y):\n    return self.sum(x,y,x+1,y+1)",
    ...(range ? ["def rect_add(self, x1, y1, x2, y2, d):\n    if x1 != x2 and y1 != y2:\n        p = self._mark\n        p(x1,y1,d)\n        p(x1,y2,-d)\n        p(x2,y1,-d)\n        p(x2,y2,d)"] : []),
    ...(!prefix ? ["def add(self, x, y, d):\n    " + (range ? "self.rect_add(x,y,x+1,y+1,d)" : "self._mark(x,y,d)"),
      "def set(self, x, y, v):\n    self.add(x,y,v-self.get(x,y))"] : []),
  ];
  const body = [init, query, mark, ...publicMethods].filter(Boolean).join("\n\n")
    .split("\n").map(line => line ? "    " + line : "").join("\n");
  return cpp ? "#include <array>\n#include <vector>\n\nstruct ContestMatrix {\n" + body + "\n};" : "class ContestMatrix:\n" + body;
}

export function waveletCode(language: Language) {
  return language === "cpp" ? `#include <algorithm>
#include <bit>
#include <stdexcept>
#include <vector>

struct ContestArray {
    using Int = long long;
    std::vector<Int> values, domain;
    std::vector<std::vector<int>> zeros;
    std::vector<int> middle;

    explicit ContestArray(const std::vector<Int>& a) : values(a), domain(a) {
        std::sort(domain.begin(), domain.end());
        domain.erase(std::unique(domain.begin(), domain.end()), domain.end());
        int n = (int)a.size();
        int bits = domain.empty() ? 0 : std::bit_width(unsigned(domain.size()-1));
        std::vector<int> cur(n), next(n);
        for (int i = 0; i < n; ++i)
            cur[i] = (int)(std::lower_bound(domain.begin(), domain.end(), a[i])-domain.begin());
        for (int b = bits-1; b >= 0; --b) {
            zeros.emplace_back(n+1);
            auto &z = zeros.back();
            for (int i = 0; i < n; ++i) z[i+1] = z[i] + (!((cur[i] >> b) & 1));
            middle.push_back(z[n]);
            int left = 0, right = z[n];
            for (int x : cur) next[(x >> b) & 1 ? right++ : left++] = x;
            cur.swap(next);
        }
    }

    Int get(int i) const { return values[i]; }
    Int kth(int l, int r, int k) const {
        if (k < 0 || k >= r-l) throw std::out_of_range("k");
        int rank = 0;
        for (int i = 0; i < (int)zeros.size(); ++i) {
            const auto &z = zeros[i];
            int count = z[r]-z[l];
            rank <<= 1;
            if (k < count) { l = z[l]; r = z[r]; }
            else { k -= count; l += middle[i]-z[l]; r += middle[i]-z[r]; rank |= 1; }
        }
        return domain[rank];
    }

    int less_rank(int l, int r, int rank) const {
        if (rank <= 0) return 0;
        if (rank >= (int)domain.size()) return r-l;
        int answer = 0, bits = (int)zeros.size();
        for (int i = 0; i < bits; ++i) {
            const auto &z = zeros[i];
            if ((rank >> (bits-1-i)) & 1) {
                answer += z[r]-z[l];
                l += middle[i]-z[l]; r += middle[i]-z[r];
            } else { l = z[l]; r = z[r]; }
        }
        return answer;
    }
    int count_le(int l, int r, Int x) const {
        return less_rank(l,r,(int)(std::upper_bound(domain.begin(),domain.end(),x)-domain.begin()));
    }
    int count_eq(int l, int r, Int x) const {
        auto it = std::lower_bound(domain.begin(),domain.end(),x);
        if (it == domain.end() || *it != x) return 0;
        int rank = (int)(it-domain.begin());
        return less_rank(l,r,rank+1)-less_rank(l,r,rank);
    }
};` : `from array import array
from bisect import bisect_left, bisect_right


class ContestArray:
    def __init__(self, a):
        self.values = list(a)
        self.domain = domain = sorted(set(a))
        rank = {x: i for i, x in enumerate(domain)}
        cur = [rank[x] for x in a]
        self.levels = []
        for b in range((len(domain)-1).bit_length()-1 if domain else -1, -1, -1):
            mask = 1 << b
            z = array("I", [0])
            left, right, s = [], [], 0
            for x in cur:
                if x & mask:
                    right.append(x)
                else:
                    left.append(x)
                    s += 1
                z.append(s)
            self.levels.append((z, s, mask))
            cur = left + right

    def get(self, i):
        return self.values[i]

    def kth(self, l, r, k):
        if not 0 <= k < r-l:
            raise IndexError("k")
        rank = 0
        for z, middle, mask in self.levels:
            count = z[r]-z[l]
            if k < count:
                l, r = z[l], z[r]
            else:
                k -= count
                l, r = l+middle-z[l], r+middle-z[r]
                rank |= mask
        return self.domain[rank]

    def _less_rank(self, l, r, rank):
        if rank <= 0:
            return 0
        if rank >= len(self.domain):
            return r-l
        answer = 0
        for z, middle, mask in self.levels:
            if rank & mask:
                answer += z[r]-z[l]
                l, r = l+middle-z[l], r+middle-z[r]
            else:
                l, r = z[l], z[r]
        return answer

    def count_le(self, l, r, x):
        return self._less_rank(l, r, bisect_right(self.domain, x))

    def count_eq(self, l, r, x):
        rank = bisect_left(self.domain, x)
        if rank == len(self.domain) or self.domain[rank] != x:
            return 0
        return self._less_rank(l, r, rank+1) - self._less_rank(l, r, rank)`;
}

export function multisetCode(language: Language) {
  return language === "cpp" ? `#include <algorithm>
#include <bit>
#include <stdexcept>
#include <vector>

struct ContestMultiset {
    using Int = long long;
    std::vector<Int> keys, bit, frequency;
    Int total = 0;

    explicit ContestMultiset(std::vector<Int> domain) : keys(std::move(domain)) {
        std::sort(keys.begin(), keys.end());
        keys.erase(std::unique(keys.begin(), keys.end()), keys.end());
        bit.resize(keys.size()+1); frequency.resize(keys.size());
    }
    int locate(Int x) const { return (int)(std::lower_bound(keys.begin(),keys.end(),x)-keys.begin()); }
    Int prefix(int r) const { Int s = 0; for (; r; r -= r&-r) s += bit[r]; return s; }
    void change(int i, Int amount) {
        total += amount; frequency[i] += amount;
        for (++i; i < (int)bit.size(); i += i&-i) bit[i] += amount;
    }
    bool insert(Int x, Int amount = 1) {
        int i = locate(x);
        if (amount <= 0 || i == (int)keys.size() || keys[i] != x) return false;
        change(i, amount);
        return true;
    }
    bool erase(Int x, Int amount = 1) {
        int i = locate(x);
        if (amount <= 0 || i == (int)keys.size() || keys[i] != x || frequency[i] < amount) return false;
        change(i, -amount);
        return true;
    }
    Int count(Int x) const {
        int i = locate(x);
        return i < (int)keys.size() && keys[i] == x ? frequency[i] : 0;
    }
    Int size() const { return total; }
    Int rank(Int x) const { return prefix(locate(x)); }
    Int count_range(Int low, Int high) const { return low < high ? rank(high)-rank(low) : 0; }
    Int kth(Int k) const {
        if (k < 0 || k >= total) throw std::out_of_range("k");
        int i = 0, n = (int)keys.size();
        for (int step = std::bit_floor(unsigned(n)); step; step >>= 1) {
            int p = i+step;
            if (p <= n && bit[p] <= k) { k -= bit[p]; i = p; }
        }
        return keys[i];
    }
};` : `from bisect import bisect_left


class ContestMultiset:
    def __init__(self, domain):
        self.keys = sorted(set(domain))
        self.bit = [0] * (len(self.keys)+1)
        self.frequency = [0] * len(self.keys)
        self.total = 0

    def _locate(self, x):
        return bisect_left(self.keys, x)

    def _prefix(self, r):
        s, bit = 0, self.bit
        while r:
            s += bit[r]
            r -= r & -r
        return s

    def _change(self, i, amount):
        self.total += amount
        self.frequency[i] += amount
        bit = self.bit
        i += 1
        while i < len(bit):
            bit[i] += amount
            i += i & -i

    def insert(self, x, amount=1):
        i = self._locate(x)
        if amount <= 0 or i == len(self.keys) or self.keys[i] != x:
            return False
        self._change(i, amount)
        return True

    def erase(self, x, amount=1):
        i = self._locate(x)
        if amount <= 0 or i == len(self.keys) or self.keys[i] != x or self.frequency[i] < amount:
            return False
        self._change(i, -amount)
        return True

    def count(self, x):
        i = self._locate(x)
        return self.frequency[i] if i < len(self.keys) and self.keys[i] == x else 0

    def size(self):
        return self.total

    def rank(self, x):
        return self._prefix(self._locate(x))

    def count_range(self, low, high):
        return self.rank(high) - self.rank(low) if low < high else 0

    def kth(self, k):
        if not 0 <= k < self.total:
            raise IndexError("k")
        i, n, bit = 0, len(self.keys), self.bit
        step = 1 << (n.bit_length()-1)
        while step:
            p = i+step
            if p <= n and bit[p] <= k:
                i = p
                k -= bit[p]
            step >>= 1
        return self.keys[i]`;
}

export function trieCode(language: Language) {
  return language === "cpp" ? `#include <string_view>
#include <unordered_map>
#include <vector>

struct ContestTrie {
    struct Node {
        std::unordered_map<unsigned char, int> next;
        int through = 0, terminal = 0;
    };
    std::vector<Node> t = std::vector<Node>(1);
    std::vector<int> free_nodes;

    int find(std::string_view word) const {
        int p = 0;
        for (unsigned char ch : word) {
            auto it = t[p].next.find(ch);
            if (it == t[p].next.end()) return -1;
            p = it->second;
        }
        return p;
    }
    void insert(std::string_view word) {
        int p = 0;
        ++t[p].through;
        for (unsigned char ch : word) {
            auto [it, added] = t[p].next.try_emplace(ch, 0);
            if (added) {
                if (free_nodes.empty()) {
                    it->second = (int)t.size();
                    int q = it->second;
                    t.emplace_back();
                    p = q;
                } else {
                    it->second = free_nodes.back();
                    free_nodes.pop_back();
                    p = it->second;
                }
            } else p = it->second;
            ++t[p].through;
        }
        ++t[p].terminal;
    }
    bool erase(std::string_view word) {
        std::vector<int> path{0};
        path.reserve(word.size()+1);
        for (unsigned char ch : word) {
            auto &next = t[path.back()].next;
            auto it = next.find(ch);
            if (it == next.end()) return false;
            path.push_back(it->second);
        }
        if (!t[path.back()].terminal) return false;
        --t[path.back()].terminal;
        for (int p : path) --t[p].through;
        for (std::size_t i = word.size(); i && !t[path[i]].through; --i) {
            t[path[i-1]].next.erase(static_cast<unsigned char>(word[i-1]));
            t[path[i]] = Node{};
            free_nodes.push_back(path[i]);
        }
        return true;
    }
    int count(std::string_view word) const { int p = find(word); return p < 0 ? 0 : t[p].terminal; }
    int count_prefix(std::string_view prefix) const { int p = find(prefix); return p < 0 ? 0 : t[p].through; }
    bool contains(std::string_view word) const { return count(word) != 0; }
    bool starts_with(std::string_view prefix) const { return count_prefix(prefix) != 0; }
};` : `class ContestTrie:
    def __init__(self):
        self.root = [{}, 0, 0]

    def _find(self, word):
        node = self.root
        for ch in word:
            node = node[0].get(ch)
            if node is None:
                return None
        return node

    def insert(self, word):
        node = self.root
        node[1] += 1
        for ch in word:
            child = node[0].get(ch)
            if child is None:
                child = node[0][ch] = [{}, 0, 0]
            node = child
            node[1] += 1
        node[2] += 1

    def erase(self, word):
        path = [self.root]
        for ch in word:
            node = path[-1][0].get(ch)
            if node is None:
                return False
            path.append(node)
        if not path[-1][2]:
            return False
        path[-1][2] -= 1
        for node in path:
            node[1] -= 1
        for i in range(len(word), 0, -1):
            if path[i][1]:
                break
            del path[i-1][0][word[i-1]]
        return True

    def count(self, word):
        node = self._find(word)
        return 0 if node is None else node[2]

    def count_prefix(self, prefix):
        node = self._find(prefix)
        return 0 if node is None else node[1]

    def contains(self, word):
        return self.count(word) > 0

    def starts_with(self, prefix):
        return self.count_prefix(prefix) > 0`;
}

export function treapCode(language: Language) {
  return language === "cpp" ? `#include <random>
#include <stdexcept>
#include <vector>

struct ContestMultiset {
    using Int = long long;
    struct Node {
        Int key, count, size;
        unsigned long long priority;
        int left = 0, right = 0;
    };
    std::mt19937_64 rng{std::random_device{}()};
    std::vector<Node> t{{0,0,0,0}};
    std::vector<int> free_nodes;
    int root = 0;

    void pull(int p) { t[p].size = t[p].count + t[t[p].left].size + t[t[p].right].size; }
    int make(Int x, Int count) {
        Node node{x,count,count,rng()};
        if (free_nodes.empty()) { t.push_back(node); return (int)t.size()-1; }
        int p = free_nodes.back(); free_nodes.pop_back(); t[p] = node; return p;
    }
    int rotate(int p, bool left) {
        int q = left ? t[p].right : t[p].left;
        if (left) { t[p].right = t[q].left; t[q].left = p; }
        else { t[p].left = t[q].right; t[q].right = p; }
        pull(p); pull(q);
        return q;
    }
    int put(int p, Int x, Int amount) {
        if (!p) return make(x,amount);
        if (x == t[p].key) t[p].count += amount;
        else if (x < t[p].key) {
            int child = put(t[p].left,x,amount);
            t[p].left = child;
            if (t[child].priority > t[p].priority) return rotate(p,false);
        } else {
            int child = put(t[p].right,x,amount);
            t[p].right = child;
            if (t[child].priority > t[p].priority) return rotate(p,true);
        }
        pull(p);
        return p;
    }
    int join(int p, int q) {
        if (!p || !q) return p ? p : q;
        if (t[p].priority >= t[q].priority) { t[p].right = join(t[p].right,q); pull(p); return p; }
        t[q].left = join(p,t[q].left); pull(q); return q;
    }
    int drop(int p, Int x, Int amount) {
        if (x < t[p].key) t[p].left = drop(t[p].left,x,amount);
        else if (x > t[p].key) t[p].right = drop(t[p].right,x,amount);
        else if (t[p].count > amount) t[p].count -= amount;
        else { int merged = join(t[p].left,t[p].right); free_nodes.push_back(p); return merged; }
        pull(p);
        return p;
    }

    bool insert(Int x, Int amount = 1) {
        if (amount <= 0) return false;
        root = put(root,x,amount);
        return true;
    }
    bool erase(Int x, Int amount = 1) {
        if (amount <= 0 || count(x) < amount) return false;
        root = drop(root,x,amount);
        return true;
    }
    Int size() const { return t[root].size; }
    Int count(Int x) const {
        int p = root;
        while (p && t[p].key != x) p = x < t[p].key ? t[p].left : t[p].right;
        return t[p].count;
    }
    Int rank(Int x) const {
        Int out = 0;
        for (int p = root; p;) {
            if (x <= t[p].key) p = t[p].left;
            else { out += t[t[p].left].size+t[p].count; p = t[p].right; }
        }
        return out;
    }
    Int count_range(Int low, Int high) const { return low < high ? rank(high)-rank(low) : 0; }
    Int kth(Int k) const {
        if (k < 0 || k >= size()) throw std::out_of_range("k");
        int p = root;
        while (p) {
            Int left = t[t[p].left].size;
            if (k < left) p = t[p].left;
            else if (k < left+t[p].count) return t[p].key;
            else { k -= left+t[p].count; p = t[p].right; }
        }
        throw std::logic_error("inconsistent treap");
    }
};` : `from random import Random


class _ContestMultisetNode:
    __slots__ = ("key", "priority", "count", "size", "left", "right")

    def __init__(self, key, priority, count):
        self.key, self.priority = key, priority
        self.count = self.size = count
        self.left = self.right = None

    def pull(self):
        self.size = self.count + (self.left.size if self.left else 0) + (self.right.size if self.right else 0)


class ContestMultiset:
    def __init__(self):
        self.root = None
        self._random = Random()

    def _put(self, p, x, amount):
        if p is None:
            return _ContestMultisetNode(x, self._random.getrandbits(64), amount)
        if x == p.key:
            p.count += amount
        elif x < p.key:
            q = p.left = self._put(p.left,x,amount)
            if q.priority > p.priority:
                p.left, q.right = q.right, p
                p.pull()
                p = q
        else:
            q = p.right = self._put(p.right,x,amount)
            if q.priority > p.priority:
                p.right, q.left = q.left, p
                p.pull()
                p = q
        p.pull()
        return p

    def _join(self, p, q):
        if p is None or q is None:
            return p if q is None else q
        if p.priority >= q.priority:
            p.right = self._join(p.right,q)
            p.pull()
            return p
        q.left = self._join(p,q.left)
        q.pull()
        return q

    def _drop(self, p, x, amount):
        if x < p.key:
            p.left = self._drop(p.left,x,amount)
        elif x > p.key:
            p.right = self._drop(p.right,x,amount)
        elif p.count > amount:
            p.count -= amount
        else:
            return self._join(p.left,p.right)
        p.pull()
        return p

    def insert(self, x, amount=1):
        if amount <= 0:
            return False
        self.root = self._put(self.root,x,amount)
        return True

    def erase(self, x, amount=1):
        if amount <= 0 or self.count(x) < amount:
            return False
        self.root = self._drop(self.root,x,amount)
        return True

    def size(self):
        return self.root.size if self.root else 0

    def count(self, x):
        p = self.root
        while p and p.key != x:
            p = p.left if x < p.key else p.right
        return p.count if p else 0

    def rank(self, x):
        answer, p = 0, self.root
        while p:
            if x <= p.key:
                p = p.left
            else:
                answer += p.count + (p.left.size if p.left else 0)
                p = p.right
        return answer

    def count_range(self, low, high):
        return self.rank(high)-self.rank(low) if low < high else 0

    def kth(self, k):
        if not 0 <= k < self.size():
            raise IndexError("k")
        p = self.root
        while p:
            left = p.left.size if p.left else 0
            if k < left:
                p = p.left
            elif k < left+p.count:
                return p.key
            else:
                k -= left+p.count
                p = p.right
        raise RuntimeError("inconsistent treap")`;
}
