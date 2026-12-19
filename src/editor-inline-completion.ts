import {
  acceptCompletion, closeCompletion, CompletionContext, hasNextSnippetField, hasPrevSnippetField, insertCompletionText,
  pickedCompletion, selectedCompletion,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Annotation, EditorSelection, Prec, StateEffect, StateField, Transaction } from "@codemirror/state";
import type { EditorState, Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { completionSite, inlineEdit } from "./editor-completion";
import type { InlineEdit, PreviewableCompletion } from "./editor-completion";
import { closingBracketFor, completionPairEffects, planCompletionInsertion } from "./editor-completion-brackets";
import type { CompletionInsertion } from "./editor-completion-brackets";
import type { Language } from "./model";

type Suggestion = { text: string; following: string[]; option?: PreviewableCompletion; insert?: string };
type GeneratedSuggestion = Suggestion & { edit: CompletionInsertion };
type Caret = { doc: Text; pos: number; readyAt: number };
type ModelRequest = {
  controller: AbortController; state: EditorState; pos: number; prefetch: boolean;
  progress?: string; preview?: boolean; alternateTimer?: ReturnType<typeof setTimeout>;
};
type Continuation = { from: number; text: string; bodyLength: number };
type LineOptions = { progress?: (text: string) => void; alternate?: boolean; prefetch?: boolean };
export type LineCompletion = (prefix: string, suffix: string, signal: AbortSignal, options?: LineOptions) => Promise<string | null>;
export type CompletionWindow = { left: number; right: number; longLeft?: number | null; alternate?: boolean };

type Display = { pos: number; to: number; text: string; following: string[] };
const displaySuggestion = StateEffect.define<Display | null>();
const acceptedWord = Annotation.define<boolean>();
const acceptedModel = Annotation.define<boolean>();

class InlineText extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: InlineText) { return other.text === this.text; }
  toDOM(view: EditorView) {
    const span = view.dom.ownerDocument.createElement("span");
    span.setAttribute("aria-hidden", "true");
    span.className = "cm-inline-completion";
    span.textContent = this.text;
    return span;
  }
}

class InlineLines extends WidgetType {
  constructor(readonly lines: string[]) { super(); }
  eq(other: InlineLines) { return this.lines.join("\n") === other.lines.join("\n"); }
  toDOM(view: EditorView) {
    const block = view.dom.ownerDocument.createElement("div");
    block.className = "cm-inline-completion-lines";
    block.setAttribute("aria-hidden", "true");
    for (const line of this.lines) {
      const row = view.dom.ownerDocument.createElement("div");
      row.textContent = line || "\u00a0";
      block.append(row);
    }
    return block;
  }
}

const inlineDisplay = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(displaySuggestion)) continue;
      const show = effect.value;
      if (!show) return Decoration.none;
      const ranges = [];
      if (show.text) {
        const widget = new InlineText(show.text);
        ranges.push(show.to > show.pos
          ? Decoration.replace({ widget }).range(show.pos, show.to)
          : Decoration.widget({ widget, side: 1 }).range(show.pos));
      }
      if (show.following.length) ranges.push(Decoration.widget({
        widget: new InlineLines(show.following), block: true, side: 1,
      }).range(tr.state.doc.lineAt(show.pos).to));
      return Decoration.set(ranges, true);
    }
    return tr.docChanged || tr.selection || tr.reconfigured ? Decoration.none : value;
  },
  provide: field => EditorView.decorations.from(field),
});

const wordAfter = /^[\p{ID_Continue}]/u;
const finalDelimiters = /^[ \t]*[)\]};,"']*[ \t]*$/;

function safeInsert(text: string) {
  // A completion can contain arbitrary source. Show printable characters only.
  return !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text);
}

function previewText(state: EditorState, option: PreviewableCompletion, site: NonNullable<ReturnType<typeof completionSite>>) {
  const pos = state.selection.main.head;
  const { word, from } = site;
  const meta = option[inlineEdit];
  const edit: InlineEdit | null = meta ? meta(state, from, pos) :
    typeof option.apply !== "function" ? { from, to: pos, insert: option.apply ?? option.label } : null;
  if (!edit || edit.from < 0 || edit.from > pos || edit.to !== pos || !edit.insert ||
      edit.insert.length > 4096 || !safeInsert(edit.insert)) return null;

  const typed = state.sliceDoc(edit.from, pos);
  let insert = edit.insert;
  if (edit.template) {
    // Ask the same snippet renderer for its plain text, including placeholders.
    // The preview has its own dispatch and never touches the live editor.
    const simpleSite = !typed || insert.startsWith(typed);
    if (!simpleSite && option.label !== word) return null;
    edit.template({ state, dispatch: transaction => {
      transaction.changes.iterChanges((_from, _to, _newFrom, _newTo, text) => {
        insert = text.toString();
      });
    } }, null, edit.from, edit.to);
  }
  if (!safeInsert(insert)) return null;
  const continuation = insert.startsWith(typed) ? insert.slice(typed.length) : "";
  if (!continuation && !(edit.template && option.label === word && insert !== typed)) return null;
  const line = state.doc.lineAt(pos);
  const suffix = line.text.slice(pos - line.from);
  if (!finalDelimiters.test(suffix)) return null;
  // Leave overlapping auto-paired delimiters to the menu.
  const after = suffix.trimStart()[0];
  if (after && continuation.trimEnd().endsWith(after)) return null;
  const parts = (continuation || " → " + insert).split(/\r\n?|\n/);
  if (suffix.trim() && parts.length > 1) return null;
  if (!parts[0].trim() && parts.length === 1) return null;
  const following = parts.slice(1, 4).map(compact);
  if (parts.length > 4) following[2] += "  …";
  return { text: compact(parts[0]), following, option };
}

function compact(text: string) {
  const line = text.split(/\r\n?|\n/, 1)[0];
  return line.length > 88 ? line.slice(0, 87) + "…" : line;
}

function insideLiteral(state: EditorState, pos: number) {
  let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, -1);
  for (; node; node = node.parent) {
    if (node.name === "FormatReplacement") return false;
    if (/(?:Comment|String|Literal)$/.test(node.name) && (pos < node.to || /Comment$/.test(node.name))) return true;
  }
  return false;
}

const cppMain = /^(?:signed|int|auto)\s+main\s*\([^)]*\)\s*(?:->\s*int\s*)?\{\s*(?:\/\/.*)?$/;
const pythonSuite = /^(?:async[ \t]+)?(?:def|class|if|elif|else|for|while|with|try|except|finally|match|case)\b[^#]*:\s*(?:#.*)?$/;
const fastIO = /^(std::)?ios(?:::|_base::)sync_with_stdio\(\s*false\s*\)\s*;\s*(?:\/\/.*)?$/;

function followingCode(state: EditorState, line: number) {
  for (let i = line + 1; i <= state.doc.lines && i <= line + 30; i++) {
    const next = state.doc.line(i).text, code = next.trimStart();
    if (code) return next;
  }
  return "";
}

const statementPrefix = /^[ \t]*[\p{ID_Continue} :]{0,12}$/u;

function nextStatement(state: EditorState, language: Language): Suggestion | null {
  const pos = state.selection.main.head, line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from), after = line.text.slice(pos - line.from);
  const indent = /^[ \t]*/.exec(before)![0];
  const typed = before.slice(indent.length);
  if (!statementPrefix.test(before) || insideLiteral(state, pos) ||
      !/^[ \t]*\}?[ \t]*$/.test(after)) return null;
  const next = followingCode(state, line.number);
  const empty = !next || (language === "cpp" ? next.trimStart().startsWith("}") : !next.startsWith(indent));
  for (let i = line.number - 1; i > 0 && i >= line.number - 30; i--) {
    const previous = state.doc.line(i).text, statement = previous.trim();
    if (!statement) continue;
    const previousIndent = /^[ \t]*/.exec(previous)![0];
    let expected = "";
    const io = language === "cpp" && indent === previousIndent && fastIO.exec(statement);
    if (io) {
      if (!/\bcin\.tie\s*\(/.test(next))
        expected = (io[1] ?? "") + "cin.tie(nullptr);";
    } else if (previousIndent.length < indent.length && indent.startsWith(previousIndent) &&
        empty) {
      expected = language === "python" ? (!after.trim() && pythonSuite.test(statement) ? "pass" : "") :
        cppMain.test(statement) ? "return 0;" : "";
    }
    if (!expected.startsWith(typed) || typed === expected) return null;
    const insert = expected.slice(typed.length);
    return { text: insert, insert, following: [] };
  }
  return null;
}

function typedChange(update: ViewUpdate) {
  return update.transactions.some(t => t.docChanged &&
    /^(?:input(?:\.type)?|delete\.backward)$/.test(t.annotation(Transaction.userEvent) ?? ""));
}

function typedCloser(symbol: string) {
  return closingBracketFor(symbol) ?? (/^["']$/.test(symbol) ? symbol : undefined);
}

// Observe actual document changes so CodeMirror's paired insertions and skips
// can share the same continuation as ordinary typing.
function caretTyping(update: ViewUpdate) {
  const before = update.startState.selection, after = update.state.selection;
  if (before.ranges.length !== 1 || after.ranges.length !== 1 || !before.main.empty || !after.main.empty)
    return null;
  const oldPos = before.main.head, pos = after.main.head;
  let kind: "append" | "paired" | "backspace" | null = null, count = 0;
  update.changes.iterChanges((from, to, newFrom, newTo, inserted) => {
    count++;
    if (newFrom !== from || from > oldPos || to < oldPos) return;
    if (from < oldPos && pos === from && newTo === from) {
      const closer = typedCloser(update.startState.sliceDoc(from, oldPos));
      if (to === oldPos || (closer && update.startState.sliceDoc(oldPos, to) === closer))
        kind = "backspace";
    } else if (from === oldPos && pos > oldPos && pos <= newTo) {
      const typed = update.state.sliceDoc(oldPos, pos);
      if (/[\r\n]/.test(typed)) return;
      if (to === from && pos === newTo) kind = "append";
      else if (to === from && typedCloser(typed) === update.state.sliceDoc(pos, newTo))
        kind = "paired";
      else if (/^[)\]}"']$/.test(typed) && pos === to && pos === newTo &&
          inserted.toString() === update.startState.sliceDoc(from, to))
        kind = "paired";
    }
  });
  return count === 1 ? kind : null;
}

const inlineDelay = 100;
const prefetchDelay = 200;
const alternateDelay = 450;
const maxGeneratedLength = 88;

function surroundingCode(doc: Text, pos: number, window: CompletionWindow) {
  const encoder = new TextEncoder();
  // Anchor to a line so typing one character usually keeps the cached prefix.
  const row = doc.lineAt(pos);
  const left = row.from >= 1500 ? window.longLeft ?? window.left : window.left;
  const cutoff = Math.max(0, row.from - left);
  const boundary = doc.lineAt(cutoff);
  const from = cutoff === 0 || boundary.number === row.number
    ? boundary.from : doc.line(boundary.number + 1).from;
  const prefix = Array.from(doc.sliceString(Math.max(from, pos - 1200), pos));
  const suffix = Array.from(doc.sliceString(pos, Math.min(pos + window.right, doc.length)));
  function fit(chars: string[], budget: number, fromEnd: boolean) {
    if (fromEnd) chars.reverse();
    let size = 0, end = 0;
    for (const char of chars) {
      size += encoder.encode(char).length;
      if (size > budget) break;
      end++;
    }
    const result = chars.slice(0, end);
    return (fromEnd ? result.reverse() : result).join("");
  }
  return { prefix: fit(prefix, 1200, true), suffix: fit(suffix, window.right, false) };
}

class InlineCompletion {
  private delay?: ReturnType<typeof setTimeout>;
  private qwenTimer?: ReturnType<typeof setTimeout>;
  private request?: ModelRequest;
  private continuation?: Continuation;
  private generated: GeneratedSuggestion | null = null;
  private template: Suggestion | null = null;
  private visible: Suggestion | null = null;
  private dismissed = false;
  private composing = false;
  private destroyed = false;
  private pendingDisplay = false;
  private displayed?: Display;
  private displayInDoc?: Text;
  private caret?: Caret;
  private lastTypingAt = -Infinity;
  private prefetched = new Map<string, string>();

  constructor(
    readonly view: EditorView,
    readonly language: Language,
    readonly pairs: boolean,
    readonly completeLine?: LineCompletion,
    readonly completionWindow?: () => CompletionWindow | undefined,
  ) {}

  update(update: ViewUpdate) {
    const state = update.state, selection = state.selection.main;
    const typed = update.docChanged && typedChange(update);
    const partial = update.transactions.some(transaction => transaction.annotation(acceptedWord));
    const accepted = update.transactions.some(transaction => transaction.annotation(acceptedModel));
    const reconfigured = update.transactions.some(transaction => transaction.reconfigured);
    const moved = selection.head !== update.startState.selection.main.head ||
      !selection.empty || state.selection.ranges.length !== 1;
    if (update.docChanged || update.selectionSet || reconfigured) this.displayInDoc = undefined;
    if (update.docChanged || moved) this.dismissed = false;
    if (update.docChanged || moved || reconfigured || !this.available()) {
      const canContinue = !reconfigured && this.available();
      const typing = canContinue && typed ? caretTyping(update) : null;
      const request = this.request;
      const keepRequest = typing === "append" && !!request && !request.prefetch &&
        selection.head - request.pos <= maxGeneratedLength && this.matchesProgress(request, state, selection.head);
      const keepContinuation = canContinue && (!!typing || partial) && this.matchesContinuation(state, selection.head);
      this.resetSuggestions(keepRequest, keepContinuation);
      if (reconfigured) this.prefetched.clear();
    }
    if ((typed || partial || accepted) && this.available()) {
      const now = performance.now();
      const caret = this.caret = { doc: state.doc, pos: selection.head, readyAt: now };
      const row = state.doc.lineAt(caret.pos);
      const before = row.text.slice(0, caret.pos - row.from);
      const newLine = row.number !== update.startState.doc.lineAt(update.startState.selection.main.head).number;
      const delay = newLine ? 65 : now - this.lastTypingAt < 105 ? 155 : /(?:^\s*$|[=,(]\s*$)/.test(before) ? 70 : 90;
      caret.readyAt = now + (accepted ? prefetchDelay : delay);
      if (typed) this.lastTypingAt = now;
      if (!accepted && statementPrefix.test(before)) {
        this.delay = setTimeout(() => {
          this.delay = undefined;
          if (this.available() && this.view.state.doc === caret.doc &&
              this.view.state.selection.main.head === caret.pos) {
            this.template = nextStatement(this.view.state, this.language);
            this.refresh();
          }
        }, inlineDelay);
      }
      if (this.continuation) this.showContinuation(caret.pos);
      else if (!this.request && (!accepted || !/[;{}:]\s*$/.test(before))) this.scheduleLine(caret, accepted);
    }
    this.refresh();
  }

  private scheduleLine(caret: Caret, prefetch = false) {
    const state = this.view.state, row = caret.doc.lineAt(caret.pos);
    if (!this.completeLine || !finalDelimiters.test(row.text.slice(caret.pos - row.from)) ||
        insideLiteral(state, caret.pos) || (row.number === 1 && !row.text.trim())) return;
    this.qwenTimer = setTimeout(() => {
      this.qwenTimer = undefined;
      this.requestLine(caret, prefetch);
    }, Math.max(0, caret.readyAt - performance.now()));
  }

  private requestLine(caret: Caret, prefetch: boolean) {
    if (!this.available() || this.caret !== caret || !this.completeLine) return;
    const complete = this.completeLine, window = this.completionWindow?.() ?? { left: 800, right: 400 };
    const context = surroundingCode(caret.doc, caret.pos, window);
    const key = JSON.stringify([caret.pos, context.prefix, context.suffix]);
    const request: ModelRequest = this.request = {
      controller: new AbortController(), state: this.view.state, pos: caret.pos, prefetch,
    };
    const row = caret.doc.lineAt(caret.pos);
    const atIndent = !row.text.slice(0, caret.pos - row.from).trim();
    const normalized = (text: string) => atIndent ? text.trimStart() : text;
    const currentCaret = () => {
      const current = this.caret, { state } = this.view;
      return this.request === request && current?.doc === state.doc &&
        current.pos === state.selection.main.head && this.available() ? current : undefined;
    };
    const show = (raw: string, streaming: boolean) => {
      const current = currentCaret();
      if (!current || raw.length > maxGeneratedLength || /[\r\n]/.test(raw) ||
          raw.includes("```") || !safeInsert(raw)) return false;
      const text = normalized(raw).trimEnd();
      if (streaming && (/['"`]/.test(text) || !(/[)\]};]$/.test(text) ||
          (/[ \t]$/.test(raw) && /[\p{ID_Continue}]$/u.test(text))))) return false;
      const edit = text && planCompletionInsertion(request.state, this.language, caret.pos, text, this.pairs);
      if (!edit || (streaming && (edit.to !== caret.pos || edit.text !== text || edit.cursor !== caret.pos + text.length)))
        return false;
      if (!edit.text.startsWith(current.doc.sliceString(caret.pos, current.pos))) return false;
      this.continuation = { from: caret.pos, text: edit.text, bodyLength: edit.cursor - caret.pos };
      if (current === caret) this.generated = { edit, text: edit.text, following: [] };
      else this.showContinuation(current.pos);
      this.refresh();
      return !!this.generated;
    };
    const finish = () => {
      const current = currentCaret();
      this.cancelRequest();
      if (!this.continuation && current && current !== caret) this.scheduleLine(current);
      this.refresh();
    };
    const cached = this.prefetched.get(key);
    if (cached && show(cached, false)) {
      finish();
      return;
    }

    const richer = !prefetch && window.alternate ? surroundingCode(caret.doc, caret.pos, {
      left: 1200, right: Math.min(400, window.right + 160),
    }) : undefined;
    const alternate = richer && (richer.prefix.trim().length - context.prefix.trim().length >= 40 ||
      richer.suffix.trim().length - context.suffix.trim().length >= 40) ? richer : undefined;
    let attempts = 1, alternateStarted = false;
    const startAlternate = () => {
      if (!alternate || alternateStarted || request.preview || !currentCaret() ||
          !this.completionWindow?.()?.alternate) return false;
      alternateStarted = true;
      attempts++;
      void complete(alternate.prefix, alternate.suffix, request.controller.signal, { alternate: true })
        .then(text => settle(text, true), () => settle(null, true));
      return true;
    };
    const settle = (text: string | null, secondary: boolean) => {
      if (this.request !== request) return;
      if (text && (!secondary || !request.preview) && show(text, false)) {
        if (prefetch) {
          this.prefetched.set(key, text);
          if (this.prefetched.size > 8) this.prefetched.delete(this.prefetched.keys().next().value!);
        }
        finish();
      } else if (--attempts === 0 && !startAlternate()) {
        finish();
      }
    };
    const progress = (text: string) => {
      const current = currentCaret();
      if (!current) return;
      request.progress = normalized(text);
      if (!this.matchesProgress(request, this.view.state, current.pos)) {
        this.continuation = undefined;
        this.generated = null;
        finish();
      } else if (show(text, true)) request.preview = true;
    };
    if (alternate) request.alternateTimer = setTimeout(startAlternate, alternateDelay);
    void complete(context.prefix, context.suffix, request.controller.signal, { progress: prefetch ? undefined : progress, prefetch })
      .then(text => settle(text, false), () => settle(null, false));
  }

  private matchesProgress(request: ModelRequest, state: EditorState, pos: number) {
    if (!request.progress) return true;
    const typed = state.sliceDoc(request.pos, pos);
    return request.progress.startsWith(typed) || typed.startsWith(request.progress);
  }

  private cancelRequest() {
    if (this.request) {
      const request = this.request;
      this.request = undefined;
      clearTimeout(request.alternateTimer);
      request.controller.abort();
    }
  }

  private matchesContinuation(state: EditorState, pos: number) {
    const continuation = this.continuation;
    return !!continuation && pos >= continuation.from && pos - continuation.from <= continuation.text.length &&
      continuation.text.startsWith(state.sliceDoc(continuation.from, pos));
  }

  private showContinuation(pos: number) {
    const continuation = this.continuation!;
    const remaining = continuation.text.slice(pos - continuation.from, continuation.bodyLength);
    const edit = remaining.trim() ? this.planContinuation(pos, remaining) : null;
    this.generated = edit ? { edit, text: edit.text, following: [] } : null;
  }

  private planContinuation(pos: number, text: string) {
    const { state } = this.view;
    const quote = state.sliceDoc(pos, pos + 1);
    const closesLiteral = (value: string) =>
      !![...value.matchAll(/\\[\s\S]|["']/g)].find(match => match[0] === quote);
    if (/^["']$/.test(quote) && closesLiteral(text)) {
      const node = syntaxTree(state).resolveInner(pos, -1);
      if (/^(?:String|CharLiteral)$/.test(node.name) && node.to === pos + 1) {
        // The quote inserted by normal typing is already the literal's closer.
        const withoutCloser = state.update({ changes: { from: pos, to: pos + 1 }, filter: false }).state;
        const edit = planCompletionInsertion(withoutCloser, this.language, pos, text, this.pairs);
        if (edit && closesLiteral(edit.text)) return { ...edit, to: edit.to + 1 };
      }
    }
    return planCompletionInsertion(state, this.language, pos, text, this.pairs);
  }

  private available() {
    const view = this.view, { state } = view, selection = state.selection.main;
    return !this.destroyed && view.hasFocus && !state.readOnly && !view.compositionStarted && !this.composing && !this.dismissed &&
      state.selection.ranges.length === 1 && selection.empty && !hasNextSnippetField(state) && !hasPrevSnippetField(state);
  }

  private current() {
    if (!this.available()) return null;
    if (this.generated) return this.generated;
    const { view } = this, { state } = view;
    const option = selectedCompletion(state);
    if (option) {
      const pos = state.selection.main.head;
      if (!wordAfter.test(state.sliceDoc(pos, pos + 2))) {
        const site = completionSite(new CompletionContext(state, pos, true, view), this.language);
        if (site && !site.header && (site.member || site.word)) {
          const preview = previewText(state, option, site);
          if (preview) return preview;
        }
      }
    }
    return this.template;
  }

  private refresh() {
    this.visible = this.current();
    if (this.pendingDisplay) return;
    const view = this.view;
    const show = this.visible, pos = view.state.selection.main.head;
    if (this.sameDisplay(show, pos)) return;
    this.pendingDisplay = true;
    queueMicrotask(() => {
      this.pendingDisplay = false;
      if (this.destroyed) return;
      const current = this.visible = this.current(), pos = view.state.selection.main.head;
      if (this.sameDisplay(current, pos)) return;
      const to = current && current === this.generated ? this.generated.edit.to : pos;
      this.displayed = current ? { pos, to, text: current.text, following: current.following } : undefined;
      this.displayInDoc = view.state.doc;
      view.dispatch({ effects: displaySuggestion.of(this.displayed ?? null) });
    });
  }

  private sameDisplay(show: Suggestion | null, pos: number) {
    const to = show && show === this.generated ? this.generated.edit.to : pos;
    return show ? this.displayInDoc === this.view.state.doc && this.displayed?.pos === pos && this.displayed.text === show.text &&
      this.displayed.to === to && this.displayed.following.join("\n") === show.following.join("\n") : !this.displayed;
  }

  private resetSuggestions(keepRequest = false, keepContinuation = false) {
    clearTimeout(this.delay);
    clearTimeout(this.qwenTimer);
    this.delay = undefined;
    this.qwenTimer = undefined;
    if (!keepRequest) this.cancelRequest();
    if (!keepContinuation) this.continuation = undefined;
    this.caret = undefined;
    this.template = null;
    this.generated = null;
  }

  dismiss() {
    const wasVisible = this.visible !== null;
    this.resetSuggestions();
    this.dismissed = true;
    this.refresh();
    return wasVisible;
  }

  show() {
    this.dismissed = false;
    this.refresh();
  }

  composition(active: boolean) {
    this.composing = active;
    if (active) this.dismiss();
  }

  skipSuggestedCloser(from: number, to: number, text: string) {
    const { view, generated } = this, { state } = view;
    const pos = state.selection.main.head;
    if (!generated || this.visible !== generated || !this.available() || !this.sameDisplay(generated, pos) ||
        from !== pos || to !== pos || generated.edit.to <= pos || !/^[)\]}"']$/.test(text) ||
        !generated.edit.text.startsWith(text) || state.sliceDoc(pos, pos + 1) !== text) return false;
    view.dispatch({
      changes: { from: pos, to: pos + 1, insert: text },
      selection: EditorSelection.cursor(pos + 1),
      userEvent: "input.type",
    });
    return true;
  }

  accept(mode: "shown" | "model" | "word" = "shown") {
    const { view } = this, { state } = view;
    if (!this.visible || !this.available() || !this.sameDisplay(this.visible, state.selection.main.head)) return false;
    const generated = this.visible === this.generated ? this.generated : null;
    if (mode !== "shown" && !generated) return false;
    if (this.visible.option) {
      const option = this.visible.option;
      if (this.current()?.option !== option) return false;
      if (typeof option.apply === "function") return acceptCompletion(view);
      const pos = state.selection.main.head;
      const site = completionSite(new CompletionContext(state, pos, true, view), this.language);
      if (!site) return false;
      view.dispatch({
        ...insertCompletionText(state, option.apply ?? option.label, site.from, pos),
        annotations: [pickedCompletion.of(option), isolateHistory.of("full")],
      });
      return true;
    }
    const pos = state.selection.main.head;
    if (state.doc !== this.caret?.doc || pos !== this.caret.pos) return false;
    let edit = generated?.edit;
    let partial = false;
    if (mode === "word" && edit) {
      const body = edit.text.slice(0, edit.cursor - pos);
      const part = /^[^\p{ID_Continue}]*[\p{ID_Continue}]+/u.exec(body)?.[0] ?? body;
      if (part.length < body.length) {
        const planned = this.planContinuation(pos, part);
        if (!planned) return false;
        edit = planned;
        partial = true;
      }
    }
    const insert = edit?.text ?? this.visible.insert;
    if (insert === undefined) return false;
    view.dispatch({
      changes: { from: pos, to: edit?.to ?? pos, insert },
      selection: EditorSelection.cursor(edit?.cursor ?? pos + insert.length),
      effects: edit ? completionPairEffects(state, pos, edit) : undefined,
      annotations: [isolateHistory.of("full"), acceptedWord.of(partial), acceptedModel.of(!!generated && !partial)],
      userEvent: "input.complete",
      scrollIntoView: true,
    });
    if (generated) closeCompletion(view);
    return true;
  }

  destroy() {
    this.destroyed = true;
    this.resetSuggestions();
  }
}

export function inlineCompletion(
  language: Language, pairs: boolean, completeLine?: LineCompletion, completionWindow?: () => CompletionWindow | undefined,
) {
  return ViewPlugin.define(view => new InlineCompletion(view, language, pairs, completeLine, completionWindow), {
    provide: plugin => [
      inlineDisplay,
      Prec.high(EditorView.inputHandler.of((view, from, to, text) =>
        view.plugin(plugin)?.skipSuggestedCloser(from, to, text) ?? false)),
    ],
    eventHandlers: {
      compositionstart() { this.composition(true); },
      compositionend() { this.composition(false); },
    },
  });
}
