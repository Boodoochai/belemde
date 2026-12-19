import { verdicts } from "./model";

export const testStates: Record<string, {symbol: string; label: string}> = {
  passed: {symbol: "✓", label: "ответ совпал"},
  scored: {symbol: "✓", label: "оценено"},
  missing_output: {symbol: "!", label: "выходной файл не выбран"},
  executed: {symbol: "○", label: "выполнено без проверки"},
  mismatch: {symbol: "≠", label: "ответ не совпал"},
  timeout: {symbol: "◷", label: "лимит времени"},
  output_limit: {symbol: "!", label: "лимит вывода"},
  compile_error: {symbol: "!", label: "ошибка сборки"},
  syntax_error: {symbol: "!", label: "ошибка синтаксиса"},
  runtime_error: {symbol: "!", label: "ошибка выполнения"},
  tool_error: {symbol: "!", label: "инструмент недоступен"},
  cleanup_error: {symbol: "!", label: "не удалось остановить"},
  check_error: {symbol: "!", label: "ошибка сравнения"},
  checking: {symbol: "…", label: "сравнение"},
  cancelled: {symbol: "■", label: "остановлен"},
  stale: {symbol: "↻", label: "результат до изменений"},
  excluded: {symbol: "−", label: "исключён из общего запуска"},
  running: {symbol: "…", label: "выполняется"},
  pending: {symbol: "…", label: "ожидает запуска"},
  not_run: {symbol: "", label: "не запускался"},
};
export const isFailure = (status: string) =>
  ["mismatch", "timeout", "output_limit", "runtime_error", "compile_error", "syntax_error", "tool_error", "cleanup_error", "check_error", "missing_output"].includes(status);
export function testTone(status: string): string {
  if (["checking", "stale", "running", "pending"].includes(status)) return "warning";
  if (status === "check_error" || status === "internal_error") return "danger";
  return verdicts[status]?.tone ?? "neutral";
}
export function testSummary(statuses: string[]) {
  const counts = new Map<string, number>();
  for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  const attempted = [...counts.keys()].filter(status => status !== "excluded" && status !== "not_run");
  if (attempted.length === 1 && attempted[0] === "compile_error") return "Ошибка компиляции · тесты не выполнены";
  if (attempted.length === 1 && attempted[0] === "tool_error") return "Инструмент недоступен · тесты не выполнены";
  const groups: [string[], string][] = [
    [["passed"], "Совпадений"], [["scored"], "Оценено"], [["mismatch"], "Расхождений"],
    [["executed"], "Без проверки"],
    [["runtime_error", "syntax_error", "compile_error", "tool_error", "cleanup_error", "check_error", "timeout", "output_limit", "missing_output"], "Ошибок"],
    [["stale"], "До изменений"], [["pending", "running", "checking"], "В процессе"],
    [["cancelled"], "Остановлено"], [["not_run"], "Без запуска"], [["excluded"], "Исключено"],
  ];
  return groups.map(([keys, label]) => {
    const n = keys.reduce((sum, key) => sum + (counts.get(key) ?? 0), 0);
    return n ? `${label} ${n}` : "";
  }).filter(Boolean).join(" · ");
}
