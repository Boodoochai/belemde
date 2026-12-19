import type { Snippet } from "./snippets";

function algorithm(prefix: string, description: string, tag: string, complexity: string, body: string): Snippet {
  return { prefix, description, tags: [tag], complexity, body: body.trim() };
}

export const cppAlgorithms = [
  algorithm("dsu", "Система непересекающихся множеств (индексы с 0)", "структуры", "O(α(n)) на операцию", `
#include <numeric>
#include <utility>
#include <vector>

struct DSU {
    std::vector<int> parent, size;
    explicit DSU(int n) : parent(n), size(n, 1) {
        std::iota(parent.begin(), parent.end(), 0);
    }
    int find(int x) {
        while (x != parent[x]) {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        return x;
    }
    bool unite(int a, int b) {
        a = find(a);
        b = find(b);
        if (a == b) return false;
        if (size[a] < size[b]) std::swap(a, b);
        parent[b] = a;
        size[a] += size[b];
        return true;
    }
};`),
  algorithm("fenwick", "Фенвик: добавить в точку, сумма на [l, r)", "структуры", "O(log n) на операцию", `
#include <vector>

struct Fenwick {
    std::vector<long long> bit;
    explicit Fenwick(int n) : bit(n + 1) {}
    void add(int i, long long delta) {
        for (++i; i < static_cast<int>(bit.size()); i += i & -i) bit[i] += delta;
    }
    long long prefix(int r) const {
        long long sum = 0;
        for (; r > 0; r -= r & -r) sum += bit[r];
        return sum;
    }
    long long sum(int l, int r) const { return prefix(r) - prefix(l); }
};`),
  algorithm("segsum", "Дерево отрезков: присваивание и сумма на [l, r)", "структуры", "O(n) построение, O(log n) запрос", `
#include <vector>

struct SegSum {
    int n = 1;
    std::vector<long long> tree;
    explicit SegSum(const std::vector<long long>& a) {
        while (n < static_cast<int>(a.size())) n *= 2;
        tree.assign(2 * n, 0);
        for (int i = 0; i < static_cast<int>(a.size()); ++i) tree[n + i] = a[i];
        for (int i = n - 1; i > 0; --i) tree[i] = tree[2 * i] + tree[2 * i + 1];
    }
    void set(int i, long long x) {
        tree[i += n] = x;
        while (i > 1) {
            i /= 2;
            tree[i] = tree[2 * i] + tree[2 * i + 1];
        }
    }
    long long sum(int l, int r) const {
        long long answer = 0;
        for (l += n, r += n; l < r; l /= 2, r /= 2) {
            if (l % 2) answer += tree[l++];
            if (r % 2) answer += tree[--r];
        }
        return answer;
    }
};`),
  algorithm("sparsemin", "Разреженная таблица: минимум на непустом [l, r)", "структуры", "O(n log n) память и подготовка, O(1) запрос", `
#include <algorithm>
#include <bit>
#include <utility>
#include <vector>

struct SparseMin {
    std::vector<std::vector<long long>> table;
    explicit SparseMin(const std::vector<long long>& a) {
        if (a.empty()) return;
        table.push_back(a);
        for (std::size_t len = 2; len <= a.size(); len *= 2) {
            const auto& prev = table.back();
            std::vector<long long> row(a.size() - len + 1);
            for (std::size_t i = 0; i < row.size(); ++i)
                row[i] = std::min(prev[i], prev[i + len / 2]);
            table.push_back(std::move(row));
        }
    }
    long long min(int l, int r) const {
        const int k = std::bit_width(static_cast<unsigned>(r - l)) - 1;
        return std::min(table[k][l], table[k][r - (1 << k)]);
    }
};`),
  algorithm("prefix_sum", "Префиксные суммы: сумма [l, r) равна p[r] − p[l]", "массивы", "O(n)", `
#include <vector>

std::vector<long long> prefix_sum(const std::vector<long long>& a) {
    std::vector<long long> p(a.size() + 1);
    for (std::size_t i = 0; i < a.size(); ++i) p[i + 1] = p[i] + a[i];
    return p;
}`),
  algorithm("prefix_2d", "Двумерные префиксы для прямоугольной матрицы", "массивы", "O(nm) подготовка, O(1) прямоугольник", `
#include <vector>

struct Prefix2D {
    std::vector<std::vector<long long>> p;
    explicit Prefix2D(const std::vector<std::vector<long long>>& a) {
        const int n = static_cast<int>(a.size()), m = n ? static_cast<int>(a[0].size()) : 0;
        p.assign(n + 1, std::vector<long long>(m + 1));
        for (int i = 0; i < n; ++i)
            for (int j = 0; j < m; ++j)
                p[i + 1][j + 1] = a[i][j] + p[i][j + 1] + p[i + 1][j] - p[i][j];
    }
    long long sum(int top, int left, int bottom, int right) const {
        return p[bottom][right] - p[top][right] - p[bottom][left] + p[top][left];
    }
};`),
  algorithm("compress", "Сжатие координат в ранги с 0", "массивы", "O(n log n)", `
#include <algorithm>
#include <vector>

std::vector<int> compress(const std::vector<long long>& a) {
    auto values = a;
    std::sort(values.begin(), values.end());
    values.erase(std::unique(values.begin(), values.end()), values.end());
    std::vector<int> rank;
    rank.reserve(a.size());
    for (auto x : a)
        rank.push_back(static_cast<int>(std::lower_bound(values.begin(), values.end(), x) - values.begin()));
    return rank;
}`),
  algorithm("lis", "Длина строго возрастающей подпоследовательности", "динамика", "O(n log n)", `
#include <algorithm>
#include <vector>

int lis(const std::vector<long long>& a) {
    std::vector<long long> tails;
    for (auto x : a) {
        auto it = std::lower_bound(tails.begin(), tails.end(), x);
        if (it == tails.end()) tails.push_back(x);
        else *it = x;
    }
    return static_cast<int>(tails.size());
}`),
  algorithm("kadane", "Максимальная сумма непустого подотрезка", "массивы", "O(n)", `
#include <algorithm>
#include <vector>

long long kadane(const std::vector<long long>& a) {
    long long ending = a.front(), best = ending;
    for (std::size_t i = 1; i < a.size(); ++i) {
        ending = a[i] + std::max(0LL, ending);
        best = std::max(best, ending);
    }
    return best;
}`),
  algorithm("first_true", "Первое true в [l, r) или r, предикат монотонный", "поиск", "O(log(r − l)) вызовов", `
#include <numeric>

template <class Predicate>
long long first_true(long long l, long long r, Predicate ok) {
    while (l < r) {
        const auto mid = std::midpoint(l, r);
        if (ok(mid)) r = mid;
        else l = mid + 1;
    }
    return l;
}`),
  algorithm("bfs", "Кратчайшие пути в невзвешенном графе, −1 для недостижимых", "графы", "O(n + m)", `
#include <queue>
#include <vector>

std::vector<int> bfs(const std::vector<std::vector<int>>& g, int s) {
    std::vector<int> dist(g.size(), -1);
    std::queue<int> q;
    dist[s] = 0;
    q.push(s);
    while (!q.empty()) {
        int v = q.front();
        q.pop();
        for (int to : g[v]) {
            if (dist[to] != -1) continue;
            dist[to] = dist[v] + 1;
            q.push(to);
        }
    }
    return dist;
}`),
  algorithm("bfs01", "Кратчайшие пути при весах рёбер 0 и 1", "графы", "O(n + m)", `
#include <deque>
#include <limits>
#include <utility>
#include <vector>

std::vector<int> bfs01(const std::vector<std::vector<std::pair<int, int>>>& g, int s) {
    std::vector<int> dist(g.size(), std::numeric_limits<int>::max());
    std::deque<std::pair<int, int>> q;
    q.emplace_back(0, s);
    dist[s] = 0;
    while (!q.empty()) {
        auto [d, v] = q.front();
        q.pop_front();
        if (d != dist[v]) continue;
        for (auto [to, w] : g[v]) {
            if (d + w >= dist[to]) continue;
            dist[to] = d + w;
            if (w) q.emplace_back(dist[to], to);
            else q.emplace_front(dist[to], to);
        }
    }
    return dist;
}`),
  algorithm("dijkstra", "Дейкстра для неотрицательных весов, LLONG_MAX означает недостижимость", "графы", "O((n + m) log(n + m))", `
#include <functional>
#include <limits>
#include <queue>
#include <utility>
#include <vector>

std::vector<long long> dijkstra(const std::vector<std::vector<std::pair<int, long long>>>& g, int s) {
    using State = std::pair<long long, int>;
    const auto inf = std::numeric_limits<long long>::max();
    std::vector<long long> dist(g.size(), inf);
    std::priority_queue<State, std::vector<State>, std::greater<State>> q;
    dist[s] = 0;
    q.emplace(0, s);
    while (!q.empty()) {
        auto [d, v] = q.top();
        q.pop();
        if (d != dist[v]) continue;
        for (auto [to, w] : g[v]) {
            if (w >= inf - d || d + w >= dist[to]) continue;
            dist[to] = d + w;
            q.emplace(dist[to], to);
        }
    }
    return dist;
}`),
  algorithm("toposort", "Топологическая сортировка, nullopt при цикле", "графы", "O(n + m)", `
#include <optional>
#include <queue>
#include <vector>

std::optional<std::vector<int>> toposort(const std::vector<std::vector<int>>& g) {
    std::vector<int> degree(g.size()), order;
    std::queue<int> q;
    for (const auto& edges : g)
        for (int to : edges) ++degree[to];
    for (int v = 0; v < static_cast<int>(g.size()); ++v)
        if (degree[v] == 0) q.push(v);
    while (!q.empty()) {
        int v = q.front();
        q.pop();
        order.push_back(v);
        for (int to : g[v])
            if (--degree[to] == 0) q.push(to);
    }
    if (order.size() != g.size()) return std::nullopt;
    return order;
}`),
  algorithm("lca", "LCA в дереве: двоичные подъёмы и расстояние в рёбрах", "графы", "O(n log n) подготовка, O(log n) запрос", `
#include <bit>
#include <utility>
#include <vector>

struct LCA {
    std::vector<int> depth;
    std::vector<std::vector<int>> up;
    LCA(const std::vector<std::vector<int>>& tree, int root) : depth(tree.size(), -1) {
        up.assign(std::bit_width(static_cast<unsigned>(tree.size())), std::vector<int>(tree.size(), root));
        std::vector<int> queue{root};
        depth[root] = 0;
        for (std::size_t i = 0; i < queue.size(); ++i) {
            int v = queue[i];
            for (int to : tree[v]) {
                if (depth[to] != -1) continue;
                depth[to] = depth[v] + 1;
                up[0][to] = v;
                queue.push_back(to);
            }
        }
        for (std::size_t k = 1; k < up.size(); ++k)
            for (std::size_t v = 0; v < tree.size(); ++v) up[k][v] = up[k - 1][up[k - 1][v]];
    }
    int get(int a, int b) const {
        if (depth[a] < depth[b]) std::swap(a, b);
        int diff = depth[a] - depth[b];
        for (std::size_t k = 0; diff; ++k, diff >>= 1)
            if (diff & 1) a = up[k][a];
        if (a == b) return a;
        for (std::size_t k = up.size(); k-- > 0;)
            if (up[k][a] != up[k][b]) {
                a = up[k][a];
                b = up[k][b];
            }
        return up[0][a];
    }
    int distance(int a, int b) const { return depth[a] + depth[b] - 2 * depth[get(a, b)]; }
};`),
  algorithm("prefix_function", "Префикс-функция КМП", "строки", "O(n)", `
#include <string_view>
#include <vector>

std::vector<int> prefix_function(std::string_view s) {
    std::vector<int> p(s.size());
    for (int i = 1; i < static_cast<int>(s.size()); ++i) {
        int j = p[i - 1];
        while (j && s[i] != s[j]) j = p[j - 1];
        p[i] = j + (s[i] == s[j]);
    }
    return p;
}`),
  algorithm("z_function", "Z-функция строки, z[0] = 0", "строки", "O(n)", `
#include <algorithm>
#include <string_view>
#include <vector>

std::vector<int> z_function(std::string_view s) {
    int n = static_cast<int>(s.size()), l = 0, r = 0;
    std::vector<int> z(n);
    for (int i = 1; i < n; ++i) {
        if (i < r) z[i] = std::min(r - i, z[i - l]);
        while (i + z[i] < n && s[z[i]] == s[i + z[i]]) ++z[i];
        if (i + z[i] > r) {
            l = i;
            r = i + z[i];
        }
    }
    return z;
}`),
  algorithm("manacher", "Радиусы нечётных и чётных палиндромов", "строки", "O(n)", `
#include <algorithm>
#include <string_view>
#include <utility>
#include <vector>

std::pair<std::vector<int>, std::vector<int>> manacher(std::string_view s) {
    const int n = static_cast<int>(s.size());
    std::vector<int> odd(n), even(n);
    for (int type = 0; type < 2; ++type) {
        auto& d = type ? even : odd;
        for (int i = 0, l = 0, r = -1; i < n; ++i) {
            int k = i > r ? 1 - type : std::min(d[l + r - i + type], r - i + 1);
            while (i - k - type >= 0 && i + k < n && s[i - k - type] == s[i + k]) ++k;
            d[i] = k;
            if (i + k - 1 > r) {
                l = i - k + 1 - type;
                r = i + k - 1;
            }
        }
    }
    return {std::move(odd), std::move(even)};
}`),
  algorithm("sieve", "Решето Эратосфена, флаги простоты от 0 до n", "математика", "O(n log log n)", `
#include <vector>

std::vector<bool> sieve(int n) {
    std::vector<bool> prime(static_cast<std::size_t>(n) + 1, true);
    prime[0] = false;
    if (n >= 1) prime[1] = false;
    for (int p = 2; p <= n / p; ++p)
        if (prime[p])
            for (long long x = 1LL * p * p; x <= n; x += p) prime[x] = false;
    return prime;
}`),
  algorithm("factorize", "Разложение положительного целого на простые множители", "математика", "O(√n)", `
#include <utility>
#include <vector>

std::vector<std::pair<long long, int>> factorize(long long n) {
    std::vector<std::pair<long long, int>> result;
    for (long long p = 2; p <= n / p; p += (p == 2 ? 1 : 2)) {
        int count = 0;
        while (n % p == 0) {
            n /= p;
            ++count;
        }
        if (count) result.emplace_back(p, count);
    }
    if (n > 1) result.emplace_back(n, 1);
    return result;
}`),
  algorithm("modpow", "Бинарное возведение в степень (0 < mod ≤ 3·10⁹)", "математика", "O(log exponent)", `
long long modpow(long long base, unsigned long long exponent, long long mod) {
    base %= mod;
    if (base < 0) base += mod;
    long long answer = 1 % mod;
    for (; exponent; exponent >>= 1) {
        if (exponent & 1) answer = answer * base % mod;
        base = base * base % mod;
    }
    return answer;
}`),
  algorithm("knapsack01", "Рюкзак 0/1: максимум при суммарном весе до capacity", "динамика", "O(n·capacity) время, O(capacity) память", `
#include <algorithm>
#include <utility>
#include <vector>

long long knapsack01(const std::vector<std::pair<int, long long>>& items, int capacity) {
    std::vector<long long> dp(capacity + 1);
    for (auto [weight, value] : items)
        for (int j = capacity; j >= weight; --j)
            dp[j] = std::max(dp[j], dp[j - weight] + value);
    return dp[capacity];
}`),
  algorithm("inversions", "Число строгих инверсий с сортировкой слиянием", "массивы", "O(n log n)", `
#include <vector>

long long inversions(std::vector<long long> a) {
    std::vector<long long> scratch(a.size());
    const auto solve = [&](auto&& self, int l, int r) -> long long {
        if (r - l <= 1) return 0;
        int mid = l + (r - l) / 2;
        long long count = self(self, l, mid) + self(self, mid, r);
        int i = l, j = mid;
        for (int k = l; k < r; ++k) {
            if (i < mid && (j == r || a[i] <= a[j])) scratch[k] = a[i++];
            else {
                scratch[k] = a[j++];
                count += mid - i;
            }
        }
        for (int k = l; k < r; ++k) a[k] = scratch[k];
        return count;
    };
    return solve(solve, 0, static_cast<int>(a.size()));
}`),
  algorithm("window_min", "Минимумы окон длины k, 1 ≤ k ≤ n", "массивы", "O(n)", `
#include <deque>
#include <vector>

std::vector<long long> window_min(const std::vector<long long>& a, int k) {
    std::deque<int> q;
    std::vector<long long> answer;
    for (int i = 0; i < static_cast<int>(a.size()); ++i) {
        while (!q.empty() && q.front() <= i - k) q.pop_front();
        while (!q.empty() && a[q.back()] >= a[i]) q.pop_back();
        q.push_back(i);
        if (i + 1 >= k) answer.push_back(a[q.front()]);
    }
    return answer;
}`),
  algorithm("kruskal", "Минимальный остовный лес: общий вес и выбранные рёбра (вес, u, v)", "графы", "O(m log m)", `
#include <algorithm>
#include <numeric>
#include <tuple>
#include <utility>
#include <vector>

using WeightedEdge = std::tuple<long long, int, int>;
std::pair<long long, std::vector<WeightedEdge>> kruskal(int n, std::vector<WeightedEdge> edges) {
    std::sort(edges.begin(), edges.end());
    std::vector<int> parent(n), size(n, 1);
    std::iota(parent.begin(), parent.end(), 0);
    const auto root = [&](int x) {
        while (x != parent[x]) {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        return x;
    };
    long long weight = 0;
    std::vector<WeightedEdge> forest;
    for (auto [w, u, v] : edges) {
        int a = root(u), b = root(v);
        if (a == b) continue;
        if (size[a] < size[b]) std::swap(a, b);
        parent[b] = a;
        size[a] += size[b];
        weight += w;
        forest.emplace_back(w, u, v);
    }
    return {weight, std::move(forest)};
}`),
  algorithm("scc", "Компоненты сильной связности без рекурсии, ID с 0", "графы", "O(n + m)", `
#include <utility>
#include <vector>

std::vector<int> scc(const std::vector<std::vector<int>>& g) {
    const int n = static_cast<int>(g.size());
    std::vector<std::vector<int>> rev(n);
    for (int v = 0; v < n; ++v)
        for (int to : g[v]) rev[to].push_back(v);
    std::vector<bool> used(n);
    std::vector<int> order;
    for (int s = 0; s < n; ++s) {
        if (used[s]) continue;
        used[s] = true;
        std::vector<std::pair<int, std::size_t>> stack{{s, 0}};
        while (!stack.empty()) {
            auto& [v, i] = stack.back();
            if (i == g[v].size()) {
                order.push_back(v);
                stack.pop_back();
            } else {
                int to = g[v][i++];
                if (!used[to]) {
                    used[to] = true;
                    stack.emplace_back(to, 0);
                }
            }
        }
    }
    std::vector<int> comp(n, -1);
    int id = 0;
    for (auto it = order.rbegin(); it != order.rend(); ++it) {
        if (comp[*it] != -1) continue;
        std::vector<int> stack{*it};
        comp[*it] = id;
        while (!stack.empty()) {
            int v = stack.back();
            stack.pop_back();
            for (int to : rev[v]) if (comp[to] == -1) {
                comp[to] = id;
                stack.push_back(to);
            }
        }
        ++id;
    }
    return comp;
}`),
  algorithm("mex", "MEX массива с целыми значениями", "массивы", "O(n)", `
#include <vector>

int mex(const std::vector<int>& a) {
    const int n = static_cast<int>(a.size());
    std::vector<bool> seen(n + 1);
    for (int x : a) if (0 <= x && x <= n) seen[x] = true;
    int answer = 0;
    while (seen[answer]) ++answer;
    return answer;
}`),
  algorithm("floor_div", "Целочисленное округление вниз при положительном делителе", "математика", "O(1)", `
long long floor_div(long long a, long long b) {
    return a / b - (a % b < 0);
}`),
  algorithm("print_i128", "Печать __int128 в GCC/Clang, включая минимум типа", "ввод", "O(число цифр)", `
#include <algorithm>
#include <string>

std::string i128_text(__int128 x) {
    if (x == 0) return "0";
    const bool negative = x < 0;
    auto magnitude = negative ? static_cast<unsigned __int128>(-(x + 1)) + 1
                              : static_cast<unsigned __int128>(x);
    std::string result;
    while (magnitude) {
        result.push_back(static_cast<char>('0' + magnitude % 10));
        magnitude /= 10;
    }
    if (negative) result.push_back('-');
    std::reverse(result.begin(), result.end());
    return result;
}`),
  algorithm("gen_array", "Файл генератора: n, затем массив. Измените границы под условие задачи", "тесты", "O(n)", `
#include <iostream>
#include <random>
#include <string>

int main(int argc, char** argv) {
    const auto seed = argc > 1 ? std::stoull(argv[1]) : 1;
    std::mt19937_64 rng(seed);
    constexpr int max_n = 20, lo = -100, hi = 100;
    const int shape = static_cast<int>(seed % 5);
    const int n = shape == 0 ? 1 : shape == 1 ? max_n : std::uniform_int_distribution<int>(1, max_n)(rng);
    std::uniform_int_distribution<int> sample(lo, hi);
    std::cout << n << '\\n';
    for (int i = 0; i < n; ++i) {
        const int x = shape == 2 ? lo : shape == 3 ? hi : sample(rng);
        std::cout << x << (i + 1 == n ? '\\n' : ' ');
    }
}`),
];

export const pythonAlgorithms = [
  algorithm("dsu", "Система непересекающихся множеств с индексами с 0", "структуры", "O(α(n)) на операцию", `
class DSU:
    def __init__(self, n):
        self.parent = list(range(n))
        self.size = [1] * n

    def find(self, x):
        while x != self.parent[x]:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def unite(self, a, b):
        a, b = self.find(a), self.find(b)
        if a == b:
            return False
        if self.size[a] < self.size[b]:
            a, b = b, a
        self.parent[b] = a
        self.size[a] += self.size[b]
        return True`),
  algorithm("fenwick", "Фенвик: добавить в точку, сумма на [l, r)", "структуры", "O(log n) на операцию", `
class Fenwick:
    def __init__(self, n):
        self.bit = [0] * (n + 1)

    def add(self, i, delta):
        i += 1
        while i < len(self.bit):
            self.bit[i] += delta
            i += i & -i

    def prefix(self, r):
        result = 0
        while r > 0:
            result += self.bit[r]
            r -= r & -r
        return result

    def sum(self, l, r):
        return self.prefix(r) - self.prefix(l)`),
  algorithm("segsum", "Дерево отрезков: присваивание и сумма на [l, r)", "структуры", "O(n) построение, O(log n) запрос", `
class SegSum:
    def __init__(self, a):
        self.n = 1 << max(0, len(a) - 1).bit_length()
        self.tree = [0] * (2 * self.n)
        self.tree[self.n:self.n + len(a)] = a
        for i in range(self.n - 1, 0, -1):
            self.tree[i] = self.tree[2 * i] + self.tree[2 * i + 1]

    def set(self, i, x):
        i += self.n
        self.tree[i] = x
        while i > 1:
            i //= 2
            self.tree[i] = self.tree[2 * i] + self.tree[2 * i + 1]

    def sum(self, l, r):
        l += self.n
        r += self.n
        answer = 0
        while l < r:
            if l & 1:
                answer += self.tree[l]
                l += 1
            if r & 1:
                r -= 1
                answer += self.tree[r]
            l //= 2
            r //= 2
        return answer`),
  algorithm("sparsemin", "Разреженная таблица для минимума на непустом [l, r)", "структуры", "O(n log n) память и подготовка, O(1) запрос", `
class SparseMin:
    def __init__(self, a):
        self.table = [list(a)]
        length = 2
        while length <= len(a):
            prev = self.table[-1]
            self.table.append([min(prev[i], prev[i + length // 2])
                               for i in range(len(a) - length + 1)])
            length *= 2

    def min(self, l, r):
        k = (r - l).bit_length() - 1
        return min(self.table[k][l], self.table[k][r - (1 << k)])`),
  algorithm("prefix_sum", "Префиксные суммы: сумма [l, r) равна p[r] − p[l]", "массивы", "O(n)", `
from itertools import accumulate

def prefix_sum(a):
    return list(accumulate(a, initial=0))`),
  algorithm("prefix_2d", "Двумерные префиксы для прямоугольной матрицы", "массивы", "O(nm) подготовка, O(1) прямоугольник", `
class Prefix2D:
    def __init__(self, a):
        n, m = len(a), len(a[0]) if a else 0
        self.p = p = [[0] * (m + 1) for _ in range(n + 1)]
        for i in range(n):
            for j in range(m):
                p[i + 1][j + 1] = a[i][j] + p[i][j + 1] + p[i + 1][j] - p[i][j]

    def sum(self, top, left, bottom, right):
        p = self.p
        return p[bottom][right] - p[top][right] - p[bottom][left] + p[top][left]`),
  algorithm("compress", "Сжатие координат в ранги с 0", "массивы", "O(n log n)", `
def compress(a):
    rank = {x: i for i, x in enumerate(sorted(set(a)))}
    return [rank[x] for x in a]`),
  algorithm("lis", "Длина строго возрастающей подпоследовательности", "динамика", "O(n log n)", `
from bisect import bisect_left

def lis(a):
    tails = []
    for x in a:
        i = bisect_left(tails, x)
        if i == len(tails):
            tails.append(x)
        else:
            tails[i] = x
    return len(tails)`),
  algorithm("kadane", "Максимальная сумма непустого подотрезка", "массивы", "O(n)", `
def kadane(a):
    it = iter(a)
    ending = best = next(it)
    for x in it:
        ending = x + max(0, ending)
        best = max(best, ending)
    return best`),
  algorithm("first_true", "Первое true в [l, r) или r, предикат монотонный", "поиск", "O(log(r − l)) вызовов", `
def first_true(l, r, ok):
    while l < r:
        mid = (l + r) // 2
        if ok(mid):
            r = mid
        else:
            l = mid + 1
    return l`),
  algorithm("bfs", "Кратчайшие пути в невзвешенном графе, −1 для недостижимых", "графы", "O(n + m)", `
from collections import deque

def bfs(g, start):
    dist = [-1] * len(g)
    dist[start] = 0
    q = deque([start])
    while q:
        v = q.popleft()
        for to in g[v]:
            if dist[to] == -1:
                dist[to] = dist[v] + 1
                q.append(to)
    return dist`),
  algorithm("bfs01", "Кратчайшие пути при весах рёбер 0 и 1", "графы", "O(n + m)", `
from collections import deque
from math import inf

def bfs01(g, start):
    dist = [inf] * len(g)
    dist[start] = 0
    q = deque([(0, start)])
    while q:
        d, v = q.popleft()
        if d != dist[v]:
            continue
        for to, w in g[v]:
            if d + w < dist[to]:
                dist[to] = d + w
                if w:
                    q.append((dist[to], to))
                else:
                    q.appendleft((dist[to], to))
    return dist`),
  algorithm("dijkstra", "Дейкстра для неотрицательных весов, inf означает недостижимость", "графы", "O((n + m) log(n + m))", `
from heapq import heappop, heappush
from math import inf

def dijkstra(g, start):
    dist = [inf] * len(g)
    dist[start] = 0
    q = [(0, start)]
    while q:
        d, v = heappop(q)
        if d != dist[v]:
            continue
        for to, w in g[v]:
            if d + w < dist[to]:
                dist[to] = d + w
                heappush(q, (dist[to], to))
    return dist`),
  algorithm("toposort", "Топологическая сортировка, None при цикле", "графы", "O(n + m)", `
from collections import deque

def toposort(g):
    degree = [0] * len(g)
    for edges in g:
        for to in edges:
            degree[to] += 1
    q = deque(v for v, d in enumerate(degree) if d == 0)
    order = []
    while q:
        v = q.popleft()
        order.append(v)
        for to in g[v]:
            degree[to] -= 1
            if degree[to] == 0:
                q.append(to)
    return order if len(order) == len(g) else None`),
  algorithm("lca", "LCA в дереве: двоичные подъёмы и расстояние в рёбрах", "графы", "O(n log n) подготовка, O(log n) запрос", `
class LCA:
    def __init__(self, tree, root=0):
        self.depth = depth = [-1] * len(tree)
        parent = [root] * len(tree)
        depth[root] = 0
        queue = [root]
        for v in queue:
            for to in tree[v]:
                if depth[to] == -1:
                    depth[to] = depth[v] + 1
                    parent[to] = v
                    queue.append(to)
        self.up = up = [parent]
        for _ in range(len(tree).bit_length() - 1):
            p = up[-1]
            up.append([p[p[v]] for v in range(len(tree))])

    def get(self, a, b):
        if self.depth[a] < self.depth[b]:
            a, b = b, a
        diff = self.depth[a] - self.depth[b]
        for k in range(diff.bit_length()):
            if diff >> k & 1:
                a = self.up[k][a]
        if a == b:
            return a
        for p in reversed(self.up):
            if p[a] != p[b]:
                a, b = p[a], p[b]
        return self.up[0][a]

    def distance(self, a, b):
        return self.depth[a] + self.depth[b] - 2 * self.depth[self.get(a, b)]`),
  algorithm("prefix_function", "Префикс-функция КМП", "строки", "O(n)", `
def prefix_function(s):
    p = [0] * len(s)
    for i in range(1, len(s)):
        j = p[i - 1]
        while j and s[i] != s[j]:
            j = p[j - 1]
        p[i] = j + (s[i] == s[j])
    return p`),
  algorithm("z_function", "Z-функция строки, z[0] = 0", "строки", "O(n)", `
def z_function(s):
    z = [0] * len(s)
    l = r = 0
    for i in range(1, len(s)):
        if i < r:
            z[i] = min(r - i, z[i - l])
        while i + z[i] < len(s) and s[z[i]] == s[i + z[i]]:
            z[i] += 1
        if i + z[i] > r:
            l, r = i, i + z[i]
    return z`),
  algorithm("sieve", "Решето Эратосфена, флаги простоты от 0 до n", "математика", "O(n log log n)", `
from math import isqrt

def sieve(n):
    prime = bytearray(b"\\x01") * (n + 1)
    prime[0] = 0
    if n:
        prime[1] = 0
    for p in range(2, isqrt(n) + 1):
        if prime[p]:
            prime[p*p:n+1:p] = bytes((n - p*p) // p + 1)
    return prime`),
  algorithm("factorize", "Разложение положительного целого на простые множители", "математика", "O(√n)", `
def factorize(n):
    factors = []
    p = 2
    while p * p <= n:
        count = 0
        while n % p == 0:
            n //= p
            count += 1
        if count:
            factors.append((p, count))
        p += 1 if p == 2 else 2
    if n > 1:
        factors.append((n, 1))
    return factors`),
  algorithm("knapsack01", "Рюкзак 0/1: максимум при суммарном весе до capacity", "динамика", "O(n·capacity) время, O(capacity) память", `
def knapsack01(items, capacity):
    dp = [0] * (capacity + 1)
    for weight, value in items:
        for j in range(capacity, weight - 1, -1):
            dp[j] = max(dp[j], dp[j - weight] + value)
    return dp[capacity]`),
  algorithm("window_min", "Минимумы окон длины k, 1 ≤ k ≤ n", "массивы", "O(n)", `
from collections import deque

def window_min(a, k):
    q = deque()
    answer = []
    for i, x in enumerate(a):
        while q and q[0] <= i - k:
            q.popleft()
        while q and a[q[-1]] >= x:
            q.pop()
        q.append(i)
        if i + 1 >= k:
            answer.append(a[q[0]])
    return answer`),
  algorithm("kruskal", "Минимальный остовный лес: общий вес и рёбра (вес, u, v)", "графы", "O(m log m)", `
def kruskal(n, edges):
    parent, size = list(range(n)), [1] * n

    def root(x):
        while x != parent[x]:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    total = 0
    forest = []
    for w, u, v in sorted(edges):
        a, b = root(u), root(v)
        if a == b:
            continue
        if size[a] < size[b]:
            a, b = b, a
        parent[b] = a
        size[a] += size[b]
        total += w
        forest.append((w, u, v))
    return total, forest`),
  algorithm("scc", "Компоненты сильной связности без рекурсии, ID с 0", "графы", "O(n + m)", `
def scc(g):
    n = len(g)
    rev = [[] for _ in g]
    for v, edges in enumerate(g):
        for to in edges:
            rev[to].append(v)
    used = [False] * n
    order = []
    for s in range(n):
        if used[s]:
            continue
        used[s] = True
        stack = [(s, iter(g[s]))]
        while stack:
            v, edges = stack[-1]
            to = next(edges, None)
            if to is None:
                order.append(v)
                stack.pop()
            elif not used[to]:
                used[to] = True
                stack.append((to, iter(g[to])))
    comp = [-1] * n
    component = 0
    for s in reversed(order):
        if comp[s] != -1:
            continue
        stack = [s]
        comp[s] = component
        for v in stack:
            for to in rev[v]:
                if comp[to] == -1:
                    comp[to] = component
                    stack.append(to)
        component += 1
    return comp`),
  algorithm("mex", "MEX массива с целыми значениями", "массивы", "O(n)", `
def mex(a):
    present = set(a)
    answer = 0
    while answer in present:
        answer += 1
    return answer`),
  algorithm("ceil_div", "Целочисленное округление вверх при b > 0", "математика", "O(1)", `
def ceil_div(a, b):
    return -(-a // b)`),
  algorithm("readints", "Поток целых из stdin с разбором по строкам", "ввод", "O(размер входа), память O(длина строки)", `
import sys

def readints():
    for line in sys.stdin.buffer:
        yield from map(int, line.split())`),
  algorithm("gen_array", "Файл генератора: n, затем массив. Измените границы под условие задачи", "тесты", "O(n)", `
import random
import sys

def generate_array(seed):
    rng = random.Random(seed)
    max_n, lo, hi = 20, -100, 100
    shape = seed % 5
    n = 1 if shape == 0 else max_n if shape == 1 else rng.randint(1, max_n)
    values = [lo if shape == 2 else hi if shape == 3 else rng.randint(lo, hi) for _ in range(n)]
    return n, values

if __name__ == "__main__":
    n, values = generate_array(int(sys.argv[1]) if len(sys.argv) > 1 else 1)
    print(n)
    print(*values)`),
];
