import { validTemplates, validStressTemplates } from "./templates";
import type { StressTemplates } from "./templates";
import { validSnippets } from "./snippets";
import type { Snippets } from "./snippets";
import { validPalette } from "./theme";
import type { ThemePalette } from "./theme";
import type { DockLayout } from "./dock-layout";
import type { EditorLayout } from "./editor-layout";
import { validKeymap } from "./keymap";
export type Language = "cpp" | "python";
export type FileTemplate = { text: string; anchor: number; head: number };
export type Theme = "light" | "dark" | "system";
export type EditorTheme = "inherit" | "light" | "dark";
export type Tool = { executable: string; arguments: string[] };
export const runProfiles = { fast: "Быстрый", diagnostic: "Диагностический", judge: "Под площадку" } as const;
export type RunProfile = keyof typeof runProfiles;
export type JudgeProfile = { tools: Record<Language, Tool>; run_ms: number; compile_ms: number; output_bytes: number };
export type ProblemSource = {
  url: string;
  group: string;
  title: string;
  problemCode: string;
  timeLimitMs?: number | null;
  memoryLimitMb?: number | null;
  interactive: boolean;
  inputMode: "stdin" | "file" | "regex";
  outputMode: "stdout" | "file";
  roundSize?: number;
  statementMedia?: { saved: number; total: number };
};
export const testCategories = {
  sample: "Из условия",
  custom: "Свои",
  boundary: "Граничные",
  regression: "Регрессия",
  large: "Большие",
} as const;
export type TestCategory = keyof typeof testCategories;
export type LocalTest = {
  id: string;
  name: string;
  stdin: string;
  has_expected: boolean;
  expected: string | null;
  checker: "exact" | "tokens" | "float" | "unordered-lines";
  category?: TestCategory;
  alternatives?: string[];
  providedOutput?: { name: string; text: string };
  experiment?: { id: string; seed?: string; originalInput?: string };
  enabled: boolean;
  notes: string;
};
export type DocumentModel = {
  id: string;
  name: string;
  path: string | null;
  historyPath?: string;
  text: string;
  savedText: string;
  hash: string;
  language: Language;
  taskId: string;
};
// Test sets are internal storage; legacy names are retained for migration only.
export type Task = {
  localLimitMs?: number;
  note?: string;
  acceptedAccounts?: string[];
  solutionId?: string;
  runProfile?: RunProfile;
  outputOnly?: boolean;
  scoreMax?: number;
  stressPreset?: { seed: string; count: number; wallMs: number; checker: LocalTest["checker"]; sizes?: [number, number] };
  source?: ProblemSource;
  id: string;
  name: string;
  contest: string;
  tests: LocalTest[];
  selectedTest: string;
};
export type Settings = {
  keymap?: Record<string, string>;
  judge_profile?: JudgeProfile;
  solve_later?: string[];
  palette?: ThemePalette;
  codeforces_handle?: string;
  ui_scale?: number;
  panel_width?: number;
  dock_layout?: DockLayout;
  recent_files?: string[];
  gdb?: string;
  debug_points?: Record<string, import("./editor-debug").Breakpoint[]>;
  debug_watches?: string[];
  snippets?: Snippets;
  templates?: Record<Language, FileTemplate>;
  stress_templates?: StressTemplates;
  editor_themes?: Record<Language, EditorTheme>;
  tools: Record<Language, Tool>;
  theme: Theme;
  font_size: number;
  pairs: boolean;
  run_ms: number;
  compile_ms: number;
  output_bytes: number;
  absolute_epsilon: number;
  relative_epsilon: number;
  autosave_ms: number;
  onboarding_complete: boolean;
  intelligence?: boolean;
  live_diagnostics?: boolean;
  completion_enter?: boolean;
  inline_completion?: boolean;
  qwen_completion?: boolean;
  qwen_parallel?: boolean;
  qwen_model?: string;
  problem_time_limits?: boolean;
};
function validTaskPreferences(task: Record<string, unknown>) {
  return (task.stressPreset === undefined || (object(task.stressPreset) &&
      typeof task.stressPreset.seed === "string" && /^\d{1,20}$/.test(task.stressPreset.seed) &&
      integer(task.stressPreset.count, 1, 100000) && integer(task.stressPreset.wallMs, 1, 600000) &&
      ["tokens", "exact", "float", "unordered-lines"].includes(task.stressPreset.checker))) &&
    (task.outputOnly === undefined || typeof task.outputOnly === "boolean") &&
    (task.scoreMax === undefined || (typeof task.scoreMax === "number" && task.scoreMax >= 0.001 && task.scoreMax <= 1000000)) &&
    (task.runProfile === undefined || (typeof task.runProfile === "string" && Object.hasOwn(runProfiles, task.runProfile))) &&
    (task.solutionId === undefined || (typeof task.solutionId === "string" && /^[a-z0-9-]{1,96}$/i.test(task.solutionId))) &&
    (task.acceptedAccounts === undefined || (Array.isArray(task.acceptedAccounts) && task.acceptedAccounts.length <= 24 &&
      task.acceptedAccounts.every(account => typeof account === "string" && /^[a-z0-9_-]{1,40}$/i.test(account))));
}
export type Session = {
  version: 4;
  lastView?: "editor" | "contests" | "tasks";
  recent: { path: string; taskId: string; language: Language }[];
  folder: string | null;
  lastLanguage: Language;
  tasks: Task[];
  workspace: { path: string | null; hash: string; dirty: boolean };
  docs: DocumentModel[];
  activeId: string;
  editorLayout?: EditorLayout;
  settings: Settings;
};
export type Result = {
  custom_checker?: boolean;
  cache_hit?: boolean;
  verdict: string;
  stdout: string;
  stdout_utf8_valid?: boolean;
  stderr: string;
  first_difference: string | null;
  compile_ms: number | null;
  run_ms: number | null;
  peak_memory_bytes?: number | null;
  tool_version?: string | null;
  checker_mode?: string | null;
  score?: number | null;
  score_max?: number | null;
  captured_bytes: number;
  observed_output_bytes: number;
  truncated: boolean;
  exit_code: number | null;
};
export type ToolReport = {
  language: Language;
  tool: Tool;
  version: string | null;
  error: string | null;
};

export const languageLabel: Record<Language, string> = {
  cpp: "C++20",
  python: "Python 3",
};
export const verdicts: Record<string, { text: string; tone: string }> = {
  passed: { text: "Пройден", tone: "success" },
  mismatch: { text: "Ответ не совпал", tone: "danger" },
  executed: { text: "Выполнен · без проверки", tone: "neutral" },
  compile_error: { text: "Ошибка компиляции", tone: "danger" },
  syntax_error: { text: "Ошибка синтаксиса", tone: "danger" },
  cleanup_error: { text: "Не удалось завершить процессы", tone: "danger" },
  runtime_error: { text: "Ошибка выполнения", tone: "danger" },
  timeout: { text: "Лимит времени", tone: "warning" },
  output_limit: { text: "Лимит вывода", tone: "warning" },
  cancelled: { text: "Остановлен", tone: "neutral" },
  missing_output: { text: "Выходной файл не выбран", tone: "warning" },
  scored: { text: "Оценено", tone: "success" },
  tool_error: { text: "Инструмент недоступен", tone: "danger" },
  pending: { text: "В очереди", tone: "neutral" },
  running: { text: "Выполняется", tone: "accent" },
  not_run: { text: "Не запущен", tone: "neutral" },
};

export function id(prefix = "d"): string {
  return `${prefix}-${crypto.randomUUID().replaceAll("-", "")}`;
}
export function defaults(): Settings {
  return {
    tools: {
      cpp: {
        executable: "",
        arguments: ["-std=c++20", "-O2", "-Wall", "-Wextra"],
      },
      python: { executable: "", arguments: [] },
    },
    theme: "system",
    font_size: 14,
    pairs: true,
    run_ms: 1500,
    compile_ms: 30000,
    output_bytes: 65536,
    absolute_epsilon: 1e-6,
    relative_epsilon: 1e-6,
    autosave_ms: 2000,
    onboarding_complete: false,
    intelligence: true,
    live_diagnostics: true,
    completion_enter: false,
    inline_completion: true,
    qwen_completion: false,
  };
}
export function newTest(index: number, sample = false): LocalTest {
  const data = sample
    ? [
        { stdin: "5\n1 2 3 4 5\n", expected: "15\n", name: "Обычный пример" },
        { stdin: "3\n-5 2 3\n", expected: "0\n", name: "Отрицательные числа" },
        { stdin: "1\n0\n", expected: "0\n", name: "Один элемент" },
      ][index]
    : undefined;
  return {
    id: id("t"),
    name: data?.name ?? `Тест ${index + 1}`,
    stdin: data?.stdin ?? "",
    has_expected: Boolean(data),
    expected: data?.expected ?? null,
    checker: "tokens",
    enabled: true,
    notes: "",
  };
}
export function newTask(name = "Новая задача", sample = false): Task {
  const tests = sample ? [0, 1, 2].map((i) => newTest(i, true)) : [newTest(0)];
  return {
    id: id("task"),
    name,
    contest: "",
    tests,
    selectedTest: tests[0].id,
  };
}
export function newDocument(
  language: Language,
  sample = false,
  taskId = "",
): DocumentModel {
  const text = sample
    ? language === "cpp"
      ? "#include <iostream>\n\nint main() {\n    std::ios::sync_with_stdio(false);\n    std::cin.tie(nullptr);\n\n    int n;\n    if (!(std::cin >> n)) return 0;\n    long long sum = 0;\n    for (int i = 0; i < n; ++i) {\n        long long x;\n        std::cin >> x;\n        sum += x;\n    }\n    std::cout << sum << '\\n';\n}\n"
      : 'import sys\n\ndef solve():\n    data = list(map(int, sys.stdin.buffer.read().split()))\n    if not data:\n        return\n    n = data[0]\n    print(sum(data[1:1 + n]))\n\nif __name__ == "__main__":\n    solve()\n'
    : "";
  return {
    id: id(),
    name: sample
      ? `sum.${language === "cpp" ? "cpp" : "py"}`
      : `untitled.${language === "cpp" ? "cpp" : "py"}`,
    path: null,
    text,
    savedText: text,
    hash: "",
    language,
    taskId,
  };
}
export function initialSession(): Session {
  const examples = newTask(""),
    doc = newDocument("cpp", false, examples.id);
  doc.name = "Безымянный.cpp";
  return {
    version: 4,
    recent: [],
    folder: null,
    lastLanguage: "cpp",
    tasks: [examples],
    workspace: { path: null, hash: "", dirty: false },
    docs: [doc],
    activeId: doc.id,
    settings: defaults(),
  };
}
export function independentDocument(
  session: Session,
  language = session.lastLanguage,
) {
  const examples = newTask(""),
    doc = newDocument(language, false, examples.id);
  session.tasks.push(examples);
  session.docs.push(doc);
  session.lastLanguage = language;
  return doc;
}
export function rememberFile(session: Session, doc: DocumentModel) {
  if (!doc.path) return;
  const old = session.recent.findIndex(
    (f) => f.path.toLowerCase() === doc.path!.toLowerCase(),
  );
  if (old >= 0) session.recent.splice(old, 1);
  if (session.recent.length >= 4096)
    throw new Error(
      "История примеров заполнена. Экспортируйте сеанс перед очисткой истории.",
    );
  session.recent.push({
    path: doc.path,
    taskId: doc.taskId,
    language: doc.language,
  });
}
export function pruneExamples(session: Session) {
  const used = new Set([
    ...session.docs.map((d) => d.taskId),
    ...session.recent.map((f) => f.taskId),
  ]);
  session.tasks = session.tasks.filter((t) => used.has(t.id));
}
export function linkExamples(
  session: Session,
  target: DocumentModel,
  source: DocumentModel,
) {
  target.taskId = source.taskId;
  pruneExamples(session);
}
export function separateExamples(session: Session, doc: DocumentModel) {
  const copy = structuredClone(taskFor(session, doc));
  copy.id = id("examples");
  session.tasks.push(copy);
  doc.taskId = copy.id;
  pruneExamples(session);
}
export function dirty(doc: DocumentModel): boolean {
  return doc.text !== doc.savedText;
}
export function taskFor(session: Session, doc: DocumentModel): Task {
  return session.tasks.find((t) => t.id === doc.taskId)!;
}
export function runLimit(settings: Settings, task: Task): number {
  if (task.localLimitMs !== undefined) return task.localLimitMs;
  return settings.problem_time_limits === false
    ? settings.run_ms
    : (task.source?.timeLimitMs ?? settings.run_ms);
}
export function effectiveRunSettings(settings: Settings, task: Task): Settings {
  if (task.runProfile === "diagnostic") {
    const tool = settings.tools.cpp;
    const arguments_ = tool.arguments.filter(argument => !/^-O(?:\d|s|z|g|fast)?$/.test(argument));
    return { ...settings, tools: { ...settings.tools, cpp: { ...tool,
      arguments: [...arguments_, "-Og", "-g", "-Wall", "-Wextra"] } } };
  }
  if (task.runProfile !== "judge" || !settings.judge_profile) return settings;
  const { tools, run_ms, compile_ms, output_bytes } = settings.judge_profile;
  const merged = Object.fromEntries((["cpp", "python"] as const).map(lang => [lang, {
    executable: tools[lang].executable || settings.tools[lang].executable, arguments: tools[lang].arguments,
  }])) as Settings["tools"];
  return { ...settings, tools: merged, run_ms, compile_ms, output_bytes, problem_time_limits: false };
}
export function canonicalProblemUrl(text: string): string {
  if (text.length > 4096) throw new Error("Слишком длинная ссылка.");
  const u = new URL(text);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    !u.hostname ||
    u.username ||
    u.password
  )
    throw new Error("Нужна HTTP(S)-ссылка.");
  u.hash = "";
  if (
    u.hostname === "codeforces.com" ||
    u.hostname.endsWith(".codeforces.com")
  ) {
    const a =
      u.pathname.match(/^\/contest\/(\d+)\/problem\/([^/]+)\/?$/) ||
      u.pathname.match(/^\/problemset\/problem\/(\d+)\/([^/]+)\/?$/);
    if (a) return `https://codeforces.com/contest/${a[1]}/problem/${a[2]}`;
    const g =
      u.pathname.match(/^\/gym\/(\d+)\/problem\/([^/]+)\/?$/) ||
      u.pathname.match(/^\/problemset\/gymProblem\/(\d+)\/([^/]+)\/?$/);
    if (g) return `https://codeforces.com/gym/${g[1]}/problem/${g[2]}`;
  }
  if (["atcoder.jp", "www.atcoder.jp"].includes(u.hostname)) u.search = "";
  return u.toString();
}
export function validProblemSource(value: unknown): value is ProblemSource {
  const v = value as ProblemSource;
  try {
    return (
      !!v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      typeof v.url === "string" &&
      canonicalProblemUrl(v.url) === v.url &&
      [v.group, v.title, v.problemCode].every(
        (s, i) =>
          typeof s === "string" &&
          s.length <= (i === 2 ? 16 : 512) &&
          !/[\u0000-\u0008\u000a-\u001f]/.test(s),
      ) &&
      [v.timeLimitMs, v.memoryLimitMb].every(
        (n, i) =>
          n == null ||
          (Number.isInteger(n) && n >= 1 && n <= (i === 0 ? 600000 : 1048576)),
      ) &&
      typeof v.interactive === "boolean" &&
      ["stdin", "file", "regex"].includes(v.inputMode) &&
      ["stdout", "file"].includes(v.outputMode) &&
      (v.roundSize === undefined || (Number.isInteger(v.roundSize) && v.roundSize >= 2 && v.roundSize <= 128)) &&
      (v.statementMedia === undefined || (
        new URL(v.url).hostname === "codeforces.com" &&
        Number.isInteger(v.statementMedia.saved) && Number.isInteger(v.statementMedia.total) &&
        v.statementMedia.saved >= 0 && v.statementMedia.saved <= v.statementMedia.total &&
        v.statementMedia.total <= 32
      ))
    );
  } catch {
    return false;
  }
}
export function fingerprint(
  doc: DocumentModel,
  settings: Settings,
  task: Task,
): string {
  return JSON.stringify({
    document: doc.id,
    source: doc.text,
    language: doc.language,
    tests: task.tests.map(
      ({ id, stdin, has_expected, expected, checker, enabled }) => ({
        id,
        stdin,
        has_expected,
        expected,
        checker,
        enabled,
      }),
    ),
    tool: settings.tools[doc.language],
    run_ms: runLimit(settings, task),
    interactive: task.source?.interactive === true,
    compile_ms: settings.compile_ms,
    output_bytes: settings.output_bytes,
    absolute_epsilon: settings.absolute_epsilon,
    relative_epsilon: settings.relative_epsilon,
  });
}
export function languageFromPath(path: string): Language {
  return /\.pyw?$/i.test(path) ? "python" : "cpp";
}
export function basename(path: string): string {
  return path.split(/[\\/]/).at(-1) || path;
}

export function splitArguments(text: string): string[] {
  const args: string[] = [];
  let token = "",
    quote = "",
    started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && quote !== "'") {
      let count = 1;
      while (text[i + 1] === "\\") {
        count++;
        i++;
      }
      if (text[i + 1] === '"') {
        token += "\\".repeat(Math.floor(count / 2));
        i++;
        if (count % 2) token += '"';
        else quote = quote === '"' ? "" : '"';
      } else token += "\\".repeat(count);
      started = true;
    } else if (quote) {
      if (c === quote) quote = "";
      else token += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) {
        args.push(token);
        token = "";
        started = false;
      }
    } else {
      token += c;
      started = true;
    }
  }
  if (quote) throw new Error("В аргументах осталась незакрытая кавычка");
  if (started) args.push(token);
  return args;
}
export function joinArguments(args: string[]): string {
  return args
    .map((arg) => {
      if (arg && !/\s|["']/.test(arg)) return arg;
      let result = '"',
        slashes = 0;
      for (const c of arg) {
        if (c === "\\") {
          slashes++;
          continue;
        }
        result += "\\".repeat(c === '"' ? slashes * 2 + 1 : slashes) + c;
        slashes = 0;
      }
      return result + "\\".repeat(slashes * 2) + '"';
    })
    .join(" ");
}

const object = (v: unknown): v is Record<string, any> =>
  Boolean(v && typeof v === "object" && !Array.isArray(v));
const integer = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && Number(v) >= min && Number(v) <= max;
const safeId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(v);
export function validSettings(c: unknown): c is Settings {
  return (
    object(c) &&
    (c.keymap === undefined || validKeymap(c.keymap)) &&
    (c.solve_later === undefined || (Array.isArray(c.solve_later) && c.solve_later.length <= 1024 &&
      c.solve_later.every((url: unknown) => typeof url === "string" && /^https:\/\/codeforces\.com\/contest\/\d+\/problem\/[a-z0-9]{1,12}$/i.test(url)))) &&
    (c.judge_profile === undefined || (object(c.judge_profile) && object(c.judge_profile.tools) &&
      ["cpp", "python"].every(lang => {
        const tool = c.judge_profile.tools[lang];
        return object(tool) && typeof tool.executable === "string" && tool.executable.length <= 4096 &&
          !tool.executable.includes("\0") && Array.isArray(tool.arguments) && tool.arguments.length <= 128 &&
          tool.arguments.every((arg: unknown) => typeof arg === "string" && arg.length <= 4096 && !arg.includes("\0"));
      }) && integer(c.judge_profile.run_ms, 1, 600000) && integer(c.judge_profile.compile_ms, 1, 600000) &&
      integer(c.judge_profile.output_bytes, 1, 1048576))) &&
    (c.palette === undefined || validPalette(c.palette)) &&
    (c.codeforces_handle === undefined || (typeof c.codeforces_handle === "string" && /^[a-z0-9_-]{1,24}$/i.test(c.codeforces_handle))) &&
    (c.ui_scale === undefined || [100, 110, 125, 150].includes(c.ui_scale)) &&
    (c.panel_width === undefined || integer(c.panel_width, 260, 1600)) &&
    (c.recent_files === undefined || (Array.isArray(c.recent_files) && c.recent_files.length <= 20 && c.recent_files.every((p: unknown) => typeof p === "string" && /^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(p) && p.length <= 4096 && !p.includes("\0")))) &&
    (c.gdb === undefined ||
      (typeof c.gdb === "string" &&
        c.gdb.length <= 4096 &&
        !c.gdb.includes("\0"))) &&
    (c.debug_watches === undefined ||
      (Array.isArray(c.debug_watches) &&
        c.debug_watches.length <= 20 &&
        c.debug_watches.every(
          (s: unknown) => typeof s === "string" && s.length <= 1024,
        ))) &&
    (c.debug_points === undefined ||
      (object(c.debug_points) &&
        Object.keys(c.debug_points).length <= 100 &&
        Object.entries(c.debug_points).every(
          ([k, v]) =>
            k.length <= 4096 &&
            Array.isArray(v) &&
            v.length <= 256 &&
            v.every(
              (p: any) =>
                object(p) &&
                Number.isInteger(p.line) &&
                p.line > 0 &&
                p.line <= 1000001 &&
                typeof p.enabled === "boolean" &&
                typeof p.condition === "string" &&
                p.condition.length <= 1024 &&
                !p.condition.includes("\0"),
            ),
        ))) &&
    (c.snippets === undefined || validSnippets(c.snippets)) &&
    (c.templates === undefined || validTemplates(c.templates)) &&
    (c.stress_templates === undefined || validStressTemplates(c.stress_templates)) &&
    (c.editor_themes === undefined ||
      (object(c.editor_themes) &&
        Object.keys(c.editor_themes).length === 2 &&
        ["cpp", "python"].every((lang) =>
          ["inherit", "light", "dark"].includes(c.editor_themes[lang]),
        ))) &&
    object(c.tools) &&
    ["cpp", "python"].every(
      (lang) =>
        object(c.tools[lang]) &&
        typeof c.tools[lang].executable === "string" &&
        Array.isArray(c.tools[lang].arguments) &&
        c.tools[lang].arguments.every((a: unknown) => typeof a === "string"),
    ) &&
    ["light", "dark", "system"].includes(c.theme) &&
    typeof c.pairs === "boolean" &&
    typeof c.onboarding_complete === "boolean" &&
    (c.qwen_model === undefined || (typeof c.qwen_model === "string" && /^[a-z0-9-]{1,64}$/.test(c.qwen_model))) &&
    // Accept retired format flags in profiles created by older releases.
    [
      "intelligence",
      "live_diagnostics",
      "completion_enter",
      "inline_completion",
      "qwen_completion",
      "qwen_parallel",
      "format_on_save",
      "format_on_edit",
      "problem_time_limits",
    ].every((k) => c[k] === undefined || typeof c[k] === "boolean") &&
    integer(c.font_size, 11, 24) &&
    integer(c.run_ms, 1, 600000) &&
    integer(c.compile_ms, 1, 600000) &&
    integer(c.output_bytes, 1, 1048576) &&
    integer(c.autosave_ms, 500, 60000) &&
    [c.absolute_epsilon, c.relative_epsilon].every(
      (n) => typeof n === "number" && Number.isFinite(n) && n >= 0,
    )
  );
}
function validLegacySession(s: unknown): s is Record<string, any> {
  if (
    !object(s) ||
    s.version !== 2 ||
    !validSettings(s.settings) ||
    !Array.isArray(s.docs) ||
    s.docs.length < 1 ||
    s.docs.length > 32
  )
    return false;
  const ids = new Set<string>();
  for (const d of s.docs) {
    if (
      !object(d) ||
      !safeId(d.id) ||
      ids.has(d.id) ||
      typeof d.name !== "string" ||
      !(typeof d.path === "string" || d.path === null) ||
      typeof d.text !== "string" ||
      d.text.length > 16777216 ||
      typeof d.savedText !== "string" ||
      typeof d.hash !== "string" ||
      !["cpp", "python"].includes(d.language) ||
      !Array.isArray(d.tests) ||
      d.tests.length < 1 ||
      d.tests.length > 64
    )
      return false;
    ids.add(d.id);
    const testIds = new Set<string>();
    for (const t of d.tests) {
      if (
        !object(t) ||
        !safeId(t.id) ||
        testIds.has(t.id) ||
        typeof t.name !== "string" ||
        typeof t.stdin !== "string" ||
        typeof t.has_expected !== "boolean" ||
        !(t.has_expected
          ? typeof t.expected === "string"
          : t.expected === null) ||
        !["exact", "tokens", "float"].includes(t.checker)
      )
        return false;
      testIds.add(t.id);
    }
    if (!testIds.has(d.selectedTest)) return false;
  }
  return ids.has(s.activeId);
}

export function validTests(
  tests: unknown,
  selected?: unknown,
): tests is LocalTest[] {
  if (!Array.isArray(tests) || !tests.length || tests.length > 64) return false;
  const ids = new Set<string>();
  for (const t of tests) {
    if (
      !object(t) ||
      !safeId(t.id) ||
      ids.has(t.id) ||
      typeof t.name !== "string" ||
      t.name.length > 120 ||
      typeof t.notes !== "string" ||
      (t.providedOutput !== undefined && (!object(t.providedOutput) || typeof t.providedOutput.name !== "string" ||
        t.providedOutput.name.length > 255 || typeof t.providedOutput.text !== "string" || t.providedOutput.text.length > 1048576)) ||
      (t.experiment !== undefined && (!object(t.experiment) || typeof t.experiment.id !== "string" ||
        !/^lab-[a-z0-9-]{1,90}$/i.test(t.experiment.id) ||
        (t.experiment.seed !== undefined && (typeof t.experiment.seed !== "string" || !/^\d{1,20}$/.test(t.experiment.seed))) ||
        (t.experiment.originalInput !== undefined && (typeof t.experiment.originalInput !== "string" || t.experiment.originalInput.length > 1048576)))) ||
      t.notes.length > 4096 ||
      typeof t.enabled !== "boolean" ||
      (t.category !== undefined && (typeof t.category !== "string" || !Object.hasOwn(testCategories, t.category))) ||
      typeof t.stdin !== "string" ||
      new TextEncoder().encode(t.stdin).length > 16777216 ||
      typeof t.has_expected !== "boolean" ||
      !(t.has_expected
        ? typeof t.expected === "string" &&
          new TextEncoder().encode(t.expected).length <= 16777216
        : t.expected === null) ||
      (t.alternatives !== undefined && (!t.has_expected || !Array.isArray(t.alternatives) ||
        t.alternatives.length > 16 || t.alternatives.some((answer: unknown) => typeof answer !== "string" ||
          new TextEncoder().encode(answer).length > 16777216))) ||
      !["exact", "tokens", "float", "unordered-lines"].includes(t.checker)
    )
      return false;
    ids.add(t.id);
  }
  return selected === undefined || ids.has(String(selected));
}
function validV3(s: unknown): s is Record<string, any> {
  if (
    !object(s) ||
    s.version !== 3 ||
    !validSettings(s.settings) ||
    !Array.isArray(s.docs) ||
    !s.docs.length ||
    s.docs.length > 32 ||
    !Array.isArray(s.tasks) ||
    !s.tasks.length ||
    s.tasks.length > 32 ||
    !object(s.workspace) ||
    !(s.workspace.path === null || typeof s.workspace.path === "string") ||
    typeof s.workspace.hash !== "string" ||
    typeof s.workspace.dirty !== "boolean"
  )
    return false;
  const tasks = new Set<string>(),
    docs = new Set<string>();
  for (const t of s.tasks) {
    if (
      !object(t) ||
      !safeId(t.id) ||
      tasks.has(t.id) ||
      typeof t.name !== "string" ||
      !t.name.trim() ||
      t.name.length > 120 ||
      typeof t.contest !== "string" ||
      t.contest.length > 120 ||
      (t.source !== undefined && !validProblemSource(t.source)) ||
      (t.localLimitMs !== undefined && !integer(t.localLimitMs, 1, 600000)) ||
      (t.note !== undefined && (typeof t.note !== "string" || t.note.length > 32768)) ||
      !validTaskPreferences(t) ||
      !validTests(t.tests, t.selectedTest)
    )
      return false;
    tasks.add(t.id);
  }
  for (const d of s.docs) {
    if (
      !object(d) ||
      !safeId(d.id) ||
      docs.has(d.id) ||
      !tasks.has(d.taskId) ||
      typeof d.name !== "string" ||
      !(d.path === null || typeof d.path === "string") ||
      typeof d.text !== "string" ||
      new TextEncoder().encode(d.text).length > 16777216 ||
      typeof d.savedText !== "string" ||
      typeof d.hash !== "string" ||
      !["cpp", "python"].includes(d.language)
    )
      return false;
    docs.add(d.id);
  }
  return (
    docs.has(s.activeId) &&
    s.tasks.every((t: Task) =>
      s.docs.some((d: DocumentModel) => d.taskId === t.id),
    )
  );
}
export function validSession(s: unknown): s is Session {
  if (
    !object(s) ||
    s.version !== 4 ||
    (s.lastView !== undefined &&
      !["editor", "contests", "tasks"].includes(s.lastView)) ||
    !Array.isArray(s.recent) ||
    s.recent.length > 4096 ||
    !(s.folder === null || typeof s.folder === "string") ||
    !["cpp", "python"].includes(s.lastLanguage)
  )
    return false;
  // Reuse the field checks, allowing sets referenced by closed files as well.
  if (
    !validSettings(s.settings) ||
    !Array.isArray(s.docs) ||
    !s.docs.length ||
    s.docs.length > 32 ||
    !Array.isArray(s.tasks) ||
    !s.tasks.length ||
    s.tasks.length > 4128 ||
    !object(s.workspace) ||
    !(s.workspace.path === null || typeof s.workspace.path === "string") ||
    typeof s.workspace.hash !== "string" ||
    typeof s.workspace.dirty !== "boolean"
  )
    return false;
  const ids = new Set<string>(),
    docs = new Set<string>(),
    paths = new Set<string>(),
    used = new Set<string>();
  for (const t of s.tasks) {
    if (
      !object(t) ||
      !safeId(t.id) ||
      ids.has(t.id) ||
      typeof t.name !== "string" ||
      t.name.length > 120 ||
      typeof t.contest !== "string" ||
      t.contest.length > 120 ||
      (t.source !== undefined && !validProblemSource(t.source)) ||
      (t.localLimitMs !== undefined && !integer(t.localLimitMs, 1, 600000)) ||
      (t.note !== undefined && (typeof t.note !== "string" || t.note.length > 32768)) ||
      !validTaskPreferences(t) ||
      !validTests(t.tests, t.selectedTest)
    )
      return false;
    ids.add(t.id);
  }
  for (const d of s.docs) {
    if (
      !object(d) ||
      !safeId(d.id) ||
      docs.has(d.id) ||
      !ids.has(d.taskId) ||
      typeof d.name !== "string" ||
      !(d.path === null || typeof d.path === "string") ||
      typeof d.text !== "string" ||
      new TextEncoder().encode(d.text).length > 16777216 ||
      typeof d.savedText !== "string" ||
      typeof d.hash !== "string" ||
      !["cpp", "python"].includes(d.language)
    )
      return false;
    docs.add(d.id);
    used.add(d.taskId);
  }
  for (const f of s.recent) {
    if (
      !object(f) ||
      typeof f.path !== "string" ||
      paths.has(f.path.toLowerCase()) ||
      !ids.has(f.taskId) ||
      !["cpp", "python"].includes(f.language)
    )
      return false;
    paths.add(f.path.toLowerCase());
    used.add(f.taskId);
  }
  return docs.has(s.activeId) && s.tasks.every((t: Task) => used.has(t.id));
}
export function restoreSession(value: unknown): Session | null {
  if (validSession(value)) return value;
  let old: any = value;
  if (!validV3(old)) {
    if (!validLegacySession(old)) return null;
    const tasks = old.docs.map((d: any) => ({
      id: id("examples"),
      name: d.name.slice(0, 120),
      contest: "",
      tests: d.tests.map((t: any) => ({ ...t, enabled: true, notes: "" })),
      selectedTest: d.selectedTest,
    }));
    old = {
      ...old,
      version: 3,
      tasks,
      workspace: { path: null, hash: "", dirty: false },
      docs: old.docs.map((d: any, i: number) => {
        const { tests, selectedTest, ...doc } = d;
        return { ...doc, taskId: tasks[i].id };
      }),
    };
    if (!validV3(old)) return null;
  }
  const result: Session = {
    version: 4,
    tasks: structuredClone(old.tasks),
    docs: structuredClone(old.docs),
    workspace: structuredClone(old.workspace),
    activeId: old.activeId,
    settings: structuredClone(old.settings),
    recent: [],
    folder: null,
    lastLanguage: old.docs.find((d: any) => d.id === old.activeId).language,
  };
  return validSession(result) ? result : null;
}

export function readableError(error: unknown): string {
  const text = String(error).replace(/^Error:\s*/, "");
  if (text.includes("CONFLICT:"))
    return text.slice(text.indexOf("CONFLICT:") + 9).trim();
  if (text.includes("os error 2") || text.includes("os error 3"))
    return "Не удалось найти файл или инструмент. Проверьте выбранный путь.";
  if (text.includes("os error 5"))
    return "Нет доступа к файлу. Выберите другую папку или проверьте права доступа.";
  return text;
}
