import { id, newTest, validSession, validTests } from "./model";
import type { Session, Settings, LocalTest } from "./model";

export function workspaceText(session: Session): string {
  return (
    JSON.stringify(
      {
        format: "sportide-workspace/2",
        tasks: session.tasks.filter((t) =>
          session.docs.some((d) => d.taskId === t.id),
        ),
        docs: session.docs.map(({ id, taskId, name, language, text }) => ({
          id,
          taskId,
          name,
          language,
          text,
        })),
        activeId: session.activeId,
      },
      null,
      2,
    ) + "\n"
  );
}
export function readWorkspace(text: string, settings: Settings): Session {
  const data = JSON.parse(text);
  if (
    !data ||
    !["sportide-workspace/1", "sportide-workspace/2"].includes(data.format) ||
    !Array.isArray(data.docs)
  )
    throw new Error("Это не сохранённый сеанс belemde.");
  // Paths and tool settings in an imported file never grant access to this machine.
  const session: Session = {
    version: 4,
    recent: [],
    folder: null,
    lastLanguage:
      data.docs.find((d: any) => d.id === data.activeId)?.language ?? "cpp",
    tasks: data.tasks,
    activeId: data.activeId,
    settings: structuredClone(settings),
    workspace: { path: null, hash: "", dirty: false },
    docs: data.docs.map((d: any) => ({
      id: d.id,
      taskId: d.taskId,
      name: d.name,
      language: d.language,
      text: d.text,
      savedText: d.text,
      path: null,
      hash: "",
    })),
  };
  if (!validSession(session))
    throw new Error(
      "Сеанс повреждён или превышает ограничения: 32 файла и 64 примера на файл.",
    );
  return session;
}
export function importTestFiles(
  files: { name: string; text: string }[],
): LocalTest[] {
  const inputs = new Map<string, { name: string; text: string }>(),
    outputs = new Map<string, string>();
  if (!files.length || files.length > 128)
    throw new Error("Выберите до 64 пар .in/.out или входных .txt.");
  for (const file of files) {
    if (
      /[\\/]/.test(file.name) ||
      new TextEncoder().encode(file.text).length > 16777216
    )
      throw new Error("Некорректное имя или слишком большой тест.");
    const match = /^(.*)\.(in|txt|out|ans)$/i.exec(file.name);
    if (!match) throw new Error(`Неизвестный формат: ${file.name}`);
    const key = match[1].toLocaleLowerCase("en-US"),
      output = /out|ans/i.test(match[2]);
    const target = output ? outputs : inputs;
    if (target.has(key)) throw new Error(`Повторяется имя теста: ${match[1]}`);
    if (output) outputs.set(key, file.text);
    else inputs.set(key, { name: match[1], text: file.text });
  }
  if ([...outputs.keys()].some((key) => !inputs.has(key)))
    throw new Error(
      "Для каждого .out/.ans выберите соответствующий входной файл .in или .txt.",
    );
  if (!inputs.size || inputs.size > 64)
    throw new Error("Выберите от 1 до 64 входных файлов.");
  const result = [...inputs]
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
    .map(([key, input], index) => ({
      ...newTest(index),
      id: id("t"),
      name: input.name.slice(0, 120),
      stdin: input.text,
      has_expected: outputs.has(key),
      expected: outputs.get(key) ?? null,
      notes: "Импортирован из файлов",
    }));
  if (!validTests(result)) throw new Error("Не удалось импортировать тесты.");
  return result;
}
export function duplicateTest(test: LocalTest): LocalTest {
  return {
    ...structuredClone(test),
    id: id("t"),
    name: `${test.name} — копия`.slice(0, 120),
  };
}

export type Diagnostic = {
  file: string;
  line: number;
  column: number;
  severity: string;
  text: string;
};
export function diagnostics(text: string): Diagnostic[] {
  const result: Diagnostic[] = [];
  // Bounded parsing of GCC/Clang locations and Python traceback frames.
  for (const line of text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .slice(0, 10000)) {
    const gcc =
      /^(.+?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|note):\s*(.*)$/.exec(
        line,
      );
    const py = /^\s*File "(.+)", line (\d+)(?:, in (.*))?/.exec(line);
    if (gcc)
      result.push({
        file: gcc[1],
        line: Number(gcc[2]),
        column: Number(gcc[3] || 1),
        severity: gcc[4],
        text: gcc[5],
      });
    else if (py)
      result.push({
        file: py[1],
        line: Number(py[2]),
        column: 1,
        severity: "traceback",
        text: py[3] ? `Python · ${py[3]}` : "Python",
      });
    if (result.length === 100) break;
  }
  return result.filter(
    (d) =>
      Number.isSafeInteger(d.line) &&
      d.line > 0 &&
      Number.isSafeInteger(d.column) &&
      d.column > 0,
  );
}
export function ownDiagnostic(d: Diagnostic, name: string): boolean {
  const base = d.file.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase();
  return [
    name.toLowerCase(),
    "source-cpp.cpp",
    "source-py.py",
    "solution.cpp",
    "solution.py",
  ].includes(base || "");
}

class LineCursor {
  private separator = /\r\n?|\n/g;
  constructor(private text: string, public offset = 0) {}
  next(): string | null {
    const start = this.offset;
    if (start > this.text.length) return null;
    this.separator.lastIndex = start;
    const match = this.separator.exec(this.text);
    this.offset = match ? this.separator.lastIndex : this.text.length + 1;
    return this.text.slice(start, this.offset);
  }
}
export function visibleWhitespace(text: string): string {
  return text
    .replaceAll(" ", "·")
    .replaceAll("\t", "⇥")
    .replaceAll("\r", "␍")
    .replaceAll("\n", "⏎");
}
function comparisonRow(line: number, l: string | null, r: string | null, focused: boolean) {
  let col = 0;
  if (focused && l !== null && r !== null) {
    while (col < l.length && col < r.length && l[col] === r[col]) col++;
  }
  const offset = Math.max(0, col - 80);
  const preview = (text: string | null) => text === null ? null :
    (offset ? "…" : "") + text.slice(offset, offset + 4096) + (text.length > offset + 4096 ? "…" : "");
  return { line, expected: preview(l), actual: preview(r), different: l !== r, focused };
}

// The result pane only shows one line before the first difference and two after it.
export function firstDifferenceRows(expected: string, actual: string) {
  const a = new LineCursor(expected), b = new LineCursor(actual);
  const rows = [];
  let previous: string | null = null, focus = 0;
  for (let line = 1; ; line++) {
    const left = a.next(), right = b.next();
    if (left === null && right === null) break;
    if (!focus && left === right) {
      previous = left;
      continue;
    }
    if (!focus) {
      focus = line;
      if (previous !== null) rows.push(comparisonRow(line - 1, previous, previous, false));
    }
    rows.push(comparisonRow(line, left, right, line === focus));
    if (line === focus + 2) break;
  }
  return rows;
}

export function indexTextComparison(expected: string, actual: string) {
  const stride = 256;
  const blocks: { left: number; right: number; differences: number }[] = [];
  const a = new LineCursor(expected), b = new LineCursor(actual);
  let total = 0, differences = 0;
  while (a.offset <= expected.length || b.offset <= actual.length) {
    if (total % stride === 0) blocks.push({ left: a.offset, right: b.offset, differences });
    if (a.next() !== b.next()) differences++;
    total++;
  }
  return function page(selected = 0) {
    selected = Math.max(0, Math.min(selected, differences - 1));
    let focus = 0;
    if (differences) {
      // Locate the last block whose preceding differences fit before this one.
      let low = 0, high = blocks.length;
      while (low + 1 < high) {
        const mid = Math.floor((low + high) / 2);
        if (blocks[mid].differences <= selected) low = mid;
        else high = mid;
      }
      const block = blocks[low];
      a.offset = block.left;
      b.offset = block.right;
      focus = low * stride;
      let index = block.differences;
      for (; focus < total; focus++) {
        if (a.next() !== b.next()) {
          if (index === selected) break;
          index++;
        }
      }
    }
    const from = Math.max(0, focus - 3), to = Math.min(total, from + 80);
    const start = Math.floor(from / stride);
    a.offset = blocks[start].left;
    b.offset = blocks[start].right;
    const rows = [];
    for (let i = start * stride; i < to; i++) {
      const left = a.next(), right = b.next();
      if (i >= from) rows.push(comparisonRow(i + 1, left, right, differences > 0 && i === focus));
    }
    return { rows, total, from, to, differences, selected };
  };
}
