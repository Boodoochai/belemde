import { ChangeSet, Text, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { LSPPlugin } from "@codemirror/lsp-client";
import type { Bridge } from "./bridge";
import type { Language, Tool } from "./model";

type Edit = { from: number; to: number; insert: string };
type Position = { line: number; character: number };
type LspEdit = { range: { start: Position; end: Position }; newText: string };
export type FormatResult = "formatted" | "unchanged" | "stale";
export async function formatCode(
  view: EditorView,
  language: Language,
  tool: Tool,
  bridge: Bridge,
  stillCurrent: () => boolean = () => true,
): Promise<FormatResult> {
  if (view.state.readOnly) return "stale";
  const before = view.state.doc,
    plugin = LSPPlugin.get(view);
  const source = before.toString();
  if (new TextEncoder().encode(source).length > 1048576)
    throw new Error("Форматирование доступно для исходников до 1 МиБ.");
  let edits: Edit[], expected: string | undefined;
  if (language === "cpp") {
    if (!plugin)
      throw new Error(
        "Для форматирования C++ выберите компилятор и дождитесь анализа.",
      );
    plugin.client.sync();
    const result = await plugin.client.request<unknown, LspEdit[] | null>(
      "textDocument/formatting",
      {
        textDocument: { uri: plugin.uri },
        options: {
          tabSize: 4,
          insertSpaces: true,
          trimTrailingWhitespace: true,
          insertFinalNewline: true,
        },
      },
    );
    if (view.state.doc !== before || LSPPlugin.get(view) !== plugin)
      return "stale";
    edits = (result ?? []).map((edit) => ({
      from: plugin.fromPosition(edit.range.start),
      to: plugin.fromPosition(edit.range.end),
      insert: edit.newText,
    }));
  } else {
    if (!tool.executable)
      throw new Error("Сначала выберите Python в настройках инструментов.");
    const result = await bridge.invoke<{ edits: Edit[]; text: string }>(
      "format_python",
      { python: tool.executable, source },
    );
    if (view.state.doc !== before || !view.dom.isConnected) return "stale";
    edits = result.edits;
    expected = result.text;
  }
  if (!stillCurrent() || !view.dom.isConnected || view.state.readOnly)
    return "stale";
  if (!Array.isArray(edits) || edits.length > 20000)
    throw new Error("Неверный ответ форматтера.");
  edits.sort((a, b) => a.from - b.from);
  let end = 0;
  for (const edit of edits) {
    if (
      !Number.isInteger(edit.from) ||
      !Number.isInteger(edit.to) ||
      edit.from < end ||
      edit.to < edit.from ||
      edit.to > before.length ||
      typeof edit.insert !== "string"
    )
      throw new Error("Форматтер вернул неверный диапазон.");
    end = edit.to;
  }
  const changes = ChangeSet.of(
    edits.map((e) => ({ ...e, insert: Text.of(e.insert.split(/\r\n?|\n/)) })),
    before.length,
  );
  if (expected !== undefined && changes.apply(before).toString() !== expected)
    throw new Error("Правки форматтера не соответствуют результату.");
  if (changes.empty || changes.apply(before).eq(before)) return "unchanged";
  view.dispatch({
    changes,
    annotations: [
      Transaction.userEvent.of("input.format"),
      isolateHistory.of("full"),
    ],
  });
  return "formatted";
}
