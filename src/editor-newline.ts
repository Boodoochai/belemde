import { countColumn, EditorSelection, Text } from "@codemirror/state";
import type { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, getIndentation, IndentContext, indentString, syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { Language } from "./model";

type Tree = ReturnType<typeof syntaxTree>;
type Node = Tree["topNode"];
const leadingWhitespace = /^[ \t]*/;
const trailingWhitespace = /[ \t]*$/;

function width(state: EditorState, indent: string) {
  return countColumn(indent, state.tabSize);
}

function lineIndent(state: EditorState, pos: number) {
  return leadingWhitespace.exec(state.doc.lineAt(pos).text)![0];
}

function closingBrace(tree: Tree, open: number, close: number) {
  const left = tree.resolveInner(open, 1), right = tree.resolveInner(close, 1);
  const parent = left.parent;
  return left.name === "{" && right.name === "}" && parent && parent.name !== "FormatReplacement" &&
    parent.from === right.parent?.from && parent.to === right.parent.to && parent.type === right.parent.type;
}

function pythonBodyIndent(state: EditorState, node: Node, pos: number): string | undefined {
  // The Python grammar models existing suites at their actual indentation,
  // even when the file uses two spaces or tabs for each level.
  let statement: Node | undefined;
  for (let part: Node | null = node; part; part = part.parent) {
    if (["(", "[", "{"].includes(part.firstChild?.name ?? "") &&
        (part.to > pos || part.lastChild?.type.isError)) return undefined;
    if (part.type.is("Statement") && !statement) statement = part;
    if (!statement || (part.name !== "Body" && part.name !== "MatchBody")) continue;
    const start = state.doc.lineAt(statement.from);
    if (start.from !== state.doc.lineAt(part.from).from) return lineIndent(state, statement.from);
    // The suite is on the same line as its header, such as "if ready: pass".
    // Continue at the outer suite's level.
    statement = undefined;
  }
  return statement ? lineIndent(state, statement.from) : undefined;
}

function indentation(state: EditorState, style: string, target: number) {
  const column = width(state, style);
  return target >= column ? style + " ".repeat(target - column) : indentString(state, target);
}

function appendedIndent(state: EditorState, style: string, suffix: string, target: number) {
  const column = width(state, suffix);
  // With a tab in the suffix, only adding whole tab stops can change its width.
  const end = suffix.includes("\t") ? column + Math.floor((target - column) / state.tabSize) * state.tabSize : target;
  return indentation(state, style, Math.max(0, end - column));
}

export function insertIndentedLine(view: EditorView, language: Language) {
  const { state } = view;
  if (state.readOnly || view.composing) return false;
  const end = state.doc.lineAt(state.selection.ranges.at(-1)!.to).to;
  const tree = ensureSyntaxTree(state, end, 25) ?? syntaxTree(state);
  view.dispatch(state.changeByRange(range => {
    const line = state.doc.lineAt(range.from), prefix = state.sliceDoc(line.from, range.from);
    const suffix = state.sliceDoc(range.to, state.doc.lineAt(range.to).to);
    const spacesAfter = leadingWhitespace.exec(suffix)![0];
    const indent = lineIndent(state, line.from);
    const contentEnd = range.from - trailingWhitespace.exec(prefix)![0].length;
    const open = contentEnd - 1, close = range.to + spacesAfter.length;
    const split = range.empty && open >= line.from && close < line.to &&
      state.doc.sliceString(open, open + 1) === "{" && state.doc.sliceString(close, close + 1) === "}" &&
      closingBrace(tree, open, close);
    if (split) {
      const context = new IndentContext(state, { simulateBreak: open + 1, simulateDoubleBreak: true });
      const column = width(state, indent);
      const inside = getIndentation(context, open + 1) ?? column + context.unit;
      const innerIndent = indentation(state, indent, inside);
      return {
        changes: { from: open + 1, to: close, insert: Text.of(["", innerIndent, indent]) },
        range: EditorSelection.cursor(open + 2 + innerIndent.length),
      };
    }

    const context = new IndentContext(state, { simulateBreak: range.from });
    const column = width(state, indent);
    const inferred = getIndentation(context, range.from);
    let next = inferred ?? column;
    let style = indent;
    if (language === "python" && inferred !== null && range.empty && /^[ \t]*(?:#.*)?$/.test(suffix) &&
        contentEnd > line.from && !prefix.trimEnd().endsWith("\\")) {
      let node = tree.resolveInner(contentEnd, -1);
      let lastCode = contentEnd;
      if (node.name === "Comment" && node.from > line.from) {
        const before = state.sliceDoc(line.from, node.from).trimEnd();
        if (before) {
          lastCode = line.from + before.length;
          node = tree.resolveInner(lastCode, -1);
        }
      }
      // A trailing colon introduces a suite; let the grammar calculate its level.
      const body = node.name === ":" ? undefined : pythonBodyIndent(state, node, lastCode);
      if (body !== undefined) {
        next = width(state, body);
        style = body;
      }
    }
    // Spaces already to the right of the cursor move with that text.
    const movedIndent = /\S/.test(suffix) ? spacesAfter : "";
    const added = appendedIndent(state, style, movedIndent, next);
    return {
      changes: { from: range.from, to: range.to, insert: Text.of(["", added]) },
      range: EditorSelection.cursor(range.from + added.length + 1),
    };
  }), { scrollIntoView: true, userEvent: "input" });
  return true;
}
