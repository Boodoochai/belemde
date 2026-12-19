import type { LocalTest, Result } from "./model";
import { verdicts } from "./model";
import { testTone } from "./test-status";
import type { CodeEditor } from "./editor";
import { diagnostics, ownDiagnostic, firstDifferenceRows } from "./workspace";
import { runtimeHint } from "./runtime-hints";
import { element, text } from "./rendering";
const millisecondFormatter = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 0,
  }),
  fractionFormatter = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 1,
  }),
  secondFormatter = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 2,
  });
export function readableDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms >= 1000) return `${secondFormatter.format(ms / 1000)} с`;
  return `${(ms < 10 ? fractionFormatter : millisecondFormatter).format(ms)} мс`;
}
function appendLog(parent: HTMLElement, label: string, text: string) {
  if (!text) return;
  const details = document.createElement("details");
  details.append(element("summary", label), element("pre", text, "raw-log"));
  parent.append(details);
}

export class ResultView {
  private content: unknown[] | undefined;
  private locations: ReturnType<typeof diagnostics> = [];
  constructor(
    private $: <T extends HTMLElement = HTMLElement>(id: string) => T,
  ) {}
  render(
    test: LocalTest,
    row: Result | undefined,
    current: boolean,
    phase: string | undefined,
    editor: CodeEditor | undefined,
    name: string,
    staleReason = "",
    limitMs?: number,
  ) {
    const $ = this.$;
    const body = $("result-body"),
      badge = $("result-badge"), time = $("result-time");

    $("result-pane").hidden = !row && !phase;
    $("result-stale").hidden = !row || current;
    $("result-stale").textContent = staleReason || "Результат относится к предыдущему запуску";
    const hasDiff = !!row && row.verdict === "mismatch" && !row.custom_checker && current;
    $("result-actions").hidden = !hasDiff && !row?.stdout;
    $("expand-diff").hidden = !hasDiff;
    $("expand-output").hidden = hasDiff || !row?.stdout;
    const key = [
      test.id,
      name,
      row?.verdict,
      row?.stdout,
      row?.stderr,
      row?.run_ms,
      row?.first_difference,
      row?.custom_checker,
      row?.truncated,
      row?.verdict === "timeout" ? limitMs : null,
      row?.verdict === "mismatch" ? test.expected : null,
      row ? null : phase,
    ];
    const rebuild =
      !this.content ||
      key.some((value, index) => value !== this.content![index]);
    if (rebuild) {
      this.locations = row?.stderr ? diagnostics(row.stderr).filter(d => ownDiagnostic(d, name)) : [];
      this.content = key;
      body.replaceChildren();
    }
    if (!row) {
      editor?.setCompilerMarks([]);
      body.classList.remove("stale");
      badge.className = "";
      text(time, "");
      time.title = "";
      text(badge, phase || "Вывод");
      if (rebuild)
        body.append(
          element(
            "p",
            !!phase ? "Ожидаем результат…" : "Вывод программы появится здесь.",
            "empty-output",
          ),
        );
      return;
    }
    const info = verdicts[row.verdict];
    text(badge, row.verdict === "executed"
        ? "Выполнено без проверки"
        : row.verdict === "checking"
          ? "Сравниваем…"
          : row.verdict === "check_error"
            ? "Не удалось сравнить"
            : (info?.text ?? row.verdict));
    badge.className = current ? testTone(row.verdict) : "neutral";
    body.classList.toggle("stale", !current);
    const metrics = [];
    if (row.run_ms != null) metrics.push(readableDuration(row.run_ms));
    if (row.cache_hit) metrics.push("кэш");
    if (row.peak_memory_bytes != null)
      metrics.push(`${fractionFormatter.format(row.peak_memory_bytes / 1048576)} МиБ (Windows)`);
    if (row.score != null)
      metrics.push(`${row.score} / ${row.score_max} · оценщик`);
    if (row.verdict === "passed" || row.verdict === "mismatch") {
      const labels: Record<string, string> = {
        exact: "точно", tokens: "токены", float: "числа", "unordered-lines": "строки без порядка",
      };
      const mode = row.checker_mode ?? test.checker;
      const checker = row.custom_checker ? "check.cpp" : labels[mode] ?? mode;
      metrics.push(checker);
    }
    text(time, metrics.join(" · "));
    time.title = [
      row.tool_version,
      row.cache_hit ? "Повторно использована проверенная сборка" :
        row.compile_ms == null ? "" : `Компиляция: ${readableDuration(row.compile_ms)}`,
    ].filter(Boolean).join("\n");
    if (rebuild) {
      if (row.stdout && (row.verdict !== "mismatch" || row.custom_checker)) body.append(element("pre", row.stdout, "program-output"));
      else if (!row.stdout && ["executed", "passed", "mismatch"].includes(row.verdict))
        body.append(element("p", "Пустой вывод", "empty-output"));
      if (
        [
          "compile_error",
          "syntax_error",
          "runtime_error",
          "tool_error",
          "cleanup_error",
        ].includes(row.verdict)
      ) {
        const locations = this.locations;
        const primary = locations.find(d => d.severity === "error");
        const summary =
          primary?.text ?? row.stderr.trim().split(/\r?\n/).filter(Boolean).at(-1) ??
          badge.textContent ??
          "Ошибка";
        if (!primary) body.prepend(element("p", summary, "error-summary"));
        const hint = row.verdict === "runtime_error" ? runtimeHint(row.stderr) : undefined;
        if (hint) body.append(element("p", hint, "field-help"));
        const links = primary ? [primary, ...locations.filter(d => d !== primary)] : locations;
        for (const d of links.slice(0, 6)) {
          const button = element(
            "button",
            `Строка ${d.line}: ${d.text}`,
            "diagnostic-link",
          );
          button.dataset.line = String(d.line);
          button.dataset.column = String(d.column);
          button.toggleAttribute("disabled", !current);
          if (d === primary) body.prepend(button);
          else body.append(button);
        }
        appendLog(body, "Полный текст ошибки", row.stderr);
      } else appendLog(body, "Сообщения программы", row.stderr);
      if (row.verdict === "timeout") body.append(element("p", `Превышен локальный лимит${limitMs === undefined ? "" : ` ${readableDuration(limitMs)}`}. Время включает запуск процесса.`, "error-summary"));
      if (row.verdict === "output_limit" || row.truncated) body.append(element("p", "Вывод достиг лимита и обрезан.", "error-summary"));
      if (row.first_difference) {
        const token = !row.custom_checker && /^Token (\d+): actual (".*"); expected (".*") \(context capped/.exec(row.first_difference);
        const count = !row.custom_checker && /^Token count: actual (\d+), expected (\d+)$/.exec(row.first_difference);
        const difference = token ? `Токен ${token[1]} · ожидалось ${token[3]}, получено ${token[2]}`
          : count ? `Число токенов · ожидалось ${count[2]}, получено ${count[1]}` : row.first_difference;
        body.prepend(element("p", difference, "difference-summary"));
      }
      if (row.verdict === "mismatch" && !row.custom_checker) {
        const details = document.createElement("details");
        details.className = "diff-details";
        details.open = true;
        details.append(element("summary", "Первое различие"));
        const table = document.createElement("table");
        table.className = "diff-table";
        const head = document.createElement("tr");
        for (const title of ["Стр.", "Ожидается", "Получено"])
          head.append(element("th", title));
        table.append(head);
        for (const line of firstDifferenceRows(test.expected ?? "", row.stdout)) {
          const tr = document.createElement("tr");
          tr.classList.toggle("different", line.different);
          for (const value of [
            String(line.line),
            line.expected ?? "∅",
            line.actual ?? "∅",
          ])
            tr.append(element("td", value));
          table.append(tr);
        }
        details.append(table);
        body.append(details);
        appendLog(body, "Полный вывод", row.stdout || "(пустой вывод)");
      }
    }
    body
      .querySelectorAll<HTMLButtonElement>(".diagnostic-link")
      .forEach((button) => (button.disabled = !current || !editor));
    body
      .querySelectorAll<HTMLElement>(".difference-summary,.diff-details")
      .forEach((node) => (node.hidden = !current));
    editor?.setCompilerMarks(
      current
        ? this.locations.filter(d => d.severity !== "note")
            .map((d) => ({
              line: d.line,
              from:
                editor?.view.state.doc.line(
                  Math.min(d.line, editor.view.state.doc.lines),
                ).from ?? 0,
              message: d.text,
              severity: d.severity === "warning" ? "warning" : "error",
            }))
        : [],
    );
  }
}
