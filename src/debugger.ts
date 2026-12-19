import { icon } from "./icons";
import { showDialog } from "./ui-navigation";
import type { Bridge } from "./bridge";
import type { CodeEditor } from "./editor";
import type { DocumentModel, Settings, LocalTest, ToolReport } from "./model";
import { id, readableError } from "./model";
type Frame = {
  id: number;
  name: string;
  line: number;
  source: string;
  ownSource: boolean;
};
export type DebugState = {
  id: string;
  active: boolean;
  phase: string;
  stopId: number;
  frames: Frame[];
  threads: { id: string | number; name: string }[];
  threadId?: string | number;
  breakpoints: {
    line: number;
    actualLine?: number;
    verified: boolean;
    message: string;
  }[];
  stdout: string;
  stderr: string;
  reason: string;
  detail?: string;
  cleanupVerified?: boolean;
};
type Variable = {
  name: string;
  value: string;
  type?: string;
  reference: number;
  namedVariables?: number;
  indexedVariables?: number;
  expression?: string;
};
type Scope = { name: string; reference: number };
type DebugView = "variables" | "stack" | "output";
const scopeLabels: Record<string, string> = { Locals: "Локальные", Globals: "Глобальные" };
type Options = {
  showPanel?: () => void;
  hidePanel?: () => void;
  current: () => {
    doc: DocumentModel;
    editor: CodeEditor;
    settings: Settings;
    test: LocalTest;
  };
  key: (d: DocumentModel) => string;
  busy: () => boolean;
  changed: () => void;
  message: (s: string, danger?: boolean, settings?: boolean) => void;
  discoverTools?: () => Promise<ToolReport[]>;
  beforeStart: (d: DocumentModel) => Promise<void>;
};
const make = (tag: string, text = "", className = "") => {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = className;
  return n;
};
export class DebuggerUI {
  state: DebugState | null = null;
  private starting = false;
  private stopRequested = false;
  private expectedID = "";
  private disposed = false;
  private hidden = false;
  private unlisten: (() => void) | undefined;
  private source: DocumentModel | null = null;
  private editor: CodeEditor | null = null;
  private frame: number | undefined;
  private loaded = "";
  private generation = 0;
  private pendingMotion = "";
  private values = new Map<string, string>();
  private frameContext = "";
  private observedStop = -1;
  private observed = new Map<string, string>();
  private previous = new Map<string, string>();
  private expanded = new Set<string>();
  private expandedDocument = "";
  private view: DebugView = "variables";
  private views = new Map<DebugView, { button: HTMLButtonElement; content: HTMLElement }>();
  private caption = make("div", "", "debug-caption");
  private watchSection = make("section", "", "debug-watch-list");
  private watchForm = document.createElement("form");
  private variableFilter = document.createElement("input");
  private noMatches = make("p", "Нет переменных с таким именем или типом.", "field-help");
  private scopes = make("div", "", "debug-scopes");
  private scopeName = "";
  private copyOutput = document.createElement("button");
  private panel = document.createElement("aside");
  private reason = make("p", "", "debug-reason");
  private issue = make("p", "", "inline-error");
  private variables = make("div", "", "debug-variables");
  private watches = make("div");
  private stack = make("div", "", "debug-frame-list");
  private threads = make("div", "", "debug-scopes");
  private output = make("pre", "", "debug-output");
  private pointList = make("div");
  private controls = new Map<string, HTMLButtonElement>();
  private abort = new AbortController();
  private pointDialog = document.createElement("dialog");
  constructor(
    private bridge: Bridge,
    private root: HTMLElement,
    private options: Options,
  ) {
    this.panel.className = "debug-panel";
    this.panel.setAttribute("aria-label", "Отладчик");
    this.panel.hidden = true;
    const header = make("header", "", "debug-header");
    const top = make("div", "", "debug-toolbar");
    top.setAttribute("role", "group");
    top.setAttribute("aria-label", "Управление отладкой");
    for (const [action, glyph, title] of [
      ["continue", "play", "Продолжить · F5"],
      ["pause", "pause", "Приостановить"],
      ["next", "next", "Следующая строка · F10"],
      ["stepIn", "stepIn", "Войти в функцию · F11"],
      ["stepOut", "stepOut", "Выйти из функции · Shift+F11"],
      ["stop", "stop", "Завершить отладку · Shift+F5"],
      ["close", "close", "Вернуться к примерам"],
    ]) {
      const b = document.createElement("button");
      b.className = "icon-button";
      b.type = "button";
      b.dataset.debugAction = action;
      b.innerHTML = icon(glyph, 16);
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("click", () => {
        void this.action(action).catch((e) => this.error(e));
      });
      top.append(b);
      this.controls.set(action, b);
    }
    this.reason.setAttribute("role", "status");
    this.reason.setAttribute("aria-live", "polite");
    this.issue.setAttribute("role", "alert");
    for (const [group, label] of [[this.stack, "Кадры стека"], [this.threads, "Потоки"], [this.scopes, "Область видимости"]] as const) {
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", label);
      group.hidden = true;
    }
    this.variableFilter.type = "search";
    this.variableFilter.placeholder = "Найти переменную";
    this.variableFilter.setAttribute("aria-label", "Фильтр переменных по имени или типу");
    this.variableFilter.addEventListener("input", () => this.filterVariables());
    const addWatch = document.createElement("button");
    addWatch.type = "button";
    addWatch.className = "toolbar-button";
    addWatch.innerHTML = icon("plus", 14);
    addWatch.append("Наблюдение");
    this.watchForm.id = "debug-watch-form";
    addWatch.setAttribute("aria-controls", this.watchForm.id);
    addWatch.setAttribute("aria-expanded", "false");
    const inspectorActions = make("div", "", "debug-inspector-actions");
    inspectorActions.append(this.variableFilter, addWatch);
    const form = this.watchForm,
      expression = document.createElement("input");
    form.hidden = true;
    addWatch.onclick = () => {
      form.hidden = !form.hidden;
      addWatch.setAttribute("aria-expanded", String(!form.hidden));
      if (!form.hidden) expression.focus();
    };
    expression.placeholder = "Выражение для наблюдения";
    expression.maxLength = 1024;
    expression.setAttribute("aria-label", "Новое наблюдение");
    const add = document.createElement("button");
    add.textContent = "Добавить";
    add.className = "text-button";
    form.append(expression, add);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = expression.value.trim();
      const settings = this.options.current().settings,
        list = (settings.debug_watches ??= []);
      if (value && !list.includes(value) && list.length < 20) {
        list.push(value);
        settings.debug_watches = list;
        this.options.changed();
        this.loaded = "";
        this.refreshFrame();
      }
      if (value && !list.includes(value))
        this.options.message("Можно добавить до 20 наблюдений.");
      expression.value = "";
    });
    this.watchSection.hidden = true;
    this.watchSection.append(make("h3", "Наблюдения"), this.watches);
    this.pointList.className = "debug-points";
    const stackView = make("div");
    stackView.append(this.threads, this.stack, this.pointList);
    const outputView = make("div");
    this.copyOutput.className = "icon-button debug-copy";
    this.copyOutput.innerHTML = icon("copy", 15);
    this.copyOutput.title = "Копировать вывод";
    this.copyOutput.setAttribute("aria-label", this.copyOutput.title);
    this.copyOutput.type = "button";
    this.copyOutput.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      void (async () => {
        if (!navigator.clipboard?.writeText)
          throw Error("Буфер обмена недоступен. Выделите вывод мышью.");
        await navigator.clipboard.writeText(this.output.textContent ?? "");
      })().catch((e) => this.error(e));
    };
    this.output.tabIndex = 0;
    this.output.setAttribute("aria-label", "Вывод отладки");
    outputView.append(this.copyOutput, this.output);
    const variablesView = make("div");
    const headings = make("div", "", "debug-variable-heading");
    headings.append(make("span", "Имя"), make("span", "Значение"), make("span", "Тип"));
    this.noMatches.hidden = true;
    variablesView.append(inspectorActions, this.watchForm, this.watchSection, this.scopes, headings, this.variables, this.noMatches);
    const sections = make("nav", "", "debug-views pane-tabs");
    sections.setAttribute("aria-label", "Разделы отладки");
    for (const [view, label, content] of [
      ["variables", "Переменные", variablesView], ["stack", "Стек", stackView], ["output", "Вывод", outputView],
    ] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "text-button";
      button.textContent = label;
      button.onclick = () => this.selectView(view);
      this.views.set(view, { button, content });
      sections.append(button);
    }
    const status = make("div", "", "debug-status");
    status.append(this.reason, this.caption);
    header.append(status, top);
    this.panel.append(
      header,
      this.issue,
      sections,
      variablesView,
      stackView,
      outputView,
    );
    this.selectView("variables");
    root.querySelector(".workspace")!.append(this.panel);
    this.pointDialog.className = "breakpoint-dialog";
    this.pointDialog.setAttribute("aria-label", "Условная точка останова");
    root.append(this.pointDialog);
  }
  get active() {
    return this.starting || !!this.state?.active;
  }
  async init() {
    this.unlisten = await this.bridge.on("debug-change", (s: DebugState) =>
      this.receive(s),
    );
  }
  initEditor(doc: DocumentModel, editor: CodeEditor) {
    const settings = this.options.current().settings,
      key = this.options.key(doc);
    editor.initDebugger(
      settings.debug_points?.[key] ?? [],
      (points) => {
        const settings = this.options.current().settings;
        const all = (settings.debug_points ??= {});
        const currentKey = this.options.key(doc);
        if (points.length) all[currentKey] = points;
        else delete all[currentKey];
        while (Object.keys(all).length > 100) delete all[Object.keys(all)[0]];
        this.options.changed();
      },
      (line, condition) => {
        if (condition) this.condition(doc, editor, line);
        else this.toggle(doc, editor, line);
      },
    );
  }
  toggle(
    doc = this.options.current().doc,
    editor = this.options.current().editor,
    line = editor.view.state.doc.lineAt(editor.view.state.selection.main.head)
      .number,
  ) {
    if (this.active && doc.id !== this.source?.id) return;
    if (this.active && this.state?.phase !== "paused") {
      this.options.message("Приостановите программу для изменения точек.");
      return;
    }
    const points = editor.getBreakpoints(),
      found = points.find((p) => p.line === line);
    if (!found && points.length >= 256) {
      this.options.message("В файле уже 256 точек останова.");
      return;
    }
    editor.setBreakpoints(
      found
        ? points.filter((p) => p !== found)
        : [...points, { line, condition: "", enabled: true }],
    );
    void this.syncPoints(editor).catch((e) => this.error(e));
  }
  condition(_doc: DocumentModel, editor: CodeEditor, line: number) {
    if (this.active && this.state?.phase !== "paused") {
      this.options.message("Приостановите программу для изменения точек.");
      return;
    }
    const point = editor.getBreakpoints().find((p) => p.line === line) ?? {
      line,
      condition: "",
      enabled: true,
    };
    this.pointDialog.replaceChildren();
    const title = make("h2", `Точка · строка ${line}`),
      form = document.createElement("form"),
      field = document.createElement("input"),
      label = make("label", "Условие (пустое — всегда)");
    field.value = point.condition;
    field.maxLength = 1024;
    field.setAttribute("aria-label", "Условие точки");
    label.append(field);
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = point.enabled;
    const enableLabel = make("label", "Включена ");
    enableLabel.prepend(enabled);
    const save = document.createElement("button");
    save.textContent = "Сохранить";
    save.type = "submit";
    const close = document.createElement("button");
    close.textContent = "Отмена";
    close.type = "button";
    close.onclick = () => this.pointDialog.close();
    form.append(label, enableLabel, save, close);
    form.onsubmit = (e) => {
      e.preventDefault();
      editor.setBreakpoints([
        ...editor.getBreakpoints().filter((p) => p.line !== line),
        { line, condition: field.value.trim(), enabled: enabled.checked },
      ]);
      this.pointDialog.close();
      void this.syncPoints(editor).catch((e) => this.error(e));
    };
    this.pointDialog.append(title, form);
    showDialog(this.pointDialog);
    field.focus();
  }
  remember(doc: DocumentModel, editor: CodeEditor) {
    const all = (this.options.current().settings.debug_points ??= {});
    const key = this.options.key(doc);
    const points = editor.getBreakpoints();
    if (points.length) all[key] = points;
  }
  private async syncPoints(editor: CodeEditor) {
    if (this.active && editor === this.editor) {
      await this.call("breakpoints", { breakpoints: editor.getBreakpoints() });
    }
    this.renderPoints();
  }
  private resetSession() {
    this.state = null;
    this.observedStop = -1;
    this.observed.clear();
    this.previous.clear();
    this.scopeName = "";
    this.variableFilter.value = "";
    this.selectView("variables");
  }
  private selectView(view: DebugView) {
    this.view = view;
    for (const [key, { button, content }] of this.views) {
      button.setAttribute("aria-pressed", String(key === view));
      content.hidden = key !== view;
    }
  }
  private filterVariables() {
    const query = this.variableFilter.value.trim().toLocaleLowerCase();
    const scope = this.variables.querySelector(".debug-scope:not([hidden])");
    const rows = Array.from(scope?.children ?? []).filter(
      (item): item is HTMLElement => item instanceof HTMLElement && item.dataset.filter !== undefined,
    );
    for (const row of rows) row.hidden = !row.dataset.filter!.includes(query);
    this.noMatches.hidden = !query || !rows.length || rows.some(row => !row.hidden);
  }
  async start(test?: Pick<LocalTest, "name" | "stdin">) {
    if (this.active || this.options.busy()) return;
    const { doc, editor, settings, test: selected } = this.options.current();
    test ??= selected;
    this.starting = true;
    this.hidden = false;
    if (this.expandedDocument !== doc.id) {
      this.expanded.clear();
      this.expandedDocument = doc.id;
    }
    this.caption.textContent = `Отладка · ${doc.name} · ${test.name ?? "выбранный пример"}`;
    this.caption.title = this.caption.textContent;
    this.source = doc;
    this.editor = editor;
    editor.debugState(true);
    this.options.changed();
    const runId = id("debug");
    this.expectedID = runId;
    this.stopRequested = false;
    this.resetSession();
    if (this.options.showPanel) this.options.showPanel();
    else { this.panel.hidden = false; this.root.querySelector<HTMLElement>(".check-panel")!.hidden = true; }
    this.reason.textContent = settings.tools[doc.language].executable
      ? "Подготовка отладки…"
      : "Поиск инструментов…";
    this.issue.textContent = "";
    this.output.textContent = "";
    this.copyOutput.disabled = true;
    this.copyOutput.hidden = true;
    this.stack.hidden = true;
    this.threads.hidden = true;
    this.scopes.hidden = true;
    this.watchSection.hidden = true;
    this.variableFilter.disabled = true;
    this.noMatches.hidden = true;
    this.variables.replaceChildren(
      make("p", "Переменные появятся на паузе.", "field-help"),
    );
    this.watches.replaceChildren();
    for (const [action, b] of this.controls) {
      b.disabled = action !== "stop";
      b.hidden = action !== "stop";
    }

    const spec = {
      id: runId,
      language: doc.language,
      source: doc.text,
      input: test.stdin,
      tool: structuredClone(settings.tools[doc.language]),
      debugger: settings.gdb ?? "",
      breakpoints: editor.getBreakpoints(),
      stopOnEntry: !editor.getBreakpoints().some((p) => p.enabled),
      compileMs: settings.compile_ms,
      outputBytes: settings.output_bytes,
    };
    try {
      if (!spec.tool.executable && this.options.discoverTools) {
        const reports = await this.options.discoverTools();
        if (this.disposed || this.stopRequested) return;
        const found = reports.find(
          (r) => r.language === doc.language && r.tool.executable && !r.error,
        );
        if (found) {
          settings.tools[doc.language] = found.tool;
          spec.tool = structuredClone(found.tool);
          this.options.changed();
        }
      }
      if (!spec.tool.executable) {
        this.options.message(
          "Укажите компилятор C++ или Python для запуска отладки.",
          true,
          true,
        );
        return;
      }
      await this.options.beforeStart(doc);
      if (this.disposed || this.stopRequested) return;
      const state = await this.bridge.invoke<DebugState>("debugger", {
        action: "start",
        spec,
      });
      if (this.state?.id !== runId) this.receive(state);
    } catch (e) {
      editor.debugState(false);
      const text = readableError(e);
      this.options.message(
        text,
        true,
        /Для C\+\+ нужен|Сначала укажите|не найден|В поставке нет/i.test(text),
      );
    } finally {
      this.starting = false;
      if (!this.state?.active) editor.debugState(false);
      if (!this.state) this.closePanel();
      if (this.stopRequested && this.state?.active) await this.call("stop");
      this.options.changed();
    }
  }
  private receive(state: DebugState) {
    if (this.disposed || (this.expectedID && state.id !== this.expectedID))
      return;
    if (this.state?.active && this.state.id !== state.id) return;
    if (this.state?.id === state.id && this.state.stopId > state.stopId) return;
    if (this.state?.id === state.id && !this.state.active && state.active) return;
    const previous = this.state;
    const focusedControl = Array.from(this.controls.values()).find(button => button === document.activeElement);
    this.state = state;
    if (!this.options.showPanel) {
      this.panel.hidden = this.hidden;
      this.root.querySelector<HTMLElement>(".check-panel")!.hidden = !this.hidden;
    }
    this.reason.textContent = state.reason;
    this.issue.textContent = state.detail ?? "";
    this.output.textContent =
      state.stdout + (state.stderr ? "\n" + state.stderr : "");
    this.copyOutput.disabled = !state.stdout && !state.stderr;
    this.copyOutput.hidden = this.copyOutput.disabled;
    if (!state.active && previous?.active && this.view === "variables" &&
        (state.stdout || state.stderr)) this.selectView("output");
    const paused = state.phase === "paused";
    for (const [action, b] of this.controls)
      b.disabled =
        action === "close"
          ? state.active
          : action === "stop"
            ? !state.active
            : action === "pause"
              ? state.phase !== "running"
              : !paused || !state.frames.length;
    this.controls.get("continue")!.hidden = !paused;
    this.controls.get("pause")!.hidden = state.phase !== "running";
    this.controls.get("close")!.hidden = state.active || !!this.options.hidePanel;
    this.controls.get("stop")!.hidden = !state.active;
    for (const action of ["next", "stepIn", "stepOut"]) this.controls.get(action)!.hidden = !paused;
    if (focusedControl?.hidden) {
      const action = state.phase === "running" ? "pause" : paused && state.frames.length ? "continue" : "stop";
      const target = state.active ? this.controls.get(action) : this.views.get(this.view)?.button;
      target?.focus({ preventScroll: true });
    }
    this.threads.hidden = !paused || state.threads.length < 2;
    this.setChoices(
      this.threads,
      state.threads.map((t) => [String(t.id), t.name]),
      String(state.threadId ?? ""),
      threadId => {
        this.generation++;
        this.loaded = "";
        this.values.clear();
        this.markSource();
        void this.call("thread", { threadId }).catch(e => {
          this.error(e);
          this.refreshFrame();
        });
      },
    );
    if (
      previous?.stopId !== state.stopId ||
      previous?.phase !== "paused" ||
      !state.frames.some((f) => f.id === this.frame)
    )
      this.frame = state.frames[0]?.id;
    const frames = state.frames.map(f => [
      String(f.id),
      `${f.name} · ${f.line || "?"}${f.ownSource ? "" : ` · ${f.source?.split(/[\\/]/).pop() ?? ""}`}`,
    ]);
    const chooseFrame = (value: string) => {
      this.frame = Number(value);
      this.setChoices(this.stack, frames, value, chooseFrame);
      this.refreshFrame();
    };
    this.setChoices(
      this.stack,
      frames,
      String(this.frame ?? ""),
      chooseFrame,
    );
    this.stack.hidden = !paused || !state.frames.length;
    this.variableFilter.disabled = !paused || this.frame === undefined;
    if (paused && this.observedStop !== state.stopId) {
      this.observedStop = state.stopId;
      this.previous = this.observed;
      this.observed = new Map();
    }
    if (!paused) {
      this.generation++;
      this.loaded = "";
      this.values.clear();
      this.variables.replaceChildren(
        make(
          "p",
          state.active ? "Значения доступны на паузе." : "Сессия завершена.",
        ),
      );
      this.watches.replaceChildren();
      this.watchSection.hidden = true;
      this.scopes.hidden = true;
      this.noMatches.hidden = true;
    }
    this.markSource();
    this.renderPoints();
    if (paused) this.refreshFrame();
    this.options.changed();
  }
  private setChoices(
    group: HTMLElement,
    rows: string[][],
    value: string,
    choose: (value: string) => void,
  ) {
    const signature = JSON.stringify(rows);
    if (group.dataset.rows !== signature) {
      group.dataset.rows = signature;
      group.replaceChildren(
        ...rows.map(([value, label]) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "text-button";
          button.dataset.value = value;
          button.textContent = label;
          return button;
        }),
      );
    }
    group.querySelectorAll("button").forEach(button => {
      const selected = button.dataset.value === value;
      button.setAttribute("aria-pressed", String(selected));
      button.onclick = () => { if (!selected) choose(button.dataset.value!); };
    });
  }
  private markSource() {
    const s = this.state,
      f = s?.frames.find((f) => f.id === this.frame);
    this.editor?.debugState(
      this.active,
      s?.phase === "paused" && f?.ownSource ? f.line : 0,
      new Map(s?.breakpoints.map((p) => [p.line, p.verified]) ?? []),
      s?.phase === "paused" && f?.ownSource ? this.values : new Map(),
    );
  }
  private renderPoints() {
    this.pointList.replaceChildren();
    const editor = this.editor ?? this.options.current().editor;
    const points = editor.getBreakpoints();
    this.pointList.hidden = !points.length;
    if (points.length) this.pointList.append(make("h3", "Точки останова"));
    for (const p of points) {
      const verified = this.state?.breakpoints.find((b) => b.line === p.line);
      const b = document.createElement("button");
      b.className = "text-button";
      b.textContent = `${p.enabled ? "●" : "○"} ${p.line}${p.condition ? " · " + p.condition : ""}${verified && !verified.verified ? " · не подтверждена" : verified?.actualLine && verified.actualLine !== p.line ? " → " + verified.actualLine : ""}`;
      b.title = verified?.message ?? "Изменить условие";
      b.onclick = () =>
        this.condition(
          this.source ?? this.options.current().doc,
          editor,
          p.line,
        );
      this.pointList.append(b);
    }
  }
  private async call(action: string, args: Record<string, unknown> = {}) {
    const s = this.state;
    if (!s) throw Error("Нет сессии");
    return this.bridge.invoke<any>("debugger", {
      action,
      id: s.id,
      args: { stopId: s.stopId, frameId: this.frame, ...args },
    });
  }
  private valid(token: number) {
    return (
      token === this.generation &&
      this.state?.phase === "paused" &&
      !this.disposed
    );
  }
  private renderScopes(scopes: Scope[], token: number) {
    this.scopes.hidden = scopes.length < 2;
    if (!scopes.length) {
      this.variables.replaceChildren(make("p", "В этом кадре нет переменных.", "field-help"));
      return;
    }
    const local = scopes.find(scope => scope.name === "Locals" || scope.name === "Локальные") ?? scopes[0];
    const sections = scopes.map(scope => ({ scope, body: make("div", "", "debug-scope"), requested: false }));
    const choices = scopes.map(scope => [scope.name, scopeLabels[scope.name] ?? scope.name]);
    const load = async (section: typeof sections[number]) => {
      if (section.requested || !this.valid(token)) return;
      section.requested = true;
      const { scope, body } = section;
      const pending = make("p", "Загрузка…", "field-help");
      body.replaceChildren(pending);
      try {
        await this.loadVariables(scope.reference, body, token, 0, scope === local, [scope.name]);
        pending.remove();
      } catch (e) {
        if (!this.valid(token)) return;
        section.requested = false;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "text-button";
        retry.textContent = "Повторить";
        retry.onclick = () => void load(section);
        body.replaceChildren(make("p", readableError(e), "field-help"), retry);
      }
    };
    const select = (name: string) => {
      const selected = sections.find(section => section.scope.name === name);
      if (!selected || !this.valid(token)) return;
      this.scopeName = name;
      for (const section of sections) section.body.hidden = section !== selected;
      this.setChoices(this.scopes, choices, name, select);
      this.filterVariables();
      void load(selected);
    };
    this.variables.replaceChildren(...sections.map(section => section.body));
    select(scopes.find(scope => scope.name === this.scopeName)?.name ?? local.name);
    // Local values are also used by the editor's hover tooltips.
    void load(sections.find(section => section.scope === local)!);
  }
  private refreshFrame() {
    const s = this.state;
    if (!s || s.phase !== "paused" || this.frame === undefined) return;
    const key = `${s.id}:${s.stopId}:${this.frame}`;
    if (key === this.loaded) return;
    this.loaded = key;
    const token = ++this.generation;
    const frameIndex = s.frames.findIndex(frame => frame.id === this.frame);
    const frame = s.frames[frameIndex];
    this.frameContext = JSON.stringify([s.threadId, frame?.name, frame?.source, s.frames.length - frameIndex]);
    this.values.clear();
    this.markSource();
    this.issue.textContent = "";
    this.variables.replaceChildren(make("p", "Загрузка…", "field-help"));
    this.scopes.hidden = true;
    this.noMatches.hidden = true;
    this.watches.replaceChildren();
    const watches = this.options.current().settings.debug_watches ?? [];
    this.watchSection.hidden = !watches.length;
    void (async () => {
      try {
        const scopes: Scope[] = await this.call("scopes");
        if (!this.valid(token)) return;
        this.renderScopes(scopes, token);
      } catch (e) {
        if (this.valid(token)) {
          const retry = document.createElement("button");
          retry.type = "button";
          retry.className = "text-button";
          retry.textContent = "Загрузить переменные ещё раз";
          retry.onclick = () => {
            if (!this.valid(token)) return;
            this.loaded = "";
            this.refreshFrame();
          };
          this.variables.replaceChildren(
            make("p", "Переменные недоступны.", "field-help"),
            retry,
          );
          this.error(e);
        }
      }
    })();
    for (const expression of watches) {
      const row = make("div", "", "debug-watch"),
        content = make("div", "Загрузка…"),
        remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-button";
      remove.innerHTML = icon("close", 12);
      remove.title = "Убрать наблюдение";
      remove.setAttribute("aria-label", `Убрать наблюдение ${expression}`);
      remove.onclick = () => {
        const settings = this.options.current().settings;
        settings.debug_watches = settings.debug_watches?.filter(
          (e) => e !== expression,
        );
        this.options.changed();
        row.remove();
        this.watchSection.hidden = !this.watches.childElementCount;
      };
      row.append(content, remove);
      this.watches.append(row);
      void this.call("evaluate", { expression })
        .then((v) => {
          if (this.valid(token)) {
            content.replaceChildren(
              this.variableRow({ ...v, name: expression }, token, [
                "watch",
                expression,
              ]),
            );
          }
        })
        .catch((e) => {
          if (this.valid(token))
            content.textContent = `${expression}: ${readableError(e)}`;
        });
    }
    if (frame?.ownSource) this.editor?.revealLocation(frame.line, 1, false);
  }
  private variableRow(v: Variable, token: number, path: string[]): HTMLElement {
    const row = make("div", "", "debug-variable");
    row.title = v.type ?? "";
    const name =
      (
        {
          "special variables": "Служебные",
          "function variables": "Функции",
          more: "Ещё",
        } as Record<string, string>
      )[v.name] ?? v.name;
    row.dataset.filter = `${name} ${v.type ?? ""}`.toLocaleLowerCase();
    const nameNode = make("span", name, "debug-name"),
      valueNode = make("span", v.value, "debug-value"),
      typeNode = make("span", v.type ?? "", "debug-type");
    const key = JSON.stringify([this.frameContext, path]);
    const previousValue = this.previous.get(key);
    if (previousValue !== undefined && previousValue !== v.value) {
      valueNode.classList.add("is-changed");
      valueNode.title = `Было: ${previousValue}`;
    }
    if (this.observed.size < 1500 || this.observed.has(key)) this.observed.set(key, v.value);
    if (!v.reference) {
      const line = make("div", "", "debug-variable-line");
      line.append(nameNode, valueNode, typeNode);
      row.append(line);
      return row;
    }
    const details = document.createElement("details"),
      summary = make("summary", "", "debug-variable-line"),
      body = make("div", "", "debug-children");
    summary.append(nameNode, valueNode, typeNode);
    details.append(summary, body);
    let loaded = false;
    const load = () => {
      if (!this.valid(token) || loaded) return;
      loaded = true;
      const pending = make("p", "Загрузка…", "field-help");
      body.replaceChildren(pending);
      void this.loadVariables(v.reference, body, token, 0, false, path)
        .then(() => {
          if (this.valid(token)) pending.remove();
        })
        .catch((e) => {
          if (this.valid(token)) {
            body.textContent = readableError(e);
            loaded = false;
          }
        });
    };
    details.addEventListener("toggle", () => {
      if (details.open) {
        this.expanded.add(key);
        if (this.expanded.size > 128)
          this.expanded.delete(this.expanded.values().next().value!);
        load();
      } else this.expanded.delete(key);
    });
    if (path.length <= 8 && this.expanded.has(key)) {
      details.open = true;
      load();
    }
    row.append(details);
    return row;
  }
  private async loadVariables(
    reference: number,
    parent: HTMLElement,
    token: number,
    start = 0,
    cache = false,
    path: string[] = [],
  ) {
    const values: Variable[] = await this.call("variables", {
      reference,
      start,
      count: 100,
    });
    if (!this.valid(token)) return;
    for (const v of values) {
      if (cache && !this.values.has(v.name))
        this.values.set(v.name, `${v.value}${v.type ? " · " + v.type : ""}`);
      parent.append(this.variableRow(v, token, [...path, v.name]));
    }
    if (!values.length && !start)
      parent.append(make("p", "Нет переменных.", "field-help"));
    if (values.length === 100) {
      const more = document.createElement("button");
      more.className = "text-button";
      more.textContent = "Показать ещё…";
      more.onclick = () => {
        more.disabled = true;
        void this.loadVariables(
          reference,
          parent,
          token,
          start + 100,
          cache,
          path,
        )
          .then(() => {
            if (this.valid(token)) more.remove();
          })
          .catch((e) => {
            if (this.valid(token)) {
              more.disabled = false;
              this.error(e);
            }
          });
      };
      parent.append(more);
    }
    this.filterVariables();
    this.markSource();
  }
  closePanel() {
    if (this.active) return;
    this.hidden = true;
    this.panel.hidden = true;
    if (this.options.hidePanel) this.options.hidePanel();
    else this.root.querySelector<HTMLElement>(".check-panel")!.hidden = false;
    this.editor?.debugState(false);
    this.editor = null;
    this.source = null;
    this.values.clear();
    this.pointDialog.close();
    return;
  }

  async action(action: string) {
    if (action === "start") return this.start();
    if (action === "toggle") {
      this.toggle();
      return;
    }
    if (action === "close") return this.closePanel();
    if (action === "stop") {
      this.stopRequested = true;
      if (!this.state?.active) return;
      return this.call("stop");
    }
    if (!this.state?.active) return;
    const stepping = ["continue", "next", "stepIn", "stepOut"].includes(action);
    if (!stepping && action !== "pause") { await this.call(action); return; }
    const { id, stopId, phase } = this.state;
    const key = `${id}:${stopId}:${phase}`;
    if (this.pendingMotion === key || phase !== (stepping ? "paused" : "running")) return;
    this.pendingMotion = key;
    try {
      if (stepping) {
        this.generation++;
        this.values.clear();
        this.markSource();
      }
      await this.call(action);
    } catch (error) {
      if (stepping && this.state?.id === id && this.state.stopId === stopId && this.state.phase === "paused") {
        this.loaded = "";
        this.refreshFrame();
      }
      throw error;
    } finally {
      if (this.pendingMotion === key) this.pendingMotion = "";
    }
  }
  private error(e: unknown) {
    if (!this.disposed) this.issue.textContent = readableError(e);
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    this.unlisten?.();
    this.abort.abort();
    this.pointDialog.remove();
    this.panel.remove();
    if (this.state?.active) void this.call("stop").catch(() => {});
    this.editor?.debugState(false);
  }
}
