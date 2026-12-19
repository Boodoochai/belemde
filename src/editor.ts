import { Compartment, EditorState, Prec } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  rectangularSelection,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { searchKeymap, gotoLine, openSearchPanel } from "@codemirror/search";
import {
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
  acceptCompletion,
  closeCompletion,
  completionStatus,
  startCompletion,
  nextSnippetField,
  prevSnippetField,
  clearSnippet,
} from "@codemirror/autocomplete";
import { LSPPlugin } from "@codemirror/lsp-client";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentUnit,
} from "@codemirror/language";
import { codeHighlighting, codeLanguages, codeStructure } from "./code-highlighting";
import type { DocumentModel, Settings } from "./model";
import { applyPalette } from "./theme";
import { overview, compilerMarks } from "./overview";
import type { LineMark } from "./overview";
import { creationSelection } from "./templates";
import { editorCompletion } from "./editor-completion";
import { editorChecks } from "./editor-checks";
import {
  breakpointExtensions,
  debuggerReadOnly,
  debugPosition,
  setPoints,
  pointsField,
} from "./editor-debug";
import type { Breakpoint } from "./editor-debug";
import { sourceTextExtensions } from "./source-text";
import { insertIndentedLine } from "./editor-newline";
import { inlineCompletion } from "./editor-inline-completion";
import type { CompletionWindow, LineCompletion } from "./editor-inline-completion";

const darkEditor = EditorView.theme({}, { dark: true });

export class CodeEditor {
  readonly view: EditorView;
  readonly container: HTMLDivElement;
  private destroyed = false;
  private markGeneration = 0;
  private markDocument: EditorState["doc"] | undefined;
  private markSignature = "";
  private requestedCompletion:
    | { doc: EditorState["doc"]; pos: number }
    | undefined;
  private preferCompletionMenu = false;
  private theme = new Compartment();
  private pairs = new Compartment();
  private lexer = new Compartment();
  private checks = new Compartment();
  private completion = new Compartment();
  private inline = new Compartment();
  private inlinePlugin: ReturnType<typeof inlineCompletion> | null = null;
  private intelligence = new Compartment();
  private debug = new Compartment();
  private debugLock = new Compartment();
  private completionKeys = new Compartment();
  private completionRequest?: AbortController;
  private language: DocumentModel["language"];
  private settings: Settings;
  private interfaceDark: boolean;
  constructor(
    parent: HTMLElement,
    doc: DocumentModel,
    settings: Settings,
    dark: boolean,
    onChange: (text: string) => void,
    onCursor: (line: number, column: number) => void,
    private readonly completeLine?: LineCompletion,
    private readonly completionWindow?: () => CompletionWindow | undefined,
  ) {
    this.language = doc.language;
    this.settings = settings;
    this.interfaceDark = dark;
    this.container = document.createElement("div");
    this.container.className = "editor-instance";
    parent.append(this.container);
    this.view = new EditorView({
      parent: this.container,
      state: EditorState.create({
        doc: doc.text,
        selection: creationSelection(doc),
        extensions: [
          EditorState.allowMultipleSelections.of(true),
          lineNumbers(),
          history(),
          drawSelection(),
          rectangularSelection(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          foldGutter(),
          bracketMatching(),
          overview,
          codeHighlighting,
          codeStructure,
          EditorState.tabSize.of(4),
          indentUnit.of("    "),
          this.lexer.of(codeLanguages[doc.language]),
          this.checks.of(editorChecks(doc.language, settings.live_diagnostics !== false)),
          this.completion.of(this.completionFor(doc.language)),
          this.inline.of(this.inlineFor(doc.language)),
          this.intelligence.of([]),
          this.debug.of([]),
          this.debugLock.of([]),
          this.completionKeys.of(this.keysFor(settings)),
          this.pairs.of(settings.pairs ? closeBrackets() : []),
          keymap.of([
            { key: "Mod-g", run: gotoLine, preventDefault: true },
            { key: "Mod-h", run: openSearchPanel, preventDefault: true },
            { key: "Enter", run: view => insertIndentedLine(view, this.language),
              shift: view => insertIndentedLine(view, this.language) },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
            ...foldKeymap,
            indentWithTab,
          ]),
          this.theme.of(this.appearance()),
          sourceTextExtensions(doc.text),
          EditorView.contentAttributes.of({
            "aria-label": `Редактор ${doc.name}`,
            spellcheck: "false",
            autocapitalize: "off",
          }),
          EditorView.updateListener.of((update) => {
            if (!update.view.hasFocus || !completionStatus(update.state)) this.preferCompletionMenu = false;
            if (
              update.docChanged ||
              update.startState.lineBreak !== update.state.lineBreak
            )
              onChange(update.state.sliceDoc());
            if (update.selectionSet || update.docChanged) {
              const pos = update.state.selection.main.head,
                line = update.state.doc.lineAt(pos);
              onCursor(line.number, pos - line.from + 1);
            }
          }),
        ],
      }),
    });
  }
  configure(settings: Settings, dark: boolean) {
    const checksChanged = (this.settings.live_diagnostics !== false) !== (settings.live_diagnostics !== false);
    const inlineChanged = (this.settings.inline_completion !== false) !== (settings.inline_completion !== false) ||
      (this.settings.qwen_completion === true) !== (settings.qwen_completion === true) ||
      (this.settings.qwen_parallel === true) !== (settings.qwen_parallel === true) ||
      this.settings.pairs !== settings.pairs ||
      this.settings.qwen_model !== settings.qwen_model;
    this.settings = settings;
    this.interfaceDark = dark;
    this.view.dispatch({
      effects: [
        this.theme.reconfigure(this.appearance()),
        this.pairs.reconfigure(settings.pairs ? closeBrackets() : []),
        this.completionKeys.reconfigure(this.keysFor(settings)),
        this.completion.reconfigure(this.completionFor(this.language)),
        ...(inlineChanged ? [this.inline.reconfigure(this.inlineFor(this.language))] : []),
        ...(checksChanged ? [this.checks.reconfigure(editorChecks(this.language, settings.live_diagnostics !== false))] : []),
      ],
    });
  }
  initDebugger(
    points: Breakpoint[],
    changed: (p: Breakpoint[]) => void,
    toggle: (line: number, condition: boolean) => void,
  ) {
    this.view.dispatch({
      effects: this.debug.reconfigure(breakpointExtensions(changed, toggle)),
    });
    this.view.dispatch({ effects: setPoints.of(points) });
  }
  getBreakpoints() {
    return (
      this.view.state
        .field(pointsField, false)
        ?.map(({ line, enabled, condition }) => ({
          line,
          enabled,
          condition,
        })) ?? []
    );
  }
  setBreakpoints(points: Breakpoint[]) {
    this.view.dispatch({ effects: setPoints.of(points) });
  }
  debugState(
    locked: boolean,
    line = 0,
    verified = new Map<number, boolean>(),
    values = new Map<string, string>(),
  ) {
    this.view.dispatch({
      effects: [
        this.debugLock.reconfigure(locked ? debuggerReadOnly : []),
        ...(this.view.state.field(pointsField, false)
          ? [debugPosition.of({ line, verified, values })]
          : []),
      ],
    });
  }
  private appearance() {
    const choice = this.settings.editor_themes?.[this.language] ?? "inherit";
    const dark =
      choice === "dark" || (choice === "inherit" && this.interfaceDark);
    this.container.dataset.editorTheme = dark ? "dark" : "light";
    applyPalette(this.container, this.settings.palette, dark ? "dark" : "light");
    return dark ? darkEditor : [];
  }
  private completionFor(language: DocumentModel["language"]) {
    return editorCompletion(language, this.settings.snippets, ({ state, pos, explicit }) => {
      this.requestedCompletion = { doc: state.doc, pos };
      if (explicit) this.inlineState()?.show();
    }, () => {
      this.completionRequest?.abort();
      return this.completionRequest = new AbortController();
    });
  }
  private discardCompletion() {
    this.preferCompletionMenu = false;
    this.requestedCompletion = undefined;
    this.completionRequest?.abort();
    this.completionRequest = undefined;
    const dismissed = this.inlineState()?.dismiss() ?? false;
    return closeCompletion(this.view) || dismissed;
  }
  private inlineFor(language: DocumentModel["language"]) {
    this.inlinePlugin = this.settings.inline_completion === false ? null : inlineCompletion(
      language, this.settings.pairs, this.settings.qwen_completion ? this.completeLine : undefined, this.completionWindow,
    );
    return this.inlinePlugin ?? [];
  }
  private inlineState() {
    return this.inlinePlugin && this.view.plugin(this.inlinePlugin);
  }
  private keysFor(settings: Settings) {
    const menuBindings = completionKeymap
      .filter(binding => binding.key !== "Enter" || settings.completion_enter === true)
      .map(binding => {
        const { key, run } = binding;
        if (!run || (run !== startCompletion && !["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(key ?? "")))
          return binding;
        return { ...binding, run: (view: EditorView) => {
          if (!run(view)) return false;
          this.preferCompletionMenu = true;
          return true;
        } };
      });
    return Prec.highest(
      keymap.of([
        {
          key: "Escape",
          run: (view) => this.discardCompletion() || clearSnippet(view),
        },
        {
          key: "Tab",
          run: (view) => {
            if (nextSnippetField(view)) return true;
            if (this.preferCompletionMenu && completionStatus(view.state)) {
              acceptCompletion(view);
              return true;
            }
            return this.inlineState()?.accept() || acceptCompletion(view);
          },
        },
        {
          key: "Alt-ArrowRight",
          run: () => this.inlineState()?.accept(settings.qwen_completion ? "model" : "shown") ?? false,
        },
        { key: "Alt-Shift-ArrowRight", run: () => this.inlineState()?.accept("word") ?? false },
        { key: "Shift-Tab", run: prevSnippetField },
        ...menuBindings,
      ]),
    );
  }
  setIntelligence(extension: Extension) {
    if (this.destroyed) return;
    if (LSPPlugin.get(this.view)) this.discardCompletion();
    this.view.dispatch({ effects: this.intelligence.reconfigure(extension) });
  }
  setCompilerMarks(marks: LineMark[]) {
    const doc = this.view.state.doc,
      signature = JSON.stringify(marks),
      invalidated = doc !== this.markDocument;
    if (!invalidated && signature === this.markSignature) return;
    this.markDocument = doc;
    this.markSignature = signature;
    const generation = ++this.markGeneration;
    // A document change already clears compiler marks in the state field.
    if (invalidated && !marks.length) return;
    queueMicrotask(() => {
      if (
        !this.destroyed &&
        generation === this.markGeneration &&
        this.view.state.doc === doc
      )
        this.view.dispatch({ effects: compilerMarks.of(marks) });
    });
  }
  refreshCompletion() {
    const r = this.requestedCompletion;
    if (
      !this.destroyed &&
      this.view.hasFocus &&
      r &&
      r.doc === this.view.state.doc &&
      r.pos === this.view.state.selection.main.head
    )
      startCompletion(this.view);
  }
  setLanguage(language: DocumentModel["language"]) {
    this.discardCompletion();
    this.language = language;
    this.view.dispatch({
      effects: [
        this.theme.reconfigure(this.appearance()),
        this.lexer.reconfigure(codeLanguages[language]),
        this.checks.reconfigure(editorChecks(language, this.settings.live_diagnostics !== false)),
        this.completion.reconfigure(this.completionFor(language)),
        this.inline.reconfigure(this.inlineFor(language)),
      ],
    });
  }
  reveal() {
    this.container.hidden = false;
    this.view.requestMeasure();
  }
  hide() {
    if (!this.container.hidden) this.discardCompletion();
    this.container.hidden = true;
  }
  focus() {
    this.view.focus();
  }
  search() {
    openSearchPanel(this.view);
  }
  gotoLine() {
    gotoLine(this.view);
  }
  revealLocation(lineNumber: number, column = 1, focus = true) {
    const line = this.view.state.doc.line(
      Math.max(1, Math.min(this.view.state.doc.lines, lineNumber)),
    );
    const anchor = line.from + Math.min(line.length, Math.max(0, column - 1));
    this.view.dispatch({
      selection: { anchor },
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    });
    if (focus) this.focus();
  }
  destroy() {
    this.destroyed = true;
    this.completionRequest?.abort();
    this.view.destroy();
    this.container.remove();
  }
}
