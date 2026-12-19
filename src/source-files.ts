import type { Bridge } from "./bridge";
import type { DocumentModel } from "./model";
import { basename } from "./model";
import { HistoryRecorder, sourceKey } from "./source-history";

export type FileChoice = { path: string; hash: string | null };
type SourceContext = {
  doc: DocumentModel;
  contestRoot: string | null;
  editing: boolean;
  transitioning: boolean;
};
type SourceHost = {
  current(): SourceContext;
  persist(): Promise<void>;
  remember(doc: DocumentModel): void;
  changed(): void;
  analyze(): void;
  pathInUse?(path: string, doc: DocumentModel): boolean;
  statusChanged(): void;
  message(text: string, danger?: boolean): void;
  quiet(text: string): void;
  writeError?(text: string | null): void;
};

/** Owns explicit source writes, including Save As and the saved disk identity. */
export class SourceFiles {
  private writing = false;
  constructor(
    private bridge: Bridge,
    private host: SourceHost,
  ) {}
  get pending() {
    return this.writing ? 1 : 0;
  }

  async save(as = false) {
    const context = this.host.current();
    if (context.contestRoot && !context.editing) {
      await this.host.persist();
      return;
    }
    if (this.writing || (!context.contestRoot && context.transitioning)) return;
    this.writing = true;
    this.host.writeError?.(null);
    this.host.statusChanged();
    try {
      if (context.contestRoot)
        await this.saveContest(context.doc, context.contestRoot, as);
      else await this.saveStandalone(context.doc, as);
    } catch (error) {
      this.host.writeError?.(String(error));
      throw error;
    } finally {
      this.writing = false;
      this.host.statusChanged();
    }
  }

  private async record(doc: DocumentModel, text: string) {
    const recorder = new HistoryRecorder(this.bridge);
    if (doc.savedText !== text)
      await recorder.record(doc, "previous_save", doc.savedText);
    await recorder.record(doc, "save", text);
    return recorder;
  }

  private async saveStandalone(doc: DocumentModel, as: boolean) {
    let path = doc.path,
      expectedHash: string | null = doc.hash || null;
    if (!path || as) {
      const choice = await this.bridge.invoke<FileChoice | null>(
        "choose_file",
        {
          kind: "save",
          suggested:
            doc.path ?? `solution.${doc.language === "cpp" ? "cpp" : "py"}`,
        },
      );
      if (!choice) return;
      path = choice.path;
      expectedHash = choice.hash;
    }
    if (this.host.pathInUse?.(path, doc))
      throw Error("Этот файл уже открыт в другой вкладке.");
    const text = doc.text;
    const recorder = await this.record(doc, text);
    const hash = await this.bridge.invoke<string>("save_file", {
      path,
      text,
      expectedHash,
    });
    const previous = sourceKey(doc);
    Object.assign(doc, { path, name: basename(path), hash, savedText: text });
    if (previous !== sourceKey(doc)) await recorder.inherit(doc, previous);
    this.host.remember(doc);
    await recorder.record(doc, "save", text);
    this.host.changed();
    await this.host.persist();
    this.host.analyze();
    if (recorder.warning)
      this.host.message(`Код сохранён: ${doc.name}. ${recorder.warning}`, true);
    else this.host.quiet(`Сохранено: ${doc.name}`);
  }

  private async saveContest(doc: DocumentModel, root: string, as: boolean) {
    if (as) {
      const choice = await this.bridge.invoke<FileChoice | null>(
        "choose_file",
        { kind: "save", suggested: doc.name },
      );
      if (!choice) return;
      if (choice.path.toLowerCase().startsWith(root.toLowerCase() + "\\"))
        throw Error(
          "Для файла внутри контеста используйте кнопку «+» рядом с файлами.",
        );
      await this.bridge.invoke("save_file", {
        path: choice.path,
        text: doc.text,
        expectedHash: choice.hash,
      });
      this.host.quiet("Копия сохранена.");
      return;
    }
    const recorder = await this.record(doc, doc.text);
    await this.host.persist();
    this.host.statusChanged();
    if (recorder.warning)
      this.host.message(`Сохранено. ${recorder.warning}`, true);
    else this.host.quiet("Сохранено.");
  }
}
