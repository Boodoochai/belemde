import { Text } from "@codemirror/state";
import { LSPPlugin } from "@codemirror/lsp-client";
import type { EditorView } from "@codemirror/view";

export type Position = { line: number; character: number };
export type Range = { start: Position; end: Position };
export type Location = { uri: string; range: Range };
type SymbolInfo = {
  name: string;
  kind: number;
  selectionRange?: Range;
  location?: Location;
  children?: SymbolInfo[];
};
type TextEdit = { range: Range; newText: string };
type WorkspaceEdit = {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: { textDocument?: { uri: string }; edits?: TextEdit[] }[];
};

export function offset(doc: Text, position: Position) {
  if (!Number.isInteger(position?.line) || position.line < 0 || position.line >= doc.lines ||
      !Number.isInteger(position.character) || position.character < 0) throw Error("Неверная позиция в ответе сервера.");
  const line = doc.line(position.line + 1);
  if (position.character > line.length) throw Error("Позиция относится к другой версии файла.");
  return line.from + position.character;
}

export async function codeRequest(view: EditorView, action: "outline" | "references" | "rename", newName?: string) {
  const plugin = LSPPlugin.get(view);
  if (!plugin) throw Error("Дождитесь подключения языкового сервера.");
  const doc = view.state.doc;
  const position = plugin.toPosition(view.state.selection.main.head);
  const method = { outline: "documentSymbol", references: "references", rename: "rename" }[action];
  plugin.client.sync();
  const result = await plugin.client.request<unknown, SymbolInfo[] | Location[] | WorkspaceEdit | null>("textDocument/" + method, {
    textDocument: { uri: plugin.uri },
    ...(action !== "outline" ? { position } : {}),
    ...(action === "references" ? { context: { includeDeclaration: true } } : {}),
    ...(action === "rename" ? { newName } : {}),
  });
  if (view.state.doc !== doc || LSPPlugin.get(view) !== plugin) throw Error("Файл изменился. Повторите запрос.");
  return { result, uri: plugin.uri };
}

const outlineKinds = new Set([5, 6, 9, 10, 11, 12, 23, 26]);
export function outline(value: unknown, uri: string) {
  const locations: { name: string; location: Location }[] = [];
  function visit(symbols: SymbolInfo[], level: number) {
    for (const symbol of symbols) {
      if (!symbol || locations.length >= 500) return;
      if (outlineKinds.has(symbol.kind) && typeof symbol.name === "string") {
        const location = symbol.location ?? (symbol.selectionRange && { uri, range: symbol.selectionRange });
        if (location) locations.push({ name: symbol.name, location });
      }
      if (level < 16 && Array.isArray(symbol.children)) visit(symbol.children, level + 1);
    }
  }
  if (Array.isArray(value)) visit(value, 0);
  return locations;
}

export function workspaceEdits(value: unknown) {
  const result = value as WorkspaceEdit | null;
  if (!result) return [];
  const changes: { uri: string; edit: TextEdit }[] = [];
  const append = (uri: string | undefined, edits: TextEdit[] | undefined) => {
    if (!uri || !Array.isArray(edits) || changes.length + edits.length > 4096)
      throw Error("Сервер предложил неподдерживаемые или слишком большие изменения.");
    for (const edit of edits) {
      if (typeof edit?.newText !== "string" || !edit.range) throw Error("Сервер вернул неверную правку.");
      changes.push({ uri, edit });
    }
  };
  if (Array.isArray(result.documentChanges)) {
    for (const change of result.documentChanges) append(change?.textDocument?.uri, change?.edits);
  } else if (result.changes && typeof result.changes === "object") {
    for (const [uri, edits] of Object.entries(result.changes)) append(uri, edits);
  }
  return changes;
}

export const asEditorText = (value: string) => Text.of(value.split(/\r\n?|\n/));
