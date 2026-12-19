import {
  autocompletion,
  insertCompletionText,
  pickedCompletion,
  snippet,
  snippetCompletion,
} from "@codemirror/autocomplete";
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { globalCompletion, localCompletionSource } from "@codemirror/lang-python";
import { syntaxTree } from "@codemirror/language";
import { LSPPlugin } from "@codemirror/lsp-client";
import { StateField } from "@codemirror/state";
import type { ChangeDesc, EditorState, Text, TransactionSpec } from "@codemirror/state";
import type { CompletionItem, CompletionList, CompletionParams, Position, Range } from "vscode-languageserver-protocol";
import type { Language } from "./model";
import { languageSnippets } from "./snippets";
import type { Snippets } from "./snippets";
export const inlineEdit = Symbol("inlineEdit");
export type InlineEdit = {
  from: number;
  to: number;
  insert: string;
  template?: ReturnType<typeof snippet>;
};
export type PreviewableCompletion = Completion & {
  [inlineEdit]?: (state: EditorState, from: number, to: number) => InlineEdit | null;
};

const labelPattern = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;
const prefixPattern = /[\p{ID_Continue}]+$/u;
const validIdentifier = /^[\p{ID_Continue}]*$/u;
const lineBreakPattern = /\r\n?|\n/g;
const cppOperators = /(?:\.|->|::)[ \t]*$/;
const pythonOperators = /\.[ \t]*$/;
const cppKeywords = [
  "alignas", "auto", "bool", "break", "case", "char", "class", "const", "constexpr",
  "continue", "double", "else", "enum", "false", "float", "for", "if", "int", "long",
  "long long", "namespace", "nullptr", "return", "short", "sizeof", "static",
  "std::cin", "std::cout", "std::sort", "std::string", "std::vector", "struct",
  "switch", "template", "true", "typename", "unsigned", "using", "void", "while",
].map((label): Completion => ({ label, type: "keyword" }));
const stdFallback = cppKeywords.filter(({ label }) => label.startsWith("std::"))
  .map(({ label }): Completion => ({ label: label.slice(5), type: "text" }));
const editEpoch = StateField.define({
  create: () => 0,
  update: (epoch, tr) => tr.docChanged && !tr.isUserEvent("input.type") &&
    !tr.isUserEvent("delete.backward") ? epoch + 1 : epoch,
});

export function completionSite(context: CompletionContext, language: Language) {
  const { state, pos, explicit, view } = context;
  if (view?.composing || state.readOnly || !state.selection.main.empty) return null;
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(Math.max(0, pos - line.from - 250), pos - line.from);
  const header = language === "cpp" &&
    /^\s*#\s*include\s*[<"][^>"]*$/.test(before);
  const word = prefixPattern.exec(before)?.[0] ?? "";
  const from = pos - word.length;
  const node = syntaxTree(state).resolveInner(pos, -1);
  for (let scope: typeof node | null = node; scope; scope = scope.parent) {
    if (scope.name === "FormatReplacement") break;
    if (/Comment$/.test(scope.name) && (pos < scope.to || scope.name !== "BlockComment" ||
        state.sliceDoc(Math.max(scope.from, scope.to - 2), scope.to) !== "*/")) return null;
    if (!header && /String$|^CharLiteral$|^Number$/.test(scope.name)) return null;
  }
  if (word && !labelPattern.test(word) && !header) return null;
  const receiver = before.slice(0, before.length - word.length);
  const member = (language === "cpp" ? cppOperators : pythonOperators).test(receiver);
  if (member && /(?:^|[^\p{ID_Continue}.])\d+\.[ \t]*$/u.test(receiver)) return null;
  if (!header && !explicit && !member && !word) return null;
  return { from, word, member, header, receiver, node };
}

type Site = NonNullable<ReturnType<typeof completionSite>>;

function nearbyCppNames(context: CompletionContext, site: Site): Completion[] {
  const { state, pos } = context;
  let scope: Site["node"] | null = site.node;
  while (scope && scope.name !== "CompoundStatement") scope = scope.parent;
  const names = new Map<string, number>();
  const from = Math.max(0, pos - 12_000), to = Math.min(state.doc.length, pos + 4_000);
  syntaxTree(state).iterate({ from, to, enter(node) {
    if (node.from === site.from || !/^(?:Identifier|TypeIdentifier|NamespaceIdentifier)$/.test(node.name)) return;
    const label = state.sliceDoc(node.from, node.to);
    if (!labelPattern.test(label)) return;
    const nearby = Math.max(0, 11 - Math.floor(Math.abs(pos - node.from) / 100));
    const boost = nearby + (scope && node.from > scope.from && node.to < scope.to ? 14 : 0);
    names.set(label, Math.max(names.get(label) ?? 0, boost));
  }});
  return [...names].sort((a, b) => b[1] - a[1]).slice(0, 200)
    .map(([label, boost]) => ({ label, boost, type: "variable" }));
}

const completionKinds: Record<number, string> = {
  1: "text", 2: "method", 3: "function", 4: "class", 5: "property", 6: "variable",
  7: "class", 8: "interface", 9: "namespace", 10: "property", 12: "constant", 13: "enum",
  14: "keyword", 15: "text", 20: "constant", 21: "constant", 22: "class", 25: "type",
};

function checkedPosition(doc: Text, { line, character }: Position) {
  if (!Number.isInteger(line) || line < 0 || line >= doc.lines ||
      !Number.isInteger(character) || character < 0) return null;
  const row = doc.line(line + 1);
  return character > row.length ? null : row.from + character;
}

const vectorMethods = ["at", "back", "begin", "capacity", "clear", "empty", "end", "front", "pop_back", "push_back",
  "reserve", "resize", "size"].map((label): Completion => ({
    label, type: "method", detail: "std::vector",
    apply: ["clear", "empty", "size", "pop_back", "front", "back", "begin", "end", "capacity"].includes(label)
      ? label + "()" : label,
  }));
const listMethods = ["append", "clear", "copy", "count", "extend", "index", "insert", "pop", "remove", "reverse", "sort"]
  .map((label): Completion => ({
    label, type: "method", detail: "list",
    apply: ["clear", "copy", "pop", "reverse", "sort"].includes(label) ? label + "()" : label,
  }));

function knownMembers(context: CompletionContext, site: Site, language: Language) {
  const receiver = /([\p{ID_Start}_][\p{ID_Continue}]*)\s*\.\s*$/u.exec(site.receiver)?.[1];
  if (!receiver) return [];
  const { state, pos } = context;
  const line = state.doc.lineAt(pos);
  const before = state.sliceDoc(Math.max(0, line.from - 12_000), line.from);
  // Only use a simple, visibly typed declaration/assignment and the latest one.
  // The language server remains authoritative for scopes and inferred types.
  const target = receiver;
  if (language === "cpp") {
    const declaration = new RegExp("(?:^|[;{}\\n])\\s*(?:const\\s+)?(?:std::)?vector\\s*<[^;\\n]+>\\s+" + target +
      "\\s*(?:[;{=(\\[]|$)", "u");
    return declaration.test(before) ? vectorMethods : [];
  }
  const assignment = new RegExp("^[ \\t]*" + target + "[ \\t]*(?::[^=\\n]+)?=(?!=)[ \\t]*(.*)$", "u");
  let start = line.from;
  for (const previous of before.split("\n").reverse()) {
    start -= previous.length + 1;
    const match = assignment.exec(previous);
    if (!match) continue;
    let node: typeof site.node | null = syntaxTree(state).resolveInner(start + previous.search(/\S/), 1);
    for (; node; node = node.parent) if (/(?:String|Comment)$/.test(node.name)) return [];
    return /^(?:\[|list\s*\()/.test(match[1]) ? listMethods : [];
  }
  return [];
}

function offsets(doc: Text, range: Range) {
  const from = checkedPosition(doc, range.start), to = checkedPosition(doc, range.end);
  return from != null && to != null && from <= to ? { from, to } : null;
}

type Edit = { from: number; to: number; insert: string };
type ServerOption = { option: Completion; primary: Edit; extra: Edit[]; template?: ReturnType<typeof snippet> };

function serverSnippet(text: string) {
  // LSP's tab stop zero is the final cursor position. CodeMirror sorts
  // numbered fields before unnumbered ones, with zero first.
  return snippet(text.replace(/\\([$}\\])|\$(\d+)|\$\{0(?::([^{}]*))?\}/g,
    (_match, escaped, field, finalText) => escaped || ("${" + (field === "0" ? "" : field ?? finalText ?? "") + "}"),
  ));
}

function serverCompletion(
  { primary, extra, template }: ServerOption, doc: Text, epoch: number, mapped?: ChangeDesc,
): Pick<PreviewableCompletion, "apply" | typeof inlineEdit> {
  const edit = (state: EditorState) => {
    if (state.readOnly || state.field(editEpoch) !== epoch ||
        (mapped ? state.doc.length !== mapped.newLength : state.doc !== doc)) return null;
    const from = mapped?.mapPos(primary.from, -1) ?? primary.from;
    const to = mapped?.mapPos(primary.to, 1) ?? primary.to;
    return { from, to, insert: primary.insert, template };
  };
  return {
    [inlineEdit]: edit,
    apply: (view, completion) => {
      const { state } = view;
      const range = edit(state);
      if (!range) return;
      const { from, to } = range;
      const changes = extra.flatMap(edit => {
        if (!mapped) return [edit];
        if (mapped.touchesRange(edit.from, edit.to)) return [];
        const from = mapped.mapPos(edit.from, 1);
        return [{ ...edit, from, to: from + edit.to - edit.from }];
      });
      const apply = (spec: TransactionSpec) => view.dispatch(
        { changes },
        { ...spec, annotations: [pickedCompletion.of(completion), isolateHistory.of("full")], userEvent: "input.complete" },
      );
      if (template) {
        template({ state, dispatch: tr => apply({
          changes: tr.changes, selection: tr.selection, effects: tr.effects, scrollIntoView: tr.scrollIntoView,
        }) }, completion, from, to);
      } else {
        apply(insertCompletionText(state, primary.insert, from, to));
      }
    },
  };
}

function completionResult(
  context: CompletionContext, site: Site, plugin: LSPPlugin, response: CompletionList | CompletionItem[],
): CompletionResult | null {
  const list = Array.isArray(response) ? { items: response, isIncomplete: false } : response;
  const { state, pos } = context;
  const { doc } = state;
  const epoch = state.field(editEpoch);
  const defaults = list.itemDefaults;
  const fallbackTo = state.wordAt(pos)?.to ?? pos;
  let from = site.from;
  if (site.header) {
    const edit = list.items[0]?.textEdit ?? defaults?.editRange;
    if (edit) {
      const range = "insert" in edit ? edit.insert : "range" in edit ? edit.range : edit;
      const span = offsets(doc, range);
      if (span && span.from <= pos) from = span.from;
    }
  }
  const options: Completion[] = [], edits = new Map<number, ServerOption>();
  for (const item of list.items) {
    const edit = item.textEdit ?? defaults?.editRange;
    const range = edit && ("insert" in edit ? edit.insert : "range" in edit ? edit.range : edit);
    const span = range ? offsets(doc, range) : { from, to: fallbackTo };
    if (!span || span.from > pos || span.to < pos) continue;
    const label = item.filterText || item.label.trimStart();
    const insert = (item.textEdit?.newText ?? item.textEditText ?? item.insertText ?? item.label)
      .replace(lineBreakPattern, state.lineBreak);
    const extra: Edit[] = [];
    for (const additional of item.additionalTextEdits ?? []) {
      const offset = offsets(doc, additional.range);
      if (offset) extra.push({ ...offset, insert: additional.newText.replace(lineBreakPattern, state.lineBreak) });
    }
    extra.sort((a, b) => a.from - b.from || a.to - b.to);
    if (extra.length !== (item.additionalTextEdits?.length ?? 0) ||
        extra.some((edit, index) => (edit.from < span.to && edit.to > span.from) ||
          (index > 0 && extra[index - 1].to > edit.from))) continue;
    const displayLabel = item.label.trimStart() + (item.labelDetails?.detail ?? "");
    const option: Completion = {
      label,
      displayLabel: displayLabel === label ? undefined : displayLabel,
      detail: item.detail ?? item.labelDetails?.description,
      sortText: item.sortText,
      type: completionKinds[item.kind ?? 0],
      boost: 32,
      commitCharacters: item.commitCharacters ?? defaults?.commitCharacters,
    };
    if (item.documentation) option.info = () => {
      const dom = document.createElement("div");
      dom.className = "cm-lsp-documentation cm-lsp-completion-documentation";
      dom.innerHTML = plugin.docToHTML(item.documentation!);
      return dom;
    };
    const template = (item.insertTextFormat ?? defaults?.insertTextFormat) === 2 ? serverSnippet(insert) : undefined;
    if (template || extra.length || span.from !== from || span.to !== pos || !insert || displayLabel !== label) {
      const server = { option, primary: { ...span, insert }, extra, template };
      edits.set(options.length, server);
      options.push({ ...option, ...serverCompletion(server, doc, epoch) });
    } else {
      if (label !== insert) option.apply = insert;
      options.push(option);
    }
  }
  if (!options.length) return null;
  function map(result: CompletionResult, change: ChangeDesc, previous?: ChangeDesc): CompletionResult {
    const current = previous?.composeDesc(change) ?? change;
    const options = result.options.slice();
    for (const [index, edit] of edits) options[index] = { ...edit.option, ...serverCompletion(edit, doc, epoch, current) };
    return { ...result, options, map: (result, change) => map(result, change, current) };
  }
  return {
    from,
    options,
    validFor: list.isIncomplete || site.header ? undefined : validIdentifier,
    getMatch: (option, matched) => option.displayLabel?.startsWith(option.label) ? matched ?? [] : [],
    map: edits.size ? map : undefined,
  };
}

export function editorCompletion(
  language: Language, custom: Snippets | undefined,
  opened: (context: CompletionContext) => void,
  beginRequest: () => AbortController,
) {
  const snippets = languageSnippets(language, custom).map(s => {
    const option = snippetCompletion(s.body, { label: s.prefix, type: "text", detail: s.description || "Сниппет", boost: 9 });
    const template = option.apply as ReturnType<typeof snippet>;
    return {
      ...option,
      [inlineEdit]: (_state: EditorState, from: number, to: number) => ({ from, to, insert: s.body, template }),
    };
  });
  return [editEpoch, autocompletion({
    defaultKeymap: false,
    activateOnTypingDelay: 65,
    updateSyncTime: 20,
    interactionDelay: 0,
    maxRenderedOptions: 12,
    override: [
      context => {
        const site = completionSite(context, language);
        if (!site) return null;
        opened(context);
        if (site.header) return null;
        if (site.member) {
          const plugin = context.view && LSPPlugin.get(context.view);
          const options = knownMembers(context, site, language);
          if (options.length) return { from: site.from, options, validFor: validIdentifier };
          return language === "cpp" && !plugin?.client.serverCapabilities?.completionProvider &&
            /(?:^|[^\p{ID_Continue}:])std\s*::\s*$/u.test(site.receiver)
            ? { from: site.from, options: stdFallback, validFor: validIdentifier } : null;
        }
        const options = new Map<string, Completion>();
        const add = (items: readonly Completion[]) => {
          for (const item of items) if (!options.has(item.label)) options.set(item.label, item);
        };
        if (language === "cpp") {
          add(nearbyCppNames(context, site));
          add(cppKeywords);
        } else {
          add(localCompletionSource(context)?.options.slice(0, 200).map(option => ({ ...option, boost: 16 })) ?? []);
          // The Python source also includes snippets. Keep our own configured snippets.
          const globals = globalCompletion(context);
          if (globals && "options" in globals) add(globals.options.filter(option => !option.apply));
        }
        return { from: site.from, options: [...options.values(), ...snippets], validFor: validIdentifier };
      },
      async context => {
        const site = completionSite(context, language);
        const { view, state, pos } = context;
        const plugin = view && LSPPlugin.get(view);
        if (!site || !plugin || state.doc.length > 2 * 1024 * 1024) return null;
        const { client } = plugin;
        const provider = client.serverCapabilities?.completionProvider;
        if (!provider) return null;
        const trigger = state.sliceDoc(Math.max(0, pos - 1), pos);
        const triggered = !context.explicit && provider.triggerCharacters?.includes(trigger);
        const params: CompletionParams = {
          textDocument: { uri: plugin.uri },
          position: plugin.toPosition(pos, state.doc),
          context: triggered ? { triggerKind: 2, triggerCharacter: trigger } : { triggerKind: 1 },
        };
        const controller = beginRequest();
        const { signal } = controller;
        context.addEventListener("abort", () => controller.abort(), { onDocChange: true });
        const cancel = () => client.cancelRequest(params);
        signal.addEventListener("abort", cancel, { once: true });
        let finish: () => void = () => {};
        const aborted = new Promise<null>(resolve => { finish = () => resolve(null); });
        signal.addEventListener("abort", finish, { once: true });
        try {
          client.sync();
          const request = client.request<CompletionParams, CompletionItem[] | CompletionList | null>("textDocument/completion", params);
          const response = await Promise.race([aborted, request]);
          if (!response || signal.aborted || context.aborted || view.state.doc !== state.doc ||
              view.state.selection.main.head !== pos || view.composing || LSPPlugin.get(view) !== plugin) return null;
          return completionResult(context, site, plugin, response);
        } catch {
          return null;
        } finally {
          signal.removeEventListener("abort", cancel);
          signal.removeEventListener("abort", finish);
        }
      },
    ],
  })];
}
