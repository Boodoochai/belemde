import { id, newTest, taskFor, validProblemSource } from "./model";
import type { ProblemSource, LocalTest } from "./model";
import { addTask, hasTaskWork } from "./contest";
import type { Contest, ContestTask } from "./contest";
import type { Session } from "./model";
import { freshDraft } from "./draft";
export type IncomingProblem = {
  name: string;
  source: ProblemSource;
  tests: { input: string; output: string }[];
  batch: { id: string; size: number };
};
export type IncomingEntry = { id: string; problem: IncomingProblem; hasStatement?: boolean };
export type Inbox = {
  active: boolean;
  enabled: boolean;
  port: number;
  entries: IncomingEntry[];
  error: string | null;
};
export type ImportRow = {
  entry: IncomingEntry;
  taskId: string;
  label: string;
  added: number;
  duplicates: number;
  warning: string;
};
export function shorten(text: string, length = 120) {
  let result = "";
  for (const c of text) {
    if (result.length + c.length > length) break;
    result += c;
  }
  return result;
}
export function validIncoming(entry: IncomingEntry): boolean {
  const p = entry?.problem;
  return (
    !!p &&
    /^[a-f0-9]{64}$/.test(entry.id) &&
    typeof p.name === "string" &&
    p.name.length > 0 &&
    p.name.length <= 512 &&
    validProblemSource(p.source) &&
    Array.isArray(p.tests) &&
    p.tests.length <= 64 &&
    p.tests.every(
      (t) =>
        typeof t.input === "string" &&
        typeof t.output === "string" &&
        new TextEncoder().encode(t.input).length <= 1048576 &&
        new TextEncoder().encode(t.output).length <= 1048576,
    ) &&
    !!p.batch &&
    typeof p.batch.id === "string" &&
    p.batch.id.length > 0 &&
    p.batch.id.length <= 128 &&
    Number.isInteger(p.batch.size) &&
    p.batch.size >= 1 &&
    p.batch.size <= 128
  );
}
export function batches(entries: IncomingEntry[]) {
  const groups = new Map<string, IncomingEntry[]>();
  for (const entry of entries) {
    if (!validIncoming(entry)) throw new Error("Некорректные входящие задачи.");
    const key = JSON.stringify([
      entry.problem.batch.id,
      entry.problem.source.group,
    ]);
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }
  return Array.from(groups, ([key, entries]) => ({
    key,
    entries,
    group: entries[0].problem.source.group,
    expected: Math.max(...entries.map((e) => e.problem.batch.size)),
  }));
}
function placeholder(t: LocalTest) {
  return (
    t.name === "Тест 1" &&
    t.checker === "tokens" &&
    t.stdin === "" &&
    !t.has_expected &&
    t.expected === null &&
    t.notes === "" &&
    t.enabled
  );
}
function empty(task: ContestTask) {
  return (
    !task.examples.source &&
    !task.examples.name.trim() &&
    !hasTaskWork(task) &&
    task.examples.tests.length === 1 &&
    placeholder(task.examples.tests[0])
  );
}
function indexOfCode(code: string) {
  if (!/^[A-Z]{1,3}$/.test(code)) return -1;
  let n = 0;
  for (const c of code) n = n * 26 + c.charCodeAt(0) - 64;
  return n <= 128 ? n - 1 : -1;
}
/** Plan on a clone. No editor, filesystem or queue changes until the user applies it. */
export function planImport(
  base: Contest,
  entries: IncomingEntry[],
  assignments: Map<string, string> = new Map(),
) {
  if (
    !entries.length ||
    entries.length > 128 ||
    entries.some((e) => !validIncoming(e))
  )
    throw new Error("Нет корректных задач для импорта.");
  const contest = structuredClone(base),
    rows: ImportRow[] = [],
    used = new Set<string>(),
    urls = new Set<string>();
  const sorted = [...entries].sort(
    (a, b) =>
      (a.problem.source.problemCode || a.problem.name).localeCompare(
        b.problem.source.problemCode || b.problem.name,
        "en",
        { numeric: true },
      ) || a.problem.source.url.localeCompare(b.problem.source.url),
  );
  for (const entry of sorted) {
    const p = entry.problem;
    if (urls.has(p.source.url))
      throw new Error("Одна задача пришла дважды в одном пакете.");
    urls.add(p.source.url);
    let task: ContestTask | undefined;
    const explicit = assignments.get(p.source.url) ?? assignments.get(entry.id);
    const linked = contest.tasks.filter(
      (t) => t.examples.source?.url === p.source.url,
    );
    if (linked.length > 1)
      throw new Error("Несколько задач контеста имеют одинаковую ссылку.");
    if (linked[0] && explicit && explicit !== linked[0].id)
      throw new Error(`Эта задача уже импортирована как ${linked[0].label}.`);
    if (explicit === "new") task = addTask(contest);
    else if (explicit) {
      task = contest.tasks.find((t) => t.id === explicit);
      if (!task) throw new Error("Не найдена выбранная задача.");
    } else {
      const matches = contest.tasks.filter(
        (t) => t.examples.source?.url === p.source.url,
      );
      if (matches.length > 1)
        throw new Error("Несколько задач контеста имеют одинаковую ссылку.");
      task = matches[0];
      if (!task) {
        const index = indexOfCode(p.source.problemCode);
        if (index >= 0) {
          while (contest.tasks.length <= index) addTask(contest);
          const candidate = contest.tasks[index];
          if (!used.has(candidate.id) && !candidate.examples.source)
            task = candidate;
        }
      }
      task ??= contest.tasks.find((t) => !used.has(t.id) && empty(t));
      task ??= addTask(contest);
    }
    if (used.has(task.id))
      throw new Error("Две входящие задачи назначены на одну букву.");
    used.add(task.id);
    if (task.examples.source && task.examples.source.url !== p.source.url)
      throw new Error(
        `Задача ${task.label} уже связана с другой ссылкой. Выберите другую букву.`,
      );
    let added = 0,
      duplicates = 0;
    if (
      p.tests.length &&
      task.examples.tests.length === 1 &&
      placeholder(task.examples.tests[0])
    )
      task.examples.tests = [];
    const warnings: string[] = [];
    for (const sample of p.tests) {
      if (
        task.examples.tests.some(
          (t) =>
            t.stdin === sample.input &&
            t.has_expected &&
            t.expected === sample.output,
        )
      ) {
        duplicates++;
        continue;
      }
      if (
        task.examples.tests.some(
          (t) =>
            t.stdin === sample.input &&
            t.has_expected &&
            t.expected !== sample.output,
        )
      )
        warnings.push(
          "Есть другой ответ для такого же ввода; прежний пример сохранён.",
        );
      if (task.examples.tests.length >= 64)
        throw new Error(
          `В задаче ${task.label} будет больше 64 примеров. Существующие примеры не изменены.`,
        );
      task.examples.tests.push({
        ...newTest(task.examples.tests.length),
        id: id("t"),
        name: `Пример ${task.examples.tests.length + 1}`,
        stdin: sample.input,
        has_expected: true,
        expected: sample.output,
        category: "sample",
      });
      added++;
    }
    if (!task.examples.tests.length) task.examples.tests = [newTest(0)];
    if (!task.examples.tests.some((t) => t.id === task.examples.selectedTest))
      task.examples.selectedTest = task.examples.tests[0].id;
    task.examples.name = shorten(p.name);
    task.examples.contest = shorten(p.source.group);
    const previous = task.examples.source;
    const source = structuredClone(p.source);
    const roundSize = Math.max(source.roundSize ?? 1, previous?.roundSize ?? 1, p.batch.size);
    if (roundSize > 1) source.roundSize = roundSize;
    source.statementMedia ??= previous?.statementMedia;
    if (entry.hasStatement && !source.statementMedia) source.statementMedia = { saved: 0, total: 0 };
    if (!source.statementMedia) delete source.statementMedia;
    task.examples.source = source;
    if (p.source.interactive)
      warnings.push(
        "Для интерактивной проверки добавьте interactor.cpp или interactor.py. Для ручного ввода есть «Живая консоль».",
      );
    if (p.source.inputMode !== "stdin" || p.source.outputMode !== "stdout")
      warnings.push(
        "Локальный запуск использует stdin/stdout, условие — файловый ввод/вывод.",
      );
    rows.push({
      entry,
      taskId: task.id,
      label: task.label,
      added,
      duplicates,
      warning: [...new Set(warnings)].join(" "),
    });
  }
  return { contest, rows, added: rows.reduce((n, r) => n + r.added, 0) };
}

/** Single problem uses the same sample merge and identity rules without a folder. */
export function planStandalone(base: Session, entry: IncomingEntry) {
  if (!validIncoming(entry)) throw new Error("Некорректная входящая задача.");
  const same = taskFor(base, base.docs.find(d => d.id === base.activeId)!).source?.url === entry.problem.source.url;
  const session = same
    ? structuredClone(base)
    : freshDraft(
        base.settings,
        base.docs.find((d) => d.id === base.activeId)!.language,
      );
  const task = taskFor(session, session.docs.find(d => d.id === session.activeId)!);
  const plan = planImport(
    {
      version: 1,
      name: "",
      language: session.lastLanguage,
      activeTask: task.id,
      tasks: [
        {
          id: task.id,
          label: "A",
          solved: false,
          activeFile: null,
          files: [],
          examples: task,
        },
      ],
    },
    [entry],
    new Map([[entry.problem.source.url, task.id]]),
  );
  session.tasks = session.tasks.map(examples => examples.id === task.id ? plan.contest.tasks[0].examples : examples);
  session.lastView = "editor";
  return { session, row: plan.rows[0], same };
}
