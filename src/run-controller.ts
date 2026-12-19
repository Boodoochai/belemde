import type { Bridge } from "./bridge";
import type {
  DocumentModel,
  Language,
  LocalTest,
  Result,
  Session,
  ToolReport,
  TestCategory,
  Task,
} from "./model";
import { effectiveRunSettings, id, readableError, runLimit, taskFor } from "./model";
import { checkKey, programKey } from "./draft";
import { HistoryRecorder } from "./source-history";
import { isFailure } from "./test-status";

type Check = { key: string; row: Result; pending?: Promise<void> };
export type RunRecord = {
  id: string;
  documentId: string;
  program: string;
  tests: LocalTest[];
  executingTests: LocalTest[];
  source: string;
  limitMs: number;
  customChecker: boolean;
  checks: Map<string, string>;
  rows: Map<string, Result>;
  derived: Map<string, Check>;
  complete: boolean;
  cancelled: boolean;
  phase: string;
};
export type RunScope = "all" | "one" | "failed" | { category: TestCategory };
export type SnapshotRun = {
  document: DocumentModel;
  task: Task;
  checker?: DocumentModel;
  scorer?: DocumentModel;
  changed(record: RunRecord): void;
};
type Preparation = { documentId: string; language: Language };
type RunHost = {
  session(): Session;
  solution?(): DocumentModel | undefined;
  checker?(): DocumentModel | undefined;
  scorer?(): DocumentModel | undefined;
  available(snapshot: boolean): boolean;
  alive(): boolean;
  prepare(): Promise<void> | null;
  discoverTools(): Promise<ToolReport[]>;
  toolChanged(): void;
  completed?(record: RunRecord, taskId: string): void;
  changed(part: "status" | "results" | "output" | "all"): void;
  selectExample(id: string): void;
  message(text: string, danger?: boolean, settings?: boolean): void;
  fail(error: unknown): void;
  track<T>(action: () => Promise<T>): Promise<T>;
};
const comparable = (row: Result) =>
  ["executed", "passed", "mismatch"].includes(row.verdict);

/** Owns batch execution and result freshness. It has no DOM or editor dependency. */
export class RunController {
  private records = new Map<string, RunRecord>();
  private last: RunRecord | null = null;
  private execution: RunRecord | null = null;
  private snapshotChanged?: SnapshotRun["changed"];
  private preparation: Preparation | null = null;
  private running: Promise<void> | null = null;
  private discovery = new Set<Language>();
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  constructor(
    private bridge: Bridge,
    private host: RunHost,
  ) {}
  get selected() {
    return this.last;
  }
  get active() {
    return this.execution;
  }
  get preparing() {
    return this.preparation;
  }
  private get session() {
    return this.host.session();
  }
  private get doc() {
    return this.host.solution?.() ?? this.session.docs.find((d) => d.id === this.session.activeId)!;
  }
  private get checker() {
    const checker = this.host.checker?.();
    return checker?.text.trim() ? checker : undefined;
  }
  private get scorer() { return this.task.scoreMax === undefined ? undefined : this.host.scorer?.(); }
  get program() {
    return programKey(this.session, this.doc, this.checker, this.scorer);
  }
  private get task() {
    return taskFor(this.session, this.doc);
  }
  private notify(part: "status" | "results" | "output" | "all" = "all") {
    if (!this.disposed) {
      this.host.changed(part);
      if (this.execution) this.snapshotChanged?.(this.execution);
    }
  }
  selectDocument(id: string | null) {
    this.last = id ? (this.records.get(id) ?? null) : null;
  }
  clear() {
    this.records.clear();
    this.last = null;
  }
  forget(id: string) {
    this.records.delete(id);
  }
  async idle() {
    if (this.running) await this.running;
  }

  fresh(
    record: RunRecord,
    test: LocalTest,
    program = this.program,
  ) {
    return (
      record.program === program &&
      record.tests.some((t) => t.id === test.id && t.stdin === test.stdin &&
        (!this.task.outputOnly || t.providedOutput?.text === test.providedOutput?.text)) &&
      (!record.customChecker || record.checks.get(test.id) === checkKey(test, this.session.settings, true))
    );
  }
  result(record: RunRecord, test: LocalTest): Result | undefined {
    const base = record.rows.get(test.id);
    if (!base || !comparable(base) || record.customChecker) return base;
    const key = checkKey(test, this.session.settings);
    if (record.checks.get(test.id) === key) return base;
    const checked = record.derived.get(test.id);
    return checked?.key === key
      ? checked.row
      : { ...base, verdict: "checking", first_difference: null };
  }
  status(test: LocalTest, program: string) {
    if (!this.last) return "";
    if (!test.enabled) return "excluded";
    if (!this.last.rows.has(test.id))
      return this.execution === this.last && this.last.executingTests.some(t => t.id === test.id)
        ? "pending" : "not_run";
    if (!this.fresh(this.last, test, program)) return "stale";
    return (
      this.result(this.last, test)?.verdict ??
      (this.execution === this.last ? "pending" : "")
    );
  }
  staleReason(test: LocalTest) {
    const record = this.last;
    if (!record || !record.rows.has(test.id)) return "";
    if (record.source !== this.doc.text) return "Код изменён после запуска";
    if (record.program !== this.program)
      return record.customChecker || this.checker ? "Параметры запуска или код чекера изменены" : "Параметры запуска изменены";
    const previous = record.tests.find(t => t.id === test.id);
    if (!previous || previous.stdin !== test.stdin) return "Ввод изменён после запуска";
    if (this.task.outputOnly && previous.providedOutput?.text !== test.providedOutput?.text)
      return "Выходной файл изменён после проверки";
    if (record.customChecker && record.checks.get(test.id) !== checkKey(test, this.session.settings, true))
      return "Ожидаемый ответ изменён. Запустите тест повторно";
    return "";
  }
  async refreshChecks() {
    if (this.disposed) return;
    const record = this.last;
    if (!record || record.customChecker) return;
    const program = this.program;
    await Promise.all(
      this.task.tests.map(async (test) => {
        const row = record.rows.get(test.id);
        if (!row || !comparable(row) || !this.fresh(record, test, program))
          return;
        const key = checkKey(test, this.session.settings);
        if (record.checks.get(test.id) === key) return;
        const existing = record.derived.get(test.id);
        if (existing?.key === key) {
          if (existing.pending) await existing.pending;
          return;
        }
        const entry: Check = {
          key,
          row: { ...row, verdict: "checking", first_difference: null },
        };
        record.derived.set(test.id, entry);
        entry.pending = (async () => {
          try {
            const checked = await this.bridge.invoke<{
              verdict: string;
              first_difference: string | null;
            }>("compare_output", {
              row,
              expected: test.has_expected ? (test.expected ?? "") : null,
              checker: {
                mode: test.checker,
                absolute_epsilon: this.session.settings.absolute_epsilon,
                relative_epsilon: this.session.settings.relative_epsilon,
              },
              ...(test.alternatives?.length ? { alternatives: test.alternatives } : {}),
            });
            entry.row = { ...row, ...checked, checker_mode: test.has_expected ? test.checker : null };
          } catch (error) {
            entry.row = {
              ...row,
              verdict: "check_error",
              first_difference: readableError(error),
            };
          } finally {
            entry.pending = undefined;
            if (this.last === record) this.notify("results");
          }
        })();
        await entry.pending;
      }),
    );
  }
  scheduleChecks() {
    if (this.disposed) return;
    clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => {
      void this.host
        .track(() => this.refreshChecks())
        .catch((e) => this.host.fail(e));
    }, 120);
  }
  acceptResult(payload: { id: string; test: number; response: Result }) {
    if (this.disposed) return;
    const record = this.execution,
      test = record?.executingTests[payload.test];
    if (!record || record.id !== payload.id || !test) return;
    record.rows.set(test.id, payload.response);
    record.derived.delete(test.id);
    this.notify("results");
    this.scheduleChecks();
  }
  acceptProgress(payload: { id: string; phase: string; test: number }) {
    if (this.disposed) return;
    if (!this.execution || this.execution.id !== payload.id) return;
    this.execution.phase = /compil/i.test(payload.phase)
      ? "Компиляция…"
      : `Запуск ${payload.test + 1}…`;
    this.notify("output");
  }

  async run(scope: RunScope = "all", snapshot?: SnapshotRun) {
    if (
      this.disposed ||
      !this.host.available(!!snapshot) ||
      this.execution ||
      this.preparation
    )
      return;
    const task = () => snapshot?.task ?? this.task;
    const document = () => snapshot?.document ?? this.doc;
    const selectedId = task().selectedTest;
    const program = scope === "failed" ? this.program : "";
    const select = (test: LocalTest) => scope === "one" ? test.id === selectedId : test.enabled &&
      (typeof scope === "object" ? (test.category ?? "custom") === scope.category :
        scope === "failed" ? isFailure(this.status(test, program)) : true);
    const selected = new Set(task().tests.filter(select).map(test => test.id));
    if (!selected.size) {
      this.host.message(scope === "failed" ? "Нет актуальных упавших тестов." :
        "В выбранном наборе нет включённых тестов.");
      return;
    }
    if (task().source?.interactive && !task().outputOnly) {
      this.host.message(
        "Для ручного ввода в интерактивной задаче откройте вкладку «Запуск».",
        true,
      );
      return;
    }
    const pending: Preparation = {
      documentId: document().id,
      language: document().language,
    };
    this.preparation = pending;
    this.notify("status");
    try {
      const preparation = snapshot ? null : this.host.prepare();
      if (preparation) await preparation;
      if (!this.isCurrent(pending)) return;
      const languages = new Set<Language>(task().outputOnly ? [] : [document().language]);
      const scoreMax = task().scoreMax;
      const scorer = scoreMax === undefined ? undefined : snapshot ? snapshot.scorer : this.scorer;
      const sourceChecker = () => snapshot ? snapshot.checker : this.checker;
      if (scoreMax !== undefined && !scorer?.text.trim()) {
        this.host.message("Для проверки с баллами добавьте scorer.cpp или scorer.py.", true);
        return;
      }
      if (scorer) languages.add(scorer.language);
      else if (sourceChecker()) languages.add("cpp");
      const effective = () => effectiveRunSettings(this.session.settings, task());
      const missing = [...languages].filter(language =>
        !effective().tools[language].executable && !this.discovery.has(language),
      );
      if (missing.length) {
        missing.forEach(language => this.discovery.add(language));
        const reports = await this.host.discoverTools();
        if (!this.isCurrent(pending)) return;
        for (const language of missing) {
          const found = reports.find(
            (r) => r.language === language && r.tool.executable && !r.error,
          );
          if (found && !this.session.settings.tools[language].executable) {
            this.session.settings.tools[language] = found.tool;
            this.host.toolChanged();
          }
        }
      }
      const tool = effective().tools[document().language];
      if (!task().outputOnly && !tool.executable) {
        this.host.message(
          `Укажите ${document().language === "cpp" ? "компилятор C++" : "Python"} для запуска.`,
          true,
          true,
        );
        return;
      }
      const checker = scorer ? undefined : sourceChecker();
      if (checker && !effective().tools.cpp.executable) {
        this.host.message("Для check.cpp настройте компилятор C++.", true, true);
        return;
      }
      if (scorer && !effective().tools[scorer.language].executable) {
        this.host.message("Укажите инструмент для оценщика.", true, true);
        return;
      }
      if (
        !this.isCurrent(pending) ||
        !this.host.available(!!snapshot) ||
        this.execution ||
        document().id !== pending.documentId
      )
        return;
      const session = this.session,
        doc = document(), target = task();
      const taskId = target.id;
      const profile = effective();
      const settings = {
        ...structuredClone(profile),
        run_ms: runLimit(profile, target),
      };
      const allTests = structuredClone(target.tests);
      const tests = allTests.filter(t => selected.has(t.id));
      if (!tests.length) return;
      const previous = snapshot ? null : this.last;
      const record: RunRecord = {
        id: id("r"),
        documentId: doc.id,
        program: snapshot ? "" : programKey(session, doc, this.checker, scorer),
        tests: allTests,
        executingTests: tests,
        source: doc.text,
        limitMs: settings.run_ms,
        customChecker: !!checker || !!scorer,
        checks: new Map(tests.map((t) => [t.id, checkKey(t, settings, !!checker || !!scorer)])),
        rows: new Map(),
        derived: new Map(),
        complete: false,
        cancelled: false,
        phase: doc.language === "cpp" ? "Компиляция…" : "Запуск…",
      };
      // Reuse only results whose source, tool, limits and input are unchanged.
      if (previous?.program === record.program) {
        for (const test of allTests) {
          if (selected.has(test.id) || !this.fresh(previous, test, record.program)) continue;
          const row = previous.rows.get(test.id);
          if (!row) continue;
          record.rows.set(test.id, row);
          const key = previous.checks.get(test.id);
          if (key) record.checks.set(test.id, key);
        }
      }
      this.execution = record;
      this.snapshotChanged = snapshot?.changed;
      if (!snapshot) {
        this.last = record;
        this.records.set(doc.id, record);
      }
      this.preparation = null;
      this.notify();
      const batch = {
        id: record.id,
        language: doc.language,
        source: doc.text,
        tool: structuredClone(tool),
        tests: tests.map(test => ({ ...test, provided_output: test.providedOutput?.text })),
        ...(target.outputOnly ? { output_only: true } : {}),
        run_ms: settings.run_ms,
        compile_ms: settings.compile_ms,
        output_bytes: settings.output_bytes,
        absolute_epsilon: settings.absolute_epsilon,
        relative_epsilon: settings.relative_epsilon,
        ...(checker ? {
          custom_checker: {
            name: checker.name, language: "cpp", source: checker.text, tool: settings.tools.cpp,
          },
        } : {}),
        ...(scorer ? { scoring: { maximum: scoreMax, program: {
          name: scorer.name, language: scorer.language, source: scorer.text, tool: settings.tools[scorer.language],
        } } } : {}),
      };
      this.running = (async () => {
        try {
          const recorder = snapshot ? undefined : new HistoryRecorder(this.bridge);
          if (recorder) await recorder.record(doc, "run", batch.source);
          if (record.cancelled || !this.host.alive() || this.disposed) return;
          if (recorder?.warning) this.host.message(recorder.warning, true);
          const rows = await this.bridge.invoke<Result[]>("run_batch", {
            batch,
          });
          if (this.disposed) return;
          rows.forEach((row, index) => {
            if (tests[index]) record.rows.set(tests[index].id, row);
          });
          if (this.last === record) await this.refreshChecks();
          if (this.last === record && !record.cancelled) {
            const program = this.program;
            const attention = this.task.tests.flatMap(test => {
              if (!selected.has(test.id) || !this.fresh(record, test, program)) return [];
              const verdict = this.result(record, test)?.verdict;
              return verdict && !["passed", "checking", "cancelled"].includes(verdict) ? [{ test, verdict }] : [];
            });
            const first = attention.find(item => isFailure(item.verdict))
              ?? attention.find(item => item.test.id === this.task.selectedTest) ?? attention[0];
            if (first) this.host.selectExample(first.test.id);
          }
        } catch (error) {
          if (!this.disposed) this.host.fail(error);
        } finally {
          record.complete = true;
          if (snapshot && !this.disposed) snapshot.changed(record);
          if (!snapshot && record.rows.size) this.host.completed?.(record, taskId);
          if (this.execution === record) this.execution = null;
          this.snapshotChanged = undefined;
          this.notify();
        }
      })();
      await this.running;
    } finally {
      if (this.preparation === pending) this.preparation = null;
      this.notify("status");
    }
  }
  private isCurrent(pending: Preparation) {
    return this.preparation === pending && !this.disposed && this.host.alive();
  }
  cancelPreparation() {
    if (this.preparation) this.discovery.clear();
    this.preparation = null;
  }
  async stop() {
    this.cancelPreparation();
    this.notify("status");
    if (!this.execution) return;
    this.execution.cancelled = true;
    this.execution.phase = "Останавливаем…";
    this.notify("output");
    await this.bridge.invoke("cancel");
  }
  dispose() {
    this.disposed = true;
    this.cancelPreparation();
    clearTimeout(this.checkTimer);
  }
}
