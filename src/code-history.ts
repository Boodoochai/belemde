import { showDialog } from "./ui-navigation";
import { replaceSource } from "./source-text";
import type { Bridge } from "./bridge";
import type { CodeEditor } from "./editor";
import type { DocumentModel } from "./model";
import { readableError } from "./model";
import { sourceKey, snapshot } from "./source-history";
export { sourceKey, snapshot, HistoryRecorder } from "./source-history";

// A bounded single-hunk diff: unchanged prefix/suffix are collapsed, changed text stays exact.
export function sourceDiff(before: string, after: string) {
  const a = before.split("\n"),
    b = after.split("\n");
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - end - 1] === b[b.length - end - 1]
  )
    end++;
  if (start === a.length && start === b.length) return "Изменений нет.";
  return [
    `@@ ${start + 1} · −${a.length - start - end} +${b.length - start - end} @@`,
    ...a.slice(start, a.length - end).map((s) => "- " + s),
    ...b.slice(start, b.length - end).map((s) => "+ " + s),
  ].join("\n");
}
export class CodeHistory {
  private dialog = document.createElement("dialog");
  private generation = 0;
  constructor(
    private bridge: Bridge,
    root: HTMLElement,
  ) {
    this.dialog.className = "history-dialog";
    this.dialog.setAttribute("data-browse", "");
    this.dialog.setAttribute("aria-label", "История кода");
    root.append(this.dialog);
    this.dialog.addEventListener("close", () => this.generation++);
    this.dialog.addEventListener("cancel", () => this.generation++);
  }
  async open(doc: DocumentModel, editor: CodeEditor) {
    const generation = ++this.generation,
      key = sourceKey(doc),
      current = doc.text;
    this.dialog.replaceChildren();
    const top = document.createElement("div");
    top.className = "dialog-top";
    const title = document.createElement("h2");
    title.textContent = "История кода";
    const close = document.createElement("button");
    close.className = "icon-button";
    close.textContent = "×";
    close.setAttribute("aria-label", "Закрыть историю");
    close.onclick = () => {
      this.generation++;
      this.dialog.close();
    };
    top.append(title, close);
    const content = document.createElement("div");
    content.className = "history-content";
    const name = document.createElement("p");
    name.className = "history-file";
    name.textContent = doc.name;
    name.title = doc.path ?? "Черновик";
    const rows = document.createElement("select");
    rows.setAttribute("size", "4");
    rows.className = "choice-list";
    rows.setAttribute("aria-label", "Версия кода");
    rows.disabled = true;
    const state = document.createElement("p");
    state.className = "field-help";
    state.setAttribute("role", "status");
    state.textContent = "Загрузка версий…";
    const diff = document.createElement("pre");
    diff.className = "source-diff";
    diff.tabIndex = 0;
    diff.setAttribute("aria-label", "Изменения при восстановлении");
    const error = document.createElement("p");
    error.className = "inline-error";
    error.setAttribute("role", "alert");
    const footer = document.createElement("div");
    footer.className = "dialog-bottom";
    const hint = document.createElement("span");
    hint.className = "field-help";
    hint.textContent = "Возврат меняет редактор · Ctrl+Z отменит";
    const restore = document.createElement("button");
    restore.className = "primary-button";
    restore.textContent = "Вернуть эту версию";
    restore.disabled = true;
    footer.append(hint, restore);
    content.append(name, rows, state, diff, error);
    this.dialog.append(top, content, footer);
    showDialog(this.dialog);
    const live = () => generation === this.generation && this.dialog.open;
    try {
      const versions = await this.bridge.invoke<
        { id: string; time: number; reason: string }[]
      >("history", { action: "list", key });
      if (!live()) return;
      const reasons: Record<string, string> = {
        save: "сохранение",
        previous_save: "до сохранения",
        run: "запуск",
        debug: "отладка",
        before_restore: "до возврата",
      };
      for (const v of versions) {
        const option = document.createElement("option");
        option.value = v.id;
        option.textContent = `${new Date(v.time).toLocaleString()} · ${reasons[v.reason] ?? v.reason}`;
        rows.append(option);
      }
      if (!versions.length) {
        state.textContent =
          "Версии появятся после запуска, отладки или сохранения.";
        diff.hidden = true;
        rows.hidden = true;
        return;
      }
      rows.disabled = false;
      let revision = 0,
        selected = "",
        restoring = false;
      const load = async () => {
        const request = ++revision;
        restore.disabled = true;
        error.textContent = "";
        state.textContent = "Загрузка версии…";
        diff.setAttribute("aria-busy", "true");
        try {
          const text = await this.bridge.invoke<string>("history", {
            action: "read",
            key,
            revision: rows.value,
          });
          if (!live() || request !== revision) return;
          selected = text;
          const lines = sourceDiff(current, text).split("\n"),
            limit = 400;
          diff.replaceChildren();
          for (const line of lines.slice(0, limit)) {
            const row = document.createElement("span");
            row.className = line.startsWith("+ ")
              ? "diff-add"
              : line.startsWith("- ")
                ? "diff-remove"
                : "diff-context";
            row.textContent = line;
            diff.append(row);
          }
          state.textContent =
            text === current
              ? "Это текущая версия."
              : lines.length > limit
                ? `Показаны первые ${limit} из ${lines.length} строк различий. Восстановится полный текст.`
                : "Сравнение текущего кода с выбранной версией.";
          restore.disabled = text === current;
        } catch (e) {
          if (live() && request === revision) {
            error.textContent = readableError(e);
            state.textContent = "Версия недоступна.";
          }
        } finally {
          if (live() && request === revision) diff.removeAttribute("aria-busy");
        }
      };
      rows.onchange = () => {
        void load();
      };
      restore.onclick = () => {
        if (restoring || restore.disabled) return;
        restoring = true;
        restore.disabled = true;
        rows.disabled = true;
        void (async () => {
          if (doc.text !== current)
            throw Error("Код изменился. Откройте историю заново.");
          await snapshot(this.bridge, doc, "before_restore");
          if (!live()) return;
          if (doc.text !== current)
            throw Error("Код изменился; возврат отменён.");
          replaceSource(editor.view, selected);
          editor.focus();
          this.generation++;
          this.dialog.close();
        })()
          .catch((e) => {
            if (live()) error.textContent = readableError(e);
          })
          .finally(() => {
            if (live()) {
              restoring = false;
              rows.disabled = false;
              restore.disabled = selected === current;
            }
          });
      };
      await load();
    } catch (e) {
      if (live()) {
        error.textContent = readableError(e);
        state.textContent = "Не удалось открыть историю.";
      }
    }
  }
  dispose() {
    this.generation++;
    this.dialog.remove();
  }
}
