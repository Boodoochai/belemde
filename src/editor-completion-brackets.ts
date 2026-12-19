import { insertBracket } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState, StateEffect } from "@codemirror/state";
import type { Language } from "./model";

type Tree = NonNullable<ReturnType<typeof ensureSyntaxTree>>;
type Node = Tree["topNode"];
const closing = { "(": ")", "[": "]", "{": "}" } as const;
type Opening = keyof typeof closing;
type Pair = { open: number; close: number; symbol: Opening };
type Frame = { symbol: Opening; close: Node | null; owner: Node };
type ExpressionBrace = { offset: number; frame?: Frame };
export type CompletionInsertion = {
  to: number;
  text: string;
  cursor: number;
  pairs: Pair[];
};

function opening(symbol: string): symbol is Opening {
  return symbol === "(" || symbol === "[" || symbol === "{";
}

export function closingBracketFor(symbol: string) {
  return opening(symbol) ? closing[symbol] : undefined;
}

function inLiteral(node: Node) {
  for (let scope: Node | null = node; scope; scope = scope.parent) {
    if (scope.name === "FormatReplacement") return false;
    if (/Comment$|String$|^CharLiteral$/.test(scope.name)) return true;
  }
  return false;
}

function enclosingBrackets(tree: Tree, pos: number) {
  const frames: Frame[] = [];
  for (let node: Node | null = tree.resolveInner(pos, -1); node && !node.type.isTop; node = node.parent) {
    for (let token = node.firstChild; token && token.to <= pos; token = token.nextSibling) {
      if (!opening(token.name)) continue;
      const symbol = token.name;
      const close = node.getChild(closing[symbol], symbol);
      if (close && close.from < pos) continue;
      frames.push({ symbol, close, owner: node });
      break;
    }
  }
  return frames;
}

function controlHeader(owner: Node) {
  const statement = owner.name === "ConditionClause" ? owner.parent : owner;
  return statement && /^(?:ForStatement|ForRangeLoop|IfStatement|WhileStatement|SwitchStatement|CatchClause)$/.test(statement.name)
    ? statement : null;
}

function compatibleClose(state: EditorState, close: Node, from: number, lineEnd: number) {
  return close.from >= from && close.to <= lineEnd && /^[ \t]*$/.test(state.sliceDoc(from, close.from));
}

function hasBody(owner: Node, close: Node | null) {
  const body = owner.name === "ConditionClause" ? owner.nextSibling : close?.nextSibling;
  return !!controlHeader(owner) && !!body?.name.endsWith("Statement");
}

function recoverClosingBracket(state: EditorState, pos: number, to: number, input: string, frame: Frame) {
  const suffix = state.sliceDoc(to, state.doc.lineAt(pos).to);
  const from = to + (/^[ \t]*/.exec(suffix)?.[0].length ?? 0);
  if (state.sliceDoc(from, from + 1) !== closing[frame.symbol]) return null;
  // An empty condition can leave the typed closer under a recovery node.
  // Only claim it if completing the header assigns it to the same opener.
  const repaired = state.update({ changes: { from: pos, to: from + 1, insert: input }, filter: false }).state;
  const end = pos + input.length;
  const parsed = ensureSyntaxTree(repaired, Math.min(repaired.doc.length, end + 256), 8);
  const close = parsed?.resolveInner(end - 1, 1);
  const owner = close?.parent;
  if (close?.name !== closing[frame.symbol] || !owner ||
      owner.type !== frame.owner.type || owner.from !== frame.owner.from) return null;
  return { to: from + 1, hasBody: hasBody(owner, close) };
}

function validExpressionBrace(node: Node, language: Language, header: boolean) {
  const owner = node.parent;
  if (node.name !== "{" || !owner) return false;
  if (language === "python") {
    return /^(?:Dictionary|Set)(?:Expression|Comprehension(?:Expression)?)$/.test(owner.name) ||
      owner.name === "FormatReplacement";
  }
  if (owner.name === "CompoundStatement") return owner.parent?.name === "LambdaExpression";
  if (owner.name !== "InitializerList") return false;
  // C++ recovery can parse the operand in `++i {}` as a braced temporary.
  // A generated block after an increment still belongs outside the header.
  return header
    ? owner.parent?.name === "CompoundLiteralExpression" && owner.parent.parent?.name !== "UpdateExpression"
    : true;
}

function moveBraceOutsideHeader(
  state: EditorState, pos: number, input: string, { offset, frame }: ExpressionBrace, pairs: boolean,
) {
  if (!frame || frame.symbol !== "(" || !controlHeader(frame.owner)) return null;
  const prefix = input.slice(0, offset).trimEnd() + ") ";
  const brace = pos + prefix.length;
  const edit = planCompletionInsertion(state, "cpp", pos, prefix + input.slice(offset), pairs);
  if (!edit || edit.to === pos || edit.text[prefix.length] !== "{") return null;
  const proposed = state.update({ changes: { from: pos, to: edit.to, insert: edit.text }, filter: false }).state;
  const parsed = ensureSyntaxTree(proposed, brace + 1, 8);
  const block = parsed?.resolveInner(brace, 1).parent;
  const statement = block?.parent;
  if (block?.name !== "CompoundStatement" || !statement || !controlHeader(statement)) return null;
  // Prove that a complete header owns the new block before moving its brace.
  let valid = true;
  parsed?.iterate({ from: statement.from, to: brace, enter(node) {
    if (node.type.isError && node.from < brace) valid = false;
  } });
  return valid ? edit : null;
}

export function planCompletionInsertion(
  state: EditorState, language: Language, pos: number, input: string, pairs: boolean,
): CompletionInsertion | null {
  if (!/[()[\]{}]/.test(input)) {
    return { to: pos, text: input, cursor: pos + input.length, pairs: [] };
  }
  const line = state.doc.lineAt(pos);
  const original = ensureSyntaxTree(state, line.to, 8);
  const tentative = state.update({ changes: { from: pos, insert: input }, filter: false }).state;
  const candidate = ensureSyntaxTree(tentative, pos + input.length, 8);
  if (!original || !candidate) return null;

  const external = enclosingBrackets(original, pos);
  const local: { symbol: Opening; offset: number }[] = [];
  const expressionBraces: ExpressionBrace[] = [];
  let to = pos, end = input.length;
  let closed: { frame: Frame; offset: number; hasBody: boolean } | undefined;
  for (const match of input.matchAll(/[()[\]{}]/g)) {
    const symbol = match[0], offset = match.index!;
    if (inLiteral(candidate.resolveInner(pos + offset, 1))) continue;
    const parent = local.at(-1) ?? external[0];
    if (opening(symbol)) {
      if (symbol === "{") {
        if (closed && !input.slice(closed.offset + 1, offset).trim()) {
          const { frame } = closed;
          // Keep an existing body. A call or index expression also cannot own a statement block.
          if (closed.hasBody || frame.owner.name === "ArgumentList" || frame.owner.name === "ArgList" ||
              frame.owner.name === "SubscriptExpression") {
            end = offset;
            break;
          }
        }
        if (parent && parent.symbol !== "{") {
          expressionBraces.push({ offset, frame: local.length ? undefined : external[0] });
        }
      }
      local.push({ symbol, offset });
      continue;
    }
    if (!parent || closing[parent.symbol] !== symbol) {
      end = offset;
      break;
    }
    if (local.length) {
      local.pop();
      continue;
    }
    const frame = external.shift()!;
    const existing = frame.close;
    let body = hasBody(frame.owner, existing);
    if (existing) {
      if (!compatibleClose(state, existing, to, line.to)) {
        end = offset;
        break;
      }
      to = existing.to;
    } else if (/^[ \t]*[)\]}]/.test(state.sliceDoc(to, line.to))) {
      const recovered = recoverClosingBracket(state, pos, to, input.slice(0, offset + 1), frame);
      if (!recovered) {
        end = offset;
        break;
      }
      to = recovered.to;
      body = recovered.hasBody;
    }
    closed = { frame, offset, hasBody: body };
  }

  const text = end < input.length ? input.slice(0, end).trimEnd() : input;
  if (!text.trim() || text === state.sliceDoc(pos, to)) return null;
  const missing = local.reverse();
  const suffix = missing.map(pair => closing[pair.symbol]).join("");
  const cursor = pos + text.length;
  if (suffix || expressionBraces.length) {
    const proposed = state.update({ changes: { from: pos, to, insert: text + suffix }, filter: false }).state;
    const parsed = ensureSyntaxTree(proposed, cursor + suffix.length, 8);
    if (!parsed) return null;
    const invalid = expressionBraces.find(({ offset, frame }) =>
      !validExpressionBrace(parsed.resolveInner(pos + offset, 1), language, !!(frame && controlHeader(frame.owner))));
    if (invalid) {
      if (language === "cpp") {
        const moved = moveBraceOutsideHeader(state, pos, text, invalid, pairs);
        if (moved) return moved;
      }
      // Offer the useful prefix, if it does not rely on the invalid brace.
      const prefix = text.slice(0, invalid.offset).trimEnd();
      return prefix ? planCompletionInsertion(state, language, pos, prefix, pairs) : null;
    }
    if (missing.some((pair, index) => {
      const open = parsed.resolveInner(pos + pair.offset, 1);
      const close = parsed.resolveInner(cursor + index, 1);
      return open.name !== pair.symbol || close.name !== closing[pair.symbol] ||
        !open.parent || open.parent.from !== close.parent?.from ||
        open.parent.to !== close.parent.to || open.parent.type !== close.parent.type;
    })) return null;
  }
  return {
    to, cursor, text: pairs ? text + suffix : text,
    pairs: pairs ? missing.map((pair, index) => ({
      open: pos + pair.offset, close: cursor + index, symbol: pair.symbol,
    })) : [],
  };
}

export function completionPairEffects(state: EditorState, from: number, edit: CompletionInsertion) {
  if (!edit.pairs.length) return [];
  const after = state.update({ changes: { from, to: edit.to, insert: edit.text }, filter: false }).state;
  const effects: StateEffect<unknown>[] = [];
  for (const { open, close, symbol } of edit.pairs) {
    // Have CodeMirror wrap the content in the same pair on a temporary state.
    // Its effects mark the generated closer for the normal skip and Backspace behavior.
    const unwrapped = after.update({
      changes: [{ from: open, to: open + 1 }, { from: close, to: close + 1 }],
      selection: { anchor: open, head: close - 1 },
      filter: false,
    }).state;
    const wrap = insertBracket(unwrapped, symbol);
    if (wrap?.newDoc.eq(after.doc)) effects.push(...wrap.effects);
  }
  return effects;
}
