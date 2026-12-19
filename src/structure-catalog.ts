import type { Language } from "./model";
import { aggregates, idempotent, maxSums, rangeFields } from "./structure-range";
import type { Aggregate, Edit, Order, RangeMethod, RangeNeeds, Search } from "./structure-range";
import { arrayCode, matrixRowsCode, operationMethod, shapeQueries, treeCode } from "./structure-tree";
import type { RangeOperation } from "./structure-tree";
import { dsuCode, matrixCode, multisetCode, treapCode, trieCode, waveletCode } from "./structure-other";
import { graphFeatures, staticGraphCode } from "./structure-graph";
import type { GraphProfile } from "./structure-graph";
import { structureExample } from "./structure-example";

type Operation = RangeOperation & { label: string; parameters: string };
type Group = { title: string; operations: Operation[] };
type Family = {
  label: string;
  contract: string;
  preset: string[];
  groups: Group[];
};
const quantity: Record<Aggregate, string> = {
  sum: "Сумма", min: "Минимум", max: "Максимум", gcd: "НОД", xor: "XOR", and: "AND", or: "OR",
  max_prefix: "Максимальная сумма префикса",
  max_suffix: "Максимальная сумма суффикса",
  max_subarray: "Максимальная сумма подотрезка",
};
const op = (id: string, label: string, parameters = "", scope?: string, edit?: Edit): Operation =>
  ({ id, label, parameters, scope, edit });
const group = (title: string, ...operations: Operation[]): Group => ({ title, operations });
const stats = (title: string, scope: string, parameters: string): Group => group(title, ...aggregates.map(aggregate => ({
  id: scope === "range" ? aggregate : scope + "_" + aggregate,
  label: quantity[aggregate], parameters, scope, aggregate,
})));
const arrayEdits = group("Изменения",
  op("set", "Присвоить элемент", "i, x", undefined, "set"),
  op("add", "Прибавить к элементу", "i, x", undefined, "add"),
  op("range_add", "Прибавить на отрезке", "l, r, x", undefined, "range_add"),
  op("range_set", "Присвоить на отрезке", "l, r, x", undefined, "range_set"),
  op("range_xor", "XOR на отрезке", "l, r, x", undefined, "range_xor"),
  op("range_and", "AND на отрезке", "l, r, x", undefined, "range_and"),
  op("range_or", "OR на отрезке", "l, r, x", undefined, "range_or"));
const treeEdits = (scope: "path" | "subtree" | "rooted", title: string, parameters: string) => group(title,
  op(scope + "_add", "Прибавить", parameters, scope, "range_add"),
  op(scope + "_set", "Присвоить", parameters, scope, "range_set"),
  op(scope + "_flip", "Применить XOR", parameters, scope, "range_xor"),
  op(scope + "_and_update", "Применить AND", parameters, scope, "range_and"),
  op(scope + "_or_update", "Применить OR", parameters, scope, "range_or"));

export const families = {
  array: {
    label: "Массив",
    contract: "Индексы с 0. Отрезок [l, r), префикс [0, r), суффикс [l, n).",
    preset: ["range_add", "prefix_min"],
    groups: [
      arrayEdits, stats("Отрезок", "range", "l, r"), stats("Префикс", "prefix", "r"), stats("Суффикс", "suffix", "l"),
      group("Максимальная сумма", ...maxSums.map(aggregate => ({ id: aggregate, label: quantity[aggregate],
        parameters: "l, r", scope: "range", aggregate }))),
      group("Поиск",
        op("get", "Значение элемента", "i"),
        op("first_ge", "Первый элемент ≥ x начиная с l", "l, x"),
        op("first_le", "Первый элемент ≤ x начиная с l", "l, x"),
        op("kth_prefix", "Первый префикс с суммой > k", "k"),
        op("kth", "k-й на отрезке по значению", "l, r, k"),
        op("count_le", "Количество ≤ x на отрезке", "l, r, x"),
        op("count_eq", "Количество равных x на отрезке", "l, r, x")),
    ],
  },
  tree: {
    label: "Дерево",
    contract: "Связное неориентированное дерево. Вершины с 0. Веса заданы для вершин. Путь включает оба конца.",
    preset: ["set_vertex", "path_sum", "subtree_sum", "lca"],
    groups: [
      group("Вершина", op("get_vertex", "Значение", "u"), op("set_vertex", "Присвоить", "u, x", "vertex", "set"),
        op("add_vertex", "Прибавить", "u, x", "vertex", "add")),
      stats("Запрос на пути", "path", "u, v"), stats("Запрос в поддереве", "subtree", "u"),
      group("Максимальная сумма по пути от u до v", ...maxSums.map(aggregate => ({ id: "path_" + aggregate,
        label: quantity[aggregate], parameters: "u, v", scope: "path", aggregate }))),
      treeEdits("path", "Изменение на пути", "u, v, x"), treeEdits("subtree", "Изменение в поддереве", "u, x"),
      group("Навигация", op("lca", "Общий предок", "u, v"), op("distance", "Расстояние в рёбрах", "u, v"),
        op("ancestor", "Подняться на k рёбер", "u, k"), op("kth_path", "k-я вершина от u до v", "u, v, k"),
        op("parent_of", "Родитель", "u"), op("depth_of", "Глубина", "u"), op("subtree_size", "Размер поддерева", "u"),
        op("is_ancestor", "u — предок v", "u, v"), op("on_path", "x лежит на пути", "u, v, x"),
        op("path_vertices", "Вершины пути по порядку", "u, v")),
      group("Диаметр", op("diameter_length", "Длина диаметра"), op("diameter_endpoints", "Концы диаметра"),
        op("eccentricity", "Расстояние до самой дальней вершины", "u")),
      group("Навигация с другим корнем", op("lca_root", "Общий предок", "u, v, root"),
        op("subtree_size_root", "Размер поддерева", "u, root")),
      stats("Поддерево с другим корнем", "rooted", "u, root"),
      treeEdits("rooted", "Изменение поддерева с другим корнем", "u, root, x"),
    ],
  },
  matrix: {
    label: "Матрица",
    contract: "Строки и столбцы с 0. Прямоугольник [x1, x2) × [y1, y2). Все строки одной длины.",
    preset: ["add", "sum"],
    groups: [
      group("Ячейка", op("get", "Значение", "x, y"), op("set", "Присвоить", "x, y, v"),
        op("add", "Прибавить", "x, y, v")),
      group("Прямоугольник", op("sum", "Сумма", "x1, y1, x2, y2"),
        op("min", "Минимум", "x1, y1, x2, y2"), op("max", "Максимум", "x1, y1, x2, y2"),
        op("rect_add", "Прибавить", "x1, y1, x2, y2, v"), op("rect_set", "Присвоить", "x1, y1, x2, y2, v")),
    ],
  },
  graph: {
    label: "Граф",
    contract: "Вершины с 0. Профиль задаёт формат и допустимые операции.",
    preset: ["unite", "same", "size"],
    groups: [
      group("Компоненты", op("unite", "Добавить ребро", "u, v"), op("same", "Связаны ли вершины", "u, v"),
        op("size", "Размер компоненты", "u"), op("components", "Число компонент")),
      group("История", op("snapshot", "Сохранить состояние"), op("rollback", "Откатиться к снимку", "snapshot")),
    ],
  },
  multiset: {
    label: "Мультимножество",
    contract: "Целые ключи. Повторы учитываются. k-й элемент отсчитывается с 0.",
    preset: ["insert", "erase", "kth", "rank"],
    groups: [
      group("Изменения", op("insert", "Добавить", "x, amount=1"), op("erase", "Удалить", "x, amount=1")),
      group("Запросы", op("count", "Кратность значения", "x"), op("size", "Размер"),
        op("rank", "Количество ключей < x", "x"), op("count_range", "Количество в диапазоне [low, high)", "low, high"),
        op("kth", "k-й по порядку", "k")),
    ],
  },
  trie: {
    label: "Словарь строк",
    contract: "Словарь учитывает дубликаты. Пустой префикс охватывает все слова.",
    preset: ["insert", "count_prefix"],
    groups: [
      group("Изменения", op("insert", "Добавить строку", "word"), op("erase", "Удалить одну строку", "word")),
      group("Запросы", op("count", "Кратность строки", "word"), op("contains", "Есть ли строка", "word"),
        op("count_prefix", "Число строк с префиксом", "prefix"), op("starts_with", "Есть ли такой префикс", "prefix")),
    ],
  },
} satisfies Record<string, Family>;

export type StructureFamily = keyof typeof families;
const shortest = group("Кратчайшие пути", op("from_source", "Рассчитать от вершины", "source"),
  op("from_sources", "Рассчитать от нескольких вершин", "sources"),
  op("distance_to", "Расстояние до вершины", "v"), op("reachable", "Достижимость", "v"), op("path_to", "Восстановить путь", "v"));
const undirected = [
  group("Компоненты", op("connected", "Связаны ли вершины", "u, v"), op("component_id", "Номер компоненты", "u"),
    op("component_size", "Размер компоненты", "u"), op("component_count", "Число компонент"),
    op("is_bipartite", "Двудольность")),
  group("Удаление одного ребра или вершины", op("is_bridge", "Является ли ребро мостом", "edge_id"),
    op("bridge_ids", "Список мостов"), op("is_articulation", "Является ли вершина точкой сочленения", "u"),
    op("articulation_points", "Список точек сочленения")),
  shortest,
];
const directed = [
  group("Сильная связность", op("scc_id", "Номер сильной компоненты", "u"),
    op("same_scc", "В одной сильной компоненте", "u, v"), op("scc_size", "Размер сильной компоненты", "u"),
    op("scc_count", "Число сильных компонент")),
  group("Порядок и циклы", op("is_dag", "Нет ли циклов"), op("topological_order", "Топологический порядок")),
  shortest,
];
const weighted = [
  shortest,
  group("Минимальный остовный лес", op("mst_weight", "Суммарный вес"), op("mst_edges", "Рёбра остова"),
    op("mst_components", "Число компонент")),
];
const graphOptions: Record<GraphProfile, { groups: Group[]; preset: string[] }> = {
  online: families.graph,
  undirected: { groups: undirected, preset: ["connected", "component_size", "is_bridge"] },
  directed: { groups: directed, preset: ["same_scc", "is_dag", "topological_order"] },
  binary: { groups: [shortest], preset: ["from_source", "distance_to", "path_to"] },
  weighted: { groups: weighted, preset: ["from_source", "distance_to", "path_to"] },
};

export const structureOptions = (family: StructureFamily, profile: GraphProfile) =>
  family === "graph" ? graphOptions[profile] : families[family];

type Cost = { text: string; order: number };
const cost = (text: string, order: number): Cost => ({ text, order });
const constant = cost("O(1)", 0);
const log = cost("O(log n)", 2);
const linear = cost("O(n)", 5);
const sorting = cost("O(n log n)", 6);
const logSquared = cost("O(log² n)", 3);
const root = cost("O(√n)", 4);
const rootLog = cost("O(√n log n)", 4.5);
type ResultRow = { id: string; label: string; signature: string; cost: string };
export type StructurePlan = {
  id: string;
  title: string;
  typeName: string;
  build: string;
  memory: string;
  note: string;
  why: string;
  example: string;
  rows: ResultRow[];
  code: () => string;
};
type RankedPlan = StructurePlan & { weight: number[] };

function byCost(a: RankedPlan, b: RankedPlan) {
  return a.weight[0] - b.weight[0] || a.weight[1] - b.weight[1] || a.weight[2] - b.weight[2] || a.weight[3] - b.weight[3];
}

export function structurePlans(family: StructureFamily, language: Language, ids: ReadonlySet<string>,
  profile: GraphProfile = "online"): StructurePlan[] {
  const operations = structureOptions(family, profile).groups.flatMap(group => group.operations).filter(op => ids.has(op.id));
  if (!operations.length) return [];
  const selected = new Set(operations.map(op => op.id));
  if (family === "graph" && profile !== "online" &&
      graphFeatures.shortest.some(id => selected.has(id)) && !selected.has("from_source") && !selected.has("from_sources")) {
    // The calculation is part of the public workflow and its cost must stay visible.
    operations.splice(operations.findIndex(op => graphFeatures.shortest.includes(op.id)), 0, shortest.operations[0]);
    selected.add("from_source");
  }
  const has = (id: string) => selected.has(id);
  const plans: RankedPlan[] = [];
  const add = (id: string, title: string, typeName: string, constructor: string, build: Cost, memory: Cost, why: string,
    time: (op: Operation) => Cost, code: () => string, note = "") => {
    const costs = operations.map(time);
    plans.push({
      id, title, typeName, build: build.text, memory: memory.text, note, why, code,
      example: structureExample(family, language, profile, operations, typeName, constructor),
      rows: operations.map((op, i) => ({
        id: op.id, label: op.label, signature: operationMethod(op.id) + "(" + op.parameters + ")", cost: costs[i].text,
      })),
      weight: [Math.max(...costs.map(c => c.order)), costs.reduce((sum, c) => sum + c.order, 0), build.order, memory.order],
    });
  };
  if (family === "array" || family === "tree") {
    const tree = family === "tree";
    const needs: RangeNeeds = {
      aggregates: [...new Set(operations.flatMap(op => op.aggregate ? [op.aggregate] : []))],
      edits: new Set(operations.flatMap(op => op.edit ? [op.edit] : [])),
      get: has(tree ? "get_vertex" : "get"),
      searches: new Set((["first_ge", "first_le", "kth_prefix"] as Search[]).filter(has)),
      order: new Set((["kth", "count_le", "count_eq"] as Order[]).filter(has)),
    };
    const { edits, searches, order } = needs;
    const bitwise = edits.has("range_xor") || edits.has("range_and") || edits.has("range_or");
    const rangeEdits = edits.has("range_set") || edits.has("range_add") || bitwise;
    const path = operations.some(op => op.scope === "path");
    const rooted = operations.some(op => op.scope === "rooted");
    const ordered = needs.aggregates.some(a => maxSums.some(field => field === a));
    const shape = tree && shapeQueries.some(has);
    const topology = tree && !needs.aggregates.length && !edits.size && !needs.get;
    const typeName = tree ? "ContestTree" : "ContestArray";
    const constructor = tree ? (topology ? "graph, 0" : "graph, values, 0") : "values";
    const extra = (has("kth_prefix")
      ? " Для kth_prefix(k) значения должны оставаться неотрицательными. Результат −1 означает, что префикс не найден."
      : "") + (has("kth") ? " У k-го элемента нумерация с 0." : "") +
      (tree && (has("ancestor") || has("kth_path")) ? " k отсчитывается с 0. Если k выходит за границы, метод возвращает −1." : "") +
      (tree && has("path_vertices") ? " Для path_vertices k — число вершин в результате." : "") +
      (ordered ? " Пустой подотрезок, префикс или суффикс допустим. Если все числа отрицательны, результат 0." : "") +
      (shape ? " Диаметр и расстояния считаются в рёбрах." : "");
    const treeWhy = (path
      ? "HLD разбивает путь на O(log n) отрезков. "
      : tree && !topology ? "Поддерево в порядке обхода занимает один отрезок. " : "") +
      (rooted ? "При другом корне поддерево задаётся одним отрезком или дополнением поддерева, то есть не более чем двумя отрезками. " : "") +
      (shape ? "Два обхода находят диаметр. Самая дальняя от вершины точка находится на одном из его концов. " : "") +
      (has("path_vertices") ? "Чтобы вывести путь по порядку, поднимаемся от обоих концов до их встречи. " : "");
    function addRange(method: RangeMethod | null, title: string, init: Cost, cells: Cost, note: string) {
      add(method ?? "hld", tree && method ? (path ? "HLD + " : "Нумерация поддеревьев + ") + title : title,
        typeName, constructor, init, cells, treeWhy + note,
        op => {
          if (shapeQueries.includes(op.id) || ["parent_of","depth_of","subtree_size","is_ancestor"].includes(op.id)) return constant;
          if (op.id === "path_vertices") return cost("O(k)", 5);
          if (!method || ["lca","distance","ancestor","kth_path","on_path","lca_root","subtree_size_root"].includes(op.id)) return log;
          if (method === "scan") {
            if (op.id === "kth") return language === "cpp" ? cost("O(k) в среднем", 5) : cost("O(k log k)", 6);
            if (!op.aggregate && !op.scope && (op.id === "get" || op.edit === "set" || op.edit === "add")) return constant;
            if (op.scope === "vertex" || op.id === "get_vertex") return constant;
            return tree ? linear : cost("O(k)", 5);
          }
          if (method === "blocks") {
            if (op.id === "get") return constant;
            if (op.id === "kth") return language === "cpp" ? cost("O(64·√n log n)", 4.9) : cost("O(√n log n · log W)", 4.9);
            return op.aggregate ? root : rootLog;
          }
          if (op.scope === "path") return method === "static" || method === "disjoint" ? log : logSquared;
          if (op.scope === "rooted") return log;
          if (method === "static" || method === "disjoint" || (op.id === "get" || op.id === "get_vertex") &&
              (method === "segment" || method === "fenwick" && !edits.has("range_add"))) return constant;
          return log;
        },
        () => tree ? treeCode(language, method, needs, operations) : arrayCode(language, method!, needs, operations), extra.trim());
    }
    if (topology) {
      addRange(null, "Декомпозиция на тяжёлые пути", linear, linear,
        "Храним родителя, глубину, размер поддерева и позиции вершин в цепях. Запросы вверх перескакивают через целые цепи. Построение итеративное.");
    } else {
      const fields = rangeFields("lazy", needs);
      if (!edits.size && !searches.size && !order.size && !ordered && needs.aggregates.length) {
        const sparse = needs.aggregates.some(idempotent);
        const mixed = sparse && needs.aggregates.some(a => !idempotent(a));
        addRange("static", mixed ? "Разреженные таблицы и префиксы" : sparse ? "Разреженные таблицы" : "Префиксные агрегаты",
          sparse ? sorting : linear, sparse ? sorting : linear, "Для массива или весов без изменений. Запросы используют готовые агрегаты.");
      }
      if (!edits.size && !searches.size && !order.size && ordered)
        addRange("disjoint", "разреженная таблица на непересекающихся отрезках", sorting, sorting,
          "Для неизменных значений. Хранит агрегаты от границ блоков к середине, поэтому отрезок собирается из двух частей за O(1).");
      if (!order.size && !searches.size && !edits.has("range_set") && !bitwise &&
          needs.aggregates.every(a => a === "sum") && needs.aggregates.length) {
        addRange("fenwick", edits.has("range_add") ? "два дерева Фенвика" : "дерево Фенвика",
          linear, linear, "Линейное построение. Хранит сумму и использует меньше памяти, чем дерево отрезков.");
      }
      if (!order.size && !searches.size && edits.has("range_add") && !edits.has("range_set") && !bitwise) {
        if (!needs.aggregates.length)
          addRange("differences", "дерево Фенвика по разностям", linear, linear,
            "Для прибавления на отрезке и точечного чтения достаточно одного дерева.");
        if (needs.aggregates.length === 1 && needs.aggregates[0] === "gcd")
          addRange("gcd_diff", "дерево НОД по разностям", linear, linear,
            "Прибавление меняет две разности на границах. НОД берётся от первого значения и разностей внутри отрезка.");
      }
      if (!rangeEdits && !order.size && (needs.aggregates.length || searches.size))
        addRange("segment", "дерево отрезков", linear, linear, ordered
          ? "При склейке отрезков лучшая сумма подотрезка лежит в одной половине или складывается из суффикса слева и префикса справа."
          : "Итеративное дерево для точечных изменений и запросов.");
      if (edits.has("range_add") && !bitwise && !order.size && fields.includes("gcd") &&
          fields.every(a => ["gcd", "sum", "min", "max"].includes(a)) &&
          (needs.aggregates.length > 1 || edits.has("range_set") || searches.size))
        addRange("gcd_lazy", "деревья отрезков по значениям и разностям", linear, linear,
          "Одно дерево хранит значения и их агрегаты. Второе хранит НОД соседних разностей: при прибавлении меняются только границы, а при присваивании разности внутри становятся нулями.");
      if (rangeEdits && !order.size &&
          (!edits.has("range_add") || fields.every(a => ["sum", "min", "max"].includes(a))) &&
          (!bitwise || fields.every(a => a === "xor" || a === "and" || a === "or")))
        addRange("lazy", "ленивое дерево отрезков", linear, linear, bitwise
          ? "Хранит побитовые агрегаты. AND, OR и XOR сводятся к одной битовой маске и инверсиям, которые можно объединять без обхода листьев."
          : ordered ? "Хранит сумму и лучшие границы каждого отрезка. После присваивания все числа узла одинаковы, поэтому его можно обновить целиком."
            : "Хранит агрегаты по отрезкам. Отложенные обновления применяются к целым узлам, поэтому не нужно менять элементы по одному.");
      if (!tree && order.size && !edits.size && !needs.aggregates.length && !searches.size) {
        add("wavelet", "Wavelet matrix", typeName, constructor, sorting, cost("O(n log σ + n)", 6),
          "Для статических запросов по порядку значений. σ — число различных значений. У k-го элемента нумерация с 0.",
          op => op.id === "get" ? constant : cost("O(1 + log σ)", 2), () => waveletCode(language));
      }
      if (!tree && order.size && !searches.size && !bitwise &&
          needs.aggregates.every(a => ["sum", "min", "max"].includes(a)))
        addRange("blocks", "Отсортированные блоки", sorting, linear,
          "Поддерживает изменения и запросы по порядку значений. W — размах значений + 1. Стоимость зависит от размера блоков.");
      addRange("scan", tree ? "перебор вершин" : "Прямой массив", linear, linear,
        tree ? "Хранит веса без дополнительного дерева отрезков. Подходит для редких запросов и сочетаний без быстрого обновления."
          : "Минимум служебной памяти. k — длина обработанного отрезка. Подходит для небольших диапазонов и сочетаний без быстрого обновления.");
    }
  } else if (family === "matrix") {
    const nm = cost("O(n·m)", 5), area = cost("O(h·w)", 5), gridLog = cost("O(log n · log m)", 3);
    const example = "values";
    const changes = ["add", "set", "rect_add", "rect_set"].some(has);
    if (!changes && !has("min") && !has("max") && has("sum"))
      add("prefix", "Двумерные префиксные суммы", "ContestMatrix", example, nm, nm,
        "По четырём префиксам на прямоугольник.", () => constant, () => matrixCode(language, "prefix"));
    if (changes && !["min","max","rect_set"].some(has) && (has("sum") || has("rect_add"))) {
      const range = has("rect_add");
      add("fenwick2d", range ? "Четыре двумерных дерева Фенвика" : "Двумерное дерево Фенвика",
        "ContestMatrix", example, nm, nm,
        range ? "Прибавление на прямоугольнике и суммы. Хранит 4 числа на ячейку." : "Точечные изменения и суммы. Хранит 1 число на ячейку.",
        () => gridLog, () => matrixCode(language, range ? "range_fenwick" : "fenwick"));
    }
    if (["min", "max", "rect_set"].some(has)) {
      const range = has("rect_add") || has("rect_set");
      const method = !changes ? "static" : range ? "lazy" : "segment";
      const sparse = !changes ? cost("O(n·m log m)", 6) : nm;
      const needs: RangeNeeds = {
        aggregates: (["sum","min","max"] as Aggregate[]).filter(has),
        edits: new Set([
          ...(has("add") ? ["add" as const] : []), ...(has("set") ? ["set" as const] : []),
          ...(has("rect_add") ? ["range_add" as const] : []), ...(has("rect_set") ? ["range_set" as const] : []),
        ]),
        get: has("get"), searches: new Set(), order: new Set(),
      };
      add("matrix_rows", !changes ? "Разреженные таблицы по строкам" : "Деревья отрезков по строкам",
        "ContestMatrix", example, sparse, sparse,
        "h — число строк в прямоугольнике. Обращается к каждой строке, а не к каждой ячейке.",
        op => op.id === "get" && !range ? constant
          : ["get","add","set"].includes(op.id) ? cost("O(log m)", 2)
          : !changes ? cost("O(h)", 4) : cost("O(h log m)", 4.5),
        () => matrixRowsCode(language, method, needs, operations.map(op => op.id)));
    }
    add("scan2d", "Прямая матрица", "ContestMatrix", example, nm, nm,
      "h и w — высота и ширина запроса. Подходит для небольших прямоугольников.",
      op => ["get","set","add"].includes(op.id) ? constant : area, () => matrixCode(language, "scan"));
  } else if (family === "graph" && profile !== "online") {
    const enabled = (ids: string[]) => ids.some(has);
    const paths = enabled(graphFeatures.shortest), components = enabled(graphFeatures.components), cuts = enabled(graphFeatures.cuts);
    const topo = enabled(graphFeatures.topo), scc = enabled(graphFeatures.scc), mst = enabled(graphFeatures.mst);
    const titles: string[] = [], reasons: string[] = [], notes: string[] = [];
    if (components) {
      titles.push("Компоненты");
      reasons.push("Обход помечает все компоненты, поэтому связность и размер компоненты читаются за O(1)." +
        (has("is_bipartite") ? " Тем же обходом проверяется раскраска в два цвета." : ""));
    }
    if (cuts) {
      titles.push("Мосты и точки сочленения");
      reasons.push("Итеративный DFS хранит время входа и ближайшего достижимого предка. Так он находит места разрыва за один обход.");
      if (has("is_bridge") || has("bridge_ids")) notes.push("ID ребра — его позиция в списке edges, начиная с 0.");
    }
    if (scc) {
      titles.push("Косарайю");
      reasons.push("Два обхода Косарайю объединяют вершины с путями в обе стороны. После построения номер и размер компоненты доступны за O(1).");
    }
    if (topo) {
      titles.push("Алгоритм Кана");
      reasons.push("Алгоритм Кана выбирает вершины с нулевой входной степенью. Если часть вершин осталась, в графе есть цикл.");
      if (has("topological_order")) notes.push("При цикле topological_order() возвращает пустой список.");
    }
    if (mst) {
      titles.push("Краскал");
      reasons.push("Краскал берёт рёбра по возрастанию веса. DSU пропускает рёбра, которые замкнули бы цикл.");
      notes.push("Для несвязного графа результат — минимальный остовный лес. Граф неориентированный" +
        (has("mst_edges") ? ", ID — позиции рёбер в edges с 0." : "."));
    }
    if (paths) {
      const [title, reason] = profile === "weighted"
        ? ["Дейкстра", "Куча извлекает вершину с минимальным текущим расстоянием. После расчёта от источника расстояния читаются за O(1)."]
        : profile === "binary" ? ["0–1 BFS", "Дек кладёт переходы веса 0 в начало, а веса 1 в конец, поэтому обход обходится без сортировки и кучи."]
          : ["BFS", "Рёбра имеют одинаковую стоимость. BFS посещает вершины по числу переходов от источника."];
      titles.push(title);
      reasons.push(reason);
      if (has("from_sources")) notes.push("from_sources(sources) начинает обход со всех указанных вершин. s — длина списка источников.");
      if (profile === "weighted") notes.push("Для Дейкстры веса должны быть неотрицательными." +
        (language === "cpp" ? " Длина представимого пути меньше LLONG_MAX." : "") +
        (!mst ? " Для ориентированного графа передайте directed=true." : ""));
      if (has("distance_to") || has("reachable") || has("path_to")) notes.push(
        "Перед чтением запустите расчёт от " + (has("from_sources") ? "выбранных источников." : "источника.") +
        " До недостижимой вершины расстояние −1, путь пуст.");
    }
    if (mst && language === "cpp" && has("mst_weight")) notes.push("Промежуточный вес остова должен помещаться в long long.");
    const edges = cost("O(n + m)", 5);
    add("static_graph", titles.join(" + "), "ContestGraph", "5, edges", mst ? cost("O(n + m log(m + 1))", 6) : edges,
      edges, reasons.join(" "), op => {
        switch (op.id) {
          case "from_source": return profile === "weighted" ? cost("O(n + m log(m + 1))", 6) : edges;
          case "from_sources": return profile === "weighted" ? cost("O(s + (n + m) log(n + m + 1))", 6) :
            cost("O(n + m + s)", 5);
          case "path_to": case "mst_edges": case "bridge_ids": case "articulation_points": return cost("O(k)", 5);
          case "topological_order": return linear;
          default: return constant;
        }
      }, () => staticGraphCode(language, profile, selected),
      "n — число вершин, m — число рёбер, k — длина результата." + (notes.length ? " " + notes.join(" ") : ""));
  } else if (family === "graph") {
    const rollback = has("snapshot") || has("rollback");
    add(rollback ? "rollback" : "dsu", rollback ? "DSU с откатом" : "DSU со сжатием путей",
      "ContestDSU", "5", linear, linear,
      rollback ? "Запоминайте snapshot() и передавайте его в rollback(mark). Можно отменять последние объединения. k — число отменённых слияний."
        : "DSU хранит представителя каждой компоненты. Объединение по размеру и сжатие путей делают последовательность добавлений и проверок почти линейной.",
      op => ["components","snapshot"].includes(op.id) ? constant : op.id === "rollback" ? cost("O(k)", 5)
        : rollback ? log : cost("O(α(n)) амортизированно", 1), () => dsuCode(language, rollback));
  } else if (family === "multiset") {
    add("compressed", "Сжатие координат + дерево Фенвика", "ContestMultiset", "domain",
      cost("O(m log m)", 6), cost("O(m)", 5),
      "Передайте все возможные ключи в domain. m — его размер. Вставка неизвестного ключа и удаление лишних копий возвращают false.",
      op => op.id === "size" ? constant : cost("O(log m)", 2), () => multisetCode(language));
    add("treap", "Декартово дерево", "ContestMultiset", "",
      constant, cost("O(m)", 5),
      "Принимает новые значения во время работы. m — количество различных ключей. Оценка времени ожидаемая.",
      op => op.id === "size" ? constant : cost("O(log m) ожидаемо", 2.25), () => treapCode(language));
  } else {
    add("trie", "Префиксное дерево", "ContestTrie", "", constant, cost("O(S)", 5),
      "O(L) в среднем при хешировании. L — длина строки, S — число символов в словаре на пике. Удаляет неиспользуемые ветви.",
        () => cost("O(L) в среднем", 3), () => trieCode(language));
  }
  return plans.sort(byCost);
}
