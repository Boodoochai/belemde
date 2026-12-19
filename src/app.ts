import { replaceSource } from "./source-text";
import { WorkArea } from "./work-area";
import { StructurePanel } from "./structure-panel";
import { structureInsertion } from "./structure-insertion";
import { testStates, testSummary, testTone, isFailure } from "./test-status";
import { duplicateTest, indexTextComparison, visibleWhitespace } from "./workspace";
import { commands, availableCommand, commandSearch, commandGroup } from "./commands";
import { shortcut, shortcutDefaults, validKeymap } from "./keymap";
import { ResultView } from "./result-view";
import { markup } from "./app-markup";
import { DebuggerUI } from "./debugger";
import { CodeHistory } from "./code-history";
import { HistoryRecorder, sourceKey } from "./source-history";
import { closeBrowsingPanels, dockedPanel, normalizeSearch, requestPanelClose, showDialog, syncDock, updatePanelToggle, wrapPanelFocus } from "./ui-navigation";
import { Updates, type UpdateMode } from "./updates";
import { choiceInput, choiceValue, selectChoice } from "./choices";
import { SaveQueue } from "./save-queue";
import { SourceFiles } from "./source-files";
import type { FileChoice as Choice } from "./source-files";
import { Navigation } from "./navigation";
import { RunController, type RunRecord, type RunScope } from "./run-controller";
import { pairTestFiles, type FolderEntry, type TestPair } from "./test-folders";
import { keyedChildren, text, attribute, element } from "./rendering";
import type { Bridge } from "./bridge";
import type { LineCompletion } from "./editor-inline-completion";
import { CodeEditor } from "./editor";
import { EditorSurface } from "./editor-surface";
import { canSplitEditor, editorGroups, isSplit, mergeEditor, selectEditorFile, splitEditor, visibleEditorTree, workspaceLayout, type EditorLayout } from "./editor-layout";
import { Intelligence, uriKey } from "./intelligence";
import { asEditorText, codeRequest, offset, outline, workspaceEdits } from "./code-navigation";
import type { Location } from "./code-navigation";
import { formatCode } from "./formatting";
import { icon } from "./icons";
import {
  initialSession,
  newDocument,
  newTask,
  newTest,
  dirty,
  basename,
  languageFromPath,
  restoreSession,
  validSettings,
  joinArguments,
  splitArguments,
  readableError,
  languageLabel,
  runLimit,
  effectiveRunSettings,
  runProfiles,
  taskFor,
  pruneExamples,
} from "./model";
import type {
  Session,
  DocumentModel,
  Language,
  LocalTest,
  TestCategory,
  Settings,
  RunProfile,
  ToolReport,
  FileTemplate,
  ProblemSource,
} from "./model";
import { focusDraft } from "./draft";
import {
  templateFor,
  defaultTemplates,
  defaultStressTemplates,
  validTemplates,
  validStressTemplates,
  normalizedTemplate,
  seedDocument,
} from "./templates";
import type { StressTemplates } from "./templates";
import { stressFilename } from "./stress-files";
import type { StressRole } from "./stress-files";
import {
  newContest,
  addTask,
  addFile,
  standardFile,
  fileDocument,
  taskSession,
  validFilename,
  attachDocument,
  hasTaskWork,
  solutionFiles,
  taskHelper,
} from "./contest";
import type { Contest, ContestFile, ContestTask, OpenContest, Catalog } from "./contest";
import { batches, planImport, planStandalone, shorten } from "./companion";
import type { Inbox } from "./companion";
import { Workbench } from "./workbench";
import { RunConsole } from "./run-console";
import type { Program } from "./workbench";
import { acceptedSubmission, CodeforcesPanel, codeforcesProblem, judgeName, renderCodeforcesStatement, verdictLabel, verdictTone } from "./codeforces";
import type { CodeforcesProblem, Submission } from "./codeforces";
import { CodeforcesLink } from "./codeforces-link";
import { CodeforcesMonitor } from "./codeforces-monitor";
import type { HistoryPage, SubmissionAttempt } from "./codeforces-link";
import { applyPalette, paletteColors, themeColors } from "./theme";
import type { ThemeMode, ThemePalette } from "./theme";
import type { Snippets } from "./snippets";
import { EditorState } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { jumpToDefinition } from "@codemirror/lsp-client";

const searchOnlyCommands = new Set([
  "restart-analysis", "codeforces-submit", "recover-contest", "reload-contest", "recovery", "reset-layout",
]);

export async function createApplication(bridge: Bridge, root: HTMLElement) {
  root.innerHTML = markup;
  const nodes = new Map<string, HTMLElement>();
  const $ = <T extends HTMLElement = HTMLElement>(name: string): T => {
    const cached = nodes.get(name);
    if (cached && root.contains(cached)) return cached as T;
    const node = root.querySelector<T>(`#${name}`);
    if (!node) throw new Error(`Missing interface element: ${name}`);
    nodes.set(name, node);
    return node;
  };
  const input = (name: string) => $<HTMLInputElement>(name);
  const choice = (name: string) => choiceValue($(name));
  const choose = (name: string, value: string) => selectChoice($(name), value);
  let session = initialSession(),
    migration: Session | null = null,
    recovered: Session | null = null;
  const editors = new Map<string, CodeEditor>(),
    operations = new Set<Promise<unknown>>();
  const pendingScroll = new Map<string, number>();
  const formats = new Map<string, Promise<void>>(),
    unlisten: (() => void)[] = [];
  let epoch = 0,
    needsPersist = false,
    disposed = false,
    closing = false;
  type CompletionModel = {
    id: string; label: string; description: string; bytes: number; installed: boolean;
    left: number; right: number; longLeft: number | null; recommended: boolean;
  };
  const legacyQwenModel = "q4";
  let qwenModel: string | undefined;
  let qwenParallel = false;
  let qwenModels: CompletionModel[] | null = null;
  let qwenChecking = false;
  let qwenInstalling = false;
  let qwenStatus = "";
  let qwenLifecycle = Promise.resolve();
  let qwenRequestId = 0;
  let qwenActive = 0;
  const qwenIds = new WeakMap<AbortSignal, number>();
  const completionBusy = () => !!(runs.active || runs.preparing || lab?.active || debug?.active);
  const completeLine: LineCompletion = async (prefix, suffix, signal, options) => {
    const model = qwenModel;
    const parallel = qwenParallel;
    const alternate = options?.alternate ?? false;
    if (options?.prefetch && qwenActive) return null;
    await qwenLifecycle;
    if (!model || qwenModel !== model || qwenParallel !== parallel || signal.aborted || disposed || closing ||
        (alternate && !parallel) || ((alternate || options?.prefetch) && completionBusy()) ||
        (options?.prefetch && qwenActive)) return null;
    let requestId = qwenIds.get(signal);
    if (requestId === undefined) {
      requestId = ++qwenRequestId;
      qwenIds.set(signal, requestId);
    }
    const request = { model, requestId, prefix, suffix, parallel, alternate };
    const cancel = () => { void bridge.invoke("qwen_cancel", { requestId }).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    qwenActive++;
    try {
      return await (bridge.suggestLine?.(request, options?.progress) ??
        bridge.invoke<string | null>("qwen_suggest", { request, stream: false }));
    } finally {
      qwenActive--;
      signal.removeEventListener("abort", cancel);
    }
  };
  const saves = new SaveQueue();
  let editorLayout: EditorLayout;
  let structures: StructurePanel | undefined;
  const fileActions = $("file-actions");
  const editorSurface = new EditorSurface(root, {
    enabled: editorGroupsEnabled,
    select: (tab, focusEditor) => tab.startsWith("@") ? activateWorkspaceTool(tab, true) : selectEditorTab(tab, focusEditor),
    changed: commitEditorLayout,
    dismiss: id => {
      if (id === "submissions") closeSubmissionHistory(true);
      else if (id === "monitor") closeMonitor();
      else workArea.close(id);
    },
    add: group => {
      if (!editorGroupsEnabled()) return;
      if (opened) openFileDialog(undefined, group);
      else void track(() => openEditorTab(group)).catch(fail);
    },
    close: group => {
      if (!editorGroupsEnabled()) return;
      mergeEditor(editorLayout, group, active().id);
      commitEditorLayout();
      editors.get(active().id)?.focus();
    },
  });
  const workArea = new WorkArea(root, {
    activate: activateWorkspaceTool,
    deactivate: key => {
      if (screen !== "editor") return;
      const group = editorGroups(editorLayout.root).find(group => group.active === key);
      const tools = workArea.items();
      const next = group?.tabs.find(tab => tab !== key && (tools.has(tab) || session.docs.some(doc => doc.id === tab)));
      if (group && next) {
        group.active = next;
        commitEditorLayout();
      } else redrawEditors();
    },
    refresh: () => { if (editorLayout) redrawEditors(); },
    changed: layout => {
      session.settings.dock_layout = layout;
      epoch++;
      needsPersist = true;
    },
  });
  workArea.register("tests", root.querySelector<HTMLElement>(".check-panel")!);
  const codeforces = new CodeforcesPanel(bridge, root,
    () => !disposed && screen === "editor" && workArea.selected("statement"),
    renderSubmissionRowTools,
    renderLocalSubmissionAttempts,
  );
  const cfLink = new CodeforcesLink(bridge, root,
    () => session.settings.codeforces_handle ?? "",
    receiveCodeforcesHistory,
    (problem, status) => { if (!disposed) codeforces.historyStatus(problem, status); },
    (status) => { if (!disposed) quiet(status); },
    () => {
      if (disposed) return;
      renderContestNav();
      renderCommandState();
      if (!historyPanel.hidden && codeforces.historyProblem) renderSubmissionHeading(codeforces.historyProblem);
    },
  );
  workArea.register("statement", $("statement-tool"), () => {
    renderStatementNotes();
    codeforces.show();
  });
  const historyPanel = $("cf-history-panel");
  workArea.register("submissions", $("submissions-tool"), () => {
    if (historyPanel.hidden) showCurrentSubmissionHistory();
  });
  workArea.register("task-files", $("task-files-tool"), () => {
    const task = contestTask();
    if (task) fillTaskFiles(task);
  });
  let historyContext = "";
  let panelContext: string | undefined;
  let attemptRefresh = 0;
  let historyAttempts: { rows: SubmissionAttempt[]; byId: Map<number, SubmissionAttempt>; error: string | null } | undefined;
  let submissionReplay: { attempt: string; pending: boolean; record?: RunRecord } | undefined;
  let dockContext: string | undefined;
  let updates: Updates | undefined;
  let savingProfile = false, profileError = "", sourceError = "";
  let errorFilterTask: ReturnType<typeof taskFor> | undefined;
  let paletteIndex = 0,
    taskQuery = "",
    displayedTest = "",
    shownTestTab = "",
    shownContestTab = "";
  const examplePositions = new Map<
    string,
    { input: number[]; expected: number[] }
  >();
  let undoTimer: ReturnType<typeof setTimeout>;
  let removedExample:
    | {
        test: LocalTest;
        index: number;
        context: string;
        selected: boolean;
        expires: number;
      }
    | undefined;
  const exampleContext = () =>
    JSON.stringify([opened?.root ?? null, currentTask().id]);
  let timer: ReturnType<typeof setInterval>;
  let firstSetup = false,
    selectedSettingsTab = "editor",
    settingsSaving = false,
    discoverBusy = false,
    peek: CodeEditor | null = null;
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
  let toolSearch: Promise<ToolReport[]> | undefined;
  function findTools() {
    return (toolSearch ??= bridge
      .invoke<ToolReport[]>("discover_tools")
      .finally(() => {
        toolSearch = undefined;
      }));
  }
  let opened: OpenContest | null = null,
    standalone: Session | null = null;
  let archivePreview: { path: string; hash: string } | undefined;
  let catalog: Catalog = { parent: "", lastRoot: null, entries: [] };
  let screen: "editor" | "contests" | "tasks" = "editor",
    autoBlocked = false,
    copySource: Contest | null = null;
  let failedContestRoot: string | null = null;
  let contestConflict = false;
  let templateEditor: CodeEditor | null = null,
    templateDraft: Record<Language, FileTemplate> | null = null,
    stressTemplateDraft: StressTemplates | null = null,
    templateRole: StressRole | "solution" = "solution",
    templateLanguage: Language = "cpp",
    templateSaving = false;
  let newFileTaskId: string | null = null, newFileGroup: string | undefined,
    menuTaskId: string | null = null;
  const pageStates = new Map<
    string,
    { scroll: number; onlyUnsolved: boolean }
  >();
  let pageFrame = 0,
    pageRestoring = false;
  let inbox: Inbox = {
    active: false,
    enabled: false,
    port: 27121,
    entries: [],
    error: null,
  };
  let importBatchKey = "",
    importDraft: Contest | null = null,
    importDraftKey = "",
    importSaving = false,
    inboxTimer: ReturnType<typeof setTimeout>;
  const importAssignments = new Map<string, string>();
  let inboxRequest = 0;
  let contestStatementRequest = 0;
  let workspaceOrigin: "tasks" | "editor" = "editor";
  type TestSettingsPage = "test" | "sets" | "run";
  let testSettingsPage: TestSettingsPage | null = null;
  let testSettingsContext = "";
  let lab: Workbench | undefined;
  let runConsole: RunConsole | undefined;
  let debug: DebuggerUI | undefined;
  const history = new CodeHistory(bridge, root);
  let importTargetKey = "",
    attachSaving = false;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  const contestDocuments = new Map<string, DocumentModel>();
  const lastSolutions = new Map<string, string>();
  const contestTask = () =>
    opened?.contest.tasks.find((t) => t.id === opened?.contest.activeTask) ??
    null;
  const active = () => session.docs.find((d) => d.id === session.activeId)!,
    currentTask = () => taskFor(session, active()),
    selectedTest = () =>
      currentTask().tests.find((t) => t.id === currentTask().selectedTest)!;
  const runSettings = () => effectiveRunSettings(session.settings, currentTask());
  const activeHelper = () => opened && contestDocuments.has(active().id) && toolFile(active());
  const toolFile = (file: { id: string; name: string }) =>
    taskHelper(file.name) ?? contestTask()?.files.find(item => item.id === file.id)?.stressRole ??
    (/^interactor\.(cpp|py)$/i.test(file.name) ? "interactor" : /^scorer\.(cpp|py)$/i.test(file.name) ? "scorer" : undefined);
  const solutionDocument = () => {
    if (!opened || !contestDocuments.has(active().id)) return active();
    const explicit = session.docs.find(doc => doc.id === currentTask().solutionId && !toolFile(doc));
    if (explicit) return explicit;
    if (!toolFile(active())) return active();
    const last = lastSolutions.get(currentTask().id);
    return session.docs.find(doc => doc.id === last && !toolFile(doc)) ??
      session.docs.find(doc => !toolFile(doc));
  };
  const checkerDocument = () => opened && contestDocuments.has(active().id)
    ? session.docs.find(doc => taskHelper(doc.name) === "checker")
    : undefined;
  const dark = () =>
    session.settings.theme === "dark" ||
    (session.settings.theme === "system" && prefersDark.matches);
  const sourceFiles: SourceFiles = new SourceFiles(bridge, {
    current: () => ({
      doc: active(),
      contestRoot: opened?.root ?? null,
      editing: screen === "editor",
      transitioning: navigation.active,
    }),
    persist,
    pathInUse: (path, doc) => session.docs.some(other => other !== doc && sameEditorPath(other.path, path)),
    remember: (doc) => {
      debug?.remember(doc, editors.get(doc.id)!);
      if (doc.path) session.settings.recent_files = [doc.path, ...(session.settings.recent_files ?? []).filter(p => p.toLowerCase() !== doc.path!.toLowerCase())].slice(0, 20);
    },
    writeError: error => { sourceError = error ? readableError(error) : ""; },
    changed,
    analyze,
    statusChanged: () => {
      if (!disposed) renderStatus();
    },
    message,
    quiet,
  });
  const runs: RunController = new RunController(bridge, {
    session: () => session,
    solution: solutionDocument,
    checker: checkerDocument,
    scorer: () => session.docs.find(doc => /^scorer\.(cpp|py)$/i.test(doc.name)),
    available: (snapshot) =>
      (snapshot ? screen !== "contests" : screen === "editor" && !!solutionDocument()) &&
      !lab?.active &&
      !debug?.active &&
      !navigation.active &&
      !closing,
    alive: () => !disposed && !closing,
    prepare: () => (opened ? persist() : null),
    discoverTools: findTools,
    toolChanged: () => {
      needsPersist = true;
      analyze();
    },
    completed: (record, taskId) => {
      const verdict = [...record.rows.values()].find(row => isFailure(row.verdict))?.verdict ??
        (record.cancelled ? "cancelled" : [...record.rows.values()].at(-1)?.verdict);
      if (verdict) recordTrainingAttempt(taskId, "local", record.id, verdict);
    },
    changed: (part) => {
      if (!disposed) {
        if (part === "all" || part === "status") renderStatus();
        if (part === "all" || part === "results") renderTestSelector();
        if (part !== "status") renderResult();
      }
    },
    selectExample: (testId) => {
      if (screen !== "editor" || navigation.active || closing || disposed) return;
      currentTask().selectedTest = testId;
      workArea.show("tests");
      showTest();
      $("result-pane").scrollIntoView?.({ block: "nearest" });
    },
    message,
    fail,
    track,
  });
  const navigation: Navigation = new Navigation(bridge, {
    current: () => ({
      session,
      standalone,
      opened: !!opened,
      screen,
      epoch,
      dirty: needsPersist,
      running: !!runs.active,
      preparing: !!runs.preparing,
      writing: !!sourceFiles.pending,
      debugging: !!debug?.active,
    }),
    persist,
    savesIdle: () => saves.idle(),
    stopAndWait: async () => {
      await stop();
      await runs.idle();
    },
    formatsIdle: () => Promise.all([...formats.values()]),
    cancelPreparation: () => runs.cancelPreparation(),
    closeDebugger: () => {
      debug?.closePanel();
      if (!lab?.active) workArea.close("workbench");
    },
    detachContest,
    commitDraft: (draft) => {
      replaceSession(draft);
      needsPersist = false;
      profileError = sourceError = "";
      renderStatus();
    },
    transitionChanged: (inert) => {
      root.querySelector<HTMLElement>(".workspace")!.inert = inert;
      renderStatus();
    },
    message,
  });
  function message(text: string, danger = false, settings = false) {
    clearTimeout(noticeTimer);
    $("message").hidden = false;
    $("message").className = danger ? "danger" : "";
    $("message-text").textContent = text;
    $("message-settings").hidden = !settings;
    $("conflict-copy").hidden = !failedContestRoot && (!opened || !autoBlocked);
    $("conflict-resolve").hidden = !failedContestRoot && (!opened || !contestConflict);
  }
  function quiet(text: string) {
    const notice = $("message");
    if (!notice.hidden && !notice.classList.contains("quiet-notice")) return;
    message(text);
    notice.className = "quiet-notice";
    noticeTimer = setTimeout(() => (notice.hidden = true), 2800);
  }
  function fail(error: unknown) {
    message(readableError(error), true);
  }
  async function track<T>(action: () => Promise<T>): Promise<T> {
    const pending = action();
    operations.add(pending);
    try {
      return await pending;
    } finally {
      operations.delete(pending);
    }
  }
  function changed() {
    epoch++;
    needsPersist = true;
    syncContest();
    renderStatus();
    renderTestSelector();
    renderResult();
    if (workArea.selected("stress")) lab?.taskFilesChanged();
  }
  const intelligence = new Intelligence(
    bridge,
    (status) => {
      const el = $("analysis-status");
      el.hidden = screen !== "editor" || status.phase !== "error";
      el.title = status.detail;
      el.dataset.phase = status.phase;
    },
    async (uri, server) => {
      try {
        const file = await bridge.invoke<{ path: string }>("lsp_definition", {
          uri,
          server,
        });
        const source = await bridge.invoke<{
          text: string;
          path: string;
          hash: string;
        }>("read_file", { path: file.path });
        peek?.destroy();
        $("peek-editor").replaceChildren();
        $("peek-title").textContent = source.path;
        const doc = newDocument(languageFromPath(source.path));
        Object.assign(doc, source, { name: basename(source.path) });
        peek = new CodeEditor(
          $("peek-editor"),
          doc,
          session.settings,
          dark(),
          () => {},
          () => {},
        );
        peek.setIntelligence([
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
        ]);
        showDialog($<HTMLDialogElement>("peek-dialog"));
        return peek.view;
      } catch (error) {
        fail(error);
        return null;
      }
    },
  );
  function analyze() {
    const editor = editors.get(active().id);
    if (editor && !disposed)
      void intelligence.activate(active(), editor, runSettings(), null);
  }
  const codeNavigation = $<HTMLDialogElement>("code-navigation-dialog");
  let codeRequestId = 0;
  let renameContext: { doc: DocumentModel; anchor: number; text: string } | undefined;
  type RenameGroup = { doc: DocumentModel; before: string; edits: { from: number; to: number; insert: string }[] };
  let renamePreview: RenameGroup[] = [];
  function locateCode(uri: string, from: DocumentModel, requestUri: string) {
    if (uriKey(uri) === uriKey(requestUri)) return from;
    if (!opened) return;
    return session.docs.find(doc => {
      if (!doc.path) return false;
      const path = doc.path.replaceAll("\\", "/");
      const canonical = path.replace(/^\/\/\?\//, "").replace(/^([a-z]):/i, "/$1:");
      return canonical.toLowerCase() === uriKey(uri);
    });
  }
  function showCodeLocations(from: DocumentModel, requestUri: string, rows: { name?: string; location: Location }[]) {
    const list = $("code-navigation-list");
    list.replaceChildren();
    for (const { name, location } of rows.slice(0, 500)) {
      const doc = locateCode(location.uri, from, requestUri);
      if (!doc) continue;
      try {
        const pos = offset(asEditorText(doc.text), location.range.start);
        const label = name ?? `${doc.name}:${location.range.start.line + 1}:${location.range.start.character + 1}`;
        const item = element("li", "");
        const button = element("button", label, "text-button");
        button.onclick = () => {
          codeNavigation.close();
          selectEditorTab(doc.id, true);
          const view = editors.get(doc.id)?.view;
          if (view && pos <= view.state.doc.length) view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
        };
        item.append(button);
        list.append(item);
      } catch { /* Ignore locations outside the current buffer. */ }
    }
    text($("code-navigation-status"), list.children.length ? "" : "В открытых файлах ничего не найдено.");
  }
  async function openCodeNavigation(action: "outline" | "references" | "rename") {
    const doc = active(), view = editors.get(doc.id)?.view;
    if (!view) return;
    const request = ++codeRequestId;
    renamePreview = [];
    $("code-rename-footer").hidden = true;
    $("code-rename-form").hidden = action !== "rename";
    $("code-navigation-list").replaceChildren();
    text($("code-navigation-title"), { outline: "Функции и типы", references: "Использования", rename: "Переименование" }[action]);
    text($("code-navigation-status"), action === "rename" ? "" : "Ищем…");
    if (!codeNavigation.open) showDialog(codeNavigation);
    if (action === "rename") {
      const anchor = view.state.selection.main.head;
      const word = view.state.wordAt(anchor);
      renameContext = { doc, anchor, text: doc.text };
      input("code-rename-name").value = word ? view.state.sliceDoc(word.from, word.to) : "";
      input("code-rename-name").select();
      return;
    }
    try {
      const { result, uri } = await codeRequest(view, action);
      if (request !== codeRequestId || !codeNavigation.open || active() !== doc) return;
      const rows = action === "outline" ? outline(result, uri) :
        Array.isArray(result) ? (result as Location[]).filter(row => row?.uri && row.range).map(location => ({ location })) : [];
      showCodeLocations(doc, uri, rows);
    } catch (error) {
      if (request === codeRequestId && codeNavigation.open) text($("code-navigation-status"), readableError(error));
    }
  }
  async function previewRename() {
    const context = renameContext, name = input("code-rename-name").value.trim();
    if (!context || context.doc !== active()) return;
    const view = editors.get(context.doc.id)?.view;
    if (!view || context.text !== context.doc.text || view.state.selection.main.head !== context.anchor)
      throw Error("Код или положение курсора изменились. Откройте переименование заново.");
    if (!/^[\p{ID_Start}_][\p{ID_Continue}]*$/u.test(name)) throw Error("Введите допустимое имя символа.");
    const snapshots = new Map(session.docs.map(doc => [doc, doc.text]));
    const request = ++codeRequestId;
    renamePreview = [];
    $("code-rename-footer").hidden = true;
    $("code-navigation-list").replaceChildren();
    text($("code-navigation-status"), "Запрашиваем изменения…");
    const { result, uri } = await codeRequest(view, "rename", name);
    if (request !== codeRequestId || !codeNavigation.open) return;
    const groups = new Map<DocumentModel, RenameGroup>();
    for (const change of workspaceEdits(result)) {
      const doc = locateCode(change.uri, context.doc, uri);
      if (!doc || !snapshots.has(doc) || doc.text !== snapshots.get(doc))
        throw Error("Переименование затрагивает файл за пределами текущей задачи или изменённый буфер.");
      const before = snapshots.get(doc)!;
      const lines = asEditorText(before);
      const from = offset(lines, change.edit.range.start), to = offset(lines, change.edit.range.end);
      if (to < from) throw Error("Неверный диапазон правки.");
      if (!groups.has(doc)) groups.set(doc, { doc, before, edits: [] });
      groups.get(doc)!.edits.push({ from, to, insert: change.edit.newText });
    }
    const list = $("code-navigation-list");
    for (const group of groups.values()) {
      const lines = asEditorText(group.before);
      group.edits.sort((a, b) => a.from - b.from || a.to - b.to);
      let end = -1;
      for (const edit of group.edits) {
        if (edit.from < end) throw Error("Сервер вернул пересекающиеся правки.");
        end = edit.to;
        const line = lines.lineAt(edit.from);
        const old = lines.sliceString(edit.from, edit.to);
        list.append(element("li", `${group.doc.name}:${line.number} · ${old} → ${edit.insert}`));
      }
    }
    renamePreview = [...groups.values()];
    $("code-rename-footer").hidden = !renamePreview.length;
    text($("code-navigation-status"), renamePreview.length ? "" : "Сервер не предложил изменений.");
  }
  function applyRename() {
    if (!renamePreview.length || renamePreview.some(group => !session.docs.includes(group.doc) || group.doc.text !== group.before))
      throw Error("Один из буферов изменился. Постройте предпросмотр заново.");
    const updates = renamePreview.map(group => {
      const editor = editors.get(group.doc.id);
      if (!editor) throw Error("Откройте все затронутые файлы и повторите переименование.");
      return { editor, transaction: editor.view.state.update({ changes: group.edits, userEvent: "input.rename" }) };
    });
    codeNavigation.close();
    for (const { editor, transaction } of updates) editor.view.dispatch(transaction);
    renamePreview = [];
  }
  function applyTheme() {
    const model = session.settings.qwen_completion === true && session.settings.inline_completion !== false
      ? session.settings.qwen_model ?? legacyQwenModel : undefined;
    const parallel = !!model && session.settings.qwen_parallel === true;
    if (qwenModel !== model || qwenParallel !== parallel) {
      qwenModel = model;
      qwenParallel = parallel;
      qwenLifecycle = qwenLifecycle.then(() => {
        if (qwenModel !== model || qwenParallel !== parallel || disposed || closing) return;
        return model ? bridge.invoke("qwen_warm", { model, parallel }) : bridge.invoke("qwen_stop");
      }).then(() => {}, () => {});
      if (model) void checkQwenInstall();
    }
    root.style.zoom = String((session.settings.ui_scale ?? 100) / 100);
    const theme = dark() ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    const { surface, text } = applyPalette(document.documentElement, session.settings.palette, theme);
    document.documentElement.style.setProperty(
      "--editor-font-size",
      `${session.settings.font_size}px`,
    );
    editors.forEach((e) => e.configure(session.settings, dark()));
    peek?.configure(session.settings, dark());
    templateEditor?.configure(session.settings, dark());
    lab?.configure();
    void bridge
      .invoke("set_theme", { theme, surface, text, followSystem: session.settings.theme === "system" })
      .catch(() => {});
  }
  function ensureEditor(doc: DocumentModel) {
    let editor = editors.get(doc.id);
    if (!editor) {
      editor = new CodeEditor(
        editorSurface.storage,
        doc,
        session.settings,
        dark(),
        (text) => {
          doc.text = text;
          changed();
        },
        () => {
          needsPersist = true;
        },
        completeLine,
        () => {
          const model = qwenModels?.find(model => model.id === qwenModel);
          return { left: 800, right: 400, ...model, alternate: qwenParallel && !completionBusy() };
        },
      );
      editors.set(doc.id, editor);
      editor.container.addEventListener("focusin", () => {
        if (session.activeId !== doc.id && !editor!.container.hidden)
          selectEditorTab(doc.id);
      });
      debug?.initEditor(doc, editor);
      const file = opened?.contest.tasks
        .flatMap((t) => t.files)
        .find((f) => f.id === doc.id);
      if (file) {
        editor.view.dispatch({
          selection: {
            anchor: Math.min(file.anchor, editor.view.state.doc.length),
            head: Math.min(file.head, editor.view.state.doc.length),
          },
        });
        const restoredEditor = editor,
          scroll = file.scroll;
        pendingScroll.set(doc.id, scroll);
        editor.view.requestMeasure({
          read: () => null,
          write: () => {
            restoredEditor.view.scrollDOM.scrollTop = scroll;
            pendingScroll.delete(doc.id);
          },
        });
      }
    }
    return editor;
  }
  function redrawEditors() {
    if (screen !== "editor") {
      workArea.sync(new Set(), exampleContext());
      return;
    }
    const visible = editorSurface.render(editorLayout, session.docs, ensureEditor, editors, workArea.items());
    workArea.sync(visible, exampleContext());
    renderFileActions();
    renderRunActions();
    monitor.setDockActive(visible.has("monitor"));
    if (visible.has("structures")) structures?.sync(active());
  }
  function renderFileActions() {
    const tab = root.querySelector<HTMLElement>(`#source-tab-${active().id}`);
    const tabs = tab?.getAttribute("aria-selected") === "true" ? tab.parentElement : undefined;
    if (tabs && tabs.nextElementSibling !== fileActions) tabs.after(fileActions);
    else if (!tabs && fileActions.parentElement?.id !== "file-actions-home") $("file-actions-home").append(fileActions);
    fileActions.hidden = screen !== "editor" || !tabs;
  }
  function rememberEditorLayout() {
    const holder = contestTask() ?? session;
    holder.editorLayout = structuredClone(editorLayout);
  }
  function commitEditorLayout() {
    rememberEditorLayout();
    epoch++;
    needsPersist = true;
    redrawEditors();
    renderStatus();
  }
  function mergeEditorGroups() {
    if (!isSplit(editorLayout.root)) return;
    const tabs = editorGroups(editorLayout.root).flatMap(group => group.tabs);
    editorLayout = { root: { id: "main", tabs, active: active().id }, focused: "main", workspace: true };
    commitEditorLayout();
    editors.get(active().id)?.focus();
  }
  function mount(group?: string, showFile = false) {
    const doc = active();
    const workspace = root.querySelector<HTMLElement>(".workspace")!;
    editorLayout = workspaceLayout((contestTask() ?? session).editorLayout, session.docs.map(file => file.id), doc.id,
      workArea.layout, workspace.clientWidth || 1100, workspace.clientHeight || 700);
    if (group || showFile) selectEditorFile(editorLayout, doc.id, group);
    ensureEditor(doc);
    rememberEditorLayout();
    runs.selectDocument(solutionDocument()?.id ?? null);
    redrawEditors();
    if (!opened || doc.hash) analyze();
  }
  function editorGroupsEnabled() {
    return screen === "editor" && !closing && !navigation.active && !debug?.active && !sourceFiles.pending;
  }
  function focusedWorkspaceGroup() {
    const keys = new Set([...session.docs.map(doc => doc.id), ...workArea.items().keys()]);
    const groups = editorGroups(visibleEditorTree(editorLayout.root, keys));
    return groups.find(group => group.id === editorLayout.focused)
      ?? groups.find(group => group.tabs.includes(active().id)) ?? groups[0];
  }
  function activateWorkspaceTool(key: string, focus = false) {
    if (screen !== "editor" || !editorLayout || !workArea.items().has(key)) return;
    if (!focus && editorGroups(editorLayout.root).some(group => group.active === key)) {
      redrawEditors();
      return;
    }
    const previous = editorLayout.focused;
    if (!selectEditorFile(editorLayout, key)) return;
    if (!focus) editorLayout.focused = previous;
    commitEditorLayout();
    if (focus) root.querySelector<HTMLElement>(`[data-editor-tab="${key}"]`)?.focus();
  }
  function selectEditorTab(file: string, focus = false) {
    const doc = session.docs.find(item => item.id === file);
    if (!doc || !editorGroupsEnabled() || !selectEditorFile(editorLayout, file)) return;
    const switched = doc.id !== session.activeId;
    if (switched) {
      session.activeId = doc.id;
      session.lastLanguage = doc.language;
      const task = contestTask();
      if (task) {
        task.activeFile = doc.id;
        if (!toolFile(doc)) lastSolutions.set(task.id, doc.id);
      }
      runs.cancelPreparation();
      runs.selectDocument(solutionDocument()?.id ?? null);
    }
    commitEditorLayout();
    if (switched) {
      showTest();
      runs.scheduleChecks();
      if (!opened || doc.hash) analyze();
    }
    if (focus) editors.get(file)?.focus();
  }
  function sameEditorPath(a: string | null, b: string) {
    return a?.replaceAll("/", "\\").toLowerCase() === b.replaceAll("/", "\\").toLowerCase();
  }
  async function openEditorTab(group: string, fresh = false) {
    if (opened || !editorGroupsEnabled()) return;
    let selected: string | undefined;
    await navigation.travel(async () => {
      let file: { path: string; text: string; hash: string } | null = null;
      if (!fresh) {
        const choice = await bridge.invoke<Choice | null>("choose_file", { kind: "open", suggested: null });
        if (!choice) return;
        const existing = session.docs.find(doc => sameEditorPath(doc.path, choice.path));
        if (existing) { selected = existing.id; return; }
        file = await bridge.invoke("read_file", { path: choice.path });
        if (!file) return;
        const canonical = session.docs.find(doc => sameEditorPath(doc.path, file!.path));
        if (canonical) { selected = canonical.id; return; }
      }
      if (session.docs.length >= 32) throw Error("Открыто 32 файла. Закройте вкладку перед открытием следующей.");
      const task = newTask("");
      const doc = newDocument(file ? languageFromPath(file.path) : active().language, false, task.id);
      if (file) {
        Object.assign(doc, file, { name: basename(file.path), savedText: file.text });
        session.settings.recent_files = [file.path, ...(session.settings.recent_files ?? []).filter(path => !sameEditorPath(path, file!.path))].slice(0, 20);
      } else {
        doc.name = doc.language === "cpp" ? "Без имени.cpp" : "Без имени.py";
        seedDocument(doc, templateFor(session.settings, doc.language));
      }
      session.docs.push(doc);
      session.tasks.push(task);
      session.activeId = doc.id;
      session.lastLanguage = doc.language;
      selectEditorFile(editorLayout, doc.id, group);
      runs.selectDocument(doc.id);
      commitEditorLayout();
      showTest();
      selected = doc.id;
      await persist();
      analyze();
    });
    if (selected) selectEditorTab(selected, true);
  }
  const closedTabs: { doc: DocumentModel; task: Session["tasks"][number]; anchor: number; head: number; scroll: number }[] = [];
  async function closeEditorTab() {
    if (opened || session.docs.length < 2) return;
    await navigation.travel(async () => {
      await bridge.invoke("checkpoint_draft", { session: structuredClone(session) });
      const doc = active();
      const view = editors.get(doc.id)?.view;
      const selection = view?.state.selection.main;
      const closed = { doc: structuredClone(doc), task: structuredClone(taskFor(session, doc)),
        anchor: selection?.anchor ?? 0, head: selection?.head ?? 0, scroll: view?.scrollDOM.scrollTop ?? 0 };
      const group = editorGroups(editorLayout.root).find(group => group.id === editorLayout.focused)!;
      const index = group.tabs.indexOf(doc.id);
      const next = group.tabs[index + 1] ?? group.tabs[index - 1] ?? session.docs.find(file => file !== doc)!.id;
      session.docs = session.docs.filter(file => file !== doc);
      pruneExamples(session);
      editors.get(doc.id)?.destroy();
      editors.delete(doc.id);
      runs.forget(doc.id);
      session.activeId = next;
      session.lastLanguage = active().language;
      mount();
      showTest();
      renderStatus();
      epoch++;
      needsPersist = true;
      await persist();
      closedTabs.push(closed);
      if (closedTabs.length > 20) closedTabs.shift();
      quiet("Вкладка закрыта. Ctrl+Shift+T вернёт её.");
    });
    editors.get(active().id)?.focus();
  }
  async function restoreClosedTab() {
    const closed = closedTabs.at(-1);
    if (!closed || opened) return false;
    if (session.docs.length >= 32) throw Error("Закройте вкладку, чтобы восстановить другую.");
    await navigation.travel(async () => {
      const { doc, task } = closed;
      if (session.docs.some(other => other.id === doc.id || (doc.path && sameEditorPath(other.path, doc.path))))
        throw Error("Этот файл уже открыт.");
      if (!session.tasks.some(item => item.id === task.id)) session.tasks.push(task);
      session.docs.push(doc);
      session.activeId = doc.id;
      session.lastLanguage = doc.language;
      mount(undefined, true);
      const editor = editors.get(doc.id);
      editor?.view.dispatch({ selection: { anchor: closed.anchor, head: closed.head } });
      if (editor) editor.view.scrollDOM.scrollTop = closed.scroll;
      showTest();
      renderStatus();
      epoch++;
      needsPersist = true;
      await persist();
      closedTabs.pop();
      editor?.focus();
      analyze();
    });
    return true;
  }
  function syncContest() {
    if (!opened) return;
    const task = contestTask(), solution = screen === "editor" ? solutionDocument() : undefined;
    if (task && solution && toolFile(active())) task.activeFile = solution.id;
    for (const task of opened.contest.tasks)
      for (const file of task.files) {
        const doc = contestDocuments.get(file.id);
        if (doc) file.text = doc.text;
        const editor = editors.get(file.id);
        if (editor) {
          file.anchor = Math.min(
            editor.view.state.selection.main.anchor,
            file.text.length,
          );
          file.head = Math.min(
            editor.view.state.selection.main.head,
            file.text.length,
          );
          if (!editor.container.hidden && !pendingScroll.has(file.id))
            file.scroll = editor.view.scrollDOM.scrollTop;
        }
      }
  }
  async function persist(
    preferencesOnly = false,
    automatic = false,
    preferences?: Partial<Settings>,
  ) {
    const expectedRoot = opened?.root;
    await saves[automatic ? "autosave" : "enqueue"](async () => {
      if (expectedRoot !== opened?.root && !preferences) return;
      const version = epoch;
      savingProfile = true; renderStatus();
      try {
      const draft = structuredClone(standalone ?? session);
      draft.settings = structuredClone({ ...session.settings, ...preferences });
      draft.lastView = screen;
      if (migration) {
        await bridge.invoke("archive_recovery", { session: migration });
        migration = null;
      }
      await bridge.invoke("persist", { session: draft });
      if (opened && !preferencesOnly) {
        syncContest();
        const snapshot = structuredClone(opened.contest);
        try {
          const saved = await bridge.invoke<OpenContest>("contest", {
            action: "save",
            root: opened.root,
            contest: snapshot,
          });
          const liveFiles = new Map(
            opened.contest.tasks.flatMap((t) => t.files).map((f) => [f.id, f]),
          );
          for (const task of saved.contest.tasks)
            for (const f of task.files) {
              const live = liveFiles.get(f.id);
              if (live) live.hash = f.hash;
              const doc = contestDocuments.get(f.id);
              if (doc) {
                doc.hash = f.hash;
                doc.savedText = f.text;
              }
            }
          autoBlocked = contestConflict = false;
          $("conflict-copy").hidden = true;
          $("conflict-resolve").hidden = true;
        } catch (error) {
          autoBlocked = true;
          contestConflict = String(error).replace(/^Error:\s*/, "").startsWith("CONFLICT:");
          throw error;
        }
      }
      if (epoch === version && (!opened || !preferencesOnly))
        needsPersist = false;
      if (preferences) {
        if (session.settings.dock_layout) draft.settings.dock_layout = session.settings.dock_layout;
        session.settings = draft.settings;
        epoch++;
      }
      profileError = "";
      } catch (error) { profileError = readableError(error); throw error; }
      finally { savingProfile = false; if (!disposed) renderStatus(); }
    });
  }
  function startTimer() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (screen === "tasks") renderRoundOverview();
      if (
        needsPersist &&
        !closing &&
        !autoBlocked &&
        !navigation.active &&
        !sourceFiles.pending
      )
        void persist(false, true).catch(fail);
    }, session.settings.autosave_ms);
  }
  function replaceSession(next: Session) {
    workArea.close("stress");
    editors.forEach((e) => e.destroy());
    editors.clear();
    runs.clear();
    session = next;
    screen = "editor";
    runs.selectDocument(null);
    epoch++;
    needsPersist = true;
    mount();
    renderContestScreen();
    applyTheme();
    showTest();
    renderStatus();
    editors.get(active().id)?.focus();
  }
  function renderContestNav() {
    $("contest-title").hidden = !opened;
    $("contest-title").title = opened ? `${opened.contest.name} · ${opened.root}` : "";
    text($("contest-title-name"), opened?.contest.name ?? "");
    $("contest-title").setAttribute("aria-label", opened ? `Все задачи · ${opened.contest.name}` : "Все задачи");
    $("contest-nav").hidden = !opened || screen !== "editor";
    root
      .querySelectorAll<HTMLElement>("[data-contest-only]")
      .forEach((el) => (el.hidden = !opened));
    const nav = $("contest-nav");
    keyedChildren<ContestTask>(
      nav,
      opened?.contest.tasks ?? [],
      task => `task:${task.id}`,
      task => element("button", task.label, "task-chip"),
      (button, task) => {
        const status = taskStatus(task);
        button.dataset.task = task.id;
        button.dataset.tone = status.tone;
        button.dataset.statusSymbol = status.symbol;
        attribute(
          button,
          "aria-current",
          String(task.id === opened?.contest.activeTask),
        );
        button.title = `Задача ${task.label}`;
        if (task.examples.name) button.title += ` · ${task.examples.name}`;
        button.title += ` · ${status.label}`;
        attribute(button, "aria-label", button.title);
      },
    );
    const task = contestTask();
    const taskId = screen === "editor" ? task?.id ?? "" : "";
    if (shownContestTab !== taskId) {
      shownContestTab = taskId;
      nav.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    const status = screen === "editor" ? taskStatus(task) : undefined;
    const source = codeforcesProblem(currentTask().source?.url);
    const linked = screen === "editor" && !!source && !trainingActive();
    const issue = linked ? cfLink.lastSubmissionIssue(source?.url) : undefined;
    const latest = linked ? codeforces.latestSubmission(source?.url) : undefined;
    const badge = $("current-task-verdict");
    const label = issue ? issue.uncertain ? "Не подтверждено" : "Не отправлено"
      : latest ? verdictLabel(latest) : linked ? status?.label : undefined;
    const tone = issue ? issue.uncertain ? "warning" : "danger"
      : latest ? verdictTone(latest) : linked ? status?.tone ?? "neutral" : "neutral";
    text(badge, label ?? "");
    badge.hidden = !label || !linked;
    badge.dataset.tone = tone;
    badge.title = issue?.text ?? label ?? "";
    editorSurface.setToolStatus("submissions", label ?? "", tone, tone === "success" ? "✓"
      : tone === "danger" ? "×" : tone === "warning" ? "…" : "");
  }
  function taskSolved(task: ContestTask) {
    const problem = codeforcesProblem(task.examples.source?.url);
    return task.solved || !!(problem && task.examples.acceptedAccounts?.includes(cfLink.account(problem)));
  }
  function taskStatus(task: ContestTask | null) {
    const source = task ? task.examples.source : currentTask().source;
    const submission = codeforces.latestSubmission(source?.url);
    if (submission && verdictTone(submission) === "success")
      return { label: "Принято", tone: "success", symbol: "✓" };
    if (task && taskSolved(task)) return { label: "Решено", tone: "success", symbol: "✓" };
    if (submission) {
      const tone = verdictTone(submission);
      return { label: verdictLabel(submission), tone, symbol: tone === "danger" ? "×" : tone === "warning" ? "…" : "" };
    }
    if (task && hasTaskWork(task)) return { label: "В работе", tone: "progress", symbol: "•" };
    return { label: source ? "Без посылок" : task ? "Не начата" : "", tone: "neutral", symbol: "" };
  }
  function pageState() {
    const key = opened!.root;
    let state = pageStates.get(key);
    if (!state) {
      state = { scroll: 0, onlyUnsolved: false };
      pageStates.set(key, state);
    }
    return state;
  }
  function rememberTaskPage() {
    if (screen === "tasks" && opened && !pageRestoring)
      pageState().scroll = $("contest-screen").scrollTop;
  }
  function roundKey(source: ProblemSource) {
    const cf = codeforcesProblem(source.url);
    return cf ? cf.scope
      : JSON.stringify([new URL(source.url).hostname, source.group]);
  }
  function importedSources() {
    return opened?.contest.tasks.flatMap(task => task.examples.source ?? []) ?? [];
  }
  function activeRound() {
    if (screen === "contests") return null;
    const source = screen === "tasks" ? contestTask()?.examples.source : currentTask().source;
    const problem = codeforcesProblem(source?.url);
    if (problem || !opened) return problem;
    for (const imported of importedSources()) {
      const round = codeforcesProblem(imported.url);
      if (round) return round;
    }
    return null;
  }
  function watchedRound() {
    if (trainingActive()) return null;
    return (!historyPanel.hidden && codeforces.historyProblem) || activeRound();
  }
  function roundLabel(problem: CodeforcesProblem) {
    if (problem.site === "atcoder") return problem.contest.toUpperCase();
    const route = new URL(problem.scope).pathname.split("/");
    return problem.group ? `Группа ${route[2]} · ${problem.contest}`
      : `${route[1] === "gym" ? "Gym" : "Раунд"} ${problem.contest}`;
  }
  const cachedMaterials = new Map<string, { saved: number; total: number } | null>();
  let materialsJob: { root: string; status: string } | undefined;
  let materialsNotice: { root: string; status: string } | undefined;

  function statementMedia(source: ProblemSource) {
    const url = codeforcesProblem(source.url)?.url;
    return url && cachedMaterials.has(url) ? cachedMaterials.get(url) : source.statementMedia;
  }

  function missingMaterials(sources: ProblemSource[]) {
    return [...new Set(sources.flatMap(source => {
      const url = codeforcesProblem(source.url)?.url;
      const media = statementMedia(source);
      return url && (!media || media.saved < media.total) ? [url] : [];
    }))];
  }

  async function loadMaterialsStatus(urls: string[], root: string) {
    if (!urls.length) return;
    const { rows } = await cfLink.materialsStatus(urls);
    if (opened?.root !== root || disposed) return;
    for (const url of urls) cachedMaterials.set(url, null);
    for (const row of rows) cachedMaterials.set(row.url, row);
    renderContestImport();
  }

  async function refreshMissingMaterials() {
    if (!opened || materialsJob) return;
    const { root } = opened;
    const sources = importedSources();
    const urls = missingMaterials(sources);
    if (!urls.length) return;
    const job = { root, status: "Передаём запрос в браузер…" };
    materialsNotice = undefined;
    materialsJob = job;
    renderContestImport();
    try {
      await cfLink.importMaterials(urls, outcome => {
        if (disposed) return;
        materialsJob = undefined;
        materialsNotice = { root, status: outcome.message ?? "Догрузка завершена." };
        renderContestImport();
        void track(async () => {
          await loadMaterialsStatus(urls, root);
          if (opened?.root === root) codeforces.imported(urls);
        }).catch(fail);
      }, (saved, total) => {
        job.status = `Сохранено условий: ${saved} из ${total}…`;
        renderContestImport();
      });
    } catch (error) {
      materialsJob = undefined;
      materialsNotice = { root, status: readableError(error) };
      renderContestImport();
    }
  }
  type RoundTiming = { start: number; duration: number };
  const roundTimings = new Map<string, { expires: number; timing?: RoundTiming }>();
  const virtualStarts = new Map<string, number>();
  let roundRequest = 0;
  const roundDialog = $<HTMLDialogElement>("round-dialog");
  const monitor = new CodeforcesMonitor(bridge, root, fail,
    (round, request, signal) => cfLink.readMonitor(round, request, signal), () => cfLink.openConnection(), () => closeMonitor());
  workArea.register("monitor", $("monitor-tool"));
  function openMonitor(docked: boolean, activate = true, useActiveRound = false) {
    if (trainingActive() || (docked && screen !== "editor")) return;
    const active = activeRound();
    const round = active?.site ? null : active;
    monitor.open(round, round ? cfLink.account(round) : "",
      docked ? "Закрыть" : screen === "editor" ? "К редактору" : screen === "tasks" ? "К задачам" : "На главную",
      docked ? "panel" : "screen", useActiveRound);
    monitor.setPanelAvailable(screen === "editor");
    renderRoundClock();
    if (docked && activate) {
      workArea.show("monitor", "Монитор");
      monitor.focus();
    } else if (docked) {
      monitor.setDockActive(false);
      root.querySelector<HTMLElement>("#contest-monitor:not([hidden]), #contest-round-clock:not([hidden])")?.focus({ preventScroll: true });
    }
    renderRunActions();
  }
  function closeMonitor() {
    if (monitor.fullscreen && screen === "editor" && workArea.items().has("@monitor") && monitor.belongsTo(activeRound())) {
      openMonitor(true, workArea.selected("monitor"));
    } else {
      monitor.close(true, renderRoundClock);
      workArea.close("monitor");
      renderRunActions();
    }
  }
  type CatalogProblem = { url: string; name: string; rating: number | null; tags: string[] };
  let judgeProblems: CatalogProblem[] = [];
  let judgeCatalogLoad: Promise<CatalogProblem[]> | undefined;
  const judgeCatalog = $<HTMLDialogElement>("judge-catalog-dialog");
  function renderJudgeCatalog() {
    const list = $("judge-catalog-list");
    const query = normalizeSearch(input("judge-catalog-query").value);
    const rating = Number(input("judge-catalog-rating").value);
    const tag = normalizeSearch(input("judge-catalog-tag").value);
    const queued = new Set(session.settings.solve_later);
    const solved = new Set(opened?.contest.tasks.filter(taskSolved).map(task => task.examples.source?.url));
    const onlyQueued = input("judge-catalog-queued").checked, unsolved = input("judge-catalog-unsolved").checked;
    const rows = judgeProblems.filter(row => (!query || normalizeSearch(row.name).includes(query)) &&
      (!rating || (row.rating ?? 0) >= rating) && (!tag || row.tags.some(value => normalizeSearch(value).includes(tag))) &&
      (!onlyQueued || queued.has(row.url)) && (!unsolved || !solved.has(row.url)));
    text($("judge-catalog-status"), rows.length > 150 ? `Первые 150 из ${rows.length}. Уточните фильтры.`
      : rows.length ? `Найдено ${rows.length}` : "Подходящих задач нет.");
    keyedChildren(list, rows.slice(0, 150), row => row.url, () => element("li", ""), (item, row) => {
      item.replaceChildren(element("span", row.rating ? `${row.name} · ${row.rating}` : row.name));
      const saved = queued.has(row.url);
      const save = element("button", saved ? "Убрать из очереди" : "Решить позже", "text-button");
      save.onclick = () => {
        if (queued.size >= 1024 && !saved) { message("В очереди уже 1024 задачи."); return; }
        session.settings.solve_later = saved ? [...queued].filter(url => url !== row.url) : [row.url, ...queued];
        epoch++;
        needsPersist = true;
        renderJudgeCatalog();
      };
      const open = element("button", "Импорт…", "text-button");
      open.onclick = () => { void track(async () => {
        judgeCatalog.close();
        await openImport();
        input("import-link").value = row.url;
        $("import-link-form").dispatchEvent(new Event("submit", { cancelable: true }));
      }).catch(fail); };
      item.append(save, open);
    });
  }
  async function openJudgeCatalog() {
    if (trainingActive()) { message("Каталог доступен после окончания офлайн-тренировки."); return; }
    showDialog(judgeCatalog);
    if (judgeProblems.length) { renderJudgeCatalog(); return; }
    text($("judge-catalog-status"), "Загружаем каталог…");
    try {
      judgeCatalogLoad ??= bridge.invoke<CatalogProblem[]>("codeforces_catalog");
      judgeProblems = await judgeCatalogLoad;
      if (judgeCatalog.open) renderJudgeCatalog();
    } catch (error) {
      if (judgeCatalog.open) text($("judge-catalog-status"), readableError(error));
    } finally { judgeCatalogLoad = undefined; }
  }
  const trainingActive = () => !!opened?.contest.training && Date.now() < opened.contest.training.deadline;
  function clockLabel(ms: number) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(value => String(value).padStart(2, "0")).join(":");
  }
  function describeRoundClock(problem: CodeforcesProblem | null) {
    const now = Date.now();
    const training = opened?.contest.training;
    if (training && now < training.deadline) {
      const remaining = training.deadline - now;
      return { label: `Тренировка · ${clockLabel(remaining)}`, remaining, action: "training" };
    }
    const timing = problem ? roundTimings.get(problem.scope)?.timing : undefined;
    const virtual = problem ? virtualStarts.get(`${problem.scope}|${cfLink.account(problem)}`) : undefined;
    if (timing) {
      const start = (virtual ?? timing.start) * 1000;
      const end = start + timing.duration * 1000;
      const remaining = now < start ? start - now : Math.max(0, end - now);
      const label = now < start ? `До старта ${clockLabel(remaining)}` :
        virtual ? remaining ? `Codeforces Virtual · ${clockLabel(remaining)}` : "Codeforces Virtual завершён" :
        remaining ? `До конца ${clockLabel(remaining)}` : "Раунд завершён";
      return { label, remaining, action: "round-monitor" };
    }
    return { label: training ? "Тренировка завершена" : "", remaining: 0, action: "round-monitor" };
  }
  function renderRoundClock() {
    if (disposed || closing) return;
    const problem = activeRound();
    const { label, remaining, action } = describeRoundClock(problem);
    const overview = $("round-clock");
    text(overview, screen === "tasks" ? label : "");
    overview.hidden = screen !== "tasks" || !label;
    const clock = $("contest-round-clock");
    clock.hidden = screen !== "editor" || remaining <= 0;
    if (!clock.hidden) {
      clock.dataset.action = action;
      text(clock.lastElementChild as HTMLElement, clockLabel(remaining));
      clock.dataset.tone = remaining <= 300_000 ? "warning" : "neutral";
      clock.title = `${label} · ${action === "training" ? "Открыть тренировку" : "Открыть монитор"}`;
      attribute(clock, "aria-label", clock.title);
      attribute(clock, "aria-controls", action === "training" ? "round-dialog" : "cf-monitor");
    }
    $("contest-monitor").hidden = monitor.fullscreen || trainingActive() || (!clock.hidden && action === "round-monitor") ||
      (screen === "editor" && (!problem || !!problem.site));
    if (trainingActive() || !problem || problem.site || problem.group || !problem.scope.includes("/contest/")) return;
    const existing = roundTimings.get(problem.scope);
    if (existing && existing.expires > Date.now()) return;
    roundTimings.set(problem.scope, { expires: Date.now() + 60_000, timing: existing?.timing });
    void bridge.invoke<RoundTiming>("codeforces_round", { contest: problem.contest, standings: false }).then(timing => {
      if (!timing || !Number.isFinite(timing.start) || timing.start <= 0 ||
          !Number.isFinite(timing.duration) || timing.duration <= 0) return;
      roundTimings.set(problem.scope, { expires: Date.now() + 300_000, timing });
      renderRoundClock();
    }).catch(() => {});
  }
  function renderRoundOverview() {
    const problem = screen === "tasks" ? activeRound() : null;
    const panel = $("round-overview");
    panel.hidden = screen !== "tasks" || (!problem && !opened);
    if (panel.hidden) return;
    $("round-standings").hidden = !problem?.site || trainingActive();
    renderRoundClock();
    const last = opened?.contest.training?.attempts.at(-1);
    const latest = problem && opened?.contest.tasks.map(task => codeforces.latest(task.examples.source?.url)).find(Boolean);
    const attempt = last ? `Последняя попытка · ${last.kind === "local" ? "локальная проверка" : "площадка"} · ${last.verdict}` : latest;
    text($("round-last-attempt"), attempt ?? "");
    $("round-last-attempt").hidden = !attempt;
  }
  function recordTrainingAttempt(taskId: string, kind: "local" | "judge", runId: string, verdict: string) {
    const training = opened?.contest.training;
    if (!training || !opened!.contest.tasks.some(task => task.id === taskId)) return;
    const existing = training.attempts.find(attempt => attempt.kind === kind && attempt.runId === runId);
    if (existing) {
      if (existing.verdict === verdict) return;
      existing.verdict = verdict.slice(0, 64);
    } else {
      const now = Date.now();
      if (now < training.startedAt || now >= training.deadline) return;
      training.attempts.push({ taskId, at: now, kind, runId, verdict: verdict.slice(0, 64) });
      if (training.attempts.length > 1000) training.attempts.shift();
    }
    epoch++;
    needsPersist = true;
    renderRoundOverview();
  }
  function openTrainingPanel() {
    if (!opened) return;
    const problem = activeRound();
    roundRequest++;
    text($("round-dialog-title"), "Тренировка");
    const list = $("round-dialog-list"), site = $<HTMLButtonElement>("round-open-site");
    const status = $("round-dialog-status");
    list.replaceChildren();
    text(status, problem && !problem.site ? "Локальная тренировка работает офлайн. Виртуальное участие Codeforces ещё не подтверждено в IDE."
      : "Локальная тренировка использует сохранённые условия и примеры.");
    $("round-training-form").hidden = trainingActive();
    $("round-check-virtual").hidden = !problem || !!problem.site || problem.group;
    site.hidden = !problem || !!problem.site;
    if (problem && !problem.site) {
      site.textContent = "Проверить участие или зарегистрироваться на Codeforces ↗";
      site.onclick = () => { void bridge.invoke("open_location", { kind: "url", target: problem.scope }).catch(fail); };
    }
    showDialog(roundDialog);
    const training = opened.contest.training;
    if (training) for (const attempt of training.attempts.slice(-100).reverse()) {
      const task = opened.contest.tasks.find(task => task.id === attempt.taskId);
      list.append(element("li", `${task?.label ?? ""} · ${attempt.kind === "local" ? "Локальная проверка" : "Площадка"} · ${attempt.verdict}`));
    }
  }
  async function checkVirtual() {
    const problem = activeRound(), handle = problem && cfLink.account(problem);
    const status = $("round-dialog-status");
    if (!problem || problem.site || !handle) {
      text(status, "Подключите аккаунт Codeforces или укажите ник в настройках подключения.");
      return;
    }
    const request = ++roundRequest;
    text(status, "Проверяем виртуальные посылки аккаунта…");
    try {
      const result = await bridge.invoke<{ start: number | null }>("codeforces_virtual", { contest: problem.contest, handle });
      if (!roundDialog.open || request !== roundRequest || cfLink.account(problem) !== handle) return;
      if (!result.start) {
        text(status, "Виртуальное участие пока не подтверждено по посылкам. Проверьте регистрацию и время старта на сайте.");
        return;
      }
      virtualStarts.set(`${problem.scope}|${handle}`, result.start);
      const timing = roundTimings.get(problem.scope)?.timing;
      text(status, `Старт подтверждён по виртуальной посылке · ${new Date(result.start * 1000).toLocaleString()}${
        timing ? " · До " + new Date((result.start + timing.duration) * 1000).toLocaleTimeString() : ""}`);
      renderRoundOverview();
    } catch (error) {
      if (roundDialog.open && request === roundRequest) text(status, readableError(error));
    }
  }
  function submissionContext() {
    return `${screen}:${exampleContext()}:${currentTask().source?.url ?? ""}`;
  }
  function showCurrentSubmissionHistory() {
    const current = screen === "editor" ? codeforcesProblem(currentTask().source?.url) : null;
    const round = current ?? activeRound();
    if (round && !trainingActive()) openRoundHistory(round, !!current);
  }
  function closeSubmissionHistory(refocus = false) {
    if (historyPanel.hidden) return;
    historyPanel.hidden = true;
    historyAttempts = undefined;
    codeforces.hideHistory();
    $("overview-submissions").hidden = screen !== "tasks" || !activeRound() || trainingActive();
    if (!closing && !disposed) cfLink.watch(watchedRound());
    if (refocus && screen === "editor") {
      workArea.show("tests");
      root.querySelector<HTMLElement>("#work-tab-tests")?.focus();
    } else if (refocus) $("overview-submissions").focus();
  }
  function revealTaskTool(tool: "tests" | "statement") {
    closeBrowsingPanels(root);
    workArea.show(tool);
  }
  function openRoundHistory(problem: CodeforcesProblem, taskOnly = false, refresh = true) {
    if (codeforces.historyProblem?.scope !== problem.scope) historyAttempts = undefined;
    const rounds = new Map<string, CodeforcesProblem>();
    for (const source of importedSources()) {
      const round = codeforcesProblem(source.url);
      if (round && !rounds.has(round.scope)) rounds.set(round.scope, round);
    }
    rounds.set(problem.scope, problem);
    const nav = $("cf-history-rounds");
    nav.hidden = rounds.size < 2;
    keyedChildren(nav, [...rounds.values()], round => round.scope,
      round => element("button", roundLabel(round), "quiet-button"),
      (button, round) => {
        button.onclick = () => openRoundHistory(round);
        attribute(button, "aria-pressed", round.scope === problem.scope);
      });
    historyContext = submissionContext();
    const host = $(screen === "editor" ? "submissions-tool" : "work-body");
    if (historyPanel.parentElement !== host) host.append(historyPanel);
    resetSubmissionAttempts();
    if (refresh || taskOnly) $<HTMLDetailsElement>("cf-attempts").open = false;
    historyPanel.hidden = false;
    $("overview-submissions").hidden = true;
    $("close-cf-history").hidden = screen === "editor";
    $("cf-history-scope").hidden = screen !== "editor" || codeforcesProblem(currentTask().source?.url)?.scope !== problem.scope;
    codeforces.showHistory(problem, taskOnly);
    renderSubmissionHeading(problem);
    cfLink.watch(problem);
    if (refresh) cfLink.refresh(problem);
    void renderSubmissionAttempts(problem);
  }
  function renderSubmissionHeading(problem: CodeforcesProblem) {
    text($("cf-history-title"), codeforces.taskHistory
      ? `Посылки · ${contestTask()?.label ?? problem.index}`
      : `Посылки · ${roundLabel(problem)}`);
    const issue = cfLink.lastSubmissionIssue(problem.url);
    const notice = $("cf-submission-issue");
    text(notice, issue?.text ?? "");
    notice.dataset.tone = issue?.uncertain ? "warning" : "danger";
    notice.hidden = !issue;
  }
  function resetSubmissionAttempts() {
    $("cf-attempt-error").hidden = true;
    $("cf-attempt-alerts").hidden = true;
    $("cf-attempts").hidden = true;
    $("cf-attempt-alerts").replaceChildren();
    $("cf-attempt-list").replaceChildren();
  }
  function submissionTask(url: string) {
    const task = opened?.contest.tasks.find(candidate => codeforcesProblem(candidate.examples.source?.url)?.url === url);
    if (task) return { task, examples: task.examples };
    if (!opened && screen === "editor" && codeforcesProblem(currentTask().source?.url)?.url === url)
      return { task: undefined, examples: currentTask() };
  }
  function submissionDocument(task: ContestTask, file: ContestFile) {
    return contestDocuments.get(file.id) ?? fileDocument(opened!.root, task, file);
  }
  function currentSubmissionSolution(task?: ContestTask) {
    if (!task || (screen === "editor" && currentTask().id === task.id)) return solutionDocument();
    const files = solutionFiles(task);
    const solution = files.find(file => file.id === task.examples.solutionId)
      ?? files.find(file => file.id === task.activeFile) ?? files[0];
    return solution && submissionDocument(task, solution);
  }
  async function readSubmissionSnapshot(problem: CodeforcesProblem, row: SubmissionAttempt) {
    const context = historyContext;
    const attempt = await cfLink.attempt(row.id);
    if (disposed || closing || historyPanel.hidden || historyContext !== context ||
        codeforces.historyProblem?.scope !== problem.scope) return;
    const source = codeforcesProblem(attempt.url);
    if (attempt.id !== row.id || attempt.submissionId !== row.submissionId ||
        attempt.language !== row.language || source?.scope !== problem.scope ||
        source.url !== codeforcesProblem(row.url)?.url)
      throw Error("Снимок больше не соответствует посылке. Обновите список.");
    return { attempt, url: source.url };
  }
  async function runSubmissionSnapshot(problem: CodeforcesProblem, row: SubmissionAttempt) {
    if (submissionReplay?.pending || completionBusy() || navigation.active || closing) {
      message("Дождитесь завершения текущей проверки.");
      return;
    }
    const replay: NonNullable<typeof submissionReplay> = { attempt: row.id, pending: true };
    submissionReplay = replay;
    codeforces.renderVerdicts();
    try {
      const snapshot = await readSubmissionSnapshot(problem, row);
      if (!snapshot) return;
      const { attempt, url } = snapshot;
      const target = submissionTask(url);
      if (!target || target.examples.outputOnly || target.examples.source?.interactive) return;
      if (completionBusy() || navigation.active) {
        message("Дождитесь завершения текущей проверки.");
        return;
      }
      const { task, examples } = target;
      const document = newDocument(attempt.language, false, examples.id);
      document.text = attempt.source;
      const helper = (name: RegExp) => {
        const file = task?.files.find(file => name.test(file.name));
        return task && file ? submissionDocument(task, file) : undefined;
      };
      const checker = helper(/^check\.cpp$/i);
      const scorer = helper(/^scorer\.(cpp|py)$/i);
      await runs.run("all", {
        document, task: structuredClone(examples),
        checker: checker?.text.trim() ? { ...checker } : undefined,
        scorer: scorer ? { ...scorer } : undefined,
        changed(record) {
          replay.record = record;
          if (!disposed) codeforces.renderVerdicts();
        },
      });
    } finally {
      replay.pending = false;
      if (!disposed) codeforces.renderVerdicts();
    }
  }
  function matchingSnapshot(row: Submission, problem: CodeforcesProblem, account: string) {
    const attempt = historyAttempts?.byId.get(row.id);
    if (!attempt || attempt.state === "unknown") return undefined;
    const source = codeforcesProblem(attempt.url);
    return source?.scope === problem.scope && source.index.toUpperCase() === row.index.toUpperCase() &&
      (!attempt.account || attempt.account.toLowerCase() === account.toLowerCase()) ? attempt : undefined;
  }
  function renderSubmissionRowTools(container: HTMLElement, row: Submission, problem: CodeforcesProblem, account: string) {
    const attempt = matchingSnapshot(row, problem, account);
    if (attempt) renderSnapshotTools(container, attempt, problem);
    else container.hidden = true;
  }
  function renderSnapshotTools(container: HTMLElement, attempt: SubmissionAttempt, problem: CodeforcesProblem) {
    const target = submissionTask(codeforcesProblem(attempt.url)?.url ?? "");
    const label = attempt.submissionId ? `Посылка #${attempt.submissionId}` : "Снимок отправки";
    if (!container.firstElementChild) {
      const actions = element("div", "", "cf-row-actions");
      const run = element("button", "Проверить локально", "text-button");
      run.dataset.snapshotRun = "";
      actions.append(element("button", "Сравнить", "text-button"), run,
        element("button", "Код", "text-button"), element("button", "Копия в файл", "text-button"));
      const report = element("section", "", "cf-row-report");
      const status = element("p", "", "field-help");
      status.setAttribute("role", "status");
      report.append(status, element("ol", ""));
      container.append(actions, report);
    }
    const [actions, report] = Array.from(container.children) as HTMLElement[];
    const [compare, run, view, restore] = Array.from(actions.children) as HTMLButtonElement[];
    const [status, results] = Array.from(report.children) as HTMLElement[];
    compare.hidden = !target || !currentSubmissionSolution(target.task);
    compare.title = `Сравнить с текущим кодом · ${label}`;
    compare.onclick = () => { void track(async () => {
      const snapshot = await readSubmissionSnapshot(problem, attempt);
      if (!snapshot) return;
      const local = submissionTask(snapshot.url);
      const current = local && currentSubmissionSolution(local.task);
      if (current) openReadOnlyText(`${label} · ${current.name}`, snapshot.attempt.source, current.text);
    }).catch(fail); };
    view.onclick = () => { void track(async () => {
      const snapshot = await readSubmissionSnapshot(problem, attempt);
      if (snapshot) openReadOnlyText(label, snapshot.attempt.source);
    }).catch(fail); };
    restore.hidden = !target?.task;
    restore.title = "Открыть копию сохранённого кода в новой вкладке";
    restore.onclick = () => { void track(async () => {
      const snapshot = await readSubmissionSnapshot(problem, attempt);
      const task = snapshot && submissionTask(snapshot.url)?.task;
      if (!snapshot || !task) return;
      const ext = attempt.language === "cpp" ? "cpp" : "py";
      const stem = `submission-${attempt.submissionId ?? attempt.createdAt}`;
      let name = `${stem}.${ext}`, copy = 1;
      while (task.files.some(file => file.name.toLowerCase() === name.toLowerCase())) name = `${stem}-${++copy}.${ext}`;
      closeSubmissionHistory(screen === "editor");
      await customFile(name, snapshot.attempt.source, false, task.id);
    }).catch(fail); };
    const replay = submissionReplay?.attempt === attempt.id ? submissionReplay : undefined;
    const record = replay?.record;
    run.hidden = !target || !!target.examples.outputOnly || !!target.examples.source?.interactive;
    run.disabled = !!replay?.pending;
    run.title = `Запустить на локальных тестах · ${label}`;
    text(run, replay?.pending ? record ? "Выполняется…" : "Подготовка…" : record ? "Повторить проверку" : "Проверить локально");
    run.onclick = () => { void track(() => runSubmissionSnapshot(problem, attempt)).catch(fail); };
    container.hidden = false;
    report.hidden = !record;
    if (!record) return;
    const verdicts = record.executingTests.map(test => record.rows.get(test.id)?.verdict
      ?? (record.cancelled ? "cancelled" : record.complete ? "not_run" : "pending"));
    text(status, record.complete
      ? record.rows.size ? testSummary(verdicts) : record.cancelled ? "Проверка остановлена." : "Не удалось выполнить проверку."
      : record.phase);
    keyedChildren(results, record.executingTests.filter(test => record.rows.has(test.id)), test => test.id, () => {
      const item = element("li", "");
      const details = element("details", "");
      details.append(element("summary", "Подробности"), element("pre", ""));
      item.append(element("span", ""), details);
      return item;
    }, (item, test) => {
      const result = record.rows.get(test.id)!;
      const [label, details] = Array.from(item.children) as HTMLElement[];
      const number = record.tests.findIndex(candidate => candidate.id === test.id) + 1;
      text(label, `Тест ${number} · ${testStates[result.verdict]?.label ?? result.verdict}`);
      label.className = "status-label";
      label.dataset.tone = testTone(result.verdict);
      const detail = result.first_difference || result.stderr;
      details.hidden = !detail;
      text(details.lastElementChild as HTMLElement, detail ? detail.slice(0, 4000) : "");
    });
  }
  function renderLocalSubmissionAttempts(problem: CodeforcesProblem, remote: readonly Submission[], account: string) {
    const details = $("cf-attempts"), list = $("cf-attempt-list"), alerts = $("cf-attempt-alerts");
    const linked = new Set(remote.map(row => matchingSnapshot(row, problem, account)?.id));
    const local = (historyAttempts?.rows ?? []).filter(row => {
      const source = codeforcesProblem(row.url);
      return source?.scope === problem.scope && !linked.has(row.id) &&
        (!codeforces.taskHistory || source.index.toUpperCase() === problem.index.toUpperCase());
    });
    const error = $("cf-attempt-error");
    text(error, historyAttempts?.error ?? "");
    error.hidden = !historyAttempts?.error;
    for (const [parent, uncertain] of [[list, false], [alerts, true]] as const) {
      const rows = local.filter(row => (row.state === "unknown") === uncertain);
      keyedChildren(parent, rows, row => row.id, () => {
        const item = element("li", "", "cf-local-attempt");
        item.append(element("span", "", "cf-row-meta"), element("div", "", "cf-local-tools"));
        if (uncertain) {
          const controls = element("div", "", "cf-row-actions");
          controls.append(element("button", "Сверить посылки", "text-button"),
            element("button", "Разрешить новую отправку…", "text-button"));
          item.append(controls);
        }
        return item;
      }, (item, row) => {
        const [caption, tools, controls] = Array.from(item.children) as HTMLElement[];
        const state = row.submissionId ? `#${row.submissionId} · ${row.verdict ?? "Проверяется"}`
          : row.state === "error" || row.state === "manual" ? "Не отправлено"
          : row.state === "dismissed" ? "Попытка закрыта вручную"
          : row.state === "queued" ? "Ожидает браузер" : "Отправка не подтверждена";
        text(caption, [codeforcesProblem(row.url)?.index, state, row.program ?? languageLabel[row.language], row.account]
          .filter(Boolean).join(" · "));
        renderSnapshotTools(tools, row, problem);
        if (controls) {
          const [check, dismiss] = Array.from(controls.children) as HTMLButtonElement[];
          check.onclick = () => cfLink.refresh(problem, 1, "browser");
          dismiss.onclick = () => {
            if (!dismiss.dataset.confirmed) {
              dismiss.dataset.confirmed = "true";
              text(dismiss, "Подтвердить после сверки");
              return;
            }
            void track(async () => {
              await cfLink.dismissAttempt(row.id);
              await renderSubmissionAttempts(problem);
            }).catch(fail);
          };
        }
      });
    }
    details.hidden = !list.children.length;
    alerts.hidden = !alerts.children.length;
  }
  async function renderSubmissionAttempts(problem: CodeforcesProblem) {
    const request = ++attemptRefresh;
    try {
      const result = await cfLink.attempts(problem);
      if (disposed || request !== attemptRefresh || historyPanel.hidden || codeforces.historyProblem?.scope !== problem.scope) return;
      const byId = new Map<number, SubmissionAttempt>();
      for (const row of result.rows) {
        if (row.submissionId && !byId.has(row.submissionId)) byId.set(row.submissionId, row);
      }
      historyAttempts = { ...result, byId };
      codeforces.renderVerdicts();
    } catch {
      // Older bridge versions can still display remote verdicts.
    }
  }
  function renderContestImport() {
    const incoming = inbox.entries.length;
    text($("home-import"), inbox.error ? "Ошибка импорта…" : incoming ? "Импорт задач · " + incoming : "Импорт задач…");
    const sources = screen === "tasks" ? importedSources() : [];
    const panel = $("contest-import-overview");
    panel.hidden = !sources.length;
    if (panel.hidden) return;
    const keys = new Set(sources.map(roundKey));
    const judges = new Set(sources.flatMap(source => {
      const judge = codeforcesProblem(source.url);
      return judge ? [judgeName(judge)] : [];
    }));
    text($("contest-import-origin"), judges.size ? [...judges].join(" · ") : "Импорт из браузера");
    const expected = Math.max(0, ...sources.map(source => source.roundSize ?? 0));
    const media = sources.flatMap(source => statementMedia(source) ?? []);
    const totals = media.reduce((sum, item) => ({ saved: sum.saved + item.saved, total: sum.total + item.total }), { saved: 0, total: 0 });
    text($("contest-import-summary"), [
      keys.size === 1 && expected > sources.length ? "Получено задач: " + sources.length + " из " + expected : "",
      media.length ? `Условия офлайн: ${media.length}` : "",
      totals.total ? `Иллюстрации: ${totals.saved} из ${totals.total}` : "",
    ].filter(Boolean).join(" · "));
    const missing = missingMaterials(sources).length;
    const refresh = $<HTMLButtonElement>("refresh-missing-materials");
    refresh.hidden = !missing;
    refresh.disabled = !!materialsJob;
    text(refresh, `Загрузить недостающее · ${missing}`);
    const status = materialsJob?.root === opened?.root ? materialsJob?.status
      : materialsNotice?.root === opened?.root ? materialsNotice?.status : undefined;
    $("contest-materials-progress").hidden = !status;
    if (status) text($("contest-materials-progress"), status);
  }
  async function openContestStatement(taskId: string) {
    const task = opened?.contest.tasks.find(item => item.id === taskId);
    const source = codeforcesProblem(task?.examples.source?.url);
    if (!task || !source) return;
    const dialog = $<HTMLDialogElement>("contest-statement-dialog");
    const body = $("contest-statement-body"), status = $("contest-statement-status");
    const request = ++contestStatementRequest;
    $("solve-from-statement").dataset.taskId = task.id;
    text($("solve-from-statement"), `${solutionFiles(task).length ? "Продолжить" : "Решать"} ${task.label}`);
    text($("contest-statement-title"), `Условие · ${task.label}`);
    body.replaceChildren();
    text(status, "Загружаем условие…");
    if (!dialog.open) showDialog(dialog);
    try {
      const statement = await bridge.invoke<Parameters<typeof renderCodeforcesStatement>[0]>("codeforces_statement", { url: source.url });
      const rendered = await renderCodeforcesStatement(statement, source.url);
      if (!dialog.open || request !== contestStatementRequest) return;
      text(status, "");
      body.replaceChildren(rendered);
      body.parentElement!.scrollTop = 0;
    } catch (error) {
      if (dialog.open && request === contestStatementRequest) text(status, readableError(error));
    }
  }
  function nextUnsolved() {
    const tasks = opened?.contest.tasks ?? [];
    const start = tasks.findIndex(task => task.id === opened?.contest.activeTask) + 1;
    return [...tasks.slice(start), ...tasks.slice(0, start)].find(task => !taskSolved(task));
  }
  function renderTaskRows() {
    if (!opened) return;
    const state = pageState(), content = $("contest-content");
    const focused = document.activeElement?.closest<HTMLElement>("[data-row]");
    const buttonIndex = focused ? Array.from(focused.querySelectorAll("button")).indexOf(document.activeElement as HTMLButtonElement) : -1;
    content.className = "task-list";
    content.replaceChildren();
    const tasks = opened.contest.tasks;
    const solvedCount = tasks.filter(taskSolved).length;
    text($("contest-solved-count"), `Решено ${solvedCount} из ${tasks.length}`);
    const progress = $<HTMLProgressElement>("contest-progress");
    $("contest-solved-count").dataset.tone = solvedCount ? "success" : "neutral";
    progress.max = tasks.length;
    progress.value = solvedCount;
    const last = tasks.find(task => task.id === opened?.contest.activeTask && solutionFiles(task).length);
    const resume = $("contest-resume");
    resume.hidden = !last;
    resume.dataset.task = last?.id ?? "";
    text(resume, last ? `Продолжить · ${last.label}` : "");
    const next = nextUnsolved();
    const nextButton = $("next-unsolved");
    nextButton.hidden = !next;
    nextButton.dataset.task = next?.id ?? "";
    text(nextButton, next ? `Следующая · ${next.label}` : "");
    nextButton.title = "Перейти к следующей нерешённой задаче";
    $("filter-unsolved").setAttribute(
      "aria-pressed",
      String(state.onlyUnsolved),
    );
    for (const task of tasks.filter(
      (t) =>
        (!state.onlyUnsolved || !taskSolved(t)) &&
        (!taskQuery ||
          normalizeSearch(`${t.label} ${t.examples.name} ${t.examples.note ?? ""}`).includes(taskQuery)),
    )) {
      const row = document.createElement("div");
      row.className = "task-row";
      row.dataset.row = task.id;
      const status = taskStatus(task);
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", `Задача ${task.label}`);
      row.classList.toggle("last-task", task.id === opened.contest.activeTask);
      const letter = element("button", "", "task-letter");
      const letterBadge = element("span", task.label, "task-letter-badge");
      letterBadge.dataset.tone = status.tone;
      letter.append(letterBadge);
      letter.dataset.task = task.id;
      letter.title = `Открыть последний файл задачи ${task.label}`;
      if (task.examples.name) {
        const prefixed = task.examples.name.match(
          /^([A-Z]{1,3}[0-9]{0,2})\s*[.\-:]\s*(.*)$/i,
        );
        const name =
          prefixed?.[1].toUpperCase() === task.label
            ? prefixed[2]
            : task.examples.name;
        letter.append(element("span", name, "task-name"));
        letter.title = task.examples.source?.title ?? task.examples.name;
      } else {
        const solutions = solutionFiles(task);
        const solution = solutions.find(file => file.id === task.activeFile) ?? solutions[0];
        if (solution) letter.append(element("span", solution.name, "task-name"));
      }
      const problem = task.examples.source;
      const cf = codeforcesProblem(problem?.url);
      const badge = element("span", status.label, "cf-task-verdict status-label");
      badge.dataset.tone = status.tone;
      badge.title = status.label;
      letter.append(badge);
      row.append(letter);
      const tools = element("div", "", "task-row-tools");
      if (cf) {
        const read = element("button", "Условие", "text-button task-read-statement");
        read.dataset.taskStatement = task.id;
        read.setAttribute("aria-label", "Условие задачи " + task.label);
        tools.append(read);
      }
      const note = element("button", "", "icon-button row-note");
      note.innerHTML = icon("file", 15);
      note.dataset.taskNote = task.id;
      note.title = `Заметка задачи ${task.label}`;
      attribute(note, "aria-label", note.title);
      tools.append(note);
      row.append(tools);
      const solved = element(
        "button",
        taskSolved(task) ? "✓" : "○",
        "icon-button row-solved",
      );
      solved.dataset.rowSolved = task.id;
      solved.dataset.tone = taskSolved(task) ? "success" : "neutral";
      solved.setAttribute("aria-pressed", String(task.solved));
      solved.setAttribute(
        "aria-label",
        `${task.label}: ${task.solved ? "снять отметку" : "отметить решённой"}`,
      );
      tools.append(solved);
      const more = element("button", "", "icon-button row-more");
      more.innerHTML = icon("folder", 16);
      more.setAttribute("aria-haspopup", "dialog");
      more.dataset.rowMore = task.id;
      more.title = `Файлы задачи ${task.label}`;
      more.setAttribute("aria-label", more.title);
      tools.append(more);
      content.append(row);
    }
    if (!content.querySelector("[data-row]")) {
      const empty = element(
        "p",
        taskQuery ? "Задача не найдена." : "Все задачи отмечены решёнными.",
        "empty-contests",
      );
      content.append(empty);
      const all = element("button", "Показать все задачи", "text-button");
      all.dataset.action = taskQuery ? "clear-task-filter" : "filter-unsolved";
      if (taskQuery) all.textContent = "Сбросить поиск";
      content.append(all);
    }
    const add = element("button", "+ Задача", "text-button add-task-row");
    add.dataset.action = "add-task";
    content.append(add);
    if (focused && buttonIndex >= 0) {
      const current = Array.from(content.querySelectorAll<HTMLElement>("[data-row]")).find(row => row.dataset.row === focused.dataset.row);
      current?.querySelectorAll("button")[buttonIndex]?.focus({ preventScroll: true });
    }
    cancelAnimationFrame(pageFrame);
    const expectedRoot = opened.root;
    pageRestoring = true;
    const scroll = state.scroll;
    pageFrame = requestAnimationFrame(() => {
      if (!disposed && opened?.root === expectedRoot && screen === "tasks")
        $("contest-screen").scrollTop = scroll;
      pageRestoring = false;
    });
  }
  function receiveCodeforcesHistory(result: HistoryPage) {
    if (disposed || closing) return;
    codeforces.receiveHistory(result);
    if (!historyPanel.hidden && codeforces.historyProblem?.scope === result.problem.scope)
      void renderSubmissionAttempts(result.problem);
    const accepted = new Set(result.rows.filter(acceptedSubmission).map(row => row.index.toUpperCase()));
    const account = result.account.toLowerCase();
    let changed = false;
    for (const task of opened?.contest.tasks ?? []) {
      const problem = codeforcesProblem(task.examples.source?.url);
      if (problem?.scope === result.problem.scope) {
        for (const row of result.rows.filter(row => row.index.toUpperCase() === problem.index.toUpperCase()))
          if (opened?.contest.training?.attempts.some(attempt => attempt.kind === "judge" && attempt.runId === `s-${row.id}`))
            recordTrainingAttempt(task.id, "judge", `s-${row.id}`, row.verdict ?? "TESTING");
      }
      if (problem?.scope === result.problem.scope && accepted.has(problem.index.toUpperCase()) &&
          /^[a-z0-9_-]{1,40}$/.test(account) && !task.examples.acceptedAccounts?.includes(account)) {
        task.examples.acceptedAccounts = [account, ...(task.examples.acceptedAccounts ?? [])].slice(0, 24);
        changed = true;
      }
    }
    if (changed) {
      epoch++;
      needsPersist = true;
    }
    if (screen === "tasks") {
      rememberTaskPage();
      renderTaskRows();
    }
    renderContestNav();
  }
  let noteTarget: { root: string; task: string } | undefined;
  function fillTaskNote(task: ContestTask) {
    text($("task-note-title"), `Заметка · ${task.label}`);
    const field = $<HTMLTextAreaElement>("task-note-text");
    if (field.value !== (task.examples.note ?? "")) field.value = task.examples.note ?? "";
  }
  function renderStatementNotes() {
    const task = contestTask();
    const notes = $("statement-notes"), source = currentTask().source;
    notes.hidden = !task;
    $("external-statement").hidden = !source || !!codeforcesProblem(source.url);
    if (screen !== "editor" || !task || !workArea.selected("statement")) return;
    const form = $("task-note-form"), host = $("statement-note-content");
    if (form.parentElement !== host) host.append(form);
    const details = $<HTMLDetailsElement>("statement-note");
    if (details.dataset.task !== exampleContext()) {
      details.dataset.task = exampleContext();
      details.open = !source;
    }
    noteTarget = undefined;
    fillTaskNote(task);
  }
  function openTaskNote(taskId: string) {
    const task = opened?.contest.tasks.find(item => item.id === taskId);
    if (!opened || !task) return;
    const form = $("task-note-form");
    const dialog = $<HTMLDialogElement>("task-note-dialog");
    const docked = screen === "editor" && task.id === contestTask()?.id;
    const host = docked ? $("statement-note-content") : dialog;
    if (form.parentElement !== host) host.append(form);
    fillTaskNote(task);
    if (docked) {
      noteTarget = undefined;
      closeBrowsingPanels(root);
      workArea.show("statement");
      renderStatementNotes();
      $<HTMLDetailsElement>("statement-note").open = true;
      $("task-note-text").focus();
    } else {
      noteTarget = { root: opened.root, task: task.id };
      showDialog(dialog);
    }
  }
  async function markTask(taskId: string) {
    if (!opened) return;
    const previousRows = Array.from(
      $("contest-content").querySelectorAll<HTMLElement>("[data-row]"),
    );
    const previousIndex = previousRows.findIndex(
      (row) => row.dataset.row === taskId,
    );
    await navigation.travel(async () => {
      rememberTaskPage();
      const task = opened!.contest.tasks.find((t) => t.id === taskId);
      if (!task) return;
      task.solved = !task.solved;
      epoch++;
      needsPersist = true;
      await persist();
      renderContestScreen();
      if (menuTaskId === task.id && ($<HTMLDialogElement>("task-files-dialog").open || workArea.selected("task-files")))
        fillTaskFiles(task);
      if (screen === "tasks") {
        const content = $("contest-content"),
          rows = Array.from(
            content.querySelectorAll<HTMLElement>("[data-row]"),
          );
        (
          content.querySelector<HTMLElement>(`[data-row-solved="${taskId}"]`) ??
          rows[
            Math.max(0, Math.min(previousIndex, rows.length - 1))
          ]?.querySelector<HTMLElement>("[data-row-solved]") ??
          content.querySelector<HTMLElement>("button")
        )?.focus({ preventScroll: true });
      }
    });
  }
  function taskFiles(taskId: string) {
    const task = opened?.contest.tasks.find((t) => t.id === taskId);
    if (!task) return;
    const content = $("task-files-content");
    const dialog = $<HTMLDialogElement>("task-files-dialog");
    const docked = screen === "editor" && task.id === contestTask()?.id;
    const host = docked ? $("task-files-tool") : dialog;
    if (content.parentElement !== host) host.append(content);
    fillTaskFiles(task);
    if (docked) {
      closeBrowsingPanels(root);
      workArea.show("task-files", "Файлы");
    } else showDialog(dialog);
  }
  function fillTaskFiles(task: ContestTask) {
    menuTaskId = task.id;
    text($("task-files-title"), `Задача ${task.label}`);
    const source = task.examples.source;
    const media = source && statementMedia(source);
    const examples = source && task.examples.tests.filter(test => test.category === "sample").length;
    const materials = [examples ? `Примеры из условия: ${examples}` : "",
      media?.total ? `Иллюстрации офлайн: ${media.saved}/${media.total}` : "",
      source?.interactive ? "Интерактивная задача" : ""].filter(Boolean).join(" · ");
    text($("task-materials"), materials);
    $("task-materials").hidden = !materials;
    const list = $("task-extra-files");
    list.replaceChildren();
    for (const language of ["cpp", "python"] as const) {
      const name = language === "cpp" ? "main.cpp" : "main.py";
      if (task.files.some(file => file.name.toLowerCase() === name)) continue;
      const button = element("button", `Создать ${name}`, "extra-file");
      button.dataset.taskLanguage = language;
      button.dataset.taskId = task.id;
      list.append(button);
    }
    for (const file of task.files) {
      const row = element("div", "", "task-file");
      const button = element("button", file.name, "extra-file");
      button.dataset.rowFile = file.id;
      button.dataset.taskId = task.id;
      const isPrimary = task.examples.solutionId === file.id;
      if (isPrimary) button.append(element("span", "Основное", "field-help"));
      const details = element("details", "");
      details.setAttribute("name", "task-file-options");
      const summary = element("summary", "", "icon-button");
      summary.innerHTML = icon("more", 16);
      summary.title = "Действия с файлом " + file.name;
      summary.setAttribute("aria-label", summary.title);
      const actions = element("div", "", "task-file-tools");
      if (!isPrimary && solutionFiles(task).includes(file)) {
        const primary = element("button", "Сделать основным", "text-button");
        primary.onclick = () => { void track(async () => {
          task.examples.solutionId = file.id;
          if (screen === "editor" && contestTask()?.id === task.id) runs.selectDocument(solutionDocument()?.id ?? null);
          changed();
          await persist();
          if (menuTaskId === task.id) fillTaskFiles(task);
        }).catch(fail); };
        actions.append(primary);
      }
      for (const [kind, label] of [["rename", "Переименовать"], ["copy", "Копировать"], ["delete", "Удалить"]] as const) {
        if (kind === "rename" && taskHelper(file.name) === "checker") continue;
        const operation = element("button", label, "text-button");
        operation.onclick = () => openFileOperation(task, file, kind);
        actions.append(operation);
      }
      details.append(summary, actions);
      row.append(button, details);
      list.append(row);
    }
    const deleted = (task.examples as typeof task.examples & { deletedFile?: ContestFile }).deletedFile;
    if (deleted) {
      const restore = element("button", `Вернуть ${deleted.name}`, "text-button");
      restore.onclick = () => openFileOperation(task, deleted, "restore");
      list.append(restore);
    }
    if (!list.children.length)
      list.append(
        element("p", "Дополнительных файлов пока нет.", "empty-contests"),
      );
  }
  type FileOperation = "rename" | "copy" | "delete" | "restore";
  let fileOperation: { root: string; task: string; file: string; kind: FileOperation } | undefined;
  const fileOperationDialog = $<HTMLDialogElement>("task-file-operation");
  function openFileOperation(task: ContestTask, file: ContestFile, kind: FileOperation) {
    if (!opened) return;
    fileOperation = { root: opened.root, task: task.id, file: file.id, kind };
    const needsName = kind === "rename" || kind === "copy";
    const action = { rename: "Переименовать", copy: "Копировать", delete: "Удалить", restore: "Восстановить" }[kind];
    text($("task-file-operation-title"), `${action} ${file.name}`);
    text($("task-file-operation-submit"), action);
    $("task-file-operation-name").hidden = !needsName;
    $("task-file-operation-error").hidden = true;
    input("task-file-name").value = kind === "copy" ? file.name.replace(/(\.[^.]+)$/, "-copy$1") : file.name;
    const role = file.stressRole || taskHelper(file.name);
    const affects = role ? ({ checker: "чекер", generator: "генератор", reference: "эталон", comparator: "компаратор" }[role])
      : task.examples.solutionId === file.id || task.activeFile === file.id ? "решение" : "";
    text($("task-file-operation-info"), kind === "delete"
      ? [affects ? `Файл используется как ${affects}.` : "", "Можно восстановить последний удалённый файл этой задачи."].filter(Boolean).join(" ")
      : "");
    showDialog(fileOperationDialog);
    if (needsName) { input("task-file-name").focus(); input("task-file-name").select(); }
  }
  async function applyFileOperation() {
    const operation = fileOperation;
    if (!operation || opened?.root !== operation.root) return;
    const name = ["copy", "rename"].includes(operation.kind) ? input("task-file-name").value.trim() : null;
    fileOperationDialog.inert = true;
    try {
      await navigation.travel(async () => {
        const result = await bridge.invoke<OpenContest>("contest", {
          action: "file-edit", root: operation.root, fileEdit: { kind: operation.kind, task: operation.task, file: operation.file, name },
        });
        const task = result.contest.tasks.find(task => task.id === operation.task)!;
        const previous = opened!.contest.tasks.find(task => task.id === operation.task)!;
        const wasEditingTask = screen === "editor" && currentTask().id === operation.task;
        const originalDocs = new Map(previous.files.map(file => [file.id, contestDocuments.get(file.id)]));
        const contest = opened!.contest;
        contest.tasks[contest.tasks.indexOf(previous)] = task;
        contest.activeTask = result.contest.activeTask;
        for (const [id, doc] of originalDocs) {
          const file = task.files.find(file => file.id === id);
          if (file && doc) Object.assign(doc, fileDocument(operation.root, task, file));
          else if (!file) {
            editors.get(id)?.destroy();
            editors.delete(id);
            runs.forget(id);
            contestDocuments.delete(id);
          }
        }
        fileOperation = undefined;
        fileOperationDialog.close();
        $<HTMLDialogElement>("task-files-dialog").close();
        if (wasEditingTask && task.activeFile) {
          activateTask(task, undefined, operation.kind !== "delete");
          analyze();
        } else if (wasEditingTask) {
          session = standalone ?? session;
          screen = "tasks";
          renderContestScreen();
        } else renderContestScreen();
      }, true);
    } finally { fileOperationDialog.inert = false; }
  }
  type ContestFileConflict = {
    id: string; label: string; name: string; buffer: string; bufferHash: string;
    disk: string | null; diskHash: string | null;
  };
  const contestConflictDialog = $<HTMLDialogElement>("contest-conflicts");
  let conflictPreview: { root: string; rows: ContestFileConflict[]; choices: Map<string, boolean> } | undefined;
  let conflictApplying = false;

  async function openContestConflicts() {
    const live = failedContestRoot ? null : opened;
    const path = failedContestRoot ?? live?.root;
    if (!path) return;
    syncContest();
    const rows = await bridge.invoke<ContestFileConflict[]>("contest", {
      action: "file-conflicts", root: path, contest: live?.contest ?? null,
    });
    if (live !== (failedContestRoot ? null : opened) || path !== (failedContestRoot ?? opened?.root)) return;
    conflictPreview = { root: path, rows, choices: new Map() };
    const list = $("contest-conflict-list");
    list.replaceChildren();
    $("contest-conflict-error").hidden = true;
    $<HTMLButtonElement>("contest-conflict-submit").disabled = !!rows.length;
    text($("contest-conflict-hint"), rows.length
      ? "Выберите версию каждого файла. Перед сохранением IDE ещё раз проверит изменения на диске."
      : "Текущие файлы совпадают с сохранёнными версиями. Можно продолжить сохранение черновика.");
    for (const row of rows) {
      const item = element("details", "", "contest-conflict-file");
      const summary = element("summary", "");
      const decision = element("span", "Выберите версию", "field-help");
      summary.append(element("strong", row.label + "/" + row.name), decision);
      const sides = element("div", "", "contest-conflict-sides");
      const alternatives = [
        { title: "В редакторе", content: row.buffer, label: row.disk === null ? "Восстановить файл" : "Сохранить буфер" },
        { title: "На диске", content: row.disk, label: row.disk === null ? "Принять удаление" : "Взять с диска" },
      ];
      const buttons: HTMLButtonElement[] = [];
      for (const [index, option] of alternatives.entries()) {
        const side = element("section", "");
        const button = element("button", option.label, "quiet-button") as HTMLButtonElement;
        button.type = "button";
        button.setAttribute("aria-pressed", "false");
        buttons.push(button);
        button.onclick = () => {
          const preview = conflictPreview;
          if (!preview) return;
          preview.choices.set(row.id, index === 1);
          text(decision, option.label);
          buttons.forEach((candidate, pos) => candidate.setAttribute("aria-pressed", String(index === pos)));
          $<HTMLButtonElement>("contest-conflict-submit").disabled = preview.choices.size !== preview.rows.length;
        };
        const content = element("pre", option.content ?? "Файл удалён", "contest-conflict-code");
        content.tabIndex = 0;
        content.setAttribute("aria-label", option.title + " · " + row.name);
        side.append(element("h3", option.title), content, button);
        sides.append(side);
      }
      item.append(summary, sides);
      list.append(item);
    }
    if (rows.length) list.querySelector("details")!.open = true;
    showDialog(contestConflictDialog);
  }

  async function applyContestConflicts() {
    const preview = conflictPreview;
    if (!preview || conflictApplying || preview.rows.length !== preview.choices.size) return;
    conflictApplying = true;
    contestConflictDialog.inert = true;
    $("contest-conflict-error").hidden = true;
    try {
      await navigation.travel(async () => {
        const live = failedContestRoot ? null : opened;
        if (preview.root !== (failedContestRoot ?? live?.root)) throw Error("Контест уже сменился.");
        syncContest();
        const taskId = live && screen === "editor" ? currentTask().id : null;
        const saved = await bridge.invoke<OpenContest>("contest", {
          action: "resolve-files", root: preview.root, contest: live?.contest ?? null,
          resolutions: preview.rows.map(({ id, diskHash, bufferHash }) => ({
            id, diskHash, bufferHash, useDisk: preview.choices.get(id),
          })),
        });
        contestConflictDialog.close();
        conflictPreview = undefined;
        profileError = "";
        autoBlocked = contestConflict = false;
        if (!live) {
          if (opened) await bridge.invoke("contest", { action: "release", root: opened.root });
          enterOpened(saved);
        } else {
          const files = new Map(saved.contest.tasks.flatMap(task => task.files).map(file => [file.id, file]));
          for (const [id, doc] of contestDocuments) {
            const file = files.get(id);
            const editor = editors.get(id);
            if (!file) {
              editor?.destroy();
              editors.delete(id);
              contestDocuments.delete(id);
              pendingScroll.delete(id);
              runs.forget(id);
              continue;
            }
            if (editor && doc.text !== file.text) replaceSource(editor.view, file.text);
            doc.text = doc.savedText = file.text;
            doc.hash = file.hash;
          }
          opened = saved;
          const task = saved.contest.tasks.find(task => task.id === taskId);
          if (task?.activeFile) activateTask(task);
          else if (taskId) {
            session = standalone ?? session;
            screen = "tasks";
            runs.selectDocument(null);
          }
          needsPersist = false;
          renderContestScreen();
        }
        message("Конфликты разрешены. Копия черновика сохранена.");
      }, true, true);
    } finally {
      conflictApplying = false;
      contestConflictDialog.inert = false;
    }
  }

  async function openRowFile(taskId: string, fileId: string) {
    if (!opened) return;
    await navigation.travel(async () => {
      const task = opened!.contest.tasks.find((t) => t.id === taskId);
      if (!task?.files.some((f) => f.id === fileId)) return;
      rememberTaskPage();
      task.activeFile = fileId;
      activateTask(task, undefined, true);
      await persist();
      $<HTMLDialogElement>("task-files-dialog").close();
    });
  }
  function captureTemplate() {
    const draft = templateRole === "solution" ? templateDraft : stressTemplateDraft?.[templateRole].templates;
    if (templateEditor && draft) {
      const selection = templateEditor.view.state.selection.main;
      draft[templateLanguage] = normalizedTemplate({
        text: templateEditor.view.state.sliceDoc(),
        anchor: selection.anchor,
        head: selection.head,
      });
    }
  }
  function showTemplate(language: Language, role = templateRole) {
    if (templateSaving || !templateDraft || !stressTemplateDraft) return;
    captureTemplate();
    templateRole = role;
    templateLanguage = language;
    templateEditor?.destroy();
    $("template-editor").replaceChildren();
    const doc = newDocument(language);
    seedDocument(doc, (role === "solution" ? templateDraft : stressTemplateDraft[role].templates)[language]);
    templateEditor = new CodeEditor(
      $("template-editor"),
      doc,
      session.settings,
      dark(),
      (text) => {
        doc.text = text;
      },
      () => {},
    );
    root.querySelectorAll<HTMLElement>("[data-template-role]").forEach(button => {
      attribute(button, "aria-selected", String(button.dataset.templateRole === role));
    });
    const setDefault = $<HTMLButtonElement>("template-default");
    setDefault.hidden = role === "solution";
    setDefault.disabled = role === "solution" || stressTemplateDraft[role].language === language;
    text(setDefault, setDefault.disabled ? "Язык по умолчанию" : "Сделать языком по умолчанию");
    root
      .querySelectorAll<HTMLElement>("[data-template-language]")
      .forEach((b) =>
        b.setAttribute(
          "aria-selected",
          String(b.dataset.templateLanguage === language),
        ),
      );
    templateEditor.focus();
  }
  function openTemplates(fromFile = false) {
    if (templateSaving) return;
    if ($<HTMLDialogElement>("templates-dialog").open) return;
    templateDraft = structuredClone(
      session.settings.templates ?? defaultTemplates(),
    );
    stressTemplateDraft = structuredClone(session.settings.stress_templates ?? defaultStressTemplates());
    const helper = screen === "editor" ? activeHelper() : undefined;
    const role = helper === "generator" || helper === "reference" || helper === "comparator" ? helper : "solution";
    const language =
      screen === "editor"
        ? active().language
        : (opened?.contest.language ?? session.lastLanguage);
    if (fromFile) {
      const editor = editors.get(active().id)!;
      const selection = editor.view.state.selection.main;
      const draft = role === "solution" ? templateDraft : stressTemplateDraft[role].templates;
      draft[language] = normalizedTemplate({
        text: editor.view.state.sliceDoc(),
        anchor: selection.anchor,
        head: selection.head,
      });
    }
    templateEditor?.destroy();
    templateEditor = null;
    $("templates-error").hidden = true;
    showDialog($<HTMLDialogElement>("templates-dialog"));
    showTemplate(language, role);
  }
  function destroyTemplateEditor() {
    templateEditor?.destroy();
    templateEditor = null;
    templateDraft = null;
    stressTemplateDraft = null;
  }
  function closeTemplates() {
    if (templateSaving) return;
    $<HTMLDialogElement>("templates-dialog").close();
    destroyTemplateEditor();
    if (screen === "editor") editors.get(active().id)?.focus();
  }
  async function saveTemplates() {
    if (templateSaving || !templateDraft || !stressTemplateDraft) return;
    captureTemplate();
    if (!validTemplates(templateDraft) || !validStressTemplates(stressTemplateDraft))
      throw new Error(
        "Каждый шаблон должен быть до 1 МиБ, с позицией внутри текста.",
      );
    templateSaving = true;
    $<HTMLButtonElement>("save-templates").disabled = true;
    templateEditor!.container.inert = true;
    try {
      await persist(true, false, {
        templates: structuredClone(templateDraft),
        stress_templates: structuredClone(stressTemplateDraft),
      });
      $<HTMLDialogElement>("templates-dialog").close();
      destroyTemplateEditor();
      quiet("Шаблоны сохранены.");
    } finally {
      templateSaving = false;
      $<HTMLButtonElement>("save-templates").disabled = false;
      if (templateEditor) templateEditor.container.inert = false;
    }
  }

  function importFailure(error: unknown) {
    $("import-error").textContent = readableError(error);
    $("import-error").hidden = false;
  }
  async function refreshInbox(notify = false) {
    const request = ++inboxRequest;
    const next = await bridge.invoke<Inbox>("companion", { action: "status" });
    if (disposed || request !== inboxRequest) return;
    if (
      inbox.error &&
      !next.error &&
      $("import-error").textContent === inbox.error
    )
      $("import-error").hidden = true;
    inbox = next;
    text($("inbox-count"), inbox.error ? "!" : String(inbox.entries.length));
    attribute($("inbox-status"), "aria-label", inbox.error ? "Ошибка импорта" : `Импорт из браузера · получено ${inbox.entries.length}`);
    $("inbox-status").title = inbox.error || "Полученные задачи из браузера";
    $("inbox-status").classList.toggle("danger", !!inbox.error);
    $("inbox-status").hidden = screen !== "editor" || (!inbox.error && !inbox.entries.length);
    renderContestImport();
    if ($<HTMLDialogElement>("import-dialog").open) {
      if (!importSaving) renderImport();
    } else if (notify) $("inbox-status").setAttribute("aria-live", "polite");
  }
  function selectedImport() {
    return batches(inbox.entries).find((b) => b.key === importBatchKey);
  }
  function importBase() {
    const batch = selectedImport();
    if (!batch) throw new Error("Нет полученных задач.");
    if (choice("import-target") === "current") {
      if (!opened) throw new Error("Сначала откройте контест.");
      syncContest();
      return opened.contest;
    }
    if (!importDraft || importDraftKey !== batch.key) {
      importDraft = newContest(
        shorten(batch.group.trim() || "Импортированный контест"),
        session.lastLanguage,
        batch.expected,
      );
      importDraftKey = batch.key;
      input("import-name").value = importDraft.name;
    }
    importDraft.name = input("import-name").value.trim();
    return importDraft;
  }
  function defaultImportTarget(
    batch: ReturnType<typeof batches>[number] | undefined,
  ) {
    if (
      opened &&
      batch?.entries.some((e) =>
        opened!.contest.tasks.some(
          (t) => t.examples.source?.url === e.problem.source.url,
        ),
      )
    )
      return "current";
    if (batch?.expected === 1 && batch.entries.length === 1)
      return "standalone";
    const keys = new Set(importedSources().map(roundKey));
    return opened && (!keys.size || batch?.entries.some(entry => keys.has(roundKey(entry.problem.source))))
      ? "current"
      : "new";
  }
  function renderImport() {
    if (importSaving) return;
    const mapping = $("import-mapping");
    mapping.hidden = true;
    if (inbox.error) importFailure(inbox.error);
    $("import-receiver").textContent = inbox.active
      ? `Приём включён · localhost:${inbox.port}`
      : (inbox.error ?? "Приём выключен");
    input("import-port").disabled = inbox.active;
    if (inbox.active) input("import-port").value = String(inbox.port);
    $("import-toggle").textContent = inbox.active
      ? "Выключить приём"
      : "Включить приём";
    const groups = batches(inbox.entries),
      batchSelect = $<HTMLSelectElement>("import-batch");
    if (!groups.some((g) => g.key === importBatchKey)) {
      importBatchKey = groups[0]?.key ?? "";
      importAssignments.clear();
      mapping.setAttribute("aria-expanded", "false");
    }
    batchSelect.replaceChildren();
    for (const batch of groups) {
      const option = document.createElement("option");
      option.value = batch.key;
      option.textContent = `${batch.group || "Задача"} · ${batch.entries.length}/${batch.expected}`;
      batchSelect.append(option);
    }
    batchSelect.value = importBatchKey;
    batchSelect.hidden = groups.length < 2;
    root.querySelector<HTMLElement>('label[for="import-batch"]')!.hidden =
      groups.length < 2;
    $("import-received").hidden = !groups.length;
    $("import-waiting").hidden = !!groups.length;
    const target = $("import-target");
    const batch = selectedImport();
    if (batch) {
      const statements = batch.entries.filter(entry => entry.hasStatement).length;
      const images = batch.entries.flatMap(entry => entry.problem.source.statementMedia ?? []);
      const media = images.reduce((sum, image) => ({ saved: sum.saved + image.saved, total: sum.total + image.total }), { saved: 0, total: 0 });
      text($("import-progress"), `Получено ${batch.entries.length}/${batch.expected} задач${statements ? ` · с условиями: ${statements}` : ""}${media.total ? ` · иллюстрации: ${media.saved}/${media.total}` : ""}`);
    }
    if (importTargetKey !== importBatchKey) {
      selectChoice(target, defaultImportTarget(batch));
      importTargetKey = importBatchKey;
    }
    const singleOption = choiceInput(target, "standalone")!;
    singleOption.disabled =
      !batch || batch.expected !== 1 || batch.entries.length !== 1;
    if (choiceValue(target) === "standalone" && singleOption.disabled)
      selectChoice(target, defaultImportTarget(batch));
    const current = choiceInput(target, "current")!;
    current.disabled = !opened;
    text(current.parentElement!.querySelector("span")!, opened
      ? `В открытый контест · ${opened.contest.name}`
      : "В открытый контест");
    if (!opened && choiceValue(target) === "current")
      selectChoice(target, defaultImportTarget(batch));
    $("import-new-fields").hidden = choiceValue(target) !== "new";
    $<HTMLButtonElement>("apply-import").disabled = true;
    if (!groups.length) {
      $("import-rows").replaceChildren();
      return;
    }
    try {
      if (choiceValue(target) === "standalone") {
        const plan = planStandalone(standalone ?? session, batch!.entries[0]),
          list = $("import-rows");
        list.replaceChildren();
        list.append(
          element("p", batch!.entries[0].problem.name, "import-problem-name"),
        );
        list.append(
          element(
            "p",
            `Новых примеров: ${plan.row.added}${plan.row.duplicates ? ` · совпало: ${plan.row.duplicates}` : ""}.`,
            "field-help",
          ),
        );
        if (plan.row.warning)
          list.append(element("p", plan.row.warning, "import-warning"));
        $("import-preserve-hint").textContent = plan.same
          ? "Код сохранится; добавятся новые примеры."
          : "Откроется отдельный файл с примерами.";
        $("apply-import").textContent = "Открыть задачу";
        $<HTMLButtonElement>("apply-import").disabled = false;
        return;
      }
      $("import-preserve-hint").textContent =
        "Код сохранится. Файлы создадутся при выборе языка.";
      const base = importBase(),
        contestBatch = selectedImport()!,
        plan = planImport(base, contestBatch.entries, importAssignments);
      const available = base.tasks.filter(task => !task.examples.source);
      const linked = new Set(base.tasks.flatMap(task => task.examples.source?.url ?? []));
      mapping.hidden = !available.length || plan.rows.every(row => linked.has(row.entry.problem.source.url));
      const editingMapping = !mapping.hidden && mapping.getAttribute("aria-expanded") === "true";
      text(mapping, editingMapping ? "Готово" : "Изменить назначение задач");
      const availableIds = new Set(available.map(task => task.id));
      const list = $("import-rows");
      list.replaceChildren();
      for (const row of plan.rows) {
        const line = document.createElement("div");
        line.className = "import-row";
        const caption = document.createElement("div");
        caption.append(
          element("span", row.entry.problem.name, "import-problem-name"),
        );
        const source = row.entry.problem.source;
        const info = [
          `+${row.added} прим.`,
          row.duplicates ? `${row.duplicates} совпад.` : "",
          source.timeLimitMs ? `${source.timeLimitMs / 1000} с` : "",
          source.memoryLimitMb ? `${source.memoryLimitMb} МиБ (справочно)` : "",
          row.entry.hasStatement ? "Условие" : "",
          source.statementMedia?.total ? `Иллюстрации: ${source.statementMedia.saved}/${source.statementMedia.total}` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        caption.append(element("span", info, "field-help"));
        caption.title = source.url;
        if (row.warning)
          caption.append(element("span", row.warning, "import-warning"));
        if (!editingMapping || linked.has(source.url)) {
          line.append(caption, element("span", row.label, "task-letter-badge"));
          list.append(line);
          continue;
        }
        const select = document.createElement("select");
        select.setAttribute("size", "3");
        select.className = "choice-list";
        select.dataset.importEntry = source.url;
        select.setAttribute(
          "aria-label",
          `Буква задачи: ${row.entry.problem.name}`,
        );
        for (const task of available) {
          const option = document.createElement("option");
          option.value = task.id;
          option.textContent =
            task.label + (task.examples.name ? ` · ${task.examples.name}` : "");
          select.append(option);
        }
        const fresh = document.createElement("option");
        fresh.value = "new";
        fresh.textContent = `Добавить новую (${row.label})`;
        select.append(fresh);
        select.value = availableIds.has(row.taskId) ? row.taskId : "new";
        line.append(caption, select);
        list.append(line);
      }
      $("apply-import").textContent =
        `Импортировать ${plan.rows.length} ${plan.rows.length === 1 ? "задачу" : "задач"}`;
      $<HTMLButtonElement>("apply-import").disabled =
        choiceValue(target) === "new" && !base.name.trim();
      if (inbox.error) importFailure(inbox.error);
    } catch (error) {
      importFailure(error);
    }
  }
  async function openImport() {
    if (importSaving) return;
    $("import-error").hidden = true;
    catalog = await bridge.invoke<Catalog>("contest", { action: "catalog" });
    $("import-parent").textContent = catalog.parent;
    $("import-parent").dataset.path = catalog.parent;
    importDraft = null;
    importDraftKey = "";
    importAssignments.clear();
    $("import-mapping").setAttribute("aria-expanded", "false");
    await refreshInbox();
    const groups = batches(inbox.entries);
    const keys = new Set(importedSources().map(roundKey));
    const first = groups.find(group => group.entries.some(entry => keys.has(roundKey(entry.problem.source)))) ?? groups[0];
    importBatchKey = first?.key ?? "";
    choose("import-target", defaultImportTarget(first));
    importTargetKey = importBatchKey;
    input("import-port").value = String(inbox.port);
    $<HTMLDetailsElement>("import-setup").open = !inbox.entries.length;
    showDialog($<HTMLDialogElement>("import-dialog"));
    renderImport();
    if (!inbox.active) {
      try {
        await bridge.invoke("companion", { action: "start", port: inbox.port });
        await refreshInbox();
      } catch (error) {
        importFailure(error);
      }
    }
  }
  function closeImport() {
    if (!importSaving) $<HTMLDialogElement>("import-dialog").close();
  }
  async function toggleImport() {
    $("import-error").hidden = true;
    const port = Number(input("import-port").value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      importFailure("Порт должен быть от 1024 до 65535.");
      return;
    }
    try {
      await bridge.invoke("companion", {
        action: inbox.active ? "stop" : "start",
        port,
      });
      await refreshInbox();
    } catch (error) {
      importFailure(error);
    }
  }
  async function applyImport() {
    if (importSaving) return;
    const batch = selectedImport();
    if (!batch) return;
    const entries = structuredClone(batch.entries),
      target = choice("import-target"),
      expectedRoot = opened?.root;
    importSaving = true;
    $("import-error").hidden = true;
    $("import-dialog").inert = true;
    $<HTMLButtonElement>("apply-import").disabled = true;
    let committed = false;
    try {
      await navigation.travel(async () => {
        if (expectedRoot !== opened?.root)
          throw new Error(
            "Контест изменился во время импорта. Откройте импорт снова.",
          );
        if (target === "standalone") {
          if (entries.length !== 1 || entries[0].problem.batch.size !== 1)
            throw new Error("Для пакета задач выберите контест.");
          const base = structuredClone(standalone ?? session);
          base.settings = structuredClone(session.settings);
          const plan = planStandalone(base, entries[0]);
          if (!plan.same)
            await bridge.invoke("checkpoint_draft", { session: base });
          await bridge.invoke("persist", { session: plan.session });
          const keepEditor =
            !opened && plan.same && active().id === plan.session.activeId;
          try {
            await detachContest();
          } catch (error) {
            await bridge.invoke("persist", {
              session: { ...base, lastView: screen },
            });
            throw error;
          }
          if (keepEditor) {
            session.tasks = plan.session.tasks;
            screen = "editor";
            epoch++;
            showTest();
            renderContestScreen();
          } else replaceSession(plan.session);
          needsPersist = false;
          committed = true;
          await bridge.invoke("companion", {
            action: "ack",
            ids: entries.map((e) => e.id),
          });
          codeforces.imported(entries.filter(entry => entry.hasStatement).map(entry => codeforcesProblem(entry.problem.source.url)?.url ?? ""));
          await refreshInbox();
          $<HTMLDialogElement>("import-dialog").close();
          message(`Задача открыта · новых примеров: ${plan.row.added}.`);
          analyze();
          return;
        }
        const base = target === "current" ? opened!.contest : importDraft!;
        if (target === "new") {
          base.name = input("import-name").value.trim();
          if (!base.name) throw new Error("Укажите название контеста.");
        }
        const plan = planImport(base, entries, importAssignments);
        if (target === "current") {
          const next = await bridge.invoke<OpenContest>("contest", {
            action: "save",
            root: opened!.root,
            contest: plan.contest,
          });
          const before = screen;
          taskQuery = "";
          input("task-filter").value = "";
          opened = next;
          for (const task of next.contest.tasks)
            for (const file of task.files) {
              const doc = contestDocuments.get(file.id);
              if (doc) {
                doc.hash = file.hash;
                doc.savedText = file.text;
              }
            }
          const activeTask = next.contest.tasks.find(
            (t) => t.id === next.contest.activeTask,
          );
          if (activeTask?.activeFile) {
            session = taskSession(
              next,
              activeTask,
              session.settings,
              contestDocuments,
            );
            if (before === "editor") {
              mount();
              showTest();
            }
          }
          needsPersist = false;
          epoch++;
          renderContestScreen();
        } else {
          const next = await bridge.invoke<OpenContest>("contest", {
            action: "create",
            parent: $("import-parent").dataset.path ?? catalog.parent,
            contest: plan.contest,
          });
          const old = opened?.root;
          if (old)
            await bridge.invoke("contest", { action: "release", root: old });
          enterOpened(next);
          choose("import-target", "current");
          importAssignments.clear();
        }
        committed = true;
        importAssignments.clear();
        catalog = await bridge.invoke<Catalog>("contest", {
          action: "catalog",
        });
        await bridge.invoke("companion", {
          action: "ack",
          ids: entries.map((e) => e.id),
        });
        const refreshedUrls = [...new Set(entries.filter(entry => entry.hasStatement)
          .flatMap(entry => codeforcesProblem(entry.problem.source.url)?.url ?? []))];
        if (opened) await loadMaterialsStatus(refreshedUrls, opened.root).catch(() => {});
        codeforces.imported(refreshedUrls);
        await refreshInbox();
        $<HTMLDialogElement>("import-dialog").close();
        message(
          `Импортировано задач: ${plan.rows.length}; новых примеров: ${plan.added}.`,
        );
        analyze();
      }, true);
    } catch (error) {
      importFailure(
        committed
          ? `Импорт сохранён, но входящие не подтверждены. Повторите импорт: одинаковые примеры не добавятся. ${readableError(error)}`
          : error,
      );
    } finally {
      importSaving = false;
      $("import-dialog").inert = false;
      if ($<HTMLDialogElement>("import-dialog").open) renderImport();
    }
  }

  function renderContestScreen() {
    if (session.lastView !== screen) {
      session.lastView = screen;
      epoch++;
      needsPersist = true;
    }
    root.querySelector<HTMLElement>(".workspace")!.hidden = screen !== "editor";
    $("contest-screen").hidden = screen === "editor";
    $("contest-task-toolbar").hidden = screen !== "tasks";
    if (screen !== "tasks") $("contest-resume").hidden = true;
    const atHome = screen === "contests";
    $("home-workspace").hidden = !atHome;
    $("home-return").hidden = !atHome;
    $("home-import").hidden = screen === "editor";
    const content = $("contest-content");
    content.hidden = atHome;
    content.replaceChildren();
    if (atHome) {
      text($("contest-heading"), "Главная");
      const task = contestTask();
      const returningToTasks = !!opened && (workspaceOrigin === "tasks" || !task?.activeFile);
      const file = task?.files.find(file => file.id === task.activeFile) ?? active();
      text($("home-return"), returningToTasks ? "К задачам" : "К редактору");
      text($("home-current-name"), returningToTasks ? opened!.contest.name : file.name);
      const detail = returningToTasks ? opened!.root : opened
        ? [opened.contest.name, task?.label].filter(Boolean).join(" · ")
        : active().path ?? `Черновик · ${languageLabel[file.language]}`;
      text($("home-current-detail"), detail);
      $("home-current-detail").title = detail;
      renderHome();
    } else if (screen === "tasks" && opened) {
      $("contest-heading").textContent = opened.contest.name;
      renderTaskRows();
    }
    renderContestImport();
    renderRoundOverview();
    renderStatus();
  }
  function discardContestEditors() {
    for (const [key, editor] of editors)
      if (contestDocuments.has(key)) {
        pendingScroll.delete(key);
        editor.destroy();
        editors.delete(key);
        runs.forget(key);
      }
    contestDocuments.clear();
    lastSolutions.clear();
  }
  function enterOpened(next: OpenContest) {
    workArea.close("stress");
    const settings = session.settings;
    standalone ??= session;
    discardContestEditors();
    opened = next;
    failedContestRoot = null;
    session = standalone;
    session.settings = settings;
    autoBlocked = contestConflict = false;
    needsPersist = false;
    screen = "tasks";
    runs.selectDocument(null);
    cachedMaterials.clear();
    renderContestScreen();
    const urls = [...new Set(importedSources().flatMap(source => codeforcesProblem(source.url)?.url ?? []))];
    void loadMaterialsStatus(urls, next.root).catch(() => {});
  }
  async function home() {
    await navigation.travel(async () => {
      catalog = await bridge.invoke<Catalog>("contest", { action: "catalog" });
      rememberTaskPage();
      if (screen !== "contests") {
        workspaceOrigin = screen;
        input("home-search").value = "";
      }
      monitor.close(false);
      workArea.close("monitor");
      screen = "contests";
      renderContestScreen();
      $("contest-heading").focus({ preventScroll: true });
    });
  }
  async function resumeWork() {
    if (screen !== "contests") return;
    const task = contestTask();
    if (opened && (workspaceOrigin === "tasks" || !task?.activeFile)) {
      await taskPicker();
      return;
    }
    await navigation.travel(async () => {
      if (task?.activeFile) activateTask(task);
      else {
        screen = "editor";
        mount();
        showTest();
        renderContestScreen();
      }
    });
    if ($("contest-screen").hidden) editors.get(active().id)?.focus();
  }
  async function portableBundle(action: string) {
    const transfer = action.endsWith("settings") ? "settings" : "contest";
    const exporting = action.startsWith("export");
    const choice = await bridge.invoke<Choice | null>("choose_file", {
      kind: exporting ? "bundle-save" : "bundle-open",
      suggested: exporting ? (transfer === "contest" ? "contest.belemde-contest" : "belemde.belemde-settings") : null,
    });
    if (!choice) return;
    if (exporting) {
      if (transfer === "contest" && !opened) return;
      syncContest();
      await bridge.invoke("portable_bundle", { action, path: choice.path, expectedHash: choice.hash,
        ...(transfer === "contest" ? { contest: structuredClone(opened!.contest) } : { settings: session.settings }) });
      quiet("Архив сохранён.");
    } else if (transfer === "settings") {
      const imported = await bridge.invoke<Partial<Settings>>("portable_bundle", { action, path: choice.path });
      const next = { ...session.settings, ...imported };
      if (!validSettings(next)) throw Error("Настройки в архиве повреждены или несовместимы.");
      await persist(true, false, next);
      applyTheme();
      renderStatus();
      analyze();
      quiet("Настройки из архива применены.");
    } else {
      type Summary = { name: string; tasks: number; files: number; tests: number; notes: number; statements: number; images: number };
      const { hash, summary } = await bridge.invoke<{ hash: string; summary: Summary }>(
        "portable_bundle", { action: "preview-contest", path: choice.path });
      archivePreview = { path: choice.path, hash };
      text($("contest-archive-title"), summary.name);
      text($("contest-archive-summary"), `Задач: ${summary.tasks} · Файлов: ${summary.files} · Тестов: ${summary.tests} · Заметок: ${summary.notes} · Условий: ${summary.statements} · Иллюстраций: ${summary.images}`);
      showDialog($<HTMLDialogElement>("contest-archive-dialog"));
    }
  }
  async function importContestArchive() {
    const preview = archivePreview;
    if (!preview) return;
    const parent = await bridge.invoke<string | null>("choose_folder");
    if (!parent || preview !== archivePreview) return;
    await navigation.travel(async () => {
      const next = await bridge.invoke<OpenContest>("portable_bundle", { action: "import-contest",
        path: preview.path, expectedHash: preview.hash, parent });
      if (opened) await bridge.invoke("contest", { action: "release", root: opened.root });
      archivePreview = undefined;
      $<HTMLDialogElement>("contest-archive-dialog").close();
      enterOpened(next);
      catalog = await bridge.invoke<Catalog>("contest", { action: "catalog" });
    }, true);
  }
  async function taskPicker() {
    if (!opened) {
      await home();
      return;
    }
    await navigation.travel(async () => {
      screen = "tasks";
      renderContestScreen();
      const content = $("contest-content");
      (
        content.querySelector<HTMLElement>(".last-task .task-letter") ??
        content.querySelector<HTMLElement>(".task-letter")
      )?.focus({ preventScroll: true });
    });
  }
  function activateTask(task: ContestTask, group?: string, showFile = false) {
    if (!opened) return;
    const switching = screen === "editor" && contestTask()?.id !== task.id;
    const tools = switching ? [...workArea.items()].filter(([, tool]) => workArea.selected(tool.id) &&
      ["submissions", "monitor", "notes", "task-files"].includes(tool.id)) : [];
    opened.contest.activeTask = task.id;
    session = taskSession(opened, task, session.settings, contestDocuments);
    if (!toolFile(active())) lastSolutions.set(task.id, session.activeId);
    screen = "editor";
    mount(group, showFile);
    showTest();
    renderContestScreen();
    const groups = editorGroups(editorLayout.root);
    for (const [key] of tools) {
      if (groups.some(group => group.tabs.includes(key) && !group.tabs.includes(session.activeId)))
        activateWorkspaceTool(key);
    }
    if (workArea.selected("task-files")) fillTaskFiles(task);
    if (workArea.selected("stress")) lab?.taskFilesChanged();
    $("contest-nav")
      .querySelector<HTMLElement>('[aria-current="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const editor = editors.get(active().id);
    if (editor && !editor.container.hidden) editor.focus();
    epoch++;
    needsPersist = true;
    runs.scheduleChecks();
  }
  async function pickTask(taskId: string, language?: Language, fromStatement = false) {
    if (!opened) return;
    let activated = false;
    await navigation.travel(async () => {
      const task = opened!.contest.tasks.find((t) => t.id === taskId);
      if (!task) return;
      rememberTaskPage();
      const solutions = solutionFiles(task);
      if (fromStatement && solutions.length) {
        task.activeFile = [task.examples.solutionId, task.activeFile, lastSolutions.get(task.id)]
          .find(id => solutions.some(file => file.id === id)) ?? solutions[0].id;
      } else if (language || !task.activeFile || !solutions.length) {
        const lang = language ?? opened!.contest.language;
        standardFile(task, lang, templateFor(session.settings, lang));
      }
      activateTask(task, undefined, !!language || fromStatement);
      activated = true;
      const statement = editorGroups(editorLayout.root).find(group => group.tabs.includes("@statement"));
      if (!solutions.length && codeforcesProblem(task.examples.source?.url) && !workArea.layout.collapsed &&
          !workArea.selected("submissions") && !workArea.selected("monitor") && !workArea.selected("task-files") &&
          statement && !statement.tabs.includes(session.activeId)) workArea.show("statement");
      await persist();
      analyze();
    });
    if (activated && screen === "editor" && contestTask()?.id === taskId) {
      const editor = editors.get(active().id);
      if (editor && !editor.container.hidden) editor.focus();
    }
  }
  async function pickFile(fileId: string) {
    selectEditorTab(fileId, true);
  }
  function ensureTaskTool(task: ContestTask, role: "checker" | StressRole, fileId?: string, language?: Language) {
    const solution = solutionDocument();
    const preference = role === "checker" ? undefined : session.settings.stress_templates?.[role];
    const lang = language ?? preference?.language ?? (role === "reference" ? solution?.language : undefined) ?? "cpp";
    const name = role === "checker" ? "check.cpp" : stressFilename(role, lang);
    const selected = fileId ?? (!language && role !== "checker" ? task.stressFiles?.[role] : undefined);
    const file = selected ? task.files.find(item => item.id === selected)
      : task.files.find(item => item.name.toLowerCase() === name) ??
        addFile(task, name, role === "checker" ? undefined :
          (preference ?? defaultStressTemplates()[role]).templates[lang]);
    if (file && role !== "checker") {
      if (file.id === solution?.id)
        throw new Error(`${file.name} открыт как решение. Сначала переключитесь на другой файл решения.`);
      const previousRole = file.stressRole;
      if (previousRole && previousRole !== role && task.stressFiles?.[previousRole] === file.id)
        delete task.stressFiles[previousRole];
      file.stressRole = role;
      (task.stressFiles ??= {})[role] = file.id;
    }
    return file;
  }
  async function openTaskTool(role: "checker" | StressRole, fileId?: string, language?: Language) {
    const task = contestTask();
    if (!task || screen !== "editor") return;
    let openedFile: string | undefined;
    await navigation.travel(async () => {
      const file = ensureTaskTool(task, role, fileId, language);
      if (!file) return;
      task.activeFile = openedFile = file.id;
      activateTask(task, undefined, true);
      await persist();
    });
    return openedFile;
  }
  async function prepareStressFiles(roles: ("generator" | "reference")[]) {
    const task = contestTask();
    if (!task || screen !== "editor" || !solutionDocument() || currentTask().source?.interactive) return;
    await navigation.travel(async () => {
      const prepared = structuredClone(task);
      for (const role of roles) ensureTaskTool(prepared, role);
      task.files = prepared.files;
      task.stressFiles = prepared.stressFiles;
      task.activeFile = prepared.stressFiles?.reference ?? prepared.stressFiles?.generator ?? task.activeFile;
      activateTask(task, undefined, true);
      await persist();
    });
  }
  async function useBuiltInComparison() {
    const task = contestTask();
    if (!task) return;
    await navigation.travel(async () => {
      (task.stressFiles ??= {}).comparator = null;
      epoch++;
      needsPersist = true;
      await persist();
    });
  }
  async function addContestTask() {
    if (!opened) return;
    await navigation.travel(async () => {
      addTask(opened!.contest);
      epoch++;
      needsPersist = true;
      await persist();
      renderContestScreen();
      if (screen === "tasks")
        $("contest-content")
          .querySelector<HTMLElement>(
            `[data-row="${opened!.contest.tasks.at(-1)!.id}"] [data-task]`,
          )
          ?.scrollIntoView?.({ block: "nearest" });
    });
  }
  async function solutionFile(language: Language) {
    const task = contestTask();
    if (!task || screen !== "editor") return;
    await navigation.travel(async () => {
      standardFile(task, language, templateFor(session.settings, language));
      activateTask(task, undefined, true);
      await persist();
      analyze();
    });
  }
  async function customFile(
    name: string,
    text?: string,
    useTemplate = true,
    taskId?: string,
    group?: string,
  ) {
    const task = taskId
      ? opened?.contest.tasks.find((t) => t.id === taskId)
      : contestTask();
    if (!task) return;
    await navigation.travel(async () => {
      rememberTaskPage();
      const language = languageFromPath(name);
      const helper = taskHelper(name);
      const template = text !== undefined || !useTemplate || helper === "checker" ? undefined
        : helper ? (session.settings.stress_templates ?? defaultStressTemplates())[helper].templates[language]
        : templateFor(session.settings, language);
      const file = addFile(task, name, template);
      if (text !== undefined) file.text = text;
      activateTask(task, group, true);
      await persist();
      analyze();
    });
  }
  function openFileDialog(taskId?: string, group?: string) {
    const task = taskId
      ? opened?.contest.tasks.find((t) => t.id === taskId)
      : contestTask();
    if (!task) return;
    newFileTaskId = task.id;
    newFileGroup = group;
    const lang =
      screen === "editor" && contestTask()?.id === task.id
        ? active().language
        : opened!.contest.language;
    const ext = lang === "cpp" ? "cpp" : "py";
    let name = `solution2.${ext}`,
      n = 3;
    while (task.files.some((f) => f.name.toLowerCase() === name.toLowerCase()))
      name = `solution${n++}.${ext}`;
    input("new-file-name").value = name;
    input("new-file-template").checked = true;
    $("new-file-error").hidden = true;
    showDialog($<HTMLDialogElement>("new-file-dialog"));
    input("new-file-name").focus();
    input("new-file-name").select();
  }
  async function importSolution() {
    if (!contestTask() || screen !== "editor") return;
    const choice = await bridge.invoke<Choice | null>("choose_file", {
      kind: "open",
      suggested: null,
    });
    if (!choice) return;
    const file = await bridge.invoke<{ path: string; text: string }>(
      "read_file",
      { path: choice.path },
    );
    let name = basename(file.path);
    if (!validFilename(name))
      throw new Error("Выберите исходник .cpp или .py.");
    let n = 2;
    const original = name;
    while (
      contestTask()!.files.some(
        (f) => f.name.toLowerCase() === name.toLowerCase(),
      )
    )
      name = original.replace(/(\.[^.]+)$/, ` (${n++})$1`);
    await customFile(name, file.text, false);
  }
  async function openContestFolder(rootPath?: string) {
    await navigation.travel(async () => {
      let path = rootPath;
      if (!path)
        path =
          (await bridge.invoke<string | null>("choose_folder")) ?? undefined;
      if (!path) return;
      let next: OpenContest;
      try {
        next = await bridge.invoke<OpenContest>("contest", {
          action: "open",
          root: path,
        });
      } catch (error) {
        if (String(error).includes("CONFLICT")) failedContestRoot = path;
        throw error;
      }
      const previous = opened?.root;
      if (previous && previous !== next.root)
        await bridge.invoke("contest", { action: "release", root: previous });
      enterOpened(next);
      catalog = await bridge.invoke<Catalog>("contest", { action: "catalog" });
    }, true);
  }
  async function detachContest() {
    await bridge.invoke("contest", { action: "draft" });
    if (opened)
      await bridge.invoke("contest", { action: "release", root: opened.root });
    discardContestEditors();
    contestDocuments.clear();
    opened = null;
    standalone = null;
    autoBlocked = contestConflict = false;
  }
  async function leaveContest() {
    await navigation.travel(async () => {
      if (opened) {
        await bridge.invoke("contest", {
          action: "release",
          root: opened.root,
        });
        const settings = session.settings;
        discardContestEditors();
        opened = null;
        session = standalone!;
        standalone = null;
        session.settings = settings;
      }
      await bridge.invoke("contest", { action: "draft" });
      screen = "editor";
      mount();
      showTest();
      renderContestScreen();
      editors.get(active().id)?.focus();
    }, true);
  }
  async function newContestDialog(source: Contest | null = null) {
    syncContest();
    copySource = source ? structuredClone(source) : null;
    catalog = await bridge.invoke<Catalog>("contest", { action: "catalog" });
    input("contest-name").value = source
      ? `${source.name} — копия`
      : `Контест ${new Date().toLocaleDateString("ru-RU")}`;
    input("contest-parent").value = catalog.parent;
    choose("new-contest-language", source?.language ?? session.lastLanguage);
    $("new-contest-title").textContent = source
      ? "Копия контеста"
      : "Новый контест";
    $("new-contest-error").hidden = true;
    showDialog($<HTMLDialogElement>("new-contest-dialog"));
    input("contest-name").focus();
    input("contest-name").select();
  }
  async function openAttach() {
    if (opened || screen !== "editor") return;
    catalog = await bridge.invoke<Catalog>("contest", { action: "catalog" });
    const select = $<HTMLSelectElement>("attach-target");
    select.replaceChildren();
    for (const entry of [
      { root: "new", name: "Новый контест" },
      ...catalog.entries,
    ]) {
      const option = document.createElement("option");
      option.value = entry.root;
      option.textContent = entry.name;
      option.title = entry.root;
      select.append(option);
    }
    select.value = "new";
    input("attach-name").value =
      currentTask().source?.group ||
      `Контест ${new Date().toLocaleDateString("ru-RU")}`;
    $("attach-parent").textContent = catalog.parent;
    $("attach-new-fields").hidden = false;
    $("attach-error").hidden = true;
    showDialog($<HTMLDialogElement>("attach-dialog"));
  }
  async function applyAttach() {
    if (attachSaving || opened || screen !== "editor") return;
    attachSaving = true;
    $("attach-dialog").inert = true;
    $("attach-error").hidden = true;
    try {
      await navigation.travel(async () => {
        const target = $<HTMLSelectElement>("attach-target").value;
        let acquired: OpenContest | null = null;
        try {
          const name = input("attach-name").value.trim();
          if (target === "new" && !name)
            throw new Error("Укажите название контеста.");
          if (target !== "new")
            acquired = await bridge.invoke<OpenContest>("contest", {
              action: "open",
              root: target,
            });
          const editor = editors.get(active().id)!,
            selection = editor.view.state.selection.main;
          const plan = attachDocument(
            acquired?.contest ?? newContest(name, active().language),
            session,
            {
              anchor: selection.anchor,
              head: selection.head,
              scroll: editor.view.scrollDOM.scrollTop,
            },
          );
          const next = acquired
            ? await bridge.invoke<OpenContest>("contest", {
                action: "save",
                root: acquired.root,
                contest: plan.contest,
              })
            : await bridge.invoke<OpenContest>("contest", {
                action: "create",
                parent: catalog.parent,
                contest: plan.contest,
              });
          enterOpened(next);
          activateTask(next.contest.tasks.find((t) => t.id === plan.taskId)!);
          $("attach-dialog").inert = false;
          $<HTMLDialogElement>("attach-dialog").close();
          await persist();
          quiet("Файл добавлен в контест.");
        } catch (error) {
          if (acquired && !opened) {
            await bridge
              .invoke("contest", { action: "release", root: acquired.root })
              .catch(() => {});
            await bridge.invoke("contest", { action: "draft" }).catch(() => {});
          }
          throw error;
        }
      }, true);
    } catch (error) {
      $("attach-error").textContent = readableError(error);
      $("attach-error").hidden = false;
      if (opened) fail(error);
    } finally {
      attachSaving = false;
      $("attach-dialog").inert = false;
    }
  }
  async function createContest() {
    const name = input("contest-name").value.trim(),
      language = choice("new-contest-language") as Language;
    if (!name) throw new Error("Укажите название контеста.");
    const snapshot = copySource
      ? structuredClone(copySource)
      : newContest(name, language);
    snapshot.name = name;
    snapshot.language = language;
    await navigation.travel(
      async () => {
        const next = await bridge.invoke<OpenContest>("contest", {
          action: "create",
          parent: input("contest-parent").value,
          contest: snapshot,
        });
        const previous = opened?.root;
        if (previous)
          await bridge.invoke("contest", { action: "release", root: previous });
        enterOpened(next);
        $<HTMLDialogElement>("new-contest-dialog").close();
        catalog = await bridge.invoke<Catalog>("contest", {
          action: "catalog",
        });
      },
      true,
      !!copySource,
    );
  }
  async function reloadContest() {
    if (!opened) return;
    await navigation.travel(
      async () => {
        const old = opened!;
        syncContest();
        await bridge.invoke("contest", {
          action: "backup",
          root: old.root,
          contest: old.contest,
        });
        await bridge.invoke("contest", { action: "release", root: old.root });
        try {
          enterOpened(
            await bridge.invoke<OpenContest>("contest", {
              action: "open",
              root: old.root,
            }),
          );
          message(
            "Файлы перечитаны. Несохранённая копия после конфликта доступна в меню.",
          );
        } catch (error) {
          await bridge
            .invoke("contest", { action: "open", root: old.root })
            .catch(() => {});
          throw error;
        }
      },
      true,
      true,
    );
  }
  function renderStatus() {
    const doc = active();
    const examples = exampleContext();
    const context = `${screen}:${examples}:${doc.id}`;
    const source = currentTask().source;
    const cfProblem = screen === "editor" ? codeforcesProblem(source?.url) : null;
    if (!historyPanel.hidden) {
      if (trainingActive()) closeSubmissionHistory();
      else if (historyContext !== submissionContext()) {
        if (historyContext.startsWith("editor:") && cfProblem && cfProblem.scope === codeforces.historyProblem?.scope)
          openRoundHistory(cfProblem, codeforces.taskHistory, false);
        else closeSubmissionHistory();
      }
    }
    if (testSettingsPage && (screen !== "editor" || testSettingsContext !== examples)) closeTestSettings();
    if (dockContext !== undefined && dockContext !== context) {
      if (monitor.fullscreen && (!monitor.belongsTo(activeRound()) || trainingActive())) monitor.close(false);
      else closeBrowsingPanels(root);
    }
    if (screen !== "editor" || trainingActive() || !monitor.belongsTo(activeRound())) {
      if (monitor.docked) monitor.close(false);
      if (!monitor.fullscreen) workArea.close("monitor");
    }
    monitor.setPanelAvailable(screen === "editor" && !trainingActive());
    if (!contestTask() || screen !== "editor") workArea.close("task-files");
    dockContext = context;
    if (screen === "editor") {
      const context = exampleContext();
      if (panelContext !== undefined && panelContext !== context) {
        workArea.close("workbench");
        if (!lab?.active) workArea.close("stress");
        workArea.close("debug");
      }
      panelContext = context;
    }
    const content = editors.get(doc.id)?.view.contentDOM;
    if (content) attribute(content, "aria-label", `Редактор ${doc.name}`);
    const working = !!runs.active || !!runs.preparing || !!lab?.active || !!debug?.active;
    const paused = debug?.state?.phase === "paused" && !!debug.active;
    const statement = screen === "editor" ? source ? "Условие" : contestTask() ? "Заметка" : undefined : undefined;
    const statementChanged = workArea.offer("statement", statement);
    const submissionsChanged = workArea.offer("submissions", screen === "editor" && activeRound() && !trainingActive() ? "Посылки" : undefined);
    codeforces.setProblem(cfProblem);
    $("cf-statement").hidden = !cfProblem;
    if (statementChanged || submissionsChanged) redrawEditors();
    renderStatementNotes();
    if (!closing) cfLink.watch(watchedRound());
    root.toggleAttribute("data-editing", screen === "editor");
    $("contest-strip").hidden = screen !== "editor" || (!opened && !cfProblem);
    $("standalone-round").hidden = !!opened || !cfProblem;
    text($("standalone-round"), cfProblem ? `${judgeName(cfProblem)} · ${roundLabel(cfProblem)}` : "");
    renderRoundClock();
    $("panel-toggle").hidden = screen !== "editor";
    const helper = screen === "editor" ? activeHelper() : undefined;
    const hint = helper ? ({
      checker: "Аргументы: ввод, вывод, ожидаемый ответ (если задан). 0 — принят, 1 — отклонён.",
      generator: "Первый аргумент — seed. Напечатайте тест в stdout.",
      reference: "Прочитайте тест из stdin и напечатайте точный ответ в stdout.",
      comparator: "Аргументы: ввод, вывод решения, вывод эталона. 0 — принят, 1 — ошиблось решение, 2 — эталон, 3 — оба.",
      interactor: "Первый аргумент — путь к тесту. stdin и stdout связаны с решением. Используйте flush.",
      scorer: "Первая строка вывода оценщика — балл, затем сообщение.",
    })[helper] : "";
    text($("task-helper-hint"), hint);
    $("task-helper-hint").hidden = !hint;
    if (content && hint) attribute(content, "aria-describedby", "task-helper-hint");
    else content?.removeAttribute("aria-describedby");
    const custom = !!checkerDocument()?.text.trim();
    $("custom-checker-active").hidden = !custom;
    $("task-checker").hidden = !opened || screen !== "editor";
    text($("task-checker"), custom ? "Открыть check.cpp" : "Свой чекер");
    $<HTMLFieldSetElement>("checker").disabled = custom;
    $("float-options").hidden = custom || !selectedTest().has_expected || selectedTest().checker !== "float";
    root
      .querySelectorAll<HTMLElement>('[data-action="diagnostic"]')
      .forEach(
        (el) => (el.hidden = screen !== "editor" || doc.language !== "cpp"),
      );
    $("new-button").hidden = false;
    $("analysis-status").hidden =
      screen !== "editor" || $("analysis-status").dataset.phase !== "error";
    renderContestNav();
    editorSurface.renderTabs(session.docs);
    const storageIssue = sourceError || profileError;
    const unsaved = doc.path && !opened ? dirty(doc) : needsPersist;
    const saving = !!(sourceFiles.pending || savingProfile);
    const saveStatus = storageIssue ? "Не удалось сохранить" : saving ? "Сохраняем…" : opened ? (unsaved ? "Есть изменения" : "Сохранено в контесте") : doc.path ? (unsaved ? "Есть изменения в файле" : "Сохранено в файл") : unsaved ? "Изменения в черновике" : "Черновик сохранён в IDE";
    text($("save-state"), saveStatus);
    $("save-state").hidden = screen !== "editor" || !storageIssue;
    $("save-state").title = storageIssue || saveStatus;
    $("save-state").dataset.action = opened && contestConflict ? "resolve-contest-conflicts" : "save-as";
    attribute($("save-state"), "aria-label", contestConflict ? "Разрешить конфликты файлов…" : "Не удалось сохранить. Сохранить как…");
    $("document-change").dataset.tone = "warning";
    $("document-change").hidden = !!storageIssue || (!unsaved && !saving);
    $("document-change").title = saveStatus;
    attribute($("document-change"), "aria-label", saveStatus);
    for (const [id, verb, action] of [["new-button", "Новый", "new"], ["open-button", "Открыть", "open"]]) {
      const button = $(id);
      const label = `${verb}${opened ? " отдельный" : ""} файл`;
      attribute(button, "aria-label", label);
      button.title = `${label} · ${assignedKey(action)}`;
    }
    choose("language", doc.language);
    $<HTMLFieldSetElement>("language").disabled =
      navigation.active || !!runs.active || !!runs.preparing || !!debug?.active;
    const button = $<HTMLButtonElement>("run-button");
    const solution = screen === "editor" ? solutionDocument() : undefined;
    const interactive = source?.interactive && !currentTask().outputOnly;
    const scopeLabel = currentTask().tests.length === 1 ? "Запустить" : "Запустить все";
    const runLabel = paused ? "Продолжить" : working ? "Остановить" : interactive ? "Запуск" : scopeLabel;
    const withTarget = !working && solution && solution.id !== doc.id;
    button.disabled = navigation.active;
    button.dataset.action = paused ? "run" : working ? "stop" : "run";
    button.classList.toggle("is-stop", working && !paused);
    text($("run-label"), withTarget ? `${runLabel} · ${solution.name}` : runLabel);
    const runKey = assignedKey(button.dataset.action);
    text($("run-key"), runKey);
    button.title = `${$("run-label").textContent} · ${runKey}`;
    const runIcon = $("run-icon"),
      mode = working && !paused ? "stop" : "play";
    if (runIcon.dataset.mode !== mode) {
      runIcon.dataset.mode = mode;
      runIcon.innerHTML = icon(mode, 15);
    }
    $<HTMLButtonElement>("new-button").disabled =
      navigation.active || !!runs.active || !!runs.preparing || !!debug?.active;
    $<HTMLButtonElement>("open-button").disabled =
      navigation.active || !!runs.active || !!runs.preparing || !!debug?.active;
    renderCommandState();
    if (removedExample && removedExample.context !== exampleContext()) {
      removedExample = undefined;
      $("example-undo-notice").hidden = true;
    }
  }
  function renderTestSelector() {
    const nav = $("test-selector");
    const task = currentTask(), tests = task.tests;
    const many = tests.length >= 9;
    const selected = selectedTest();
    const program = runs.selected ? runs.program : "";
    if (!many || errorFilterTask !== task) errorFilterTask = undefined;
    const errorsOnly = !!errorFilterTask;
    input("test-errors-only").checked = errorsOnly;
    const rows = tests.map((test, index) => ({
      test, number: index + 1, verdict: test.enabled ? runs.status(test, program) || "not_run" : "excluded",
    }));
    const failures = rows.filter(row => isFailure(row.verdict));
    const number = tests.indexOf(selected) + 1;
    const oneLabel = `Запустить тест ${number}`;
    text($("run-one-label"), oneLabel);
    attribute($("run-one"), "aria-label", oneLabel);
    if (!$<HTMLButtonElement>("run-one").disabled) $("run-one").title = `${oneLabel} · ${assignedKey("run-one")}`;
    text($("result-test"), `Тест ${number}`);
    const record = runs.selected, outcome = $("run-outcome");
    let summary = "", outcomeTone = "neutral";
    if (record?.complete) {
      const ids = new Set(record.executingTests.map(test => test.id));
      const attemptedRows = rows.filter(row => ids.has(row.test.id));
      const attempted = attemptedRows.map(row => row.test.enabled ? row.verdict
        : runs.fresh(record, row.test, program) ? runs.result(record, row.test)?.verdict ?? "not_run" : "stale");
      if (record.cancelled) summary = "Остановлено";
      else if (attempted.length && attempted.every(status => status === "passed"))
        summary = attempted.length === 1 && tests.length > 1 ? `✓ Тест ${attemptedRows[0].number} пройден`
          : `✓ Пройдено ${attempted.length} из ${attempted.length}`;
      else if (attempted.length === 1) summary = testStates[attempted[0]]?.label ?? attempted[0];
      else summary = testSummary(attempted);
      if (!record.cancelled) {
        const tones = attempted.map(testTone);
        outcomeTone = ["danger", "warning", "success"].find(tone => tones.includes(tone)) ?? "neutral";
      }
    }
    text(outcome, summary);
    outcome.title = summary;
    outcome.dataset.tone = outcomeTone;
    outcome.hidden = !summary;
    editorSurface.setToolStatus("tests", summary, outcomeTone, summary.startsWith("✓") ? "✓"
      : outcomeTone === "danger" ? "!" : outcomeTone === "warning" ? "·" : "");
    const visibleTests = errorsOnly ? failures : rows;
    const selectedVisible = visibleTests.some(row => row.test === selected);
    const testTitle = selected.name + (selected.enabled ? "" : " · исключён");
    text($("test-name"), testTitle);
    $("test-name").title = testTitle;
    $("test-name").hidden = tests.length > 1 && selected.enabled && /^(?:Тест|Пример|Sample|Example)\s+\d+$/i.test(selected.name);
    nav.hidden = tests.length < 2;
    $("test-list-tools").hidden = !many || (!errorsOnly && !failures.length);
    $("no-test-errors").hidden = !errorsOnly || !!visibleTests.length;
    let score = 0, maximum = 0, hasScores = false;
    for (const row of rows) {
      if (row.verdict !== "scored") continue;
      const result = runs.selected?.rows.get(row.test.id);
      if (result?.score == null || result.score_max == null) continue;
      score += result.score;
      maximum += result.score_max;
      hasScores = true;
    }
    const points = hasScores ? `${score} из ${maximum} баллов` : "";
    text($("batch-summary"), [testSummary(rows.map(row => row.verdict)), points].filter(Boolean).join(" · "));
    $("batch-summary").hidden = !runs.selected || tests.length === 1;
    $("next-failure").hidden = !failures.some(row => row.test !== selected);
    $("delete-test").hidden = tests.length === 1;
    $<HTMLButtonElement>("delete-test").disabled = !commandState("delete-test").enabled;
    keyedChildren(
      nav,
      visibleTests,
      (row) => row.test.id,
      () => element("button", "", "case-button"),
      (button, { test, number, verdict }, index) => {
        const state = testStates[verdict] ?? testStates.not_run;
        const current = test === selected;
        text(button, `${number} ${state.symbol}`.trim());
        button.dataset.test = test.id;
        button.dataset.verdict = verdict;
        button.dataset.tone = testTone(verdict);
        attribute(button, "aria-pressed", String(current));
        button.title = `${test.name} · ${state.label}`;
        button.setAttribute("role", "tab");
        attribute(button, "aria-selected", String(current));
        button.setAttribute("aria-label", button.title);
        button.tabIndex = current || (!selectedVisible && index === 0) ? 0 : -1;
      },
    );
    if (shownTestTab !== currentTask().selectedTest) {
      shownTestTab = currentTask().selectedTest;
      nav
        .querySelector<HTMLElement>('[aria-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }
  function expectedState() {
    const test = selectedTest();
    $("expected-controls").hidden = !test.has_expected;
    const comparison = testSettingsPage === "test" ? testBeingEdited() ?? test : test;
    $("test-answer-options").hidden = !comparison.has_expected;
    $("compare-button").hidden = test.has_expected;
    const tolerance = $<HTMLFieldSetElement>("float-options");
    tolerance.hidden = testSettingsPage !== "test" || !comparison.has_expected || comparison.checker !== "float" || !!checkerDocument()?.text.trim();
    tolerance.disabled = tolerance.hidden;
    choose("checker", comparison.checker);
    if (document.activeElement !== input("task-run-limit")) input("task-run-limit").value = currentTask().localLimitMs === undefined ? "" : String(currentTask().localLimitMs! / 1000);
    const settings = runSettings(), profile = currentTask().runProfile ?? "fast";
    $("configure-judge-profile").hidden = profile !== "judge";
    $("reset-task-limit").hidden = currentTask().localLimitMs === undefined;
    input("task-output-only").checked = currentTask().outputOnly === true;
    if (document.activeElement !== input("task-score-max")) input("task-score-max").value = currentTask().scoreMax?.toString() ?? "";
    $("task-scorer-help").hidden = currentTask().scoreMax === undefined;
    $("assign-test-output").hidden = !currentTask().outputOnly;
    text($("assign-test-output"), test.providedOutput ? `Вывод · ${test.providedOutput.name}` : "Выбрать выходной файл…");
    const experiment = $("test-experiment");
    experiment.hidden = !test.experiment;
    if (test.experiment) {
      const details = test.experiment;
      text(experiment, `Эксперимент ${details.id.slice(0, 12)}${details.seed ? " · seed " + details.seed : ""}`);
      experiment.onclick = () => { void track(async () => {
        try { await lab?.openExperiment(details.id); }
        catch (error) {
          if (details.originalInput !== undefined) openReadOnlyText("Исходный контрпример", details.originalInput);
          else throw error;
        }
      }).catch(fail); };
    }
    const local = currentTask().localLimitMs !== undefined, fromProblem = !local && settings.problem_time_limits !== false && !!currentTask().source?.timeLimitMs;
    choose("task-run-profile", profile);
    text($("local-run-summary"), `${runProfiles[profile]} · ${runLimit(settings, currentTask()) / 1000} с${local ? " для задачи" : fromProblem ? " из условия" : ""}`);
    text($("limit-source"), "Время локальное, с запуском процесса. Лимит памяти из условия не применяется.");
  }
  function showTest() {
    const test = selectedTest(),
      previous = displayedTest;
    if (previous) {
      const snapshot = (id: string) => {
        const e = $<HTMLTextAreaElement>(id);
        return [e.selectionStart, e.selectionEnd, e.scrollTop, e.scrollLeft];
      };
      examplePositions.set(previous, {
        input: snapshot("test-input"),
        expected: snapshot("test-expected"),
      });
      if (examplePositions.size > 256)
        examplePositions.delete(examplePositions.keys().next().value!);
    }
    displayedTest = test.id;
    $<HTMLTextAreaElement>("test-input").value = test.stdin;
    $<HTMLTextAreaElement>("test-expected").value = test.expected ?? "";
    if (previous !== test.id) {
      const position = examplePositions.get(test.id);
      for (const [id, p] of [
        ["test-input", position?.input],
        ["test-expected", position?.expected],
      ] as const) {
        const e = $<HTMLTextAreaElement>(id);
        e.setSelectionRange(p?.[0] ?? 0, p?.[1] ?? 0);
        e.scrollTop = p?.[2] ?? 0;
        e.scrollLeft = p?.[3] ?? 0;
      }
    }
    expectedState();
    renderTestSelector();
    renderResult();
  }
  function removeExample(testId: string) {
    const refocus = $("test-selector").contains(document.activeElement);
    const task = currentTask(),
      tests = task.tests,
      index = tests.findIndex((t) => t.id === testId);
    if (tests.length === 1 || index < 0) return;
    const selected = task.selectedTest === testId;
    removedExample = {
      test: structuredClone(tests[index]),
      index,
      context: exampleContext(),
      selected,
      expires: Date.now() + 8000,
    };
    tests.splice(index, 1);
    if (selected)
      task.selectedTest = tests[Math.min(index, tests.length - 1)].id;
    changed();
    showTest();
    if (refocus)
      (currentTask().tests.length === 1
        ? $("test-input")
        : $("test-selector").querySelector<HTMLElement>(
            '[aria-selected="true"]',
          )
      )?.focus({ preventScroll: true });
    $("example-undo-notice").hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      $("example-undo-notice").hidden = true;
      removedExample = undefined;
    }, 8000);
  }
  function undoExample() {
    const removed = removedExample;
    if (
      !removed ||
      Date.now() > removed.expires ||
      removed.context !== exampleContext()
    )
      return;
    if (currentTask().tests.length >= 64) {
      message("В задаче уже 64 теста. Сначала удалите один.");
      return;
    }
    if (currentTask().tests.some((t) => t.id === removed.test.id)) return;
    currentTask().tests.splice(
      Math.min(removed.index, currentTask().tests.length),
      0,
      removed.test,
    );
    if (removed.selected) currentTask().selectedTest = removed.test.id;
    removedExample = undefined;
    $("example-undo-notice").hidden = true;
    clearTimeout(undoTimer);
    changed();
    showTest();
    $("test-input").focus({ preventScroll: true });
    quiet("Тест возвращён.");
  }
  const resultView = new ResultView($);
  function renderResult() {
    const test = selectedTest(),
      doc = solutionDocument() ?? active(),
      record = runs.selected;
    resultView.render(
      test,
      record ? runs.result(record, test) : undefined,
      !!record && runs.fresh(record, test),
      runs.active?.documentId === doc.id ? runs.active.phase : undefined,
      editors.get(doc.id),
      doc.name,
      runs.staleReason(test),
      record?.limitMs,
    );
  }
  async function run(scope: RunScope = "all") {
    closeTestSettings();
    closeBrowsingPanels(root);
    if (!debug?.active) debug?.closePanel();
    if (debug?.active) {
      if (debug.state?.phase === "paused") await debug.action("continue");
      return;
    }
    if (!solutionDocument()) {
      message("Сначала откройте или создайте файл решения.");
      return;
    }
    if ((scope === "all" || scope === "one") && currentTask().source?.interactive && !currentTask().outputOnly) {
      const interactor = session.docs.find(doc => /^interactor\.(cpp|py)$/i.test(doc.name) && doc.text.trim());
      if (interactor && lab) {
        await lab.startInteractive(interactor, selectedTest());
        return;
      }
      await lab?.open("live");
      return;
    }
    await runs.run(scope);
  }
  async function stop() {
    if (debug?.active) {
      await debug.action("stop");
      return;
    }
    if (lab?.active) {
      runs.cancelPreparation();
      renderStatus();
      await lab.action("stop");
      return;
    }
    await runs.stop();
  }
  async function closeApplication() {
    if (closing) return;
    closing = true;
    root.inert = true;
    try {
      await stop();
      await lab?.stopAndWait();
      await runs.idle();
      await Promise.allSettled([...operations]);
      try {
        await persist();
      } catch (error) {
        if (!opened || !String(error).replace(/^Error:\s*/, "").startsWith("CONFLICT:")) throw error;
      }
      await bridge.invoke("close_window");
    } catch (error) {
      fail(error);
    } finally {
      closing = false;
      root.inert = false;
    }
  }

  function updateBusy() {
    return closing || navigation.active || sourceFiles.pending > 0 ||
      !!runs.active || !!runs.preparing || !!lab?.active || !!debug?.active ||
      cfLink.submitting || operations.size > 0;
  }

  async function installUpdate(version: string) {
    if (updateBusy()) throw Error("Обновление скачано. Завершите текущее действие и нажмите «Обновить».");
    closing = true;
    root.inert = true;
    try {
      await Promise.all([...formats.values()]);
      await persist();
      await bridge.invoke("install_update", { version });
    } finally {
      closing = false;
      root.inert = false;
    }
  }

  async function formatDocument(doc: DocumentModel): Promise<void> {
    if (debug?.active) return;
    const editor = editors.get(doc.id),
      source = doc.text,
      language = doc.language;
    if (!editor || !source.trim() || editor.view.state.readOnly || editor.view.composing) return;
    const pending = formats.get(doc.id);
    if (pending) return pending;
    const stillCurrent = () =>
      doc.language === language &&
      session.docs.includes(doc) &&
      editors.get(doc.id) === editor &&
      !disposed &&
      !editor.view.composing && !editor.view.state.readOnly;
    const attachFormatter = language === "cpp";
    const action = (async () => {
      try {
        if (attachFormatter)
          await intelligence.activate(
            doc,
            editor,
            { ...session.settings, intelligence: true },
            session.folder,
          );
        if (!stillCurrent() || doc.text !== source) return;
        const result = await formatCode(
          editor.view,
          language,
          session.settings.tools[language],
          bridge,
          stillCurrent,
        );
        if (result === "stale")
          message("Код изменился. Форматирование пропущено.");
      } catch (error) {
        message(readableError(error), true);
      } finally {
        if (attachFormatter) analyze();
      }
    })();
    formats.set(doc.id, action);

    try {
      return await action;
    } finally {
      formats.delete(doc.id);
    }
  }
  const qwenSelect = () => $<HTMLSelectElement>("setting-qwen-model");
  const selectedQwen = () => qwenModels?.find(model => model.id === qwenSelect().value);
  function populateQwenModels() {
    const models = qwenModels ?? [];
    const select = qwenSelect();
    select.replaceChildren(...models.map(model => {
      const option = document.createElement("option");
      option.textContent = model.label + (model.installed ? " · установлена" : "");
      option.value = model.id;
      return option;
    }));
    const preferred = models.find(model => model.id === session.settings.qwen_model)
      ?? models.find(model => model.id === legacyQwenModel && (model.installed || session.settings.qwen_completion))
      ?? models.find(model => model.installed)
      ?? models.find(model => model.recommended)
      ?? models[0];
    select.value = preferred?.id ?? "";
  }

  function renderQwenInstall() {
    const model = selectedQwen();
    const offline = $<HTMLButtonElement>("qwen-install-archive");
    const download = $<HTMLButtonElement>("qwen-install-download");
    qwenSelect().disabled = qwenInstalling || !qwenModels?.length;
    offline.disabled = download.disabled = qwenInstalling || !model;
    $("qwen-install-actions").hidden = !model || model.installed;
    $("setting-qwen-option").hidden = !model?.installed;
    $("setting-qwen-parallel-option").hidden = !model?.installed || !input("setting-qwen-completion").checked;
    if (model) download.textContent = `Скачать и включить · ${Math.round(model.bytes / 1_000_000)} МБ`;
    $("setting-qwen-status").textContent = qwenStatus || (model
      ? `${model.description}. ${model.installed ? "Работает офлайн." : "Скачивается один раз."}`
      : qwenChecking ? "Проверяем модели…" : "Модели автодополнения недоступны.");
  }

  async function checkQwenInstall() {
    if (qwenInstalling || qwenChecking || qwenModels !== null) return;
    qwenChecking = true;
    qwenStatus = "";
    renderQwenInstall();
    try {
      qwenModels = await bridge.invoke<CompletionModel[]>("qwen_models");
      populateQwenModels();
    } catch (error) {
      qwenStatus = readableError(error);
    } finally {
      qwenChecking = false;
      renderQwenInstall();
    }
  }

  async function installQwen(fromArchive: boolean) {
    const model = selectedQwen();
    if (qwenInstalling || !model || model.installed) return;
    qwenInstalling = true;
    qwenStatus = fromArchive ? `Выберите ZIP для ${model.label}.` : "Подключаемся к GitHub…";
    renderQwenInstall();
    try {
      const choice = fromArchive
        ? await bridge.invoke<Choice | null>("choose_file", { kind: "archive-open", suggested: null }) : null;
      if (fromArchive && !choice) { qwenStatus = ""; return; }
      await bridge.invoke("qwen_install", { model: model.id, archive: choice?.path ?? null });
      model.installed = true;
      populateQwenModels();
      qwenSelect().value = model.id;
      await persist(true, false, { qwen_model: model.id, qwen_completion: true, inline_completion: true });
      input("setting-qwen-completion").checked = true;
      input("setting-inline-completion").checked = true;
      applyTheme();
      qwenStatus = "";
    } catch (error) {
      qwenStatus = readableError(error);
    } finally {
      qwenInstalling = false;
      renderQwenInstall();
    }
  }

  function settingTab(name: string) {
    selectedSettingsTab = name;
    $("settings-form").querySelector<HTMLElement>(".dialog-bottom")!.hidden = name === "updates";
    root
      .querySelectorAll<HTMLElement>("[data-settings-page]")
      .forEach((page) => {
        page.hidden = page.dataset.settingsPage !== name;
        page.id = `settings-page-${page.dataset.settingsPage}`;
        page.setAttribute("role", "tabpanel");
        page.setAttribute(
          "aria-labelledby",
          `settings-tab-${page.dataset.settingsPage}`,
        );
      });
    root
      .querySelectorAll<HTMLButtonElement>("[data-settings-tab]")
      .forEach((b) => {
        b.id = `settings-tab-${b.dataset.settingsTab}`;
        b.setAttribute("aria-controls", `settings-page-${b.dataset.settingsTab}`);
        b.setAttribute("role", "tab");
        b.tabIndex = b.dataset.settingsTab === name ? 0 : -1;
        b.classList.toggle("selected", b.dataset.settingsTab === name);
        b.setAttribute("aria-selected", String(b.dataset.settingsTab === name));
      });
  }
  function toolFields() {
    $("tool-fields").replaceChildren();
    for (const lang of ["cpp", "python"] as Language[]) {
      const box = document.createElement("div");
      box.className = "tool-card";
      box.innerHTML = `<div class="tool-card-heading"><strong>${languageLabel[lang]}</strong><span class="tool-version" id="version-${lang}">${session.settings.tools[lang].executable ? "" : "Не настроен"}</span></div><label class="field-label" for="tool-${lang}">${lang === "cpp" ? "Компилятор" : "Интерпретатор"}</label><div class="browse-row"><input id="tool-${lang}" placeholder="Выберите путь к инструменту" autocomplete="off"><button type="button" class="secondary-button" data-action="browse-${lang}">Обзор…</button><button type="button" class="quiet-button" data-action="probe-${lang}">Проверить</button></div><details class="form-details"><summary>Аргументы</summary><input id="args-${lang}" class="arguments-input" aria-label="Аргументы ${languageLabel[lang]}" spellcheck="false"></details><p class="tool-diagnostic" id="diagnostic-${lang}" hidden></p>`;
      $("tool-fields").append(box);
      input(`tool-${lang}`).value = session.settings.tools[lang].executable;
      input(`args-${lang}`).value = joinArguments(
        session.settings.tools[lang].arguments,
      );
    }
  }
  let paletteDraft: ThemePalette = { preset: "blue" };
  const paletteMode = () => choice("palette-mode") as ThemeMode;
  function renderPalettePreview() {
    const mode = paletteMode();
    const colors = paletteColors(paletteDraft, mode);
    applyPalette($("palette-preview"), paletteDraft, mode);
    for (const color of themeColors) input("palette-" + color).value = colors[color];
  }
  function openSettings(first = false) {
    firstSetup = first;
    toolFields();
    $("settings-title").textContent = first
      ? "Инструменты для запуска"
      : "Настройки";
    $("settings-description").textContent = first
      ? "Редактор уже готов. Найдём инструменты для запуска C++ и Python — или укажите их позже."
      : "Инструменты запускаются локально. Код и тесты остаются на вашем компьютере.";
    $("settings-description").hidden = !first;
    $("settings-cancel").textContent = first ? "Позже" : "Отмена";
    choose("setting-theme", session.settings.theme);
    paletteDraft = structuredClone(session.settings.palette ?? { preset: "blue" });
    choose("setting-palette", paletteDraft.preset);
    choose("palette-mode", dark() ? "dark" : "light");
    renderPalettePreview();
    for (const lang of ["cpp", "python"] as Language[])
      choose(`setting-theme-${lang}`, session.settings.editor_themes?.[lang] ?? "inherit");
    for (const [name, value] of Object.entries({
      font: session.settings.font_size,
      autosave: session.settings.autosave_ms / 1000,
      run: session.settings.run_ms / 1000,
      compile: session.settings.compile_ms / 1000,
      output: session.settings.output_bytes / 1024,
      absolute: session.settings.absolute_epsilon,
      relative: session.settings.relative_epsilon,
    }))
      input(`setting-${name}`).value = String(value);
    choose("setting-scale", String(session.settings.ui_scale ?? 100));
    input("setting-gdb").value = session.settings.gdb ?? "";
    const judge = session.settings.judge_profile ?? session.settings;
    input("judge-run").value = String(judge.run_ms / 1000);
    input("judge-compile").value = String(judge.compile_ms / 1000);
    input("judge-output").value = String(judge.output_bytes / 1024);
    for (const lang of ["cpp", "python"] as const) {
      input(`judge-tool-${lang}`).value = session.settings.judge_profile?.tools[lang].executable ?? "";
      input(`judge-args-${lang}`).value = joinArguments(judge.tools[lang].arguments);
    }
    input("setting-pairs").checked = session.settings.pairs;
    input("setting-intelligence").checked =
      session.settings.intelligence !== false;
    input("setting-diagnostics").checked =
      session.settings.live_diagnostics !== false;
    input("setting-completion-enter").checked =
      session.settings.completion_enter === true;
    input("setting-inline-completion").checked =
      session.settings.inline_completion !== false;
    input("setting-qwen-completion").checked = session.settings.qwen_completion === true;
    input("setting-qwen-parallel").checked = session.settings.qwen_parallel === true;
    populateQwenModels();
    renderQwenInstall();
    void checkQwenInstall();
    input("setting-problem-limits").checked =
      session.settings.problem_time_limits !== false;
    $("settings-error").hidden = true;
    settingTab(first ? "tools" : selectedSettingsTab);
    showDialog($<HTMLDialogElement>("settings-dialog"));
    if (first) void discoverTools().catch(fail);
  }
  async function closeSettings() {
    if (settingsSaving) return;
    $<HTMLDialogElement>("settings-dialog").close();
    if (firstSetup) {
      session.settings.onboarding_complete = true;
      await persist();
    }
  }
  function draftTool(lang: Language) {
    return {
      executable: input(`tool-${lang}`).value.trim(),
      arguments: splitArguments(input(`args-${lang}`).value),
    };
  }
  async function discoverTools() {
    if (discoverBusy) return;
    discoverBusy = true;
    const button = $<HTMLButtonElement>("discover-button");
    button.disabled = true;
    button.textContent = "Ищем инструменты…";
    try {
      const reports = await findTools();
      for (const report of reports) {
        if (
          !input(`tool-${report.language}`).value.trim() &&
          report.tool.executable
        ) {
          input(`tool-${report.language}`).value = report.tool.executable;
          input(`args-${report.language}`).value = joinArguments(
            report.tool.arguments,
          );
          $(`version-${report.language}`).textContent =
            report.version?.split(/\r?\n/)[0] ?? "Найден";
        } else if (!input(`tool-${report.language}`).value.trim())
          $(`version-${report.language}`).textContent =
            "Не найден · укажите вручную";
      }
      for (const language of ["cpp", "python"] as const) {
        if (input(`tool-${language}`).value.trim()) await probeTool(language);
      }
    } finally {
      discoverBusy = false;
      button.disabled = false;
      button.textContent = "Найти автоматически";
    }
  }
  async function probeTool(lang: Language) {
    const diagnostic = $(`diagnostic-${lang}`);
    diagnostic.hidden = false;
    diagnostic.textContent = "Проверяем версию и запуск…";
    diagnostic.classList.remove("danger");
    try {
      const version = await bridge.invoke<string>("probe", {
        tool: draftTool(lang),
        language: lang,
      });
      diagnostic.textContent = version;
      $(`version-${lang}`).textContent = version.split(/\r?\n/)[0];
    } catch (error) {
      diagnostic.textContent = readableError(error);
      diagnostic.classList.add("danger");
      $(`version-${lang}`).textContent = "Проверьте путь и аргументы";
    }
  }
  async function saveSettings() {
    const localModel = selectedQwen();
    if (settingsSaving) return;
    const next: Settings = {
      ...session.settings,
      tools: { cpp: draftTool("cpp"), python: draftTool("python") },
      judge_profile: {
        tools: {
          cpp: { executable: input("judge-tool-cpp").value.trim(), arguments: splitArguments(input("judge-args-cpp").value) },
          python: { executable: input("judge-tool-python").value.trim(), arguments: splitArguments(input("judge-args-python").value) },
        },
        run_ms: Math.round(Number(input("judge-run").value) * 1000),
        compile_ms: Math.round(Number(input("judge-compile").value) * 1000),
        output_bytes: Math.round(Number(input("judge-output").value) * 1024),
      },
      ui_scale: Number(choice("setting-scale")),
      gdb: input("setting-gdb").value.trim(),
      theme: choice("setting-theme") as Settings["theme"],
      palette: structuredClone(paletteDraft),
      editor_themes: {
        cpp: choice("setting-theme-cpp") as "inherit" | ThemeMode,
        python: choice("setting-theme-python") as "inherit" | ThemeMode,
      },
      font_size: Number(input("setting-font").value),
      pairs: input("setting-pairs").checked,
      intelligence: input("setting-intelligence").checked,
      live_diagnostics: input("setting-diagnostics").checked,
      completion_enter: input("setting-completion-enter").checked,
      inline_completion: input("setting-inline-completion").checked,
      qwen_model: localModel?.installed ? localModel.id : session.settings.qwen_model,
      qwen_completion: localModel?.installed ? input("setting-qwen-completion").checked : session.settings.qwen_completion,
      qwen_parallel: input("setting-qwen-parallel").checked,
      problem_time_limits: input("setting-problem-limits").checked,
      autosave_ms: Number(input("setting-autosave").value) * 1000,
      run_ms: Number(input("setting-run").value) * 1000,
      compile_ms: Number(input("setting-compile").value) * 1000,
      output_bytes: Number(input("setting-output").value) * 1024,
      absolute_epsilon: Number(input("setting-absolute").value),
      relative_epsilon: Number(input("setting-relative").value),
      onboarding_complete: true,
    };
    if (!validSettings(next))
      throw new Error(
        "Проверьте лимиты: время до 600 с, вывод до 1024 КиБ, размер шрифта 11–24.",
      );
    settingsSaving = true;
    $("settings-dialog").inert = true;
    try {
      await persist(true, false, next);
      applyTheme();
      startTimer();
      $<HTMLDialogElement>("settings-dialog").close();
      epoch++;
      renderStatus();
      renderTestSelector();
      expectedState();
      await runs.refreshChecks();
      renderResult();
      if (!$("float-options").hidden) input("test-absolute").focus();
      analyze();
    } finally {
      settingsSaving = false;
      $("settings-dialog").inert = false;
    }
  }
  function commandState(action: string) {
    const state = availableCommand(action, {
      editing: screen === "editor",
      busy:
        !!runs.active || !!runs.preparing || !!lab?.active || !!debug?.active,
      cpp: active().language === "cpp",
      hasContest: !!opened,
      hasFailedContest: !!failedContestRoot,
      hasRecovery: (recovered?.docs.length ?? 0) > 1,
      hasExpected: (testSettingsPage === "test" ? testBeingEdited() ?? selectedTest() : selectedTest()).has_expected,
      debugActive: !!debug?.active,
      debugPaused: debug?.state?.phase === "paused",
      transitioning: navigation.active,
      closing,
      sourceWrites: sourceFiles.pending,
    });
    if (["codeforces-submit", "codeforces-direct"].includes(action))
      state.visible &&= !!codeforcesProblem(currentTask().source?.url) && !!solutionDocument() && !trainingActive();
    if (action === "codeforces-verdicts") state.visible = !!activeRound() && !trainingActive();
    if (action === "standings") state.visible = !trainingActive();
    if (action === "dock-monitor") state.visible = screen === "editor" && !trainingActive();
    if (action === "task-options" || action === "solved") state.visible = screen === "editor" && !!contestTask();
    if (action === "recent") state.visible = screen !== "contests";
    if (action === "resume-work") state.visible = screen === "contests";
    if (action === "resolve-contest-conflicts")
      state.visible = !!failedContestRoot || (!!opened && contestConflict);
    if (action === "open-problem") state.visible &&= !!currentTask().source;
    if (action === "codeforces-direct" && cfLink.submitting) {
      state.enabled = false;
      state.reason = "Площадка обрабатывает отправку.";
    }
    if (action === "merge-editor-groups") state.visible &&= !!editorLayout && isSplit(editorLayout.root);
    if (action === "close-editor-tab") state.visible &&= session.docs.length > 1;
    if (action === "split-editor-right" || action === "split-editor-down")
      state.enabled &&= state.visible && !!editorLayout && canSplitEditor(editorLayout, focusedWorkspaceGroup().id);
    if (((action === "run-one" || action === "debug") && !solutionDocument()) ||
        (activeHelper() && action === "diagnostic")) {
      state.enabled = false;
      state.reason = "Откройте файл решения.";
    }
    return state;
  }
  function assignedKey(action: string) {
    return session.settings.keymap?.[action] ?? shortcutDefaults[action];
  }
  function renderCommandState() {
    const toggle = $("panel-toggle");
    toggle.dataset.shortcut = assignedKey("toggle-panel");
    updatePanelToggle(root);
    $("overview-submissions").hidden = screen !== "tasks" || !activeRound() || trainingActive() || !historyPanel.hidden;
    text($("run-one-key"), assignedKey("run-one"));
    for (const button of Array.from(
      root.querySelectorAll<HTMLButtonElement>(
        ".app-header button[data-action], #file-actions button[data-action], .test-toolbar button[data-action], #test-suite-tools button[data-action], #mark-local-task, #overview-submissions, #home-workspace button[data-action], #home-return",
      ),
    )) {
      const action = button.dataset.action!;
      if (button.id === "header-update" || button.id === "contest-round-clock") continue;
      const state = commandState(action);
      if (button.id === "run-one") state.visible &&= currentTask().tests.length > 1 || !selectedTest().enabled;
      if (action === "palette" || action === "save")
        button.title = `${button.getAttribute("aria-label")} · ${assignedKey(action)}`;
      if (button.id === "inbox-status") state.visible = screen === "editor" && (!!inbox.error || !!inbox.entries.length);
      if (button.id === "save-button") state.visible = screen === "editor" && !opened;
      if (button.id === "mark-local-task") {
        const task = contestTask();
        state.visible &&= !!task && (trainingActive() || !codeforcesProblem(task.examples.source?.url));
        attribute(button, "aria-pressed", !!task?.solved);
        text(button, task?.solved ? "Снять отметку" : "Отметить решённой");
      }
      if (button.id === "save-state") state.visible = screen === "editor" && !!(sourceError || profileError);
      if (button.id === "analysis-status") state.visible = screen === "editor" && button.dataset.phase === "error";
      if (button.id === "run-one" || button.id === "debug-test") {
        const keys = assignedKey(action);
        button.title = state.enabled ? `${button.getAttribute("aria-label")} · ${keys}` : state.reason;
      }
      if (button.id === "add-test") {
        const full = currentTask().tests.length >= 64;
        state.enabled &&= !full;
        button.title = full ? "Достигнут лимит 64 тестов" : `Добавить тест · ${assignedKey(action)}`;
      }
      if (button.id === "active-task-options") state.visible &&= !workArea.items().has("@task-files");
      if (action === "stress") state.visible &&= !!contestTask() && !currentTask().source?.interactive;
      if (button.id === "task-checker") state.visible &&= !!contestTask();
      const contextual = button.id === "contest-monitor" || button.id === "overview-submissions";
      if (!contextual && button.hidden === state.visible) button.hidden = !state.visible;
      if (button.disabled === state.enabled) (button as HTMLButtonElement).disabled = !state.enabled;
    }
    $("test-tools-menu").hidden = !$("test-tools-menu").querySelector("button:not([hidden])");
    renderRunActions();
    const send = $("cf-direct-submit");
    const target = codeforcesProblem(currentTask().source?.url);
    text(send, target?.url && cfLink.submissionProblem === target.url ? "Отправка…" : "Отправить");
    if (!send.hidden && target) send.title = `Отправить ${solutionDocument()?.name} на ${judgeName(target)}`;
  }
  function renderRunActions() {
    const console = lab?.consoleState;
    const running = !!(runs.active || runs.preparing || lab?.active || debug?.active);
    const visible = screen === "editor" && !monitor.fullscreen;
    const separateControls = visible && (
      (!!console?.active && console.spec?.context === exampleContext() && workArea.selected("run")) ||
      (!!lab?.active && (workArea.selected("stress") || workArea.selected("workbench"))) ||
      (!!debug?.active && workArea.selected("debug"))
    );
    const background = running && !separateControls && (!visible || !workArea.selected("tests"));
    const group = $("run-group"), host = $(background ? "background-run" : "test-main-action");
    if (group.parentElement !== host) host.prepend(group);
    $("background-run").hidden = !background;
    group.hidden = $("run-button").hidden || separateControls;
    runConsole?.render();
  }
  function selectPalette(index: number, count: number) {
    paletteIndex = count ? (index + count) % count : 0;
    const items =
      $("palette-results").querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
    items.forEach((b, i) => {
      attribute(b, "aria-selected", i === paletteIndex);
      if (i === paletteIndex) {
        input("palette-input").setAttribute("aria-activedescendant", b.id);
        b.scrollIntoView?.({ block: "nearest" });
      }
    });
    if (!count) input("palette-input").removeAttribute("aria-activedescendant");
  }
  function renderPalette() {
    const query = normalizeSearch(input("palette-input").value),
      results = $("palette-results");
    results.replaceChildren();
    const visibleActions = new Set<string>();
    if (!query) {
      for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>("button[data-action]"))) {
        if (button.closest("[hidden], dialog, details:not([open])") ||
            (monitor.fullscreen && button.closest("#work-body, #contest-strip"))) continue;
        const action = button.dataset.action!;
        visibleActions.add(action === "round-monitor" ? "standings" : action);
      }
      if (screen === "editor" && !monitor.fullscreen) {
        const tabs = workArea.items();
        for (const [tab, action] of [
          ["@statement", "open-problem"], ["@tests", "show-tests"], ["@run", "live"],
          ["@submissions", "codeforces-verdicts"], ["@task-files", "task-options"],
        ]) {
          if (tabs.has(tab)) visibleActions.add(action);
        }
        if (tabs.has("@tests")) visibleActions.add("run");
        visibleActions.add("toggle-panel");
        if (opened) visibleActions.add("new-file");
      }
      if (monitor.fullscreen) visibleActions.add("standings");
    }
    const groups = new Map<string, HTMLElement>();
    for (const [action, label, defaultShortcut] of commands) {
      if (!query && (searchOnlyCommands.has(action) || visibleActions.has(action))) continue;
      const shortcut = session.settings.keymap?.[action] ?? defaultShortcut;
      const state = commandState(action);
      if (!state.visible) continue;
      const name = action === "standings" && monitor.fullscreen ? "Выйти из монитора Codeforces"
        : action === "run" && debug?.active ? "Продолжить отладку"
        : action === "run" && currentTask().source?.interactive ? "Открыть вкладку запуска"
        : action === "reveal-file" && opened ? "Открыть папку контеста" : label;
      if (!query.split(/\s+/).every(word => normalizeSearch(commandSearch(action, name, shortcut)).includes(word)))
        continue;
      const button = element("button", name);
      button.dataset.action = action;
      (button as HTMLButtonElement).disabled = !state.enabled;
      if (state.reason) { button.title = state.reason; button.append(element("span", state.reason, "command-reason")); }
      button.id = `command-${action}`;
      button.setAttribute("role", "option");
      button.tabIndex = -1;
      if (shortcut) button.append(element("kbd", shortcut));
      const groupLabel = commandGroup(action === "reveal-file" && opened ? "open-contest" : action);
      let group = groups.get(groupLabel);
      if (!group) {
        group = element("div", "", "command-group");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", groupLabel);
        const heading = element("div", groupLabel, "command-group-label");
        heading.setAttribute("aria-hidden", "true");
        group.append(heading);
        groups.set(groupLabel, group);
        results.append(group);
      }
      group.append(button);
    }
    $("palette-empty").hidden = !!results.children.length;
    selectPalette(0, results.querySelectorAll("button:not(:disabled)").length);
  }
  let editingTest: { context: string; testId: string; absolute: number; relative: number } | null = null;
  let folderPreview: { context: string; pairs: TestPair[] } | null = null;
  function openTestSettings(page: TestSettingsPage) {
    if (screen !== "editor" || navigation.active || debug?.active) return;
    const context = exampleContext(), test = selectedTest();
    if (page === "test" && !testBeingEdited()) {
      editingTest = { context, testId: test.id, absolute: session.settings.absolute_epsilon, relative: session.settings.relative_epsilon };
      input("test-title-input").value = test.name;
      input("test-enabled-input").checked = test.enabled;
      choose("test-category", test.category ?? "custom");
      input("test-absolute").value = String(editingTest.absolute);
      input("test-relative").value = String(editingTest.relative);
      $("test-alternative-fields").replaceChildren();
      for (const value of test.alternatives ?? []) alternativeField(value);
    }
    if (page === "test") $("delete-test").hidden = currentTask().tests.length <= 1;
    if (page === "sets" && (testSettingsPage !== "sets" || testSettingsContext !== context)) {
      folderPreview = null;
      $("test-import-preview").hidden = true;
      choose("test-set-category", test.category ?? "custom");
    }
    if (page === "run") $("limit-error").hidden = true;
    closeBrowsingPanels(root);
    workArea.show("tests");
    testSettingsPage = page;
    testSettingsContext = context;
    expectedState();
    attribute($("edit-test"), "aria-expanded", true);
    $("edit-test").dataset.action = "close-test";
    attribute($("edit-test"), "aria-label", "К тестам");
    text($("edit-test").lastElementChild as HTMLElement, "К тестам");
    $("test-settings").hidden = false;
    root.querySelectorAll<HTMLElement>("[data-test-settings-page]").forEach(section => {
      section.hidden = section.dataset.testSettingsPage !== page;
    });
    for (const name of ["test", "sets", "run"] as const) {
      const button = $({ test: "test-settings-current", sets: "test-sets-button", run: "task-run-settings" }[name]);
      attribute(button, "aria-pressed", String(name === page));
      if (name === page) button.focus({ preventScroll: true });
    }
    $("test-settings").scrollIntoView?.({ block: "nearest" });
  }
  function closeTestSettings(focus = false) {
    if (!testSettingsPage) return;
    testSettingsPage = null;
    editingTest = null;
    folderPreview = null;
    $("test-settings").hidden = true;
    attribute($("edit-test"), "aria-expanded", false);
    $("edit-test").dataset.action = "edit-test";
    attribute($("edit-test"), "aria-label", "Параметры тестов");
    text($("edit-test").lastElementChild as HTMLElement, "Настроить");
    if (focus) $("edit-test").focus({ preventScroll: true });
  }
  function testBeingEdited() {
    const snapshot = editingTest;
    return snapshot?.context === exampleContext() ? currentTask().tests.find(test => test.id === snapshot.testId) : undefined;
  }
  const testCategory = (name: string) => (choice(name) || "custom") as TestCategory;
  function alternativeField(value = "") {
    const host = $("test-alternative-fields");
    if (host.children.length >= 16) return;
    const row = element("div", "", "test-answer-row");
    const area = document.createElement("textarea");
    area.spellcheck = false;
    area.rows = 2;
    area.value = value;
    area.setAttribute("aria-label", "Допустимый ответ");
    const remove = element("button", "Убрать", "text-button") as HTMLButtonElement;
    remove.type = "button";
    remove.onclick = () => row.remove();
    row.append(area, remove);
    host.append(row);
    return area;
  }
  async function previewTestFolder() {
    const context = exampleContext();
    const path = await bridge.invoke<string | null>("choose_folder");
    if (!path) return;
    const { entries } = await bridge.invoke<{ entries: FolderEntry[] }>("read_folder", { path });
    if (context !== exampleContext() || testSettingsPage !== "sets") return;
    const { pairs, unmatched } = pairTestFiles(entries);
    folderPreview = { context, pairs };
    $("test-import-preview").hidden = false;
    text($("test-import-summary"), `Входов: ${pairs.length} · Без пары .in: ${unmatched.length}`);
    const list = $("test-import-pairs");
    list.replaceChildren();
    for (const pair of pairs.slice(0, 64))
      list.append(element("li", `${pair.name} · ${pair.expected ? "ввод и ответ" : "только ввод"}`));
    $<HTMLButtonElement>("apply-test-folder").disabled = !pairs.length || currentTask().tests.length + pairs.length > 64;
    if (currentTask().tests.length + pairs.length > 64) {
      list.prepend(element("li", "Этот набор превышает лимит в 64 теста."));
    }
  }
  async function applyTestFolder() {
    const preview = folderPreview, task = currentTask();
    if (!preview || preview.context !== exampleContext() || !preview.pairs.length ||
        task.tests.length + preview.pairs.length > 64) return;
    const button = $<HTMLButtonElement>("apply-test-folder");
    const category = testCategory("test-set-category");
    button.disabled = true;
    try {
      const tests: LocalTest[] = [];
      let bytes = 0;
      for (const pair of preview.pairs) {
        const input = await bridge.invoke<{ text: string }>("read_file", { path: pair.input });
        const expected = pair.expected ? (await bridge.invoke<{ text: string }>("read_file", { path: pair.expected })).text : null;
        bytes += new TextEncoder().encode(input.text).length + new TextEncoder().encode(expected ?? "").length;
        if (bytes > 32 * 1024 * 1024) throw Error("Размер набора превышает 32 МиБ.");
        tests.push({ ...newTest(task.tests.length + tests.length), name: pair.name.slice(0, 120),
          stdin: input.text, expected, has_expected: expected !== null, category });
      }
      if (preview !== folderPreview || preview.context !== exampleContext() || currentTask() !== task ||
          task.tests.length + tests.length > 64 || testSettingsPage !== "sets") return;
      folderPreview = null;
      task.tests.push(...tests);
      task.selectedTest = tests[0].id;
      closeTestSettings();
      changed();
      showTest();
    } finally { button.disabled = false; }
  }
  async function exportTestSet() {
    const category = testCategory("test-set-category");
    const tests = structuredClone(currentTask().tests.filter(test => (test.category ?? "custom") === category));
    if (!tests.length) { message("В выбранном наборе нет тестов."); return; }
    const choice = await bridge.invoke<Choice | null>("choose_file", { kind: "archive-save", suggested: `${category}.zip` });
    if (!choice) return;
    await bridge.invoke("save_tests", { path: choice.path, expectedHash: choice.hash, tests });
    quiet(`Сохранено тестов: ${tests.length}.`);
  }
  let expanded: { kind: string; context: string; testId: string; original: string; expected: string; diffIndex: number;
    comparison?: ReturnType<typeof indexTextComparison>; sourceComparison?: boolean;
    whitespace?: boolean; restoreDoc?: DocumentModel; snippetDoc?: DocumentModel } | null = null;
  const textDialog = $<HTMLDialogElement>("text-dialog");
  textDialog.addEventListener("close", () => { if (!textDialog.open) expanded = null; });
  function renderExpandedDiff(focusedAction?: "diff-previous" | "diff-next") {
    if (!expanded || expanded.kind !== "diff") return;
    expanded.comparison ??= indexTextComparison(expanded.expected, expanded.original);
    const diff = expanded.comparison(expanded.diffIndex);
    expanded.diffIndex = diff.selected;
    const host = $("expanded-diff");
    host.replaceChildren();
    const nav = element("div", "", "diff-navigation");
    for (const [action, title, disabled] of [["diff-previous", "← Предыдущее", diff.selected <= 0], ["diff-next", "Следующее →", diff.selected + 1 >= diff.differences]] as const) {
      const b = element("button", title) as HTMLButtonElement; b.dataset.action = action; b.disabled = disabled; nav.append(b);
    }
    const position = element("span", diff.differences ? `Различие ${diff.selected + 1} из ${diff.differences}` : "Строки совпадают");
    nav.append(position);
    const toggle = element("label", "", "toggle-label");
    const whitespace = document.createElement("input");
    whitespace.type = "checkbox";
    whitespace.checked = expanded.whitespace === true;
    whitespace.onchange = () => {
      if (expanded) expanded.whitespace = whitespace.checked;
      renderExpandedDiff();
      host.querySelector<HTMLInputElement>(".toggle-label input")?.focus();
    };
    toggle.append(whitespace, "Пробелы и переводы строк");
    nav.append(toggle);
    host.append(nav, element("p", `Строки ${diff.from + 1}–${diff.to} из ${diff.total}`, "field-help"));
    const table = document.createElement("table"); table.className = "diff-table";
    const head = document.createElement("tr");
    const columns = expanded.sourceComparison ? ["Строка", "Сравниваемый код", "Текущий код"] : ["Строка", "Ожидалось", "Получено"];
    for (const title of columns) head.append(element("th", title));
    table.append(head);
    for (const line of diff.rows) {
      const tr = document.createElement("tr"); tr.classList.toggle("different", line.different); tr.classList.toggle("focused", line.focused);
      const display = (value: string | null) => value === null ? "∅" : expanded?.whitespace ? visibleWhitespace(value) : value;
      for (const v of [String(line.line), display(line.expected), display(line.actual)]) tr.append(element("td", v));
      const edit = expanded.restoreDoc;
      if (edit && line.different) {
        const restore = element("button", "Восстановить строку", "text-button");
        const snapshot = expanded;
        restore.onclick = () => {
          const view = editors.get(edit.id)?.view;
          if (expanded !== snapshot || active() !== edit || edit.text !== snapshot.original || !view || view.state.readOnly) {
            message("Код изменился. Откройте сравнение заново.");
            return;
          }
          const previous = asEditorText(snapshot.expected);
          const doc = view.state.doc;
          const sourceLine = line.line <= previous.lines ? previous.line(line.line) : undefined;
          const target = line.line <= doc.lines ? doc.line(line.line) : undefined;
          const from = target?.from ?? doc.length;
          const to = target ? Math.min(doc.length, target.to + 1) : doc.length;
          const insert = sourceLine ? (target ? "" : "\n") + sourceLine.text + (target && to > target.to ? "\n" : "") : "";
          view.dispatch({ changes: { from, to, insert }, userEvent: "input.restore" });
          snapshot.original = edit.text;
          snapshot.comparison = undefined;
          renderExpandedDiff();
        };
        const td = element("td", "");
        td.append(restore);
        tr.append(td);
      }
      table.append(tr);
    }
    host.append(table);
    if (focusedAction === "diff-next" || focusedAction === "diff-previous") {
      const target = nav.querySelector<HTMLButtonElement>(`[data-action="${focusedAction}"]:not([disabled])`)
        ?? nav.querySelector<HTMLButtonElement>("button:not([disabled])");
      (target ?? whitespace).focus({ preventScroll: true });
    }
  }
  function expandText(kind: string) {
    $("conflict-source-actions").hidden = true;
    const test = selectedTest(), record = runs.selected, row = record ? runs.result(record, test) : undefined;
    const value = kind === "input" ? test.stdin : kind === "expected" ? test.expected ?? "" : row?.stdout ?? "";
    expanded = { kind, context: exampleContext(), testId: test.id, original: value, expected: test.expected ?? "", diffIndex: 0 };
    text($("text-title"), {input: "Ввод", expected: "Ожидаемый ответ", output: "Вывод", diff: "Различия"}[kind] ?? "Текст");
    const area = $<HTMLTextAreaElement>("expanded-text"); area.value = value;
    area.readOnly = !["input", "expected"].includes(kind); area.hidden = kind === "diff";
    text($("apply-text"), "Применить");
    $("apply-text").hidden = area.readOnly; $("text-error").hidden = true;
    $("copy-output").hidden = kind !== "output";
    $("output-from-diff").hidden = kind !== "diff";
    $("expanded-diff").replaceChildren(); $("expanded-diff").hidden = kind !== "diff";
    if (kind === "diff") renderExpandedDiff();
    const dialog = $<HTMLDialogElement>("text-dialog");
    dialog.toggleAttribute("data-browse", area.readOnly);
    showDialog(dialog);
  }
  function openReadOnlyText(title: string, value: string, other?: string, restoreDoc?: DocumentModel) {
    $("conflict-source-actions").hidden = true;
    const diff = other !== undefined;
    expanded = { kind: diff ? "diff" : "source", context: exampleContext(), testId: selectedTest().id,
      original: diff ? other : value, expected: value, diffIndex: 0, restoreDoc, sourceComparison: diff };
    text($("text-title"), title);
    const area = $<HTMLTextAreaElement>("expanded-text");
    area.value = value;
    area.hidden = diff;
    area.readOnly = true;
    for (const id of ["apply-text", "text-error", "copy-output", "output-from-diff"]) $(id).hidden = true;
    $("expanded-diff").replaceChildren();
    $("expanded-diff").hidden = !diff;
    if (diff) renderExpandedDiff();
    const dialog = $<HTMLDialogElement>("text-dialog");
    dialog.toggleAttribute("data-browse", true);
    showDialog(dialog);
  }
  function previewSnippet(title: string, value: string, language: Language) {
    const snippet = value.replace(/\$\{(?:\d+:)?([^}]*)\}/g, "$1");
    openReadOnlyText(`Вставка · ${title}`, snippet);
    if (screen !== "editor" || active().language !== language || !expanded) return;
    expanded.snippetDoc = active();
    text($("apply-text"), "Вставить в редактор");
    $("apply-text").hidden = false;
  }
  async function importTestText(expected: boolean) {
    const context = exampleContext(), target = selectedTest(), before = expected ? target.expected : target.stdin;
    const choice = await bridge.invoke<Choice | null>("choose_file", {kind: "open", suggested: null});
    if (!choice) return;
    const file = await bridge.invoke<{text: string}>("read_file", {path: choice.path});
    if (context !== exampleContext() || !currentTask().tests.includes(target) || before !== (expected ? target.expected : target.stdin))
      throw Error("Тест изменился во время выбора файла. Повторите импорт.");
    if (expected) { target.has_expected = true; target.expected = file.text; } else target.stdin = file.text;
    changed(); showTest(); runs.scheduleChecks();
  }
  function renderHome() {
    const paths = [...new Set([opened ? undefined : active().path, ...(session.settings.recent_files ?? [])].filter((path): path is string => !!path))];
    const query = normalizeSearch(input("home-search").value);
    const words = query.split(/\s+/);
    const renderGroup = (list: HTMLElement, entries: Catalog["entries"], contest: boolean) => {
      const names = new Map<string, number>();
      for (const { name } of entries) {
        const key = normalizeSearch(name);
        names.set(key, (names.get(key) ?? 0) + 1);
      }
      const filtered = entries.filter(entry => {
        const search = normalizeSearch(entry.name + " " + entry.root);
        return words.every(word => search.includes(word));
      });
      keyedChildren(list, filtered, entry => entry.root, entry => {
        const button = element("button", "", contest ? "contest-entry" : "recent-entry");
        button.innerHTML = icon(contest ? "contest" : "file", 18) +
          '<span class="home-entry-text"><strong></strong></span>' + icon("chevron", 14);
        button.title = entry.root;
        if (contest) button.dataset.contestRoot = entry.root;
        else button.addEventListener("click", () => { void track(() => navigation.openFile(entry.root)).catch(fail); });
        return button;
      }, (button, entry) => {
        text(button.querySelector("strong")!, entry.name);
        const name = normalizeSearch(entry.name);
        const showPath = names.get(name)! > 1 || words.some(word => !name.includes(word));
        const path = button.querySelector<HTMLElement>(".contest-path");
        if (showPath && !path) button.querySelector(".home-entry-text")!.append(element("span", entry.root, "contest-path"));
        if (!showPath) path?.remove();
      });
      return filtered.length;
    };
    const files = renderGroup($("recent-content"), paths.map(path => ({ root: path, name: basename(path) })), false);
    const contests = renderGroup($("home-contests"), catalog.entries, true);
    $("home-file-group").hidden = !files;
    $("home-contest-group").hidden = !contests;
    $("home-search-box").hidden = !paths.length && !catalog.entries.length;
    $("home-empty").hidden = !!(files || contests);
    text($("home-empty-message"), query ? "По вашему запросу ничего не найдено." : "Здесь появятся открытые файлы и контесты.");
    $("home-clear-search").hidden = !query;
  }
  async function copyCurrentSource(doc = active()) {
    if (!navigator.clipboard?.writeText)
      throw new Error("Буфер обмена недоступен. Выделите код и скопируйте Ctrl+C.");
    await navigator.clipboard.writeText(
      editors.get(doc.id)?.view.state.sliceDoc() ?? doc.text,
    );
  }
  async function loadBenchmarkSnapshot(doc: DocumentModel, revision: string): Promise<Program> {
    const source = await bridge.invoke<string>("history", { action: "read", key: sourceKey(doc), revision });
    return { name: `${doc.name} · снимок`, language: doc.language, source, tool: structuredClone(runSettings().tools[doc.language]) };
  }
  async function debugInput(doc: DocumentModel, test: Pick<LocalTest, "name" | "stdin">, requireSelected = false) {
    if (screen !== "editor" || !commandState("debug").enabled) return;
    const context = exampleContext();
    await track(async () => {
      closeTestSettings();
      closeBrowsingPanels(root);
      await Promise.all([...formats.values()]);
      if (disposed || screen !== "editor" || context !== exampleContext() ||
          !session.docs.includes(doc) || (requireSelected && solutionDocument() !== doc) ||
          !commandState("debug").enabled) return;
      if (active() !== doc) selectEditorTab(doc.id, true);
      if (active() === doc) await debug?.start(test);
    });
  }
  async function perform(action: string) {
    if (closing) return;
    if (action === "check-update") return updates?.check(true);
    if (action === "apply-update") return updates?.apply();
    if (action === "reset-layout") {
      workArea.reset();
      if (editorGroupsEnabled()) {
        delete (contestTask() ?? session).editorLayout;
        mount();
        commitEditorLayout();
      }
      return;
    }
    if (["split-editor-right", "split-editor-down", "merge-editor-groups", "open-editor-tab", "new-editor-tab", "close-editor-tab"].includes(action)) {
      const state = commandState(action);
      if (!state.enabled || !state.visible) return;
      switch (action) {
        case "split-editor-right":
        case "split-editor-down": {
          const group = focusedWorkspaceGroup();
          splitEditor(editorLayout, group.id, action === "split-editor-right" ? "right" : "bottom", group.active ?? undefined);
          commitEditorLayout();
          editors.get(active().id)?.focus();
          break;
        }
        case "merge-editor-groups":
          mergeEditorGroups();
          break;
        case "open-editor-tab":
        case "new-editor-tab":
          await openEditorTab(focusedWorkspaceGroup().id, action === "new-editor-tab");
          break;
        case "close-editor-tab":
          await closeEditorTab();
          break;
      }
      return;
    }
    if (action === "recent" && !commandState(action).enabled) return;
    if (action === "toggle-panel") {
      if (screen === "editor") workArea.togglePanel();
      return;
    }
    if (["run-one", "next-failure", "edit-test", "duplicate-test", "toggle-test", "delete-test", "import-input", "import-expected", "expand-input", "expand-expected", "expand-output", "expand-diff"].includes(action) && (screen !== "editor" || !commandState(action).enabled)) return;
    if (action === "debug") {
      const doc = solutionDocument();
      if (!doc || screen !== "editor" || !commandState(action).enabled) return;
      const test = testSettingsPage === "test" ? testBeingEdited() ?? selectedTest() : selectedTest();
      const snapshot = {
        stdin: test.stdin,
        name: /^(?:Ввод|Тест|Пример)\s*\d+$/.test(test.name)
          ? `Пример ${currentTask().tests.indexOf(test) + 1}`
          : test.name,
      };
      await debugInput(doc, snapshot, true);
      return;
    }
    if (action === "breakpoint") {
      if (screen === "editor") debug?.toggle();
      return;
    }
    if (action.startsWith("debug-")) {
      await debug?.action(action.slice(6));
      return;
    }
    if (
      debug?.active &&
      ![
        "run",
        "stop",
        "print",
        "copy-source",
        "save",
        "save-as",
        "settings",
        "close-settings",
        "discover",
        "probe-cpp",
        "probe-python",
        "browse-cpp",
        "browse-python",
        "browse-gdb",
        "palette",
        "standings",
        "round-monitor",
        "help",
        "close-help",
      ].includes(action)
    ) {
      message(`Сначала завершите отладку · ${assignedKey("stop")}.`);
      return;
    }
    if (action === "history") {
      if (screen === "editor")
        await history.open(active(), editors.get(active().id)!);
      return;
    }
    if (action === "snippets")
      return track(async () => {
        await lab?.openSnippets();
      });
    if (action === "structure-builder") {
      openStructures();
      return;
    }
    if (action === "last-experiment")
      return track(async () => {
        await lab?.open("last");
      });
    if (
      ["stress", "diagnostic", "live"].includes(action) &&
      screen === "editor"
    )
      return track(async () => {
        if (activeHelper() && action === "diagnostic") {
          message("Откройте файл решения.");
          return;
        }
        if (action === "stress" && currentTask().source?.interactive) {
          message("Для интерактивной задачи откройте вкладку «Запуск».");
          return;
        }
        await lab?.open(action as "stress" | "diagnostic" | "live");
      });
    if (
      screen !== "editor" &&
      [
        "run",
        "add-test",
        "compare",
        "remove-expected",
        "format",
        "print",
        "copy-output",
        "new-file",
        "file-cpp",
        "file-python",
        "template-current",
      ].includes(action)
    )
      return;
    return track(async () => {
      switch (action) {
        case "export-contest":
        case "export-settings":
        case "import-settings":
        case "import-contest-archive":
          await portableBundle(action);
          break;
        case "apply-contest-archive":
          await importContestArchive();
          break;
        case "close-contest-archive":
          archivePreview = undefined;
          $<HTMLDialogElement>("contest-archive-dialog").close();
          break;
        case "code-outline": await openCodeNavigation("outline"); break;
        case "code-references": await openCodeNavigation("references"); break;
        case "code-rename": await openCodeNavigation("rename"); break;
        case "apply-code-rename": applyRename(); break;
        case "close-code-navigation": codeNavigation.close(); break;
        case "standings": {
          if (monitor.fullscreen) closeMonitor();
          else openMonitor(false);
          break;
        }
        case "round-monitor": openMonitor(false, true, true); break;
        case "dock-monitor": openMonitor(true); break;
        case "atcoder-standings": {
          const round = activeRound();
          if (round?.site && !trainingActive()) await bridge.invoke("open_location", { kind: "url", target: round.scope + "/standings" });
          break;
        }
        case "training": openTrainingPanel(); break;
        case "close-round": roundDialog.close(); break;
        case "check-virtual": await checkVirtual(); break;
        case "judge-catalog": await openJudgeCatalog(); break;
        case "close-judge-catalog": judgeCatalog.close(); break;
        case "keymap":
          renderShortcuts();
          text($("keymap-status"), "Выберите поле и нажмите сочетание.");
          showDialog(keymapDialog);
          break;
        case "close-keymap": keymapDialog.close(); break;
        case "recent": await home(); break;
        case "resume-work": await resumeWork(); break;
        case "open-problem":
        case "open-problem-browser":
          if (action === "open-problem" && currentTask().source) {
            revealTaskTool("statement");
          } else if (currentTask().source)
            await bridge.invoke("open_location", {kind: "url", target: currentTask().source!.url});
          break;
        case "open-cf-extension":
          await bridge.invoke("open_codeforces_extension");
          break;
        case "cf-retry":
          await codeforces.load();
          break;
        case "import-current-problem": {
          const source = currentTask().source?.url;
          if (!source) break;
          await openImport();
          input("import-link").value = source;
          $("import-link-form").dispatchEvent(new Event("submit", { cancelable: true }));
          break;
        }
        case "refresh-missing-materials":
          await refreshMissingMaterials();
          break;
        case "task-options": {
          const task = contestTask();
          if (task) taskFiles(task.id);
          break;
        }
        case "task-note": {
          const task = contestTask();
          if (task) openTaskNote(task.id);
          break;
        }
        case "close-task-note":
          $<HTMLDialogElement>("task-note-dialog").close();
          break;
        case "cf-refresh":
        case "cf-history-more": {
          const problem = !historyPanel.hidden && codeforces.historyProblem;
          const next = action === "cf-history-more" ? codeforces.more() : null;
          if (problem) cfLink.refresh(problem, next?.page ?? 1, next?.provider);
          break;
        }
        case "cf-connection":
          input("cf-handle").value = session.settings.codeforces_handle ?? "";
          cfLink.openConnection();
          break;
        case "cf-login":
          await bridge.invoke("open_location", { kind: "url", target: "https://codeforces.com/enter" });
          break;
        case "atcoder-login":
          await bridge.invoke("open_location", { kind: "url", target: "https://atcoder.jp/login" });
          break;
        case "codeforces-direct": {
          const source = currentTask().source;
          const problem = screen === "editor" && codeforcesProblem(source?.url);
          const solution = solutionDocument();
          if (!problem || !solution) break;
          if (trainingActive()) { message("Сейчас идёт офлайн-тренировка. Проверяйте решение локально до её окончания."); break; }
          if (!solution.text.trim()) { message("В решении пока нет кода."); break; }
          if (new TextEncoder().encode(solution.text).length > 256 * 1024) {
            message("Для отправки исходник должен быть не больше 256 КиБ.");
            break;
          }
          input("cf-handle").value = session.settings.codeforces_handle ?? "";
          cfLink.submit({ problem, language: solution.language, source: solution.text });
          break;
        }
        case "codeforces-verdicts": {
          const fromOverview = document.activeElement === $("overview-submissions");
          if (screen === "editor") workArea.show("submissions");
          if (historyPanel.hidden) showCurrentSubmissionHistory();
          if (fromOverview && !historyPanel.hidden) $("cf-history-title").focus({ preventScroll: true });
          break;
        }
        case "cf-filter-task":
        case "cf-filter-round": {
          const problem = codeforces.historyProblem;
          if (!problem || historyPanel.hidden || codeforces.taskHistory === (action === "cf-filter-task")) break;
          codeforces.setHistoryScope(action === "cf-filter-task");
          renderSubmissionHeading(problem);
          break;
        }
        case "close-cf-history": closeSubmissionHistory(true); break;
        case "codeforces-submit": {
          const problem = screen === "editor" && codeforcesProblem(currentTask().source?.url);
          const solution = solutionDocument();
          if (!problem || !solution) break;
          if (trainingActive()) { message("Сейчас идёт офлайн-тренировка."); break; }
          await copyCurrentSource(solution);
          await bridge.invoke("open_location", {kind: "url", target: problem.submit});
          quiet(`Код скопирован. Вставь его в форму ${judgeName(problem)} и подтверди отправку.`);
          break;
        }
        case "reveal-file":
          if (opened) await bridge.invoke("open_location", {kind: "folder", target: opened.root});
          else if (active().path) await bridge.invoke("open_location", {kind: "file", target: active().path});
          else quiet("Сначала сохраните файл на диск.");
          break;
        case "show-tests":
          if (screen === "editor") {
            closeTestSettings();
            revealTaskTool("tests");
          }
          break;
        case "edit-test": openTestSettings("test"); break;
        case "add-test-alternative": alternativeField()?.focus(); break;
        case "test-sets": openTestSettings("sets"); break;
        case "close-test-sets": closeTestSettings(true); break;
        case "preview-test-folder": await previewTestFolder(); break;
        case "apply-test-folder": await applyTestFolder(); break;
        case "export-test-set": await exportTestSet(); break;
        case "run-test-set":
        case "run-failed-tests": {
          const scope = action === "run-test-set" ? { category: testCategory("test-set-category") } : "failed";
          closeTestSettings();
          await run(scope);
          break;
        }
        case "task-run-settings": openTestSettings("run"); break;
        case "close-task-run-settings": closeTestSettings(true); break;
        case "configure-judge-profile":
          openSettings();
          settingTab("run");
          $<HTMLDetailsElement>("judge-profile-settings").open = true;
          input("judge-run").focus();
          break;
        case "assign-test-output": {
          const task = currentTask(), test = selectedTest();
          const choice = await bridge.invoke<Choice | null>("choose_file", { kind: "open", suggested: null });
          if (!choice) break;
          const file = await bridge.invoke<{ text: string; path: string }>("read_file", { path: choice.path });
          if (currentTask() !== task || !task.tests.includes(test)) break;
          if (new TextEncoder().encode(file.text).length > 1048576) throw Error("Выходной файл превышает 1 МиБ.");
          test.providedOutput = { name: basename(file.path).slice(0, 255), text: file.text };
          changed();
          expectedState();
          break;
        }
        case "judge-browse-cpp":
        case "judge-browse-python": {
          const file = await bridge.invoke<Choice | null>("choose_file", { kind: "tool", suggested: null });
          if (file) input(`judge-tool-${action.slice(13)}`).value = file.path;
          break;
        }
        case "comparison-settings":
          openTestSettings("test");
          if (!$("float-options").hidden) input("test-absolute").focus();
          break;
        case "task-checker":
          closeTestSettings();
          await openTaskTool("checker");
          break;
        case "close-test": closeTestSettings(true); break;
        case "file-language":
          showDialog($<HTMLDialogElement>("language-dialog"));
          break;
        case "close-language":
          $<HTMLDialogElement>("language-dialog").close();
          break;
        case "duplicate-test": {
          if (currentTask().tests.length >= 64) throw Error("Можно добавить до 64 тестов.");
          const copy = duplicateTest(selectedTest()); currentTask().tests.push(copy); currentTask().selectedTest = copy.id; changed(); showTest(); break;
        }
        case "toggle-test": selectedTest().enabled = !selectedTest().enabled; changed(); showTest(); break;
        case "delete-test": {
          const test = testSettingsPage === "test" ? testBeingEdited() : selectedTest();
          if (!test) return;
          removeExample(test.id);
          closeTestSettings(true);
          break;
        }
        case "import-input": await importTestText(false); break;
        case "import-expected": await importTestText(true); break;
        case "next-failure": {
          const tests = currentTask().tests, at = tests.indexOf(selectedTest());
          const program = runs.selected ? runs.program : "";
          const next = [...tests.slice(at + 1), ...tests.slice(0, at)].find(t => t.enabled && isFailure(runs.status(t, program)));
          if (next) { currentTask().selectedTest = next.id; showTest(); needsPersist = true; }
          break;
        }
        case "expand-input": case "expand-expected": case "expand-output": case "expand-diff": expandText(action.slice(7)); break;
        case "close-text": $<HTMLDialogElement>("text-dialog").close(); expanded = null; break;
        case "diff-previous": case "diff-next":
          if (expanded) { expanded.diffIndex += action === "diff-next" ? 1 : -1; renderExpandedDiff(action); }
          break;
        case "apply-text": {
          if (!expanded) break;
          if (expanded.snippetDoc) {
            const doc = expanded.snippetDoc, view = editors.get(doc.id)?.view;
            if (active() !== doc || !view || debug?.active) throw Error("Вернитесь в редактор исходного файла.");
            const selection = view.state.selection.main;
            view.dispatch({ changes: { from: selection.from, to: selection.to, insert: expanded.original },
              selection: { anchor: selection.from + asEditorText(expanded.original).length }, scrollIntoView: true, userEvent: "input.snippet" });
            $<HTMLDialogElement>("text-dialog").close();
            expanded = null;
            view.focus();
            break;
          }
          const test = currentTask().tests.find(t => t.id === expanded!.testId);
          const value = $<HTMLTextAreaElement>("expanded-text").value;
          if (!test || expanded.context !== exampleContext() || (expanded.kind === "input" ? test.stdin : test.expected ?? "") !== expanded.original || new TextEncoder().encode(value).length > 16777216) {
            $("text-error").textContent = "Тест изменился или текст превышает 16 МиБ. Изменения не применены."; $("text-error").hidden = false; break;
          }
          if (expanded.kind === "input") test.stdin = value;
          else { test.has_expected = true; test.expected = value; }
          changed(); showTest(); runs.scheduleChecks(); $<HTMLDialogElement>("text-dialog").close(); expanded = null; break;
        }
        case "reset-task-limit": delete currentTask().localLimitMs; changed(); expectedState(); break;
        case "browser-import":
          await openImport();
          break;
        case "close-import":
          closeImport();
          break;
        case "close-contest-statement":
          $<HTMLDialogElement>("contest-statement-dialog").close();
          break;
        case "solve-from-statement": {
          const dialog = $<HTMLDialogElement>("contest-statement-dialog");
          const id = $("solve-from-statement").dataset.taskId;
          if (dialog.open && screen === "tasks" && id) {
            dialog.close();
            await pickTask(id, undefined, true);
          }
          break;
        }
        case "toggle-import":
          await toggleImport();
          break;
        case "apply-import":
          await applyImport();
          break;
        case "clear-import":
          if (!importSaving) {
            await bridge.invoke("companion", { action: "clear" });
            await refreshInbox();
          }
          break;
        case "companion-help":
          await bridge.invoke("open_reference", { topic: "companion" });
          break;
        case "import-parent": {
          const folder = await bridge.invoke<string | null>("choose_folder");
          if (folder) {
            $("import-parent").textContent = folder;
            $("import-parent").dataset.path = folder;
          }
          break;
        }
        case "copy-source":
          if (screen === "editor") {
            await copyCurrentSource();
            quiet("Решение скопировано.");
          }
          break;
        case "templates":
          openTemplates();
          break;
        case "template-current":
          openTemplates(true);
          break;
        case "close-templates":
          closeTemplates();
          break;
        case "save-templates":
          try {
            await saveTemplates();
          } catch (error) {
            $("templates-error").textContent = readableError(error);
            $("templates-error").hidden = false;
          }
          break;
        case "filter-unsolved":
          if (opened) {
            const state = pageState();
            state.onlyUnsolved = !state.onlyUnsolved;
            state.scroll = 0;
            renderContestScreen();
          }
          break;
        case "close-task-files":
          $<HTMLDialogElement>("task-files-dialog").close();
          break;
        case "close-file-operation":
          fileOperation = undefined;
          fileOperationDialog.close();
          break;
        case "new-task-file":
          if (menuTaskId) {
            $<HTMLDialogElement>("task-files-dialog").close();
            openFileDialog(menuTaskId);
          }
          break;

        case "tasks":
          await taskPicker();
          break;
        case "new-contest":
          await newContestDialog();
          break;
        case "open-contest":
          await openContestFolder();
          break;
        case "draft":
          await leaveContest();
          break;
        case "add-task":
          await addContestTask();
          break;
        case "file-cpp":
          await solutionFile("cpp");
          break;
        case "file-python":
          await solutionFile("python");
          break;
        case "import-solution":
          await importSolution();
          break;
        case "attach-contest":
          await openAttach();
          break;
        case "apply-attach":
          await applyAttach();
          break;
        case "close-attach":
          if (!attachSaving) $<HTMLDialogElement>("attach-dialog").close();
          break;
        case "new-file":
          openFileDialog();
          break;
        case "solved":
          if (contestTask()) {
            await markTask(contestTask()!.id);
            if (screen === "editor" && $("mark-local-task").hidden) editors.get(active().id)?.focus();
          }
          break;
        case "close-new-contest":
          $<HTMLDialogElement>("new-contest-dialog").close();
          break;
        case "close-new-file":
          $<HTMLDialogElement>("new-file-dialog").close();
          break;
        case "contest-parent": {
          const path = await bridge.invoke<string | null>("choose_folder");
          if (path) input("contest-parent").value = path;
          break;
        }
        case "resolve-contest-conflicts":
          await openContestConflicts();
          break;
        case "close-contest-conflicts":
          contestConflictDialog.close();
          break;
        case "copy-contest":
          if (failedContestRoot) {
            const backup = await bridge.invoke<OpenContest>("contest", {
              action: "recovery",
              root: failedContestRoot,
            });
            await newContestDialog(backup.contest);
          } else if (opened) await newContestDialog(opened.contest);
          break;
        case "recover-contest":
          if (opened) {
            const backup = await bridge.invoke<OpenContest>("contest", {
              action: "recovery",
              root: opened.root,
            });
            await newContestDialog(backup.contest);
          }
          break;
        case "reload-contest":
          await reloadContest();
          break;

        case "new":
        case "next-solution":
          await navigation.newDraft();
          break;
        case "open":
          await navigation.openFile();
          break;
        case "save":
          await sourceFiles.save();
          break;
        case "compare-source-conflict": {
          if (opened || screen !== "editor" || !active().path) break;
          const doc = active(), path = doc.path, original = doc.text, originalHash = doc.hash;
          const currentFile = () => !disposed && !closing && !opened && screen === "editor" &&
            active() === doc && doc.path === path && doc.hash === originalHash;
          const disk = await bridge.invoke<{ text: string; hash: string }>("read_file", { path });
          if (!currentFile() || original !== doc.text) throw Error("Буфер изменился. Откройте сравнение заново.");
          openReadOnlyText(`На диске · ${doc.name}`, disk.text, original, doc);
          $("conflict-source-actions").hidden = false;
          const dialog = $<HTMLDialogElement>("text-dialog");
          const snapshot = expanded!;
          const controls = ["conflict-use-disk", "conflict-keep-buffer"].map(id => $<HTMLButtonElement>(id));
          controls.forEach(button => { button.disabled = false; });
          let applying = false;
          const apply = (useDisk: boolean) => { void track(async () => {
            if (applying) return;
            applying = true;
            controls.forEach(button => { button.disabled = true; });
            const buffer = snapshot.original;
            const check = () => {
              if (!currentFile() || expanded !== snapshot || !dialog.open || doc.text !== buffer ||
                  navigation.active || sourceFiles.pending || debug?.active)
                throw Error("Файл или буфер изменился. Откройте сравнение заново.");
            };
            try {
              check();
              const latest = await bridge.invoke<{ hash: string }>("read_file", { path });
              check();
              if (latest.hash !== disk.hash) throw Error("Файл на диске снова изменился.");
              const editor = editors.get(doc.id);
              if (!editor) return;
              if (useDisk) replaceSource(editor.view, disk.text);
              doc.hash = disk.hash;
              doc.savedText = disk.text;
              if (!useDisk) await sourceFiles.save();
              else { sourceError = ""; changed(); await persist(); }
              if (expanded === snapshot && dialog.open) dialog.close();
            } finally {
              applying = false;
              if (expanded === snapshot) controls.forEach(button => { button.disabled = false; });
            }
          }).catch(fail); };
          $("conflict-use-disk").onclick = () => apply(true);
          $("conflict-keep-buffer").onclick = () => apply(false);
          break;
        }
        case "save-as":
          await sourceFiles.save(true);
          break;
        case "restore":
          if (await restoreClosedTab()) break;
          if (opened) await leaveContest();
          await navigation.restoreDraft();
          break;
        case "diff-clipboard":
        case "diff-file": {
          const doc = active(), original = doc.text;
          let other: string;
          if (action === "diff-clipboard") {
            other = await navigator.clipboard.readText();
          } else {
            const file = await bridge.invoke<Choice | null>("choose_file", { kind: "open", suggested: null });
            if (!file) break;
            other = (await bridge.invoke<{ text: string }>("read_file", { path: file.path })).text;
          }
          if (active() !== doc || doc.text !== original) throw Error("Буфер изменился. Откройте сравнение заново.");
          if (other.length > 16 * 1024 * 1024) throw Error("Текст для сравнения превышает 16 МиБ.");
          openReadOnlyText(action === "diff-file" ? "Сравнение с файлом" : "Сравнение с буфером обмена", other, original, doc);
          break;
        }
        case "run-one":
          await run("one");
          break;
        case "run":
          await run();
          break;
        case "stop":
          await stop();
          break;
        case "add-test": {
          if (currentTask().tests.length >= 64)
            throw new Error("Достигнут лимит 64 вводов.");
          const test = newTest(currentTask().tests.length);
          currentTask().tests.push(test);
          currentTask().selectedTest = test.id;
          changed();
          showTest();
          closeTestSettings();
          revealTaskTool("tests");
          $("test-input").focus();
          break;
        }
        case "compare":
          selectedTest().has_expected = true;
          selectedTest().expected ??= "";
          changed();
          showTest();
          $("test-expected").focus();
          await runs.refreshChecks();
          break;
        case "remove-expected": {
          const test = testSettingsPage === "test" ? testBeingEdited() : selectedTest();
          if (!test) break;
          delete test.alternatives;
          test.has_expected = false;
          test.expected = null;
          $("test-alternative-fields").replaceChildren();
          changed();
          showTest();
          await runs.refreshChecks();
          break;
        }
        case "copy-output": {
          const row =
            runs.selected && runs.result(runs.selected, selectedTest());
          if (row) await navigator.clipboard.writeText(row.stdout);
          break;
        }
        case "format":
          await formatDocument(active());
          break;
        case "print":
          $("print-title").textContent = active().path ?? active().name;
          $("print-code").textContent = active().text;
          await bridge.invoke("print_document");
          break;
        case "settings":
          openSettings();
          break;
        case "restart-analysis":
          await intelligence.restart();
          break;
        case "analysis-settings":
          openSettings();
          settingTab("editor");
          break;
        case "update-settings":
          openSettings();
          settingTab("updates");
          break;
        case "close-settings":
          await closeSettings();
          break;
        case "qwen-install-download":
        case "qwen-install-archive":
          await installQwen(action === "qwen-install-archive");
          break;
        case "discover":
          await discoverTools();
          break;
        case "browse-cpp":
        case "browse-python":
        case "browse-gdb": {
          const lang = action.slice(7) as Language;
          const file = await bridge.invoke<Choice | null>("choose_file", {
            kind: "tool",
            suggested: null,
          });
          if (file)
            input(
              (lang as string) === "gdb" ? "setting-gdb" : `tool-${lang}`,
            ).value = file.path;
          break;
        }
        case "probe-cpp":
        case "probe-python":
          await probeTool(action.slice(6) as Language);
          break;
        case "tool-help":
        case "help":
          $("help-dialog").querySelectorAll<HTMLElement>("[data-shortcuts]").forEach(hint => {
            text(hint, hint.dataset.shortcuts!.split(" ").map(assignedKey).join(" / "));
          });
          showDialog($<HTMLDialogElement>("help-dialog"));
          break;
        case "close-help":
          $<HTMLDialogElement>("help-dialog").close();
          break;
        case "reference-python":
          await bridge.invoke("open_reference", { topic: "python" });
          break;
        case "reference-cpp":
          await bridge.invoke("open_reference", { topic: "cpp" });
          break;
        case "undo-example":
          undoExample();
          break;
        case "clear-task-filter":
          taskQuery = "";
          input("task-filter").value = "";
          pageState().scroll = 0;
          $("contest-content").replaceChildren();
          renderTaskRows();
          input("task-filter").focus();
          break;
        case "dismiss":
          $("message").hidden = true;
          break;
        case "palette":
          input("palette-input").value = "";
          renderPalette();
          input("palette-input").setAttribute("aria-expanded", "true");
          showDialog($<HTMLDialogElement>("palette-dialog"));
          input("palette-input").focus();
          break;
        case "close-palette":
          $<HTMLDialogElement>("palette-dialog").close();
          break;
        case "recovery": {
          const list = $("recovery-list");
          list.replaceChildren();
          for (const doc of recovered?.docs ?? []) {
            const button = element("button", doc.name, "recovery-item");
            button.dataset.recovery = doc.id;
            list.append(button);
          }
          showDialog($<HTMLDialogElement>("recovery-dialog"));
          break;
        }
        case "close-recovery":
          $<HTMLDialogElement>("recovery-dialog").close();
          break;
        case "close-peek":
          $<HTMLDialogElement>("peek-dialog").close();
          peek?.destroy();
          peek = null;
          break;
      }
    });
  }
  const click = (event: Event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-action],[data-template-language],[data-template-role],#template-default,[data-task-language],[data-task-statement],[data-task-note],[data-row-solved],[data-row-more],[data-row-file],[data-task],[data-row],[data-file],[data-contest-root],[data-test],[data-settings-tab],[data-line],[data-recovery]",
    );
    if (!target) return;
    const fromToolbar = !!target.closest("#document-actions, #file-actions, #cf-direct-submit");
    if (target.dataset.action) {
      if (target.closest("#test-tools-menu")) $<HTMLDetailsElement>("test-tools-menu").open = false;
      if (target.id === "run-button" && target.dataset.action === "run" && document.activeElement === target) {
        const editor = editors.get(active().id);
        if (editor && !editor.container.hidden) editor.focus();
      }
      if (target.closest("#palette-results"))
        $<HTMLDialogElement>("palette-dialog").close();
      void perform(target.dataset.action)
        .then(() => {
          if (
            fromToolbar &&
            screen === "editor" &&
            !root.querySelector("dialog[open]:not(.lab-dialog)") &&
            [
              "save",
              "save-as",
              "new",
              "open",
              "format",
              "copy-source",
              "codeforces-direct",
              "restore",
            ].includes(target.dataset.action!)
          )
            editors.get(active().id)?.focus();
        })
        .catch(fail);
    } else if (target.dataset.templateLanguage || target.dataset.templateRole || target.id === "template-default") {
      try {
        if (target.id === "template-default" && templateRole !== "solution" && stressTemplateDraft && !templateSaving) {
          stressTemplateDraft[templateRole].language = templateLanguage;
          showTemplate(templateLanguage);
        } else if (target.dataset.templateRole) {
          const role = target.dataset.templateRole as typeof templateRole;
          showTemplate(role === "solution" ? templateLanguage : stressTemplateDraft?.[role].language ?? "cpp", role);
        } else if (target.dataset.templateLanguage) {
          showTemplate(target.dataset.templateLanguage as Language);
        }
      } catch (error) {
        $("templates-error").textContent = readableError(error);
        $("templates-error").hidden = false;
      }
    } else if (target.dataset.taskNote) {
      openTaskNote(target.dataset.taskNote);
    } else if (target.dataset.taskStatement) {
      void track(() => openContestStatement(target.dataset.taskStatement!)).catch(fail);
    } else if (target.dataset.taskLanguage) {
      void track(() =>
        pickTask(
          target.dataset.taskId!,
          target.dataset.taskLanguage as Language,
        ).then(() => {
          if (screen === "editor") $<HTMLDialogElement>("task-files-dialog").close();
        }),
      ).catch(fail);
    } else if (target.dataset.rowSolved) {
      void track(() => markTask(target.dataset.rowSolved!)).catch(fail);
    } else if (target.dataset.rowMore) {
      taskFiles(target.dataset.rowMore);
    } else if (target.dataset.rowFile) {
      void track(() =>
        openRowFile(target.dataset.taskId!, target.dataset.rowFile!),
      ).catch(fail);
    } else if (target.dataset.task) {
      void track(() => pickTask(target.dataset.task!)).catch(fail);
    } else if (target.dataset.row) {
      void track(() => pickTask(target.dataset.row!)).catch(fail);
    } else if (target.dataset.file) {
      void track(() => pickFile(target.dataset.file!)).catch(fail);
    } else if (target.dataset.contestRoot) {
      void track(() => openContestFolder(target.dataset.contestRoot!)).catch(
        fail,
      );
    } else if (target.dataset.test) {
      currentTask().selectedTest = target.dataset.test;
      needsPersist = true;
      showTest();
    } else if (target.dataset.settingsTab)
      settingTab(target.dataset.settingsTab);
    else if (target.dataset.line) {
      const doc = solutionDocument();
      if (doc) {
        selectEditorTab(doc.id, true);
        editors.get(doc.id)?.revealLocation(Number(target.dataset.line), Number(target.dataset.column) || 1);
      }
    }
    else if (target.dataset.recovery) {
      if (opened) {
        message(
          "Откройте отдельный черновик для восстановления прежней версии.",
        );
        return;
      }
      const doc = recovered?.docs.find((d) => d.id === target.dataset.recovery);
      if (doc && recovered) {
        const old = recovered;
        void track(() =>
          navigation.replaceDraft(async () => focusDraft(old, doc)),
        )
          .then(() => $<HTMLDialogElement>("recovery-dialog").close())
          .catch(fail);
      }
    }
  };
  const keyboard = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    const mod = event.ctrlKey || event.metaKey,
      key = /^Key[A-Z]$/.test(event.code)
        ? event.code.slice(3).toLowerCase()
        : event.key.toLowerCase();
    const target = event.target instanceof HTMLElement ? event.target : document.activeElement as HTMLElement | null;
    if (target?.closest("select") && window.CSS?.supports?.("selector(select:open)") && target.closest("select")!.matches(":open")) return;
    const dialog = dockedPanel(root);
    if (dialog && wrapPanelFocus(dialog, event)) return;
    const capture = target?.closest<HTMLInputElement>("[data-key-capture]");
    if (capture && event.key !== "Escape" && event.key !== "Tab") {
      event.preventDefault();
      event.stopPropagation();
      const value = shortcut(event);
      if (value) updateShortcut(capture.dataset.keyCapture!, value);
      return;
    }
    const inPanel = !!dialog?.contains(target);
    if (dialog && ((event.key === "Escape" && (inPanel || $("main-surface").inert)) || (mod && key === "j"))) {
      event.preventDefault();
      event.stopPropagation();
      requestPanelClose(dialog);
      return;
    }
    if (!dialog && event.key === "Escape" && testSettingsPage && target?.closest("#test-settings")) {
      event.preventDefault();
      event.stopPropagation();
      closeTestSettings(true);
      return;
    }
    if (!dialog && event.key === "Escape" && !historyPanel.hidden &&
        (historyPanel.contains(target) || target?.id === "work-tab-submissions" || target?.id === "overview-submissions")) {
      event.preventDefault();
      event.stopPropagation();
      closeSubmissionHistory(true);
      return;
    }
    if (target?.closest(".lab-dialog") && (event.key === "F5" || (mod && event.key === "Enter"))) return;
    if (dialog && (inPanel || $("main-surface").inert)) {
      const tab = target?.closest<HTMLElement>('[role="tab"]');
      if (
        tab &&
        tab.closest('[role="tablist"]') &&
        ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
      ) {
        const tabs = Array.from(
            tab
              .closest('[role="tablist"]')!
              .querySelectorAll<HTMLButtonElement>('[role="tab"]:not([hidden])'),
          ),
          at = tabs.indexOf(tab as HTMLButtonElement),
          next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : (at + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
                  tabs.length;
        event.preventDefault();
        tabs[next]?.click();
        tabs[next]?.focus();
        return;
      }
      if (dialog.id === "palette-dialog" && target === input("palette-input") && event.key === "Enter") {
        event.preventDefault();
        $("palette-results")
          .querySelector<HTMLButtonElement>('[aria-selected="true"]')
          ?.click();
      }
      if (
        dialog.id === "palette-dialog" && target === input("palette-input") &&
        ["ArrowDown", "ArrowUp"].includes(event.key)
      ) {
        event.preventDefault();
        const items = $("palette-results").querySelectorAll("button:not(:disabled)");
        selectPalette(
          paletteIndex + (event.key === "ArrowDown" ? 1 : -1),
          items.length,
        );
        input("palette-input").focus();
      }
      return;
    }
    const keys = shortcut(event);
    const action = keys && Object.entries({ ...shortcutDefaults, ...session.settings.keymap }).find(([, value]) => value === keys)?.[0];
    if (monitor.fullscreen) {
      if (monitor.handleKey(event, target, key) || !action) return;
      event.preventDefault();
      event.stopPropagation();
      if (["palette", "recent", "settings", "help", "stop", "save"].includes(action)) void perform(action).catch(fail);
      return;
    }
    if (monitor.docked && target?.closest("#cf-monitor") && monitor.handleKey(event, target, key)) return;
    if (runConsole?.handleKey(event, target)) return;
    const example = (event.target as HTMLElement).closest?.<HTMLElement>(
      "[data-test]",
    );
    if (
      example &&
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Delete"].includes(event.key)
    ) {
      event.preventDefault();
      if (event.key === "Delete") {
        removeExample(example.dataset.test!);
        $("test-selector")
          .querySelector<HTMLElement>('[aria-selected="true"]')
          ?.focus();
        return;
      }
      const tabs = Array.from($("test-selector").querySelectorAll<HTMLElement>("[data-test]"));
      const at = tabs.indexOf(example);
      if (at < 0) return;
      const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : (at + (["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1) + tabs.length) %
                tabs.length;
      currentTask().selectedTest = tabs[next].dataset.test!;
      needsPersist = true;
      showTest();
      $("test-selector")
        .querySelector<HTMLElement>('[aria-selected="true"]')
        ?.focus();
      return;
    }
    if (mod && key === "f" && screen === "tasks") {
      event.preventDefault();
      input("task-filter").focus();
      input("task-filter").select();
      return;
    }
    if (screen === "contests" && !$("home-search-box").hidden) {
      const search = input("home-search");
      if (mod && key === "f") {
        event.preventDefault();
        search.focus();
        search.select();
        return;
      }
      if (target === search && event.key === "Escape" && search.value) {
        event.preventDefault();
        search.value = "";
        renderHome();
        return;
      }
      if (target === search && event.key === "Enter" && search.value.trim()) {
        const entries = root.querySelectorAll<HTMLButtonElement>("#recent-content button, #home-contests button");
        if (entries.length === 1) { event.preventDefault(); entries[0].click(); }
        return;
      }
    }
    if (
      event.key === "Escape" &&
      (event.target as HTMLElement).id === "task-filter"
    ) {
      event.preventDefault();
      if (taskQuery) {
        taskQuery = "";
        input("task-filter").value = "";
        $("contest-content").replaceChildren();
        renderTaskRows();
      } else
        $("contest-content")
          .querySelector<HTMLElement>(".task-letter")
          ?.focus();
      return;
    }
    if (
      (event.target as HTMLElement).closest?.("#contest-nav") &&
      [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
      ].includes(event.key)
    ) {
      const items = Array.from(
          $("contest-nav").querySelectorAll<HTMLButtonElement>("button"),
        ),
        at = items.indexOf(event.target as HTMLButtonElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : Math.max(
                0,
                Math.min(
                  items.length - 1,
                  at +
                    ({
                      ArrowLeft: -1,
                      ArrowRight: 1,
                      ArrowUp: -1,
                      ArrowDown: 1,
                    }[event.key] ?? 0),
                ),
              );
      event.preventDefault();
      items[next]?.focus();
      return;
    }
    if (mod && event.key === "Tab" && (opened || session.docs.length > 1) && screen === "editor") {
      event.preventDefault();
      const files = opened ? solutionFiles(contestTask()!) : session.docs;
      if (!files.length) return;
      const index = files.findIndex(f => f.id === session.activeId);
      const target = index < 0 ? solutionDocument()?.id
        : files[(index + (event.shiftKey ? -1 : 1) + files.length) % files.length].id;
      if (target) void track(() => pickFile(target)).catch(fail);
      return;
    }
    if (screen === "tasks" && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      const target = event.target as HTMLElement,
        row = target.closest<HTMLElement>("[data-row]");
      if (row) {
        event.preventDefault();
        const rows = Array.from(
          $("contest-content").querySelectorAll<HTMLElement>("[data-row]"),
        );
        const index = rows.indexOf(row);
        const next =
          rows[
            Math.max(
              0,
              Math.min(
                rows.length - 1,
                index + (event.key === "ArrowUp" ? -1 : 1),
              ),
            )
          ];
        const button = next?.querySelector<HTMLElement>("[data-task]");
        button?.focus({ preventScroll: true });
        next?.scrollIntoView?.({ block: "nearest" });
        return;
      }
    }
    if (action === "copy-source" && screen !== "editor" || action === "code-rename" && screen !== "editor") return;
    if (action === "code-definition") {
      event.preventDefault();
      const view = editors.get(active().id)?.view;
      if (view) jumpToDefinition(view);
      return;
    }
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      void perform(action).catch(fail);
    }
  };
  const keymapDialog = $<HTMLDialogElement>("keymap-dialog");
  function renderShortcuts() {
    const list = $("keymap-list");
    list.replaceChildren();
    for (const [action, keys] of Object.entries(shortcutDefaults)) {
      const title = commands.find(row => row[0] === action)?.[1] ?? ({
        "code-definition": "Перейти к объявлению", "debug-next": "Следующий шаг", "debug-stepIn": "Шаг внутрь", "debug-stepOut": "Шаг наружу",
      } as Record<string, string>)[action] ?? action;
      const row = element("div", "", "browse-row");
      const capture = document.createElement("input");
      capture.readOnly = true;
      capture.dataset.keyCapture = action;
      capture.value = session.settings.keymap?.[action] ?? keys;
      capture.setAttribute("aria-label", title);
      const reset = element("button", "Сбросить", "text-button") as HTMLButtonElement;
      reset.disabled = !session.settings.keymap?.[action];
      reset.onclick = () => updateShortcut(action, "");
      row.append(element("span", title), capture, reset);
      list.append(row);
    }
  }
  function updateShortcut(action: string, value: string) {
    const overrides = { ...session.settings.keymap };
    if (value && value !== shortcutDefaults[action]) overrides[action] = value;
    else delete overrides[action];
    if (!validKeymap(overrides)) {
      const conflict = Object.entries({ ...shortcutDefaults, ...session.settings.keymap }).find(([id, keys]) => id !== action && keys === value);
      const title = conflict && (commands.find(row => row[0] === conflict[0])?.[1] ?? conflict[0]);
      text($("keymap-status"), title ? `${value} уже используется командой «${title}».` : "Это сочетание зарезервировано или занято.");
      return;
    }
    session.settings.keymap = overrides;
    renderStatus();
    epoch++;
    needsPersist = true;
    text($("keymap-status"), value ? `Назначено ${value}` : "Возвращено исходное сочетание.");
    renderShortcuts();
    $("keymap-list").querySelector<HTMLInputElement>(`[data-key-capture="${action}"]`)?.focus();
  }
  $("test-form").addEventListener("submit", event => {
    event.preventDefault(); const name = input("test-title-input").value.trim(); if (!name) return;
    const target = testSettingsPage === "test" ? testBeingEdited() : undefined;
    if (!target) { closeTestSettings(true); message("Тест изменился. Откройте параметры заново."); return; }
    const answers = Array.from($("test-alternative-fields").querySelectorAll("textarea"), area => area.value);
    if (answers.some(answer => new TextEncoder().encode(answer).length > 16 * 1024 * 1024)) {
      message("Допустимый ответ превышает 16 МиБ.", true);
      return;
    }
    if (editingTest && !$<HTMLFieldSetElement>("float-options").disabled) {
      const absolute = input("test-absolute"), relative = input("test-relative");
      if (!absolute.reportValidity() || !relative.reportValidity()) return;
      if (absolute.valueAsNumber !== editingTest.absolute) session.settings.absolute_epsilon = absolute.valueAsNumber;
      if (relative.valueAsNumber !== editingTest.relative) session.settings.relative_epsilon = relative.valueAsNumber;
    }
    target.name = name;
    target.enabled = input("test-enabled-input").checked;
    target.category = testCategory("test-category");
    if (target.has_expected && answers.length) target.alternatives = answers;
    else delete target.alternatives;
    editingTest = null;
    changed(); showTest(); runs.scheduleChecks(); closeTestSettings(true);
  });
  $("test-errors-only").addEventListener("change", () => {
    const task = currentTask();
    errorFilterTask = input("test-errors-only").checked ? task : undefined;
    if (errorFilterTask) {
      const program = runs.selected ? runs.program : "";
      if (!isFailure(runs.status(selectedTest(), program))) {
        const first = task.tests.find(test => isFailure(runs.status(test, program)));
        if (first) {
          task.selectedTest = first.id;
          needsPersist = true;
          showTest();
          return;
        }
      }
    }
    renderTestSelector();
  });
  $("code-rename-form").addEventListener("submit", event => {
    event.preventDefault();
    void previewRename().catch(error => { text($("code-navigation-status"), readableError(error)); });
  });
  $("round-training-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!opened || trainingActive()) return;
    const minutes = Number(input("training-minutes").value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return;
    const startedAt = Date.now();
    opened.contest.training = { version: 1, startedAt, deadline: startedAt + minutes * 60_000, attempts: [] };
    epoch++;
    needsPersist = true;
    roundDialog.close();
    renderRoundOverview();
    renderStatus();
    void track(() => persist()).catch(fail);
  });
  for (const field of ["query", "rating", "tag", "unsolved", "queued"])
    $(`judge-catalog-${field}`).addEventListener("input", renderJudgeCatalog);
  $("task-run-limit").addEventListener("change", () => {
    const value = input("task-run-limit").value, ms = Math.round(Number(value)*1000);
    if (value && (!Number.isFinite(ms) || ms < 1 || ms > 600000)) { $("limit-error").textContent = "Введите время от 0,001 до 600 секунд."; $("limit-error").hidden = false; return; }
    $("limit-error").hidden = true;
    if (value) currentTask().localLimitMs = ms; else delete currentTask().localLimitMs;
    changed(); expectedState();
  });
  $("task-run-profile").addEventListener("change", () => {
    const profile = choice("task-run-profile") as RunProfile;
    if (profile === "fast") delete currentTask().runProfile;
    else currentTask().runProfile = profile;
    changed();
    expectedState();
    analyze();
  });
  $("task-output-only").addEventListener("change", () => {
    if (input("task-output-only").checked) currentTask().outputOnly = true;
    else delete currentTask().outputOnly;
    changed();
    expectedState();
  });
  $("task-score-max").addEventListener("change", () => {
    const value = input("task-score-max").value;
    if (value && !input("task-score-max").validity.valid) return;
    if (value) currentTask().scoreMax = Number(value);
    else delete currentTask().scoreMax;
    changed();
    expectedState();
  });
  const editInput = () => {
    selectedTest().stdin = $<HTMLTextAreaElement>("test-input").value;
    changed();
  };
  const editExpected = () => {
    selectedTest().expected = $<HTMLTextAreaElement>("test-expected").value;
    changed();
    runs.scheduleChecks();
  };
  const editChecker = () => {
    const test = testSettingsPage === "test" ? testBeingEdited() : selectedTest();
    if (!test) return;
    test.checker = choice("checker") as LocalTest["checker"];
    changed();
    expectedState();
    runs.scheduleChecks();
  };
  const changeLanguage = () => {
    if (opened) return;
    const doc = active(),
      previous = doc.language;
    const reseed =
      !doc.path &&
      !currentTask().source &&
      doc.text === templateFor(session.settings, previous).text;
    active().language = choice("language") as Language;
    if (!doc.path)
      doc.name = `Без имени.${doc.language === "cpp" ? "cpp" : "py"}`;
    session.lastLanguage = active().language;
    if (reseed) {
      const template = templateFor(session.settings, doc.language),
        editor = editors.get(doc.id)!;
      editor.view.dispatch({
        changes: {
          from: 0,
          to: editor.view.state.doc.length,
          insert: template.text,
        },
        selection: { anchor: template.anchor, head: template.head },
      });
    }
    editors.get(active().id)?.setLanguage(active().language);
    changed();
    analyze();
  };
  const submit = (event: Event) => {
    event.preventDefault();
    void track(saveSettings).catch((error) => {
      $("settings-error").textContent = readableError(error);
      $("settings-error").hidden = false;
    });
  };
  const submitContest = (event: Event) => {
    event.preventDefault();
    void track(createContest).catch((error) => {
      $("new-contest-error").textContent = readableError(error);
      $("new-contest-error").hidden = false;
    });
  };
  const submitFile = (event: Event) => {
    event.preventDefault();
    void track(() =>
      customFile(
        input("new-file-name").value.trim(),
        undefined,
        input("new-file-template").checked,
        newFileTaskId ?? undefined,
        newFileGroup,
      ),
    )
      .then(() => $<HTMLDialogElement>("new-file-dialog").close())
      .catch((error) => {
        $("new-file-error").textContent = readableError(error);
        $("new-file-error").hidden = false;
      });
  };
  const updateSystemTheme = () => {
    if (session.settings.theme === "system") applyTheme();
  };
  const initial = await bridge.invoke<{
    version: string;
    session: unknown;
    warning: string | null;
    theme: string | null;
    update_mode?: UpdateMode;
  }>("initial");
  const restored = restoreSession(initial.session),
    savedView = restored?.lastView;
  if (restored) {
    migration = structuredClone(restored);
    try {
      await bridge.invoke("archive_recovery", { session: migration });
      migration = null;
    } catch (error) {
      fail(error);
    }
    session = restored.editorLayout ? restored : focusDraft(restored);
  } else if (initial.session)
    message("Не удалось восстановить формат черновика.", true);
  else seedDocument(active(), templateFor(session.settings, active().language));
  try {
    recovered = restoreSession(await bridge.invoke("recovered_drafts"));
  } catch (error) {
    fail(error);
  }
  if (initial.theme === "light" || initial.theme === "dark")
    session.settings.theme = initial.theme;
  workArea.restore(session.settings.dock_layout, session.settings.panel_width);
  $("app-version").textContent = initial.version;
  text($("update-current-version"), initial.version);
  mount();
  applyTheme();
  showTest();
  renderStatus();
  startTimer();
  const roundClockTimer = setInterval(renderRoundClock, 1000);
  if (initial.warning) message(initial.warning, true);
  root.addEventListener("click", click);
  document.addEventListener("keydown", keyboard, true);
  prefersDark.addEventListener("change", updateSystemTheme);
  $("test-input").addEventListener("input", editInput);
  $("test-expected").addEventListener("input", editExpected);
  $("checker").addEventListener("change", editChecker);
  $("language").addEventListener("change", () => { changeLanguage(); $<HTMLDialogElement>("language-dialog").close(); });
  $("setting-palette").addEventListener("change", () => {
    paletteDraft.preset = choice("setting-palette") as ThemePalette["preset"];
    renderPalettePreview();
  });
  $("setting-theme").addEventListener("change", () => {
    const mode = choice("setting-theme");
    choose("palette-mode", mode === "system" ? (prefersDark.matches ? "dark" : "light") : mode);
    renderPalettePreview();
  });
  $("palette-mode").addEventListener("change", renderPalettePreview);
  $("palette-colors").addEventListener("input", event => {
    const picker = event.target as HTMLInputElement;
    const color = themeColors.find(name => name === picker.dataset.paletteColor);
    if (!color) return;
    const mode = paletteMode();
    paletteDraft[mode] = { ...paletteDraft[mode], [color]: picker.value };
    renderPalettePreview();
  });
  $("palette-reset").addEventListener("click", () => {
    delete paletteDraft[paletteMode()];
    renderPalettePreview();
  });
  $("settings-form").addEventListener("submit", submit);
  let revealingInvalidSetting = false;
  $("settings-form").addEventListener("invalid", event => {
    if (revealingInvalidSetting) return;
    revealingInvalidSetting = true;
    queueMicrotask(() => { revealingInvalidSetting = false; });
    const field = event.target as HTMLElement;
    const page = field.closest<HTMLElement>("[data-settings-page]")?.dataset.settingsPage;
    if (page) settingTab(page);
    for (let node = field.parentElement; node && node !== $("settings-form"); node = node.parentElement)
      if (node.tagName === "DETAILS") (node as HTMLDetailsElement).open = true;
  }, true);
  $("settings-dialog").addEventListener("cancel", (event) => {
    if (settingsSaving) event.preventDefault();
  });
  $("new-contest-form").addEventListener("submit", submitContest);
  $("new-file-form").addEventListener("submit", submitFile);
  $("palette-input").addEventListener("input", renderPalette);
  $("panel-backdrop").addEventListener("click", () => {
    const panel = dockedPanel(root);
    if (panel?.id === "palette-dialog") requestPanelClose(panel);
  });
  const repositionPanel = () => { if (dockedPanel(root)) syncDock(root); };
  window.addEventListener("resize", repositionPanel);
  input("home-search").addEventListener("input", renderHome);
  $("home-clear-search").addEventListener("click", () => {
    input("home-search").value = "";
    renderHome();
    input("home-search").focus();
  });
  $("palette-dialog").addEventListener("close", () => {
    input("palette-input").setAttribute("aria-expanded", "false");
  });
  input("task-filter").addEventListener("input", () => {
    taskQuery = normalizeSearch(input("task-filter").value);
    if (opened) {
      pageState().scroll = 0;
      $("contest-content").replaceChildren();
      renderTaskRows();
    }
  });
  $("task-note-form").addEventListener("submit", event => {
    event.preventDefault();
    const task = noteTarget?.root === opened?.root && opened?.contest.tasks.find(task => task.id === noteTarget?.task);
    if (!task) return;
    const note = $<HTMLTextAreaElement>("task-note-text").value;
    if (note) task.examples.note = note;
    else delete task.examples.note;
    $<HTMLDialogElement>("task-note-dialog").close();
    noteTarget = undefined;
    changed();
    if (screen === "tasks") renderContestScreen();
  });
  $("task-note-text").addEventListener("input", () => {
    const task = screen === "editor" && workArea.selected("statement") && $("statement-note-content").contains($("task-note-text")) && contestTask();
    if (!task) return;
    const note = $<HTMLTextAreaElement>("task-note-text").value;
    if (note === (task.examples.note ?? "")) return;
    if (note) task.examples.note = note;
    else delete task.examples.note;
    changed();
  });
  contestConflictDialog.addEventListener("cancel", event => {
    if (conflictApplying) event.preventDefault();
  });
  $("contest-conflict-form").addEventListener("submit", event => {
    event.preventDefault();
    void track(applyContestConflicts).catch(error => {
      $("contest-conflict-error").hidden = false;
      text($("contest-conflict-error"), readableError(error));
    });
  });
  $("task-file-operation-form").addEventListener("submit", event => {
    event.preventDefault();
    void track(applyFileOperation).catch(error => {
      $("task-file-operation-error").hidden = false;
      text($("task-file-operation-error"), readableError(error));
    });
  });
  $("templates-dialog").addEventListener("close", () => {
    if (!$<HTMLDialogElement>("templates-dialog").open) destroyTemplateEditor();
  });
  $("templates-dialog").addEventListener("cancel", (event) => {
    if (templateSaving) event.preventDefault();
  });
  $("contest-screen").addEventListener("scroll", rememberTaskPage);
  $("import-dialog").addEventListener("cancel", (event) => {
    if (importSaving) event.preventDefault();
  });
  $("attach-dialog").addEventListener("cancel", (event) => {
    if (attachSaving) event.preventDefault();
  });
  $("attach-target").addEventListener("change", () => {
    $("attach-new-fields").hidden =
      $<HTMLSelectElement>("attach-target").value !== "new";
  });
  $("import-batch").addEventListener("change", () => {
    importBatchKey = $<HTMLSelectElement>("import-batch").value;
    importAssignments.clear();
    $("import-mapping").setAttribute("aria-expanded", "false");
    $("import-error").hidden = true;
    renderImport();
  });
  $("import-link-form").addEventListener("submit", event => {
    event.preventDefault();
    const status = $("import-link-status");
    void track(async () => {
      const url = new URL(input("import-link").value.trim());
      if (url.origin === "https://www.codeforces.com") url.hostname = "codeforces.com";
      if (url.protocol !== "https:" || !["codeforces.com", "atcoder.jp"].includes(url.hostname) ||
          url.username || url.password || url.port) throw Error("Нужна HTTPS-ссылка на Codeforces или AtCoder.");
      url.search = "";
      url.hash = "";
      text(status, "Передаём ссылку в браузер…");
      await cfLink.importUrl(url.href, outcome => {
        if (disposed) return;
        text(status, outcome.message ?? "Импорт завершён.");
        void refreshInbox().catch(importFailure);
      });
    }).catch(error => text(status, readableError(error)));
  });
  $("cf-link-dialog").addEventListener("click", event => {
    const action = (event.target as HTMLElement).closest<HTMLElement>("[data-cf-link]")?.dataset.cfLink;
    if (action) void cfLink.action(action);
  });
  $("cf-handle-form").addEventListener("submit", event => {
    event.preventDefault();
    const handle = input("cf-handle").value.trim();
    if (handle && !/^[a-z0-9_-]{1,24}$/i.test(handle)) {
      text($("cf-link-notice"), "Проверь ник Codeforces.");
      return;
    }
    const next = { ...session.settings };
    if (handle) next.codeforces_handle = handle;
    else delete next.codeforces_handle;
    void track(() => persist(true, false, next)).then(() => {
      const problem = watchedRound();
      if (problem) cfLink.refresh(problem);
      $<HTMLDialogElement>("cf-link-dialog").close();
    }).catch(fail);
  });
  $("import-target").addEventListener("change", () => {
    importAssignments.clear();
    $("import-mapping").setAttribute("aria-expanded", "false");
    $("import-error").hidden = true;
    renderImport();
  });
  $("import-mapping").addEventListener("click", () => {
    const mapping = $("import-mapping");
    mapping.setAttribute("aria-expanded", String(mapping.getAttribute("aria-expanded") !== "true"));
    renderImport();
  });
  $("import-rows").addEventListener("change", (event) => {
    const select = (event.target as HTMLElement).closest<HTMLSelectElement>(
      "select[data-import-entry]",
    );
    if (select) {
      const url = select.dataset.importEntry!;
      importAssignments.set(url, select.value);
      $("import-error").hidden = true;
      renderImport();
      Array.from($("import-rows").querySelectorAll<HTMLSelectElement>("select")).find(item => item.dataset.importEntry === url)?.focus();
    }
  });
  $("import-name").addEventListener("input", () => {
    if (importDraft) importDraft.name = input("import-name").value.trim();
    $<HTMLButtonElement>("apply-import").disabled =
      !input("import-name").value.trim();
  });

  qwenSelect().addEventListener("change", () => {
    qwenStatus = "";
    renderQwenInstall();
  });
  input("setting-qwen-completion").addEventListener("change", renderQwenInstall);
  unlisten.push(...await Promise.all([
    bridge.on("qwen-install-progress", (progress) => {
      if (!qwenInstalling) return;
      if (progress.phase === "download") qwenStatus = `Скачиваем модель… ${progress.percent}%`;
      if (progress.phase === "verify") qwenStatus = "Проверяем архив модели…";
      if (progress.phase === "unpack") qwenStatus = "Распаковываем модель…";
      renderQwenInstall();
    }),
    bridge.on("test-complete", (payload) => runs.acceptResult(payload)),
    bridge.on("run-progress", (payload) => runs.acceptProgress(payload)),
    bridge.on("close-requested", () => {
      void closeApplication().catch(fail);
    }),
  ]));
  try {
    catalog = await bridge.invoke<Catalog>("contest", { action: "catalog" });
    if (catalog.lastRoot) {
      const next = await bridge.invoke<OpenContest>("contest", {
        action: "open",
        root: catalog.lastRoot,
      });
      enterOpened(next);
      const task = next.contest.tasks.find(
        (t) => t.id === next.contest.activeTask,
      );
      if (savedView === "editor" && task?.activeFile) activateTask(task);
    }
    if (savedView === "contests") {
      screen = "contests";
      renderContestScreen();
    }
  } catch (error) {
    if (catalog.lastRoot && String(error).includes("CONFLICT"))
      failedContestRoot = catalog.lastRoot;
    fail(error);
  }
  unlisten.push(
    await bridge.on("companion-change", () => {
      clearTimeout(inboxTimer);
      inboxTimer = setTimeout(() => {
        void refreshInbox(true).catch(fail);
      }, 150);
    }),
  );
  function openStructures() {
    if (!editorGroupsEnabled() || !structures) return;
    structures.sync(active());
    workArea.show("structures", "Структуры данных");
    root.querySelector<HTMLElement>('[data-editor-tab="@structures"]')?.focus();
  }
  structures = new StructurePanel({
    insert: (target, code) => {
      const doc = active(), editor = editors.get(doc.id), view = editor?.view;
      if (!editorGroupsEnabled() || target.id !== doc.id || target.language !== doc.language || !view || view.state.readOnly)
        throw Error("Откройте доступный для записи файл нужного языка.");
      const names = [...code.matchAll(/^(?:class|struct) (Contest\w+)/gm)].map(match => match[1]);
      const existing = names.find(name => new RegExp(`^\\s*(?:class|struct)\\s+${name}\\b`, "m").test(doc.text));
      if (existing) throw Error(`В файле уже есть ${existing}. Переименуйте его перед вставкой.`);
      const { changes, anchor } = structureInsertion(view.state, target.language, code);
      view.dispatch({
        changes,
        selection: { anchor },
        scrollIntoView: true,
        userEvent: "input.snippet",
        annotations: isolateHistory.of("full"),
      });
      selectEditorTab(doc.id, true);
      editor.focus();
      quiet("Структура добавлена в " + doc.name + ".");
    },
    copy: code => navigator.clipboard.writeText(code),
    message,
  });
  workArea.register("structures", structures.element);
  lab = new Workbench(bridge, root, {
    snapshot: () => ({
      docs: session.docs,
      activeId: session.activeId,
      solutionId: opened ? solutionDocument()?.id ?? null : undefined,
      stressFiles: contestTask()?.stressFiles,
      stressPreset: currentTask().stressPreset,
      sourceRoles: Object.fromEntries(contestTask()?.files.filter(file => file.stressRole).map(file => [file.id, file.stressRole]) ?? []),
      tests: currentTask().tests,
      selectedTest: currentTask().selectedTest,
      settings: { ...runSettings(), run_ms: runLimit(runSettings(), currentTask()) },
      context: JSON.stringify([opened?.root ?? null, currentTask().id]),
      dark: dark(),
    }),
    busy: () =>
      !!runs.active ||
      !!runs.preparing ||
      !!debug?.active ||
      navigation.active ||
      closing,
    discoverTools: findTools,
    openTaskTool,
    prepareStressFiles,
    openTaskFile: pickFile,
    useBuiltInComparison,
    showPanel: (title, stress) => {
      workArea.close(stress ? "workbench" : "stress");
      workArea.show(stress ? "stress" : "workbench", title);
    },
    showConsole: () => workArea.show("run"),
    hidePanel: () => { workArea.close("workbench"); workArea.close("stress"); },
    changed: () => renderStatus(),
    message,
    snippets: async (value: Snippets) => {
      await persist(true, false, { snippets: value });
      applyTheme();
      quiet("Сниппеты сохранены.");
    },
    previewSnippet,
    openStructures,
    listBenchmarkSnapshots: doc => bridge.invoke("history", { action: "list", key: sourceKey(doc) }),
    loadBenchmarkSnapshot,
    debugCounterexample: debugInput,
    saveStressPreset: (context, value) => {
      if (context !== exampleContext()) return;
      currentTask().stressPreset = value;
      changed();
    },
    addExample: (input, expected, notes, context, checker, experiment) => {
      if (context !== JSON.stringify([opened?.root ?? null, currentTask().id]))
        throw new Error("Вернитесь к задаче, для которой найден контрпример.");
      const task = currentTask(),
        existing = task.tests.find(
          (t) =>
            t.stdin === input &&
            t.has_expected === (expected !== null) &&
            t.expected === expected &&
            t.checker === checker,
        );
      if (existing) {
        task.selectedTest = existing.id;
        showTest();
        message("Этот пример уже добавлен.");
        return;
      }
      if (task.tests.length >= 64) throw new Error("В задаче уже 64 теста.");
      const test: LocalTest = {
        ...newTest(task.tests.length),
        name: `Контрпример ${task.tests.length + 1}`,
        stdin: input,
        has_expected: expected !== null,
        expected,
        checker,
        notes,
        category: "regression",
        ...(experiment ? { experiment } : {}),
      };
      task.tests.push(test);
      task.selectedTest = test.id;
      changed();
      showTest();
      message("Контрпример добавлен в тесты.");
    },
  });
  runConsole = new RunConsole($("run-console"), bridge, {
    target: () => ({
      context: exampleContext(),
      file: solutionDocument()?.name,
      live: !!currentTask().source?.interactive && !currentTask().outputOnly,
      example: selectedTest().stdin,
    }),
    state: () => lab!.consoleState,
    busy: () => completionBusy() || navigation.active || closing || screen !== "editor",
    start: input => track(() => lab!.startConsole(input)),
    stop: () => track(stop),
  });
  workArea.register("run", runConsole.element);
  workArea.register("workbench", $("lab-dialog"));
  workArea.register("stress", $("lab-dialog"), () => {
    void track(() => lab!.openStressPane()).catch(fail);
  });
  debug = new DebuggerUI(bridge, root, {
    showPanel: () => workArea.show("debug", "Отладка"),
    hidePanel: () => workArea.close("debug"),
    current: () => ({
      doc: active(),
      editor: editors.get(active().id)!,
      settings: session.settings,
      test: selectedTest(),
    }),
    discoverTools: findTools,
    key: sourceKey,
    busy: () =>
      !!runs.active ||
      !!runs.preparing ||
      !!lab?.active ||
      navigation.active ||
      closing ||
      sourceFiles.pending > 0 ||
      screen !== "editor",
    changed: () => {
      needsPersist = true;
      renderStatus();
    },
    message,
    beforeStart: async (doc) => {
      const recorder = new HistoryRecorder(bridge);
      await recorder.record(doc, "debug");
      if (recorder.warning) message(recorder.warning, true);
    },
  });
  workArea.register("debug", root.querySelector<HTMLElement>(".debug-panel")!);
  editors.forEach((editor, key) => {
    const doc =
      session.docs.find((d) => d.id === key) ?? contestDocuments.get(key);
    if (doc) debug!.initEditor(doc, editor);
  });
  await Promise.all([lab.init().catch(fail), debug.init().catch(fail), refreshInbox().catch(fail)]);
  if (initial.update_mode) {
    updates = new Updates(bridge, root, initial.update_mode, updateBusy, installUpdate, message);
    updates.start();
  }
  return {
    get debugger() {
      return debug!;
    },
    get workbench() {
      return lab!;
    },
    get contest() {
      return opened;
    },
    get screen() {
      return screen;
    },
    getTemplateEditor: () => templateEditor,
    selectTask: pickTask,
    selectFile: pickFile,
    openContest: openContestFolder,
    createContest,
    applyImport,
    applyAttach,
    refreshInbox,
    get session() {
      return session;
    },
    getEditor: (documentId: string) => editors.get(documentId),
    perform,
    closeApplication,
    dispose() {
      debug?.dispose();
      updates?.dispose();
      history.dispose();
      codeforces.dispose();
      monitor.dispose();
      cfLink.dispose();
      lab?.dispose();
      disposed = true;
      clearInterval(timer);
      clearInterval(roundClockTimer);
      runs.dispose();
      clearTimeout(inboxTimer);
      clearTimeout(noticeTimer);
      clearTimeout(undoTimer);
      workArea.dispose();
      editorSurface.dispose();
      intelligence.dispose();
      peek?.destroy();
      cancelAnimationFrame(pageFrame);
      destroyTemplateEditor();
      editors.forEach((e) => e.destroy());
      unlisten.forEach((stop) => stop());
      root.removeEventListener("click", click);
      window.removeEventListener("resize", repositionPanel);
      document.removeEventListener("keydown", keyboard, true);
      prefersDark.removeEventListener("change", updateSystemTheme);
    },
  };
}
