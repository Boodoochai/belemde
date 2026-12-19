import { id, newTask, newDocument, languageFromPath } from "./model";
import type {
  Language,
  Task,
  DocumentModel,
  Settings,
  Session,
  FileTemplate,
} from "./model";
import { normalizedTemplate } from "./templates";
import { namedStressRole } from "./stress-files";
import type { StressRole } from "./stress-files";
import type { EditorLayout } from "./editor-layout";
export type ContestFile = {
  id: string;
  name: string;
  language: Language;
  stressRole?: StressRole;
  historyName?: string;
  text: string;
  hash: string;
  anchor: number;
  head: number;
  scroll: number;
};
export type ContestTask = {
  id: string;
  label: string;
  solved: boolean;
  files: ContestFile[];
  activeFile: string | null;
  editorLayout?: EditorLayout;
  stressFiles?: Partial<Record<StressRole, string | null>>;
  examples: Task;
};
export type Contest = {
  version: 1;
  name: string;
  language: Language;
  tasks: ContestTask[];
  activeTask: string | null;
  training?: Training;
};
export type Training = { version: 1; startedAt: number; deadline: number; attempts: {
  taskId: string; at: number; kind: "local" | "judge"; verdict: string; runId: string;
}[] };
export type OpenContest = { root: string; contest: Contest };
export type Catalog = {
  parent: string;
  lastRoot: string | null;
  entries: { root: string; name: string }[];
};
export type TaskHelper = "checker" | StressRole;
export function taskHelper(name: string): TaskHelper | undefined {
  return name.toLowerCase() === "check.cpp" ? "checker" : namedStressRole(name);
}
function reservedTool(name: string) {
  return taskHelper(name) || /^brute\.(cpp|py)$/i.test(name);
}
export function solutionFiles(task: ContestTask) {
  return task.files.filter(file => !taskHelper(file.name) && !file.stressRole && !/^(?:interactor|scorer)\.(cpp|py)$/i.test(file.name));
}
export function hasTaskWork(task: ContestTask) {
  return task.files.some(file => (!taskHelper(file.name) && !file.stressRole) || !!file.text.trim());
}
export function taskLabel(index: number): string {
  let n = index + 1,
    s = "";
  while (n) {
    n--;
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26);
  }
  return s;
}
export function addTask(contest: Contest): ContestTask {
  if (contest.tasks.length >= 128) throw new Error("В контесте уже 128 задач.");
  const examples = newTask("");
  const task: ContestTask = {
    id: examples.id,
    label: taskLabel(contest.tasks.length),
    solved: false,
    files: [],
    activeFile: null,
    examples,
  };
  contest.tasks.push(task);
  return task;
}
export function newContest(name: string, language: Language, taskCount = 15): Contest {
  const contest: Contest = {
    version: 1,
    name,
    language,
    tasks: [],
    activeTask: null,
  };
  for (let i = 0; i < taskCount; i++) addTask(contest);
  return contest;
}
export function validFilename(name: string): boolean {
  const stem = name.split(".")[0];
  return (
    name.length > 0 &&
    name.length <= 96 &&
    !/[<>:"/\\|?*\u0000-\u001f]/.test(name) &&
    !/[. ]$/.test(name) &&
    !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem) &&
    /\.(cpp|cc|cxx|py|pyw)$/i.test(name)
  );
}
export function addFile(
  task: ContestTask,
  name: string,
  template?: FileTemplate,
): ContestFile {
  if (!validFilename(name))
    throw new Error("Укажите имя .cpp или .py без символов пути.");
  if (task.files.some((f) => f.name.toLowerCase() === name.toLowerCase()))
    throw new Error("Файл с таким именем уже есть.");
  if (!reservedTool(name) && task.files.filter(file => !reservedTool(file.name)).length >= 16)
    throw new Error("В задаче уже 16 файлов помимо чекера и файлов стресс-теста.");
  const file: ContestFile = {
    id: id("f"),
    name,
    language: languageFromPath(name),
    text: "",
    hash: "",
    anchor: 0,
    head: 0,
    scroll: 0,
  };
  if (template) {
    const t = normalizedTemplate(template);
    file.text = t.text;
    file.anchor = t.anchor;
    file.head = t.head;
  }
  const helpers = task.files.findIndex(f => !!taskHelper(f.name));
  if (!taskHelper(name) && helpers >= 0) task.files.splice(helpers, 0, file);
  else task.files.push(file);
  task.activeFile = file.id;
  return file;
}
export function standardFile(
  task: ContestTask,
  language: Language,
  template?: FileTemplate,
): ContestFile {
  const name = language === "cpp" ? "main.cpp" : "main.py";
  const file = task.files.find((f) => f.name.toLowerCase() === name);
  if (file) {
    task.activeFile = file.id;
    return file;
  }
  return addFile(task, name, template);
}
export function filePath(root: string, task: ContestTask, file: ContestFile) {
  return root.replace(/[\\/]$/, "") + "\\" + task.label + "\\" + file.name;
}
export function fileDocument(
  root: string,
  task: ContestTask,
  file: ContestFile,
): DocumentModel {
  const doc = newDocument(file.language, false, task.id);
  return {
    ...doc,
    id: file.id,
    name: file.name,
    path: filePath(root, task, file),
    ...(file.historyName ? { historyPath: filePath(root, task, { ...file, name: file.historyName }) } : {}),
    text: file.text,
    savedText: file.text,
    hash: file.hash,
  };
}
export function taskSession(
  opened: OpenContest,
  task: ContestTask,
  settings: Settings,
  documents: Map<string, DocumentModel>,
): Session {
  const docs = task.files.map((file) => {
    let doc = documents.get(file.id);
    if (!doc) {
      doc = fileDocument(opened.root, task, file);
      documents.set(file.id, doc);
    }
    return doc;
  });
  if (!docs.length) throw new Error("У задачи ещё нет решения.");
  return {
    version: 4,
    docs,
    tasks: [task.examples],
    activeId: task.activeFile ?? docs[0].id,
    lastLanguage: opened.contest.language,
    settings,
    recent: [],
    folder: null,
    workspace: { path: null, hash: "", dirty: false },
  };
}

/** Copy a standalone file and its examples without overwriting a contest solution. */
export function attachDocument(
  base: Contest,
  session: Session,
  position: { anchor: number; head: number; scroll: number },
) {
  const contest = structuredClone(base),
    doc = session.docs.find((d) => d.id === session.activeId)!;
  const examples = session.tasks.find((t) => t.id === doc.taskId)!;
  const linked = examples.source
    ? contest.tasks.filter(
        (t) => t.examples.source?.url === examples.source!.url,
      )
    : [];
  if (linked.length > 1)
    throw new Error("Несколько задач контеста имеют одинаковую ссылку.");
  const untouched = (t: ContestTask) =>
    !t.solved &&
    !hasTaskWork(t) &&
    !t.examples.source &&
    !t.examples.name &&
    !t.examples.contest &&
    t.examples.tests.length === 1 &&
    t.examples.tests[0].name === "Тест 1" &&
    !t.examples.tests[0].stdin &&
    !t.examples.tests[0].has_expected &&
    t.examples.tests[0].expected === null &&
    t.examples.tests[0].checker === "tokens" &&
    t.examples.tests[0].enabled &&
    !t.examples.tests[0].notes;
  const task = linked[0] ?? contest.tasks.find(untouched) ?? addTask(contest);
  if (untouched(task))
    task.examples = { ...structuredClone(examples), id: task.id };
  else {
    for (const test of examples.tests) {
      if (
        task.examples.tests.some(
          (t) =>
            t.stdin === test.stdin &&
            t.has_expected === test.has_expected &&
            t.expected === test.expected &&
            t.checker === test.checker &&
            t.enabled === test.enabled &&
            t.notes === test.notes,
        )
      )
        continue;
      if (task.examples.tests.length >= 64)
        throw new Error("В задаче будет больше 64 примеров. Файл не добавлен.");
      task.examples.tests.push({ ...structuredClone(test), id: id("t") });
    }
  }
  const original =
    validFilename(doc.name) && languageFromPath(doc.name) === doc.language
      ? doc.name
      : `main.${doc.language === "cpp" ? "cpp" : "py"}`;
  let name = original,
    n = 2;
  while (task.files.some((f) => f.name.toLowerCase() === name.toLowerCase()))
    name = original.replace(/(\.[^.]+)$/, ` (${n++})$1`);
  const file = addFile(task, name);
  Object.assign(file, { text: doc.text, ...position });
  contest.activeTask = task.id;
  return { contest, taskId: task.id, fileId: file.id };
}
