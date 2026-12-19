import {
  initialSession,
  newDocument,
  newTask,
  taskFor,
  runLimit,
  effectiveRunSettings,
} from "./model";
import { seedDocument, templateFor } from "./templates";
import type { DocumentModel, Session, Language, Settings, LocalTest } from "./model";

/** One visible work unit. Legacy records are archived before this normalization. */
export function focusDraft(
  source: Session,
  document = source.docs.find((d) => d.id === source.activeId)!,
): Session {
  const doc = structuredClone(document),
    examples = structuredClone(taskFor(source, document));
  if (!examples.tests.length) {
    const empty = newTask("");
    examples.tests = empty.tests;
  }
  if (!examples.tests.some((t) => t.id === examples.selectedTest))
    examples.selectedTest = examples.tests[0].id;
  return {
    version: 4,
    ...(source.lastView ? { lastView: source.lastView } : {}),
    docs: [doc],
    tasks: [examples],
    activeId: doc.id,
    lastLanguage: doc.language,
    settings: structuredClone(source.settings),
    recent: [],
    folder: null,
    workspace: { path: null, hash: "", dirty: false },
  };
}
export function freshDraft(settings: Settings, language: Language): Session {
  const session = initialSession();
  session.settings = structuredClone(settings);
  session.lastLanguage = language;
  session.docs[0] = newDocument(language, false, session.tasks[0].id);
  session.docs[0].name = `Без имени.${language === "cpp" ? "cpp" : "py"}`;
  seedDocument(session.docs[0], templateFor(settings, language));
  session.activeId = session.docs[0].id;
  return session;
}
/** Execution identity excludes expectations/comparison and appearance settings. */
export function executionKey(session: Session): string {
  const doc = session.docs.find((d) => d.id === session.activeId)!,
    settings = effectiveRunSettings(session.settings, taskFor(session, doc));
  return JSON.stringify([
    doc.id,
    doc.text,
    doc.language,
    settings.tools[doc.language],
    runLimit(settings, taskFor(session, doc)),
    taskFor(session, doc).source?.interactive === true,
    settings.compile_ms,
    settings.output_bytes,
    taskFor(session, doc).tests.map((test) => [test.id, test.stdin]),
  ]);
}
export function programKey(
  session: Session,
  doc = session.docs.find((d) => d.id === session.activeId)!,
  checker?: DocumentModel,
  scorer?: DocumentModel,
): string {
  const task = taskFor(session, doc), s = effectiveRunSettings(session.settings, task);
  return JSON.stringify([
    doc.id,
    doc.text,
    doc.language,
    s.tools[doc.language],
    task.runProfile ?? "fast",
    task.outputOnly === true,
    task.scoreMax ?? null,
    runLimit(s, task),
    task.source?.interactive === true,
    s.compile_ms,
    s.output_bytes,
    ...(checker ? [[checker.id, checker.text, s.tools.cpp]] : []),
    ...(scorer ? [[scorer.id, scorer.text, s.tools[scorer.language]]] : []),
  ]);
}
export function checkKey(test: LocalTest, settings: Settings, custom = false): string {
  return JSON.stringify([
    test.has_expected,
    test.expected,
    test.alternatives,
    test.providedOutput,
    ...(custom ? [] : [test.checker, settings.absolute_epsilon, settings.relative_epsilon]),
  ]);
}
