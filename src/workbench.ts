import { showDialog } from "./ui-navigation";
import { choices, choiceValue, selectChoice } from "./choices";
import type { Bridge } from "./bridge";
import type {
  DocumentModel,
  Language,
  LocalTest,
  Settings,
  Task,
  ToolReport,
} from "./model";
import {
  id,
  newDocument,
  basename,
  languageFromPath,
  readableError,
  verdicts,
} from "./model";
import type { Snippets } from "./snippets";
import { builtins, snippetParts, validSnippets } from "./snippets";
import { CodeEditor } from "./editor";
import { taskHelper } from "./contest";
import { stressRoles, stressRoleNames } from "./stress-files";
import type { StressRole } from "./stress-files";
import { defaultStressTemplates } from "./templates";
import { runtimeHint } from "./runtime-hints";
export type Program = {
  name: string;
  documentId?: string;
  language: Language;
  source: string;
  tool: Settings["tools"][Language];
};
export type Spec = {
  id: string;
  kind: "stress" | "hunt" | "benchmark" | "shrink" | "recheck" | "diagnostic" | "live" | "interactive";
  solution: Program;
  generator: Program | null;
  reference: Program | null;
  comparator?: Program | null;
  validator: Program | null;
  seed: string;
  count: number;
  sizes?: [number, number];
  wallMs: number;
  limits: { run_ms: number; compile_ms: number; output_bytes: number };
  checker: { mode: string; absolute_epsilon: number; relative_epsilon: number };
  input: string;
  inputFromField?: true;
  format: {
    kind: string;
    minN: number;
    minValue: number;
    maxValue: number;
  } | null;
  attempts: number;
  cases: {
    name: string;
    input: string;
    expected: string | null;
    checker: Spec["checker"];
  }[];
  context: string;
};
export type LabState = {
  active: boolean;
  id?: string;
  kind?: Spec["kind"];
  spec?: Spec;
  progress?: Record<string, any>;
  result?: Record<string, any> | null;
  storageError?: string;
};
export type Context = {
  docs: DocumentModel[];
  activeId: string;
  solutionId?: string | null;
  stressFiles?: Partial<Record<StressRole, string | null>>;
  sourceRoles?: Record<string, StressRole | undefined>;
  tests: LocalTest[];
  selectedTest?: string;
  settings: Settings;
  stressPreset?: Task["stressPreset"];
  context: string;
  dark: boolean;
};
type Host = {
  showPanel?: (title: string, stress: boolean) => void;
  hidePanel?: () => void;
  showConsole: () => void;
  openTaskTool?: (role: StressRole, fileId?: string, language?: Language) => Promise<string | undefined>;
  prepareStressFiles?: (roles: ("generator" | "reference")[]) => Promise<void>;
  openTaskFile?: (fileId: string) => Promise<void>;
  useBuiltInComparison?: () => Promise<void>;
  snapshot: () => Context;
  busy: () => boolean;
  debugCounterexample?: (doc: DocumentModel, test: Pick<LocalTest, "name" | "stdin">) => Promise<void>;
  discoverTools?: () => Promise<ToolReport[]>;
  changed: () => void;
  snippets: (value: Snippets) => Promise<void>;
  previewSnippet?: (title: string, text: string, language: Language) => void;
  openStructures?: () => void;
  listBenchmarkSnapshots?: (doc: DocumentModel) => Promise<{ id: string; time: number; reason: string }[]>;
  loadBenchmarkSnapshot?: (doc: DocumentModel, revision: string) => Promise<Program>;
  saveStressPreset?: (context: string, value: NonNullable<Task["stressPreset"]>) => void;
  addExample: (
    input: string,
    expected: string | null,
    notes: string,
    context: string,
    checker: LocalTest["checker"],
    experiment?: LocalTest["experiment"],
  ) => void;
  message: (text: string, error?: boolean) => void;
};
export function program(doc: DocumentModel, settings: Settings): Program {
  return {
    name: doc.name,
    documentId: doc.id,
    language: doc.language,
    source: doc.text,
    tool: structuredClone(settings.tools[doc.language]),
  };
}
const stressKind = (kind: Spec["kind"]) =>
  kind === "stress" || kind === "hunt" || kind === "shrink" || kind === "recheck";
const stressPages = [["run", "Проверка"], ["sources", "Исходники"], ["benchmark", "Замеры"]] as const;
const referenceStarter = defaultStressTemplates().reference.templates;
function referenceNeedsCode(doc: DocumentModel) {
  return doc.text.trim() === referenceStarter[doc.language].text.trim();
}
function configuredSource(context: Context, role: StressRole) {
  const selected = context.stressFiles?.[role];
  if (selected !== undefined) return context.docs.find(doc => doc.id === selected);
  const matches = context.docs.filter(doc =>
    context.sourceRoles?.[doc.id] === role || taskHelper(doc.name) === role);
  return matches.find(doc => doc.text.trim()) ?? matches[0];
}
export function specFor(kind: Spec["kind"], context: Context): Spec {
  const s = context.settings,
    activeId = (kind === "stress" || kind === "hunt" || kind === "diagnostic" || kind === "interactive" || kind === "live") && context.solutionId !== undefined ? context.solutionId : context.activeId,
    doc = context.docs.find((d) => d.id === activeId);
  if (!doc) throw new Error("Сначала откройте или создайте файл решения.");
  const comparator = kind === "stress" && context.solutionId !== undefined
    ? configuredSource(context, "comparator")
    : undefined;
  return {
    id: id("lab"),
    kind,
    solution: program(doc, s),
    generator: null,
    reference: null,
    ...(comparator?.text.trim() ? { comparator: program(comparator, s) } : {}),
    validator: null,
    seed: "1",
    count: 1000,
    wallMs: 120000,
    limits: {
      run_ms: s.run_ms,
      compile_ms: s.compile_ms,
      output_bytes: Math.max(1024, s.output_bytes),
    },
    checker: {
      mode: "tokens",
      absolute_epsilon: s.absolute_epsilon,
      relative_epsilon: s.relative_epsilon,
    },
    input: "",
    format: null,
    attempts: 200,
    cases: (kind === "diagnostic" ? context.tests : [])
      .filter((t) => t.enabled)
      .map((t) => ({
        name: t.name,
        input: t.stdin,
        expected: t.has_expected ? t.expected : null,
        checker: {
          mode: t.checker,
          absolute_epsilon: s.absolute_epsilon,
          relative_epsilon: s.relative_epsilon,
        },
      })),
    context: context.context,
  };
}
export class Workbench {
  private dialog: HTMLDialogElement;
  private snippetDialog: HTMLDialogElement;
  private state: LabState = { active: false };
  private selectedKind: Spec["kind"] = "stress";
  private currentSpec: Spec | null = null;
  private sources = new Map<string, DocumentModel>();
  private external = new Map<string, Program>();
  private starting = false;
  private generation = 0;
  private configuring = false;
  private reportSignature = "";
  private archiveRequest = 0;
  private benchmarkRequest = 0;
  private viewingArchive = false;
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unlisten: (() => void) | undefined;
  private disposed = false;
  private lastConsole?: LabState;
  private added = new Set<string>();
  private snippetDraft: Snippets = { cpp: [], python: [] };
  private snippetLanguage: Language = "cpp";
  private snippetIndex = -1;
  private catalogMode = false;
  private snippetEditor: CodeEditor | null = null;
  private savingSnippets = false;
  constructor(
    private bridge: Bridge,
    private root: HTMLElement,
    private host: Host,
  ) {
    root.insertAdjacentHTML(
      "beforeend",
      `<dialog id="lab-dialog" class="lab-dialog" aria-labelledby="lab-title">
<div class="dialog-top"><h2 id="lab-title">Стресс-тест</h2><button class="icon-button" data-lab="close" aria-label="Закрыть">×</button></div>
<div class="lab-content">
  <fieldset id="lab-config">
    <p id="lab-source" class="field-help"></p>
    <section id="lab-stress-fields" class="lab-role-list" aria-label="Файлы стресс-теста">
      <div><span>Генератор</span><span id="lab-generator-name"></span><button class="text-button" data-lab="edit-generator" id="lab-edit-generator">Открыть генератор</button></div>
      <div id="lab-reference-row"><span>Эталон</span><span id="lab-reference-name"></span><button class="text-button" data-lab="edit-reference" id="lab-edit-reference">Создать эталон</button></div>
      <div id="lab-comparator-row" hidden><span>Сравнение</span><span id="lab-comparator-name"></span><button class="text-button" data-lab="edit-comparator" id="lab-edit-comparator">Открыть</button></div>
    </section>
    <button class="quiet-button" data-lab="prepare-stress" id="lab-prepare-stress" hidden>Создать файлы</button>
    <section id="lab-settings" class="lab-settings">
      <nav id="lab-settings-tabs" class="pane-tabs" aria-label="Настройки стресс-теста">
        ${stressPages.map(([page, label]) => `<button type="button" data-lab="page-${page}" aria-controls="lab-page-${page}" aria-pressed="false">${label}</button>`).join("")}
      </nav>
      <div id="lab-page-run" class="lab-setting-page" data-stress-page="run">
        <div class="lab-budget">
          <div id="lab-stress-budget">
            <label>Первый seed<input id="lab-seed" value="1" inputmode="numeric"></label>
            <label>Тестов<input id="lab-count" type="number" min="1" max="100000" value="1000"></label>
          </div>
          <label>Общее время, с<input id="lab-time" type="number" min="1" max="600" value="120"></label>
        </div>
        <div id="lab-stress-settings">
          ${choices("lab-stress-mode", "Режим", [["compare", "С эталоном"], ["hunt", "Поиск сбоев"]])}
          <p id="lab-hunt-help" class="field-help" hidden>Генератор даёт входы, а IDE ищет аварийное завершение и превышение лимитов. C++ использует доступные проверки памяти и арифметики.</p>
          ${choices("lab-checker", "Сравнение ответа", [["tokens", "По токенам"], ["exact", "Точно"], ["float", "Числа ± ε"], ["unordered-lines", "Без порядка строк"]])}
          <button class="text-button" data-lab="edit-comparator" id="lab-create-comparator" hidden>Свой компаратор</button>
          <button class="text-button" data-lab="builtin-comparison" id="lab-builtin-comparison" hidden>Встроенное сравнение</button>
        </div>
        <p id="lab-mode-help" class="field-help"></p>
      </div>
      <div id="lab-page-sources" class="lab-setting-page" data-stress-page="sources" hidden>
        <div class="lab-source-options">
          <div><label for="lab-generator">Генератор</label><select id="lab-generator" class="choice-list" size="3"></select><button class="text-button" data-lab="pick-generator">С диска…</button></div>
          <div id="lab-reference-option"><label for="lab-reference">Эталон</label><select id="lab-reference" class="choice-list" size="3"></select><button class="text-button" data-lab="pick-reference">С диска…</button></div>
        </div>
        <section id="lab-tool-languages" class="lab-tool-languages" aria-label="Языки файлов стресс-теста" hidden>
          ${stressRoles.map(role => `<div data-lab-role="${role}"><span>${stressRoleNames[role]}</span><div role="group" aria-label="${stressRoleNames[role]}"><button class="quiet-button" data-lab="language-${role}-cpp" aria-pressed="false">C++</button><button class="quiet-button" data-lab="language-${role}-python" aria-pressed="false">Python</button></div></div>`).join("")}
          <button class="text-button" data-action="templates">Шаблоны…</button>
        </section>
        <p class="field-help">Генератор получает seed первым аргументом. Его вывод подаётся в решение и эталон.</p>
      </div>
      <div id="lab-page-benchmark" class="lab-setting-page" data-stress-page="benchmark" hidden>
        <div class="lab-budget"><label>Размер от<input id="lab-size-min" type="number" min="1" max="10000000" value="1"></label><label>До<input id="lab-size-max" type="number" min="1" max="10000000" value="100"></label></div>
        <p class="field-help">Замеры сравнивают текущее решение со снимком из истории на одинаковых входах. Генератор получает seed и размер.</p>
        <label for="benchmark-versions">Снимок решения</label>
        <select id="benchmark-versions" class="choice-list" size="4" disabled></select>
        <p id="lab-benchmark-status" class="field-help" role="status"></p>
        <button class="quiet-button" id="lab-benchmark-run" data-lab="benchmark" disabled>Начать замеры</button>
      </div>
    </section>
  </fieldset>
  <p id="lab-progress" role="status" aria-live="polite"></p>
  <p id="lab-error" class="inline-error" role="alert" hidden></p>
  <button class="text-button" id="lab-error-file" data-lab="open-error-file" hidden>Открыть файл</button>
  <section id="lab-report" hidden></section>
  <section id="lab-shrink-options" class="lab-setting-page" aria-label="Уменьшение контрпримера" hidden>
    <p class="field-help">Ограничения должны совпадать с условием задачи. Сохраняется тот же вид ошибки.</p>
    ${choices("lab-format", "Формат", [["array", "n, затем n целых чисел"], ["validator", "С валидатором"]])}
    <div id="lab-array-options" class="settings-grid"><label>Минимальное n<input id="lab-min-n" type="number" min="0" max="100000" value="1"></label><label>Минимальный элемент<input id="lab-min-value" value="-1000000000" inputmode="numeric"></label><label>Максимальный элемент<input id="lab-max-value" value="1000000000" inputmode="numeric"></label></div>
    <div id="lab-validator-options" hidden><label for="lab-validator">Валидатор</label><div class="browse-row"><select id="lab-validator" size="3" class="choice-list"></select><button class="text-button" data-lab="pick-validator">С диска…</button></div><p class="field-help">Валидатор получает тест через stdin. Код 0 принимает тест.</p></div>
    <label>Попыток<input id="lab-attempts" type="number" min="1" max="1000" value="200"></label><button class="primary-button" data-lab="shrink">Уменьшить контрпример</button>
  </section>
</div>
<div class="dialog-bottom lab-footer" id="lab-footer">
  <div id="lab-result-actions" class="lab-result-actions" hidden>
    <div id="lab-secondary-actions">
      <button class="quiet-button" data-lab="add-example" id="lab-add-example" hidden>Сохранить в тесты</button>
      <button class="quiet-button" data-lab="repeat" id="lab-repeat" hidden>Повторить на снимках</button>
      <button class="quiet-button" data-lab="new-stress" id="lab-new-stress" hidden>Новый запуск</button>
      <button class="quiet-button" data-lab="shrink-options" id="lab-edit-shrink" aria-controls="lab-shrink-options" aria-expanded="false" hidden>Уменьшить</button>
    </div>
  </div>
  <button class="quiet-button" data-lab="debug-input" id="lab-debug-input" hidden>Отладить</button>
  <button class="primary-button" data-lab="recheck" id="lab-recheck" hidden>Проверить исправление</button>
  <button class="primary-button" data-lab="stop" id="lab-stop" hidden>Остановить</button>
  <button class="primary-button" data-lab="start" id="lab-start">Запустить</button>
</div>
</dialog>
<dialog id="snippets-dialog" class="snippets-dialog" aria-labelledby="snippets-title"><div class="dialog-top"><h2 id="snippets-title">Личная библиотека</h2><button class="icon-button" data-snippet="close" aria-label="Закрыть">×</button></div><div class="snippet-content"><div class="browse-row">${choices("snippet-language", "Язык сниппетов", [["cpp", "C++"], ["python", "Python"]])}<input id="snippet-filter" type="search" placeholder="Фильтр по тегу или имени" aria-label="Поиск в библиотеке"><select id="snippet-list" size="3" class="choice-list" aria-label="Сниппет"></select><button class="quiet-button" data-snippet="add">Добавить</button><button class="text-button" data-snippet="delete" id="snippet-delete">Удалить</button></div><div id="snippet-fields"><div class="settings-grid"><label>Префикс<input id="snippet-prefix" maxlength="32" placeholder="dsu"></label><label>Описание<input id="snippet-description" maxlength="120"></label></div><details class="form-details"><summary>Описание и зависимости</summary><div class="settings-grid"><label>Теги через запятую<input id="snippet-tags" maxlength="400"></label><label>Сложность<input id="snippet-complexity" maxlength="120"></label><label>Зависимости через запятую<input id="snippet-requires" maxlength="400"></label><label>Пример<textarea id="snippet-example" maxlength="4096"></textarea></label></div></details><button type="button" class="text-button" data-snippet="preview">Предпросмотр вставки…</button><div id="snippet-code" class="snippet-code"></div></div><details class="form-details"><summary>Поля и клавиши</summary><p class="field-help">Вызовите по префиксу через автодополнение. Поля: \${name}, порядок: \${1:name}. Tab / Shift+Tab — между полями, Esc — закончить. Свой префикс заменяет одноимённый встроенный fori / main / def.</p></details><p id="snippets-error" class="inline-error" role="alert" hidden></p></div><div class="dialog-bottom"><button class="quiet-button" data-snippet="close">Отмена</button><button class="primary-button" data-snippet="save" id="save-snippets">Сохранить</button></div></dialog>`,
    );
    this.dialog = this.$("lab-dialog");
    this.snippetDialog = this.$("snippets-dialog");
    this.$("snippets-title").textContent = "Сниппеты";
    const content = this.snippetDialog.querySelector(".snippet-content")!;
    content.insertAdjacentHTML("afterbegin", `<nav class="pane-tabs" aria-label="Библиотека сниппетов">
<button type="button" id="snippet-custom-tab" data-snippet="custom" aria-pressed="true">Свои</button>
<button type="button" id="snippet-algorithm-tab" data-snippet="catalog" aria-pressed="false">Алгоритмы</button>
</nav>`);
    if (this.host.openStructures) {
      content.querySelector("nav")!.insertAdjacentHTML("beforeend",
        '<button type="button" data-snippet="structures">Подбор структуры</button>');
    }
    this.$("snippet-fields").insertAdjacentHTML("beforebegin", `<section id="snippet-catalog" hidden aria-label="Встроенные алгоритмы">
<select id="snippet-algorithm-list" class="choice-list" size="6" aria-label="Алгоритм"></select>
<p id="snippet-algorithm-summary" class="field-help" role="status"></p>
<pre id="snippet-algorithm-code" class="raw-log"></pre>
<button type="button" class="quiet-button" id="snippet-algorithm-insert" data-snippet="insert-algorithm">Предпросмотр вставки…</button>
</section>`);
    this.$("snippet-algorithm-list").addEventListener("change", () => this.renderAlgorithmPreview());
    this.dialog.addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>(
        "[data-lab]",
      );
      if (button)
        void this.action(button.dataset.lab!).catch((error) =>
          this.error(error),
        );
    });
    this.dialog.addEventListener("keydown", (e) => {
      if (e.key === "F5") {
        e.preventDefault();
        e.stopPropagation();
        const start = this.$<HTMLButtonElement>("lab-start");
        if (e.shiftKey || (!this.active && !start.hidden && !start.disabled))
          void this.action(e.shiftKey ? "stop" : "start").catch((error) => this.error(error));
      }
    });
    this.$("lab-format").addEventListener("change", () => {
      const array = this.value("lab-format") === "array";
      this.$("lab-array-options").hidden = !array;
      this.$("lab-validator-options").hidden = array;
    });
    for (const role of ["generator", "reference", "checker", "stress-mode"])
      this.$(`lab-${role}`).addEventListener("change", () => this.render());
    this.snippetDialog.addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>(
        "[data-snippet]",
      );
      if (button)
        void this.snippetAction(button.dataset.snippet!).catch((error) => {
          this.$("snippets-error").textContent = readableError(error);
          this.$("snippets-error").hidden = false;
        });
    });
    this.snippetDialog.addEventListener("cancel", (e) => {
      if (this.savingSnippets) e.preventDefault();
      else this.destroySnippetEditor();
    });
    this.$("snippet-language").addEventListener("change", () => {
      this.storeSnippet();
      this.snippetLanguage = this.value("snippet-language") as Language;
      this.snippetIndex = this.snippetDraft[this.snippetLanguage].length
        ? 0
        : -1;
      this.renderSnippets();
    });
    this.$("snippet-list").addEventListener("change", () => {
      this.storeSnippet();
      this.snippetIndex = Number(this.value("snippet-list"));
      this.renderSnippets();
    });
    this.$("snippet-filter").addEventListener("input", () => {
      this.storeSnippet();
      this.renderSnippets();
    });
  }
  private $<T extends HTMLElement = HTMLElement>(name: string): T {
    return this.root.querySelector<T>(`#${name}`)!;
  }
  private value(name: string) {
    const field = this.$<HTMLInputElement>(name);
    return field.tagName === "FIELDSET" ? choiceValue(field) : field.value;
  }
  private verdict(value: string) {
    return (
      verdicts[value]?.text ??
      (
        {
          syntax_error: "Ошибка Python",
          budget: "Общий лимит времени",
          input_limit: "Лимит ввода",
          cleanup_error: "Ошибка остановки",
        } as Record<string, string>
      )[value] ??
      value
    );
  }
  get active() {
    return this.starting || this.state.active;
  }
  get consoleState() {
    return this.lastConsole;
  }
  async startConsole(input?: string) {
    const spec = specFor("live", this.host.snapshot());
    if (input !== undefined) {
      spec.inputFromField = true;
      spec.input = input;
      spec.wallMs = Math.min(600000, Math.max(1000, spec.limits.compile_ms + spec.limits.run_ms));
    }
    await this.launch(spec);
  }
  get nativeState() {
    return this.state;
  }
  getSnippetEditor() {
    return this.snippetEditor;
  }
  configure() {
    const c = this.host.snapshot();
    this.snippetEditor?.configure(c.settings, c.dark);
  }
  async init() {
    this.unlisten = await this.bridge.on("workbench-change", () => {
      if (this.timer !== undefined) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.refresh().catch((e) => this.error(e));
      }, 70);
    });
    await this.refresh().catch(() => {});
  }
  private error(error: unknown) {
    if (this.disposed) return;
    this.$("lab-error").textContent = readableError(error);
    this.$("lab-error").hidden = false;
  }
  async refresh() {
    const request = ++this.request;
    const state = await this.bridge.invoke<LabState>("workbench", {
      action: "status",
    });
    if (this.disposed || request !== this.request || this.starting) return;
    if (this.viewingArchive && !state.active) return;
    if (state.active) this.viewingArchive = false;
    if (this.configuring && !state.active) {
      this.state = { active: false };
      this.render();
      this.host.changed();
      return;
    }
    if (state.id !== this.state.id) this.added.clear();
    this.state = state;
    if (state.spec) this.currentSpec = state.spec;
    this.render();
    this.host.changed();
  }
  async open(kind: Spec["kind"] | "last") {
    if (kind === "live") {
      this.host.showConsole();
      return;
    }
    this.archiveRequest++;
    this.benchmarkRequest++;
    this.viewingArchive = false;
    this.configuring = false;
    const opening = this.host.snapshot();
    const solution = opening.solutionId === undefined ? opening.activeId : opening.solutionId;
    if (kind === "diagnostic" && opening.docs.find(d => d.id === solution)?.language !== "cpp") {
      this.host.message("Диагностический запуск предназначен для C++.", true);
      return;
    }
    await this.refresh();
    if (!this.active && kind !== "last") {
      const context = this.host.snapshot();
      this.selectedKind = kind;
      this.currentSpec = specFor(kind, context);

      this.sources = new Map(
        context.docs.map((d) => [d.id, structuredClone(d)]),
      );
      this.external.clear();
      this.$("lab-source").textContent =
        `Файл: ${this.currentSpec.solution.name}`;
      for (const role of ["generator", "reference", "validator"])
        this.sourceOptions(role);
      const preset = kind === "stress" ? context.stressPreset : undefined;
      this.$<HTMLInputElement>("lab-seed").value = preset?.seed ?? "1";
      this.$<HTMLInputElement>("lab-count").value = String(preset?.count ?? 1000);
      this.$<HTMLInputElement>("lab-time").value = String((preset?.wallMs ?? 120000) / 1000);
      this.$<HTMLInputElement>("lab-size-min").value = String(preset?.sizes?.[0] ?? 1);
      this.$<HTMLInputElement>("lab-size-max").value = String(preset?.sizes?.[1] ?? 100);
      selectChoice(this.$("lab-checker"), preset?.checker ?? "tokens");
      selectChoice(this.$("lab-stress-mode"), "compare");
      this.showStressPage("run");
      this.state = { active: false };
      this.configuring = true;
      this.$("lab-error").hidden = true;
    } else if (this.state.spec) {
      this.currentSpec = this.state.spec;
      this.selectedKind = this.state.spec.kind;
    }
    if (kind === "last" && this.state.kind === "live") {
      this.host.showConsole();
      return;
    }
    if (kind === "last" && !this.state.result && !this.active) {
      this.host.message("Предыдущих экспериментов пока нет.");
      return;
    }
    if (!this.sources.size) {
      this.sources = new Map(
        this.host.snapshot().docs.map((d) => [d.id, structuredClone(d)]),
      );
      for (const role of ["generator", "reference", "validator"])
        this.sourceOptions(role);
    }
    this.showPanel();
  }
  async startInteractive(interactor: DocumentModel, test: LocalTest) {
    if (this.active || this.host.busy()) throw Error("Дождитесь завершения текущего запуска.");
    const context = this.host.snapshot(), spec = specFor("interactive", context);
    spec.reference = program(interactor, context.settings);
    spec.input = test.stdin;
    spec.count = 1;
    spec.cases = [];
    spec.wallMs = Math.min(600000, spec.limits.compile_ms * 2 + spec.limits.run_ms);
    this.host.showPanel?.("Интерактор", false);
    await this.launch(spec);
  }
  async openExperiment(id: string) {
    if (this.active) throw Error("Дождитесь завершения текущего эксперимента.");
    const request = ++this.archiveRequest;
    const state = await this.bridge.invoke<LabState>("workbench", { action: "read", id });
    if (this.disposed || this.active || request !== this.archiveRequest || state.spec?.context !== this.host.snapshot().context) return;
    this.viewingArchive = true;
    this.currentSpec = state.spec;
    this.selectedKind = state.spec.kind;
    this.state = state;
    this.configuring = false;
    this.host.showPanel?.("Эксперимент", stressKind(state.spec.kind));
    this.render();
  }
  private showPanel() {
    if (this.host.showPanel) {
      if (!this.dialog.open) this.dialog.show();
      const kind = this.selectedKind;
      this.host.showPanel(kind === "diagnostic" ? "Диагностика" : "Стресс", stressKind(kind));
    } else showDialog(this.dialog);
    this.render();
  }
  async openStressPane() {
    if (this.active && this.state.kind === "live") {
      if (!this.dialog.open) this.dialog.show();
      return;
    }
    if (this.currentSpec?.context === this.host.snapshot().context && stressKind(this.selectedKind)) {
      this.taskFilesChanged();
      this.showPanel();
    } else await this.open("stress");
  }
  taskFilesChanged() {
    const context = this.host.snapshot();
    if (!this.configuring || this.selectedKind !== "stress" || this.currentSpec?.context !== context.context) return;
    const changed = context.docs.length !== this.sources.size || context.docs.some(doc => !this.sources.has(doc.id));
    this.sources = new Map(context.docs.map(doc => [doc.id, doc]));
    for (const role of ["generator", "reference", "validator"]) {
      const previous = this.value(`lab-${role}`);
      if (changed || !previous) this.sourceOptions(role, previous);
    }
    this.render();
  }
  private sourceOptions(role: string, previous = "") {
    const select = this.$<HTMLSelectElement>(`lab-${role}`);
    select.replaceChildren();
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = "Выберите файл";
    select.append(blank);
    let preferred: DocumentModel | undefined;
    const context = this.host.snapshot();
    const contest = context.solutionId !== undefined;
    for (const doc of this.sources.values()) {
      const helper = contest ? taskHelper(doc.name) ?? context.sourceRoles?.[doc.id] : undefined;
      if (contest && (doc.id === context.solutionId || (helper && helper !== role))) continue;
      const option = document.createElement("option");
      option.value = doc.id;
      option.textContent = doc.name;
      select.append(option);
      if (doc.id !== (context.solutionId ?? context.activeId) &&
        new RegExp(
          role === "generator"
            ? "gen"
            : role === "reference"
              ? "brute|slow|reference"
              : "valid",
          "i",
        ).test(doc.name) && (doc.text.trim() || (contest && role === "reference" && /^brute\.(cpp|py)$/i.test(doc.name)))
      )
        preferred = doc;
    }
    const external = this.external.get(role);
    if (external) {
      const option = document.createElement("option");
      option.textContent = `${external.name} · с диска`;
      option.value = "external";
      select.append(option);
    }
    const configured = contest && (role === "generator" || role === "reference")
      ? configuredSource(context, role) : undefined;
    const saved = role === "generator" || role === "reference" ? context.stressFiles?.[role] : undefined;
    const fallback = saved || configured?.text.trim() ? configured : preferred ?? configured;
    select.value = previous && Array.from(select.options).some(option => option.value === previous)
      ? previous : fallback?.id ?? "";
  }
  private async choose(role: string) {
    const choice = await this.bridge.invoke<{ path: string } | null>(
      "choose_file",
      { kind: "open", suggested: null },
    );
    if (!choice) return;
    const file = await this.bridge.invoke<{ path: string; text: string }>(
      "read_file",
      { path: choice.path },
    );
    if (!/\.(cpp|cc|cxx|py|pyw)$/i.test(file.path))
      throw new Error("Выберите исходник C++ или Python.");
    if (new TextEncoder().encode(file.text).length > 1048576)
      throw new Error("Для эксперимента исходник должен быть не больше 1 МиБ.");
    const settings = this.host.snapshot().settings,
      language = languageFromPath(file.path);
    this.external.set(role, {
      name: basename(file.path),
      language,
      source: file.text,
      tool: structuredClone(settings.tools[language]),
    });
    const select = this.$<HTMLSelectElement>(`lab-${role}`);
    let option = select.querySelector<HTMLOptionElement>('[value="external"]');
    if (!option) {
      option = document.createElement("option");
      option.value = "external";
      select.append(option);
    }
    option.textContent = `${basename(file.path)} · с диска`;
    option.title = file.path;
    select.value = "external";
    this.render();
  }
  private showStressPage(page: typeof stressPages[number][0]) {
    for (const [name] of stressPages) {
      this.$(`lab-page-${name}`).hidden = name !== page;
      this.dialog.querySelector(`[data-lab="page-${name}"]`)!.setAttribute("aria-pressed", String(name === page));
    }
  }
  private async loadBenchmarkVersions() {
    const request = ++this.benchmarkRequest;
    const list = this.$<HTMLSelectElement>("benchmark-versions");
    const run = this.$<HTMLButtonElement>("lab-benchmark-run");
    const status = this.$("lab-benchmark-status");
    const context = this.host.snapshot();
    const solution = context.solutionId === undefined ? context.activeId : context.solutionId;
    const doc = context.docs.find(doc => doc.id === solution);
    list.replaceChildren();
    delete list.dataset.document;
    list.disabled = run.disabled = true;
    status.textContent = doc ? "Загружаем снимки…" : "Выберите файл решения.";
    if (!doc) return;
    const current = () => !this.disposed && request === this.benchmarkRequest && this.host.snapshot().context === context.context;
    try {
      const versions = await this.host.listBenchmarkSnapshots?.(doc) ?? [];
      if (!current()) return;
      for (const version of versions) {
        const option = document.createElement("option");
        option.value = version.id;
        option.textContent = `${new Date(version.time).toLocaleString()} · ${version.reason}`;
        list.append(option);
      }
      list.selectedIndex = versions.length ? 0 : -1;
      list.dataset.document = doc.id;
      list.disabled = run.disabled = !versions.length;
      status.textContent = versions.length ? "" : "Сохраните или запустите решение, чтобы появился снимок.";
    } catch (error) {
      if (current()) status.textContent = readableError(error);
    }
  }
  private liveSource(role: "generator" | "reference") {
    const choice = this.value(`lab-${role}`);
    return choice === "external" ? this.external.get(role)
      : this.host.snapshot().docs.find(doc => doc.id === choice);
  }
  private async editSource(role: StressRole, language?: Language) {
    if (!this.host.openTaskTool || this.host.snapshot().solutionId === undefined) {
      if (role !== "comparator") await this.choose(role);
      return;
    }
    const chosen = role === "comparator" ? undefined : this.value(`lab-${role}`);
    const id = await this.host.openTaskTool(role, language || chosen === "external" ? undefined : chosen || undefined, language);
    if (id && role !== "comparator") {
      this.taskFilesChanged();
      this.$<HTMLSelectElement>(`lab-${role}`).value = id;
    }
    this.render();
  }
  private recheckDocument() {
    const spec = this.currentSpec, context = this.host.snapshot();
    if (!spec || spec.context !== context.context || (!spec.reference && spec.kind !== "hunt" && spec.kind !== "recheck")) return undefined;
    return context.docs.find(doc => spec.solution.documentId
      ? doc.id === spec.solution.documentId : doc.name === spec.solution.name);
  }
  private errorFile(): { role: StressRole; file: DocumentModel } | undefined {
    const spec = this.currentSpec, result = this.state.result, context = this.host.snapshot();
    if (!spec || spec.context !== context.context || context.solutionId === undefined || !this.host.openTaskTool) return;
    const role: unknown = result?.status === "comparison_issue" ? "reference" : result?.role;
    if (role !== "generator" && role !== "reference" && role !== "comparator") return;
    const id = spec[role]?.documentId;
    const file = context.docs.find(doc => doc.id === id);
    if (file) return { role, file };
  }
  private selected(role: string): Program {
    const choice = this.value(`lab-${role}`);
    if (choice === "external") {
      const p = this.external.get(role);
      if (p) return structuredClone(p);
    }
    const context = this.host.snapshot(),
      doc =
        context.docs.find((d) => d.id === choice) ?? this.sources.get(choice);
    if (!doc)
      throw new Error(
        `Выберите ${role === "generator" ? "генератор" : role === "reference" ? "эталон" : "валидатор"}.`,
      );
    if (!doc.text.trim()) throw new Error(`Сначала заполните ${doc.name}.`);
    if (role === "reference" && context.solutionId !== undefined && referenceNeedsCode(doc))
      throw new Error(`Допишите эталон в ${doc.name}.`);
    return program(doc, context.settings);
  }
  private async launch(spec: Spec) {
    if (this.active || this.host.busy())
      throw new Error("Остановите текущий запуск перед новым экспериментом.");
    if (
      !/^[0-9]+$/.test(spec.seed) ||
      BigInt(spec.seed) > 18446744073709551615n
    )
      throw new Error("Seed — целое от 0 до 18446744073709551615.");
    if (
      !Number.isInteger(spec.wallMs) ||
      spec.wallMs < 1000 ||
      spec.wallMs > 600000
    )
      throw new Error("Общее время — от 1 до 600 секунд.");
    if (
      !Number.isInteger(spec.count) ||
      spec.count < 1 ||
      spec.count > 100000 ||
      BigInt(spec.seed) + BigInt(spec.count - 1) > 18446744073709551615n
    )
      throw new Error(
        "Количество — от 1 до 100000, диапазон seed должен помещаться в u64.",
      );
    if (new TextEncoder().encode(JSON.stringify(spec)).length > 7 * 1024 * 1024)
      throw new Error("Снимки эксперимента превышают 7 МиБ.");
    this.configuring = false;
    const generation = ++this.generation;
    this.request++;
    this.archiveRequest++;
    this.viewingArchive = false;
    this.added.clear();
    this.state = {
      active: false,
      id: spec.id,
      kind: spec.kind,
      spec,
      progress: { phase: "Подготовка…" },
      result: null,
    };
    this.starting = true;
    this.render();
    this.host.changed();
    try {
      const programs = [
        spec.solution,
        spec.generator,
        spec.reference,
        spec.comparator,
        spec.validator,
      ].filter((p): p is Program => !!p);
      if (programs.some((p) => !p.tool.executable)) {
        const reports = await (this.host.discoverTools?.() ??
          this.bridge.invoke<
            {
              language: Language;
              tool: Program["tool"];
              error: string | null;
            }[]
          >("discover_tools"));
        for (const p of programs)
          if (!p.tool.executable) {
            const found = reports.find(
              (r) => r.language === p.language && !r.error && r.tool.executable,
            );
            if (found) p.tool = structuredClone(found.tool);
          }
      }
      if (programs.some((p) => !p.tool.executable))
        throw new Error("Укажите компилятор или Python в настройках.");
      if (this.disposed || generation !== this.generation || this.host.busy())
        throw new Error("Запуск отменён.");
      this.currentSpec = structuredClone(spec);
      this.selectedKind = spec.kind;

      this.starting = true;
      this.$("lab-error").hidden = true;
      this.render();
      this.host.changed();
      this.state = await this.bridge.invoke<LabState>("workbench", {
        action: "start",
        spec,
      });
      if (generation !== this.generation && this.state.active && this.state.id)
        await this.bridge.invoke("workbench", {
          action: "stop",
          id: this.state.id,
        });
    } finally {
      this.starting = false;
      this.render();
      if (!this.disposed) this.host.changed();
    }
    if (!this.disposed && this.state.active) await this.refresh().catch(e => this.error(e));
  }
  async action(action: string) {
    const page = stressPages.find(([name]) => action === `page-${name}`);
    if (page) {
      this.showStressPage(page[0]);
      if (page[0] === "benchmark") await this.loadBenchmarkVersions();
      return;
    }
    if (action === "shrink-options") {
      const button = this.$("lab-edit-shrink");
      if (button.hidden) return;
      const options = this.$("lab-shrink-options");
      options.hidden = !options.hidden;
      button.setAttribute("aria-expanded", String(!options.hidden));
      if (!options.hidden) {
        options.scrollIntoView?.({ block: "nearest" });
        options.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus({ preventScroll: true });
      }
      return;
    }
    if (action === "prepare-stress") {
      const roles = this.value("lab-stress-mode") === "hunt" ? ["generator"] as const : ["generator", "reference"] as const;
      const missing = roles.filter(role => !this.liveSource(role));
      if (!this.active && this.selectedKind === "stress" && this.currentSpec?.context === this.host.snapshot().context && missing.length)
        await this.host.prepareStressFiles?.(missing);
      this.taskFilesChanged();
      return;
    }
    if (action === "edit-generator" || action === "edit-reference" || action === "edit-comparator") {
      await this.editSource(action.slice(5) as StressRole);
      return;
    }
    const language = /^language-(generator|reference|comparator)-(cpp|python)$/.exec(action);
    if (language) {
      await this.editSource(language[1] as StressRole, language[2] as Language);
      return;
    }
    if (action === "builtin-comparison") {
      await this.host.useBuiltInComparison?.();
      this.render();
      return;
    }
    if (action === "open-error-file") {
      const error = this.errorFile();
      if (error) await this.host.openTaskFile?.(error.file.id);
      return;
    }
    if (action === "new-stress") {
      const hunt = this.currentSpec?.kind === "hunt" || (this.currentSpec?.kind === "recheck" && !this.currentSpec.reference);
      await this.open("stress");
      if (hunt && this.configuring) {
        selectChoice(this.$("lab-stress-mode"), "hunt");
        this.render();
      }
      return;
    }
    if (action.startsWith("pick-")) {
      await this.choose(action.slice(5));
      return;
    }
    if (action === "close") {
      this.benchmarkRequest++;
      this.dialog.close();
      this.host.hidePanel?.();
      return;
    }
    if (action === "stop") {
      this.generation++;
      if (this.state.active && this.state.id) {
        await this.bridge.invoke("workbench", {
          action: "stop",
          id: this.state.id,
        });
        await this.refresh();
      }
      return;
    }
    if (action === "add-example") {
      const r = this.state.result;
      if (
        !r ||
        r.status !== "counterexample" ||
        typeof r.input !== "string" ||
        !this.currentSpec
      )
        return;
      const key = `${this.state.id}:${r.input}`;
      if (this.added.has(key)) return;
      this.host.addExample(
        r.input,
        typeof r.expected === "string" ? r.expected : null,
        `Контрпример · ${this.state.kind}${r.seed ? ` · seed ${r.seed}` : ""}`,
        this.currentSpec.context,
        this.currentSpec.checker.mode as LocalTest["checker"],
        this.state.id ? { id: this.state.id, ...(r.seed ? { seed: r.seed } : {}),
          ...(this.currentSpec.kind === "shrink" ? { originalInput: this.currentSpec.input } : {}) } : undefined,
      );
      this.added.add(key);
      this.render();
      return;
    }
    if (action === "start") {
      const context = this.host.snapshot();
      if (this.currentSpec && this.currentSpec.context !== context.context)
        throw new Error("Откройте стресс-тест в текущей задаче.");
      const kind = stressKind(this.selectedKind) ? this.value("lab-stress-mode") === "hunt" ? "hunt" : "stress" : this.selectedKind;
      const spec = specFor(
        kind,
        context,
      );
      spec.wallMs = Number(this.value("lab-time")) * 1000;
      if (spec.kind === "stress" || spec.kind === "hunt") {
        spec.generator = this.selected("generator");
        if (spec.kind === "stress") spec.reference = this.selected("reference");
        spec.seed = this.value("lab-seed").trim();
        spec.count = Number(this.value("lab-count"));
        spec.checker.mode = this.value("lab-checker");
      }
      await this.launch(spec);
      if (spec.kind === "stress" || spec.kind === "hunt") this.host.saveStressPreset?.(spec.context, {
        seed: spec.seed, count: spec.count, wallMs: spec.wallMs, checker: spec.checker.mode as LocalTest["checker"],
      });
      return;
    }
    if (action === "benchmark") {
      const button = this.$<HTMLButtonElement>("lab-benchmark-run");
      const revision = this.value("benchmark-versions");
      if (button.disabled || !revision) return;
      const context = this.host.snapshot(), spec = specFor("stress", context);
      const doc = context.docs.find(doc => doc.id === spec.solution.documentId);
      if (doc?.id !== this.$("benchmark-versions").dataset.document)
        throw Error("Откройте «Замеры» повторно, чтобы выбрать снимок текущего решения.");
      const generator = this.selected("generator");
      if (!doc || !generator?.source.trim()) throw Error("Укажите решение и заполните генератор.");
      const sizes = [Number(this.value("lab-size-min")), Number(this.value("lab-size-max"))] as [number, number];
      if (sizes.some(value => !Number.isInteger(value) || value < 1 || value > 10000000) || sizes[0] > sizes[1])
        throw Error("Укажите диапазон размеров от 1 до 10 000 000.");
      const request = this.benchmarkRequest;
      button.disabled = true;
      let previous: Program | undefined;
      try {
        previous = await this.host.loadBenchmarkSnapshot?.(doc, revision);
      } finally {
        if (request === this.benchmarkRequest) button.disabled = false;
      }
      if (!previous || this.disposed || request !== this.benchmarkRequest || this.host.snapshot().context !== context.context) return;
      spec.kind = "benchmark";
      spec.generator = generator;
      spec.reference = previous;
      spec.comparator = null;
      spec.seed = this.value("lab-seed").trim();
      spec.wallMs = Number(this.value("lab-time")) * 1000;
      spec.count = Math.min(64, Number(this.value("lab-count")));
      spec.sizes = sizes;
      await this.launch(spec);
      this.host.saveStressPreset?.(spec.context, {
        seed: spec.seed, count: spec.count, wallMs: spec.wallMs, checker: spec.checker.mode as LocalTest["checker"], sizes,
      });
      return;
    }
    if (action === "debug-input") {
      const doc = this.recheckDocument(), result = this.state.result;
      if (doc && !this.active && !this.host.busy() && result?.status === "counterexample" && typeof result.input === "string")
        await this.host.debugCounterexample?.(doc, { stdin: result.input, name: result.seed ? `Контрпример · seed ${result.seed}` : "Контрпример" });
      return;
    }
    if (action === "recheck" && this.currentSpec && this.state.result?.status === "counterexample") {
      const doc = this.recheckDocument(), result = this.state.result;
      if (!doc || typeof result.input !== "string")
        throw new Error("Откройте задачу и файл решения, для которых найден контрпример.");
      const spec = structuredClone(this.currentSpec);
      spec.id = id("lab");
      spec.kind = "recheck";
      spec.solution = program(doc, this.host.snapshot().settings);
      spec.input = result.input;
      spec.seed = result.seed ?? spec.seed;
      spec.count = 1;
      spec.generator = null;
      spec.validator = null;
      spec.format = null;
      spec.cases = [];
      await this.launch(spec);
      return;
    }
    if (action === "repeat" && this.currentSpec) {
      const spec = structuredClone(this.currentSpec);
      spec.id = id("lab");
      if ((spec.kind === "stress" || spec.kind === "hunt") && this.state.result?.seed) {
        spec.seed = this.state.result.seed;
        spec.count = 1;
      }
      await this.launch(spec);
      return;
    }
    if (
      action === "shrink" &&
      this.currentSpec &&
      this.state.result?.status === "counterexample"
    ) {
      const spec = structuredClone(this.currentSpec);
      spec.id = id("lab");
      spec.kind = "shrink";
      spec.generator = null;
      spec.cases = [];
      spec.input = this.state.result.input;
      spec.seed = this.state.result.seed ?? spec.seed;
      spec.count = 1;
      spec.wallMs = Number(this.value("lab-time")) * 1000;
      spec.attempts = Number(this.value("lab-attempts"));
      if (!Number.isInteger(spec.attempts) || spec.attempts < 1 || spec.attempts > 1000)
        throw new Error("Количество попыток уменьшения должно быть от 1 до 1000.");
      const arrayFormat = this.value("lab-format") === "array";
      const bound = (field: string) => this.value(field).trim() ? Number(this.value(field)) : NaN;
      spec.format = {
        kind: this.value("lab-format"),
        minN: arrayFormat ? bound("lab-min-n") : 0,
        minValue: arrayFormat ? bound("lab-min-value") : 0,
        maxValue: arrayFormat ? bound("lab-max-value") : 0,
      };
      if (!Number.isInteger(spec.format.minN) || spec.format.minN < 0 || spec.format.minN > 100000)
        throw new Error("Минимальная длина массива должна быть целым числом от 0 до 100000.");
      if (
        !Number.isSafeInteger(spec.format.minValue) ||
        !Number.isSafeInteger(spec.format.maxValue)
      )
        throw new Error(
          "Границы элементов должны быть целыми в безопасном диапазоне JavaScript.",
        );
      if (spec.format.minValue > spec.format.maxValue)
        throw new Error("Минимальный элемент должен быть меньше или равен максимальному.");
      spec.validator =
        spec.format.kind === "validator" ? this.selected("validator") : null;
      await this.launch(spec);
    }
  }
  private render() {
    if (this.disposed) return;
    const active = this.active,
      kind = this.state.kind ?? this.selectedKind,
      result = this.state.result,
      progress = this.state.progress ?? {};
    const consoleWasActive = this.dialog.hasAttribute("data-console-busy");
    this.dialog.toggleAttribute("data-console-busy", active && kind === "live");
    if (kind === "live") {
      this.lastConsole = { ...this.state, active };
      if (active) {
        this.$("lab-progress").textContent = "Завершите программу во вкладке «Запуск».";
        this.$("lab-progress").dataset.tone = "warning";
      } else if (consoleWasActive && this.dialog.open && !this.dialog.hidden)
        void this.openStressPane().catch(error => this.error(error));
      return;
    }
    this.dialog.querySelector<HTMLElement>('[data-lab="close"]')!.title = active
      ? "Скрыть окно. Проверка продолжится."
      : "Закрыть";
    this.$("lab-title").textContent = {
      stress: "Стресс-тест",
      hunt: "Поиск сбоев",
      shrink: "Уменьшение контрпримера",
      recheck: "Проверка исправления",
      diagnostic: "Диагностический запуск C++",
      interactive: "Локальный интерактор",
      benchmark: "Замеры",
    }[kind];
    this.$<HTMLFieldSetElement>("lab-config").disabled = active;
    this.$("lab-config").hidden = !!result || active;
    this.$("lab-stress-fields").hidden = kind !== "stress";
    this.$("lab-stress-settings").hidden = kind !== "stress";
    this.$("lab-stress-budget").hidden = kind !== "stress";
    this.$("lab-settings-tabs").hidden = kind !== "stress";
    const prepare = this.$("lab-prepare-stress");
    prepare.hidden = true;
    const context = this.host.snapshot();
    const sameTask = this.currentSpec?.context === context.context;
    const hunting = this.value("lab-stress-mode") === "hunt";
    let ready = kind !== "stress";
    if (kind === "stress" && this.currentSpec && sameTask && this.configuring) {
      const candidateId = context.solutionId === undefined ? context.activeId : context.solutionId;
      const candidate = context.docs.find(doc => doc.id === candidateId);
      const tools = context.solutionId !== undefined && !!this.host.openTaskTool;
      const comparator = tools ? configuredSource(context, "comparator") : undefined;
      const custom = !!comparator?.text.trim();
      this.$("lab-source").textContent =
        candidate ? `Решение · ${candidate.name}` : "Откройте файл решения.";
      this.$("lab-hunt-help").hidden = !hunting;
      this.$("lab-reference-row").hidden = this.$("lab-reference-option").hidden = hunting;
      this.$("lab-checker").hidden = hunting || custom;
      this.$("lab-comparator-row").hidden = hunting || !custom;
      this.$("lab-comparator-name").textContent = custom ? comparator!.name : "";
      this.$("lab-create-comparator").hidden = hunting || !tools || custom;
      this.$("lab-builtin-comparison").hidden = hunting || !custom || !this.host.useBuiltInComparison;
      this.$("lab-tool-languages").hidden = !tools;
      for (const role of stressRoles) {
        this.dialog.querySelector<HTMLElement>(`[data-lab-role="${role}"]`)!.hidden = hunting && role !== "generator";
        const file = role === "comparator" ? comparator : this.liveSource(role);
        for (const language of ["cpp", "python"] as const) {
          const button = this.dialog.querySelector<HTMLButtonElement>(`[data-lab="language-${role}-${language}"]`)!;
          button.setAttribute("aria-pressed", String(file?.language === language));
        }
      }
      ready = !!candidate;
      prepare.hidden = !candidate || !tools || !this.host.prepareStressFiles ||
        (!!this.liveSource("generator") && (hunting || !!this.liveSource("reference")));
      for (const role of ["generator", "reference"] as const) {
        const file = this.liveSource(role);
        const unfinished = !!(tools && role === "reference" && file && "text" in file && referenceNeedsCode(file));
        const configured = !unfinished && !!(file && ("text" in file ? file.text : file.source).trim());
        this.$(`lab-${role}-name`).textContent = file
          ? file.name + (unfinished ? " · допишите" : configured ? "" : " · пустой")
          : "Нужен файл";
        const edit = this.$(`lab-edit-${role}`);
        edit.hidden = (!file && !prepare.hidden) || (configured && (!tools || this.value(`lab-${role}`) === "external"));
        edit.textContent = !tools ? "Файл…" : file
          ? "Открыть" : role === "reference" ? "Создать эталон" : "Создать генератор";
        if (!hunting || role === "generator") ready &&= configured;
      }
    }
    this.$("lab-mode-help").textContent =
      kind === "diagnostic"
          ? "Проверяются реальные возможности компилятора: ASan, UBSan / ловушки и проверяемая стандартная библиотека. Настройки обычной сборки не меняются."
          : "Все программы запускаются из снимков; редактирование файлов не меняет начатую проверку.";
    const status = this.$("lab-progress");
    status.dataset.tone = active ? "warning" : result?.status === "passed" ? "success"
      : result?.status === "error" || result?.status === "counterexample" ? "danger"
      : result?.status === "comparison_issue" || result?.status === "budget" ? "warning" : "neutral";
    status.textContent = active
      ? `${progress.phase ?? "Подготовка…"}${progress.tested !== undefined ? ` · ${progress.tested}/${progress.total} · seed ${progress.seed}` : ""}${progress.attempts !== undefined ? ` · попыток ${progress.attempts} · ${progress.bytes} байт` : ""}`
      : result?.status === "passed"
        ? kind === "recheck" ? "Проверка сохранённого входа прошла."
          : `Проверено: ${result.tested}. ${kind === "hunt" ? "Сбоев не обнаружено." : "Расхождений не найдено."}`
        : result?.status === "counterexample"
          ? `Найден контрпример · ${this.verdict(result.failure)}${result.seed ? ` · seed ${result.seed}` : ""}${result.bytes !== undefined ? ` · ${result.initialBytes} → ${result.bytes} байт · ${result.attempts} попыток` : ""}`
          : result?.status === "comparison_issue"
            ? `${this.currentSpec?.comparator?.name ?? "Компаратор"} · ${result.failure === "both_wrong" ? "Оба ответа неверны" : "Ответ эталона неверен"} · seed ${result.seed}`
            : result?.status === "budget"
            ? "Общий лимит времени исчерпан."
            : result?.status === "cancelled"
              ? "Остановлено."
              : "";
    if (result?.status === "error") {
      const role: unknown = result.role;
      if (role === "generator" || role === "reference" || role === "comparator") {
        const file = this.currentSpec?.[role]?.name;
        this.error(file ? `${stressRoleNames[role]} · ${file}\n${result.error}` : result.error);
      } else this.error(result.error);
    }
    const errorFile = this.errorFile();
    this.$("lab-error-file").hidden = active || !errorFile;
    if (errorFile) this.$("lab-error-file").textContent = `Открыть ${errorFile.file.name}`;
    if (this.state.storageError)
      this.error(
        `Результат получен, но не сохранён: ${this.state.storageError}`,
      );
    const report = this.$("lab-report");
    report.hidden = !result;
    const signature = JSON.stringify([this.state.id, kind, result?.status]);
    if (signature !== this.reportSignature) {
      this.reportSignature = signature;
      report.replaceChildren();
      const add = (tag: string, text: string, cls = "") => {
        const el = document.createElement(tag);
        el.textContent = text;
        el.className = cls;
        report.append(el);
        return el;
      };
      if (result?.status === "error" && typeof result.input === "string") {
        add("p", "Вход, на котором прервалась проверка", "field-help");
        const input = add("textarea", result.input, "lab-test") as HTMLTextAreaElement;
        input.readOnly = true;
        input.setAttribute("aria-label", "Вход, на котором прервалась проверка");
      }
      if (result?.status === "counterexample" || result?.status === "comparison_issue") {
        add("label", "Входные данные");
        const input = add(
          "textarea",
          result.input,
          "lab-test",
        ) as HTMLTextAreaElement;
        input.readOnly = true;
        input.setAttribute("aria-label", "Входные данные контрпримера");
        const outputs = add("div", "", "lab-outputs");
        const outputsToShow = [["Вывод решения", result.details?.solution?.stdout]];
        if (this.currentSpec?.reference) outputsToShow.push(["Вывод эталона", result.expected ?? result.details?.reference?.stdout]);
        for (const [label, content] of outputsToShow) {
          const column = document.createElement("section");
          const heading = document.createElement("h3");
          heading.textContent = label;
          const output = document.createElement("pre");
          output.className = "program-output";
          output.textContent = content || "(пустой вывод)";
          column.append(heading, output);
          outputs.append(column);
        }
        if (result.details?.comparison)
          add("p", result.details.comparison, "field-help");
        if (result.status === "counterexample" && this.currentSpec?.reference && typeof result.expected !== "string")
          add("p", "Вывод эталона не в UTF-8. Этот ответ нельзя добавить в обычный тест.", "field-help");
        if (result.details?.solution?.stderr) {
          const hint = runtimeHint(result.details.solution.stderr);
          if (hint) add("p", hint, "field-help");
          add("pre", result.details.solution.stderr, "raw-log");
        }
        if (result.reproducible === false)
          add("p", "Ошибка нестабильна при повторной проверке.", "field-help");
        if (result.confirmationError) {
          const reason = result.confirmationError === "budget" ? "истекло время"
            : result.confirmationError === "cancelled" ? "остановлено пользователем" : result.confirmationError;
          add("p", `Первый контрпример сохранён. Повторная проверка прервана: ${reason}.`, "field-help");
        }
        if (result.stopped && result.stopped !== "complete")
          add(
            "p",
            `Уменьшение остановлено: ${({ attempts: "достигнут лимит попыток", budget: "истекло время", cancelled: "по команде пользователя" } as Record<string, string>)[result.stopped] ?? result.stopped}. Сохранён лучший проверенный тест.`,
            "field-help",
          );
      }
      const checks = result?.status === "diagnostic" ? result : result?.instrumentation;
      if (checks) {
        if (checks.compileLog) add("pre", checks.compileLog, "raw-log");
        add(
          "p",
          `Память ASan: ${checks.asan ? "включено" : "не подтверждено"} · UB: ${checks.ubsan ? "подробная диагностика" : checks.ubTrap ? "ловушки" : checks.overflowTrap ? "ловушка переполнения" : "не подтверждено"} · проверяемый STL: ${checks.checkedStl ? "включено" : "не подтверждено"}`,
          "field-help",
        );
        for (const row of checks.rows ?? []) {
          add("p", `${row.name} · ${this.verdict(row.verdict)}`);
          if (row.stdout) add("pre", row.stdout, "program-output");
          if (row.stderr) {
            const hint = row.verdict === "runtime_error" ? runtimeHint(row.stderr) : undefined;
            if (hint) add("p", hint, "field-help");
            add("pre", row.stderr, "raw-log");
          }
        }
        const details = add("details", "");
        const summary = document.createElement("summary");
        summary.textContent = "Флаги диагностической сборки";
        const pre = document.createElement("pre");
        pre.className = "raw-log";
        pre.textContent = (checks.flags ?? []).join(" ");
        details.append(summary, pre);
        if (checks.probes) {
          const info = add("details", "");
          const summary = document.createElement("summary");
          summary.textContent = "Проверка возможностей компилятора";
          const text = document.createElement("pre");
          text.className = "raw-log";
          text.textContent = Object.entries(checks.probes)
            .map(([name, message]) => `${name}: ${message}`)
            .join("\n\n");
          info.append(summary, text);
        }
      }
      if (result?.status === "interactive") {
        const outcome = ({
          completed: "Протокол завершён", cancelled: "Остановлено", timeout: "Нет ответа",
          output_limit: "Превышен лимит протокола", budget: "Истёк общий лимит",
          cleanup_error: "Остановка деревьев процессов не подтверждена",
        } as Record<string, string>)[result.reason] ?? "Ошибка интерактивной проверки";
        add("p", `${outcome} · Решение: ${result.solutionExit ?? "—"} · Интерактор: ${result.interactorExit ?? "—"}`);
        if (result.waiting) add("p", `Последний обмен · ожидается ответ: ${result.waiting === "solution" ? "решение" : "интерактор"}`);
        if (result.error) add("p", result.error, "field-help");
        const labels: Record<string, string> = {
          solution: "Решение", interactor: "Интерактор", "solution-stderr": "stderr решения", "interactor-stderr": "stderr интерактора",
        };
        for (const row of result.transcript ?? []) {
          add("p", labels[row.side] ?? row.side, "field-help");
          add("pre", row.text, "program-output");
        }
      }
      if (result?.status === "benchmark") {
        const format = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
        for (const row of result.rows ?? []) {
          add("p", `Размер ${row.size} · ${format.format(row.currentMs)} / ${format.format(row.referenceMs)} мс · ${this.verdict(row.currentVerdict)} / ${this.verdict(row.referenceVerdict)}`);
        }
        if (result.slowest) {
          const details = add("details", "");
          const summary = document.createElement("summary");
          summary.textContent = `Самый медленный вход · размер ${result.slowest.size} · seed ${result.slowest.seed}`;
          const input = document.createElement("pre");
          input.textContent = result.slowest.input;
          details.append(summary, input);
        }
      }
    }
    if (result?.status === "diagnostic") {
      this.$("lab-progress").textContent =
        `Диагностика: ${result.rows?.length ?? 0}/${result.total ?? result.rows?.length ?? 0}${result.stopped && result.stopped !== "complete" ? " · остановлено" : ""}`;
    }
    const shrink = this.$("lab-edit-shrink");
    shrink.hidden = active || !sameTask || !this.currentSpec?.reference || result?.status !== "counterexample" || result.reproducible !== true;
    if (shrink.hidden) {
      this.$("lab-shrink-options").hidden = true;
      shrink.setAttribute("aria-expanded", "false");
    }
    this.$("lab-add-example").hidden =
      active || !sameTask || result?.status !== "counterexample" || typeof result.input !== "string" ||
      (!!this.currentSpec?.reference && typeof result.expected !== "string");
    this.$<HTMLButtonElement>("lab-add-example").disabled = this.added.has(
      `${this.state.id}:${result?.input}`,
    );
    this.$("lab-repeat").hidden = active || !result || !this.currentSpec || stressKind(kind) && result.status === "passed";
    this.$("lab-new-stress").hidden = active || !result || !sameTask || !stressKind(kind);
    this.$("lab-recheck").hidden = active || result?.status !== "counterexample" || !this.recheckDocument();
    this.$("lab-debug-input").hidden = this.$("lab-recheck").hidden || !this.host.debugCounterexample || typeof result?.input !== "string";
    this.$("lab-debug-input").title = "Запустить текущий код решения с сохранёнными входными данными";
    if ((kind === "stress" || kind === "hunt") && result?.seed && result.status !== "passed")
      this.$("lab-repeat").textContent = `Повторить seed ${result.seed}`;
    else this.$("lab-repeat").textContent = "Повторить на снимках";
    if (result?.seed && ["error", "budget", "cancelled"].includes(result.status))
      this.$("lab-progress").textContent += ` Проверено: ${result.tested ?? 0} · seed ${result.seed}`;
    this.$("lab-stop").hidden = !active;
    const start = this.$<HTMLButtonElement>("lab-start");
    start.hidden = active || !!result;
    start.disabled = !ready;
    start.title = ready ? "Запустить · F5" : hunting ? "Заполните решение и генератор" : "Заполните решение, генератор и эталон";
    const footer = this.$("lab-footer"), secondary = this.$("lab-secondary-actions");
    const newRun = this.$("lab-new-stress"), repeat = this.$("lab-repeat");
    const canRecheck = !this.$("lab-recheck").hidden;
    const primary = canRecheck ? null : !newRun.hidden ? newRun : !repeat.hidden ? repeat : null;
    for (const button of [newRun, repeat]) {
      const target = button === primary ? footer : secondary;
      if (button.parentElement !== target) target.append(button);
      button.classList.toggle("primary-button", button === primary);
      button.classList.toggle("quiet-button", button !== primary);
    }
    this.$("lab-result-actions").hidden = !secondary.querySelector("button:not([hidden])");
    footer.hidden = !footer.querySelector(":scope > :not([hidden])");
  }
  async openSnippets() {
    this.catalogMode = false;
    this.snippetDraft = structuredClone(
      this.host.snapshot().settings.snippets ?? { cpp: [], python: [] },
    );
    this.snippetLanguage =
      this.host
        .snapshot()
        .docs.find((d) => d.id === this.host.snapshot().activeId)?.language ??
      "cpp";
    this.snippetIndex = this.snippetDraft[this.snippetLanguage].length ? 0 : -1;
    selectChoice(this.$("snippet-language"), this.snippetLanguage);
    this.$("snippets-error").hidden = true;
    this.$<HTMLInputElement>("snippet-filter").value = "";
    showDialog(this.snippetDialog);
    this.renderSnippets();
  }
  private storeSnippet() {
    if (this.catalogMode) return;
    const s = this.snippetDraft[this.snippetLanguage][this.snippetIndex];
    if (s) {
      s.prefix = this.value("snippet-prefix").trim();
      s.description = this.value("snippet-description");
      const split = (id: string) => [...new Set(this.value(id).split(",").map(item => item.trim()).filter(Boolean))];
      s.tags = split("snippet-tags");
      s.requires = split("snippet-requires");
      s.complexity = this.value("snippet-complexity").trim();
      s.example = this.value("snippet-example");
    }
  }
  private destroySnippetEditor() {
    this.snippetEditor?.destroy();
    this.snippetEditor = null;
  }
  private renderSnippets() {
    this.destroySnippetEditor();
    this.$("snippet-catalog").hidden = !this.catalogMode;
    this.$("snippet-list").hidden = this.catalogMode;
    this.$("snippet-delete").hidden = this.catalogMode;
    this.snippetDialog.querySelector<HTMLElement>('[data-snippet="add"]')!.hidden = this.catalogMode;
    this.$("save-snippets").hidden = this.catalogMode;
    this.$("snippet-custom-tab").setAttribute("aria-pressed", String(!this.catalogMode));
    this.$("snippet-algorithm-tab").setAttribute("aria-pressed", String(this.catalogMode));
    if (this.catalogMode) {
      this.$("snippet-fields").hidden = true;
      this.renderAlgorithmList();
      return;
    }
    const list = this.$<HTMLSelectElement>("snippet-list");
    list.replaceChildren();
    this.snippetDraft[this.snippetLanguage].forEach((s, i) => {
      const query = this.value("snippet-filter").trim().toLowerCase();
      if (query && ![s.prefix, s.description, ...(s.tags ?? [])].some(item => item.toLowerCase().includes(query))) return;
      const option = document.createElement("option");
      option.value = String(i);
      option.textContent = s.prefix || "Без префикса";
      list.append(option);
    });
    list.value = String(this.snippetIndex);
    const selected = this.snippetDraft[this.snippetLanguage][this.snippetIndex];
    this.$("snippet-fields").hidden = !selected;
    this.$<HTMLButtonElement>("snippet-delete").disabled = !selected;
    if (selected) {
      this.$<HTMLInputElement>("snippet-prefix").value = selected.prefix;
      this.$<HTMLInputElement>("snippet-description").value =
        selected.description;
      this.$<HTMLInputElement>("snippet-tags").value = selected.tags?.join(", ") ?? "";
      this.$<HTMLInputElement>("snippet-requires").value = selected.requires?.join(", ") ?? "";
      this.$<HTMLInputElement>("snippet-complexity").value = selected.complexity ?? "";
      this.$<HTMLTextAreaElement>("snippet-example").value = selected.example ?? "";
      const doc = newDocument(this.snippetLanguage);
      doc.text = selected.body;
      doc.name = "Сниппет";
      this.snippetEditor = new CodeEditor(
        this.$("snippet-code"),
        doc,
        this.host.snapshot().settings,
        this.host.snapshot().dark,
        (text) => {
          selected.body = text;
        },
        () => {},
      );
    }
  }
  private algorithmChoice() {
    const prefix = this.value("snippet-algorithm-list");
    return builtins(this.snippetLanguage).find(s => s.complexity && s.prefix === prefix);
  }
  private renderAlgorithmList() {
    const list = this.$<HTMLSelectElement>("snippet-algorithm-list");
    const previous = list.value;
    const words = this.value("snippet-filter").toLowerCase().trim().split(/\s+/).filter(Boolean);
    const rows = builtins(this.snippetLanguage).filter(s => s.complexity && words.every(word =>
      [s.prefix, s.description, ...(s.tags ?? [])].some(text => text.toLowerCase().includes(word))));
    list.replaceChildren(...rows.map(s => {
      const option = document.createElement("option");
      option.value = s.prefix;
      option.textContent = `${s.prefix} · ${s.description}`;
      return option;
    }));
    if (rows.some(s => s.prefix === previous)) list.value = previous;
    else list.selectedIndex = rows.length ? 0 : -1;
    this.renderAlgorithmPreview();
  }
  private renderAlgorithmPreview() {
    const snippet = this.algorithmChoice();
    this.$("snippet-algorithm-summary").textContent = snippet ? snippet.complexity! : "Алгоритмы не найдены.";
    const code = this.$("snippet-algorithm-code");
    code.textContent = snippet?.body ?? "";
    code.hidden = !snippet;
    this.$<HTMLButtonElement>("snippet-algorithm-insert").disabled = !snippet;
  }
  async snippetAction(action: string) {
    if (this.savingSnippets) return;
    this.storeSnippet();
    if (action === "structures") {
      this.snippetDialog.close();
      this.destroySnippetEditor();
      this.host.openStructures?.();
      return;
    }
    if (action === "custom" || action === "catalog") {
      this.catalogMode = action === "catalog";
      this.$("snippets-error").hidden = true;
      this.renderSnippets();
      return;
    }
    if (action === "insert-algorithm") {
      const snippet = this.algorithmChoice();
      if (!snippet) return;
      this.snippetDialog.close();
      this.destroySnippetEditor();
      this.host.previewSnippet?.(snippet.prefix, snippet.body, this.snippetLanguage);
      return;
    }
    if (action === "close") {
      this.snippetDialog.close();
      this.destroySnippetEditor();
      return;
    }
    const list = this.snippetDraft[this.snippetLanguage];
    if (action === "preview") {
      const selected = list[this.snippetIndex];
      if (!selected || !validSnippets(this.snippetDraft)) throw Error("Проверьте поля записи перед вставкой.");
      const parts = snippetParts(selected.prefix, this.snippetLanguage, this.snippetDraft);
      this.snippetDialog.close();
      this.destroySnippetEditor();
      this.host.previewSnippet?.(parts.map(part => part.prefix).join(" + "), parts.map(part => part.body).join("\n\n"), this.snippetLanguage);
      return;
    }
    if (action === "add") {
      if (list.length >= 100)
        throw new Error("Не больше 100 сниппетов на язык.");
      let prefix = "snippet",
        n = 2;
      while (list.some((s) => s.prefix === prefix)) prefix = `snippet${n++}`;
      list.push({ prefix, description: "", body: "${name}" });
      this.snippetIndex = list.length - 1;
      this.renderSnippets();
      return;
    }
    if (action === "delete") {
      if (this.snippetIndex >= 0) list.splice(this.snippetIndex, 1);
      this.snippetIndex = list.length
        ? Math.min(this.snippetIndex, list.length - 1)
        : -1;
      this.renderSnippets();
      return;
    }
    if (action === "save") {
      if (!validSnippets(this.snippetDraft))
        throw new Error(
          "Проверьте префиксы: латинские буквы, цифры и _, до 32 символов, без повторов. Описание до 120 символов; тело до 64 КиБ, все сниппеты до 1 МиБ.",
        );
      this.savingSnippets = true;
      this.snippetDialog.inert = true;
      try {
        await this.host.snippets(structuredClone(this.snippetDraft));
        this.snippetDialog.inert = false;
        this.snippetDialog.close();
        this.destroySnippetEditor();
      } finally {
        this.savingSnippets = false;
        this.snippetDialog.inert = false;
      }
    }
  }
  async stopAndWait() {
    this.generation++;
    const waiting = Date.now() + 30000;
    while (this.starting) {
      if (Date.now() > waiting)
        throw new Error("Не удалось дождаться отмены подготовки запуска.");
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!this.state.active) return;
    await this.action("stop");
    const end = Date.now() + 30000;
    while (this.state.active) {
      if (Date.now() > end)
        throw new Error("Не удалось дождаться остановки эксперимента.");
      await new Promise((r) => setTimeout(r, 50));
      await this.refresh();
    }
  }
  dispose() {
    this.generation++;
    this.disposed = true;
    clearTimeout(this.timer);
    this.unlisten?.();
    this.destroySnippetEditor();
    this.dialog.remove();
    this.snippetDialog.remove();
  }
}
