import type { Bridge } from "./bridge";
import type { FileChoice } from "./source-files";
import type { Session } from "./model";
import { basename, languageFromPath, restoreSession } from "./model";
import { focusDraft, freshDraft } from "./draft";

type NavigationContext = {
  session: Session;
  standalone: Session | null;
  opened: boolean;
  screen: "editor" | "contests" | "tasks";
  epoch: number;
  dirty: boolean;
  running: boolean;
  preparing: boolean;
  writing: boolean;
  debugging: boolean;
};
type NavigationHost = {
  current(): NavigationContext;
  persist(): Promise<void>;
  savesIdle(): Promise<void>;
  stopAndWait(): Promise<void>;
  formatsIdle(): Promise<unknown>;
  cancelPreparation(): void;
  closeDebugger(): void;
  detachContest(): Promise<void>;
  commitDraft(session: Session): void;
  transitionChanged(inert: boolean): void;
  message(text: string): void;
};

/** Coordinates durable transitions; editor models and rendering stay with the workspace. */
export class Navigation {
  private transitioning = false;
  constructor(
    private bridge: Bridge,
    private host: NavigationHost,
  ) {}
  get active() {
    return this.transitioning;
  }

  private begin(inert: boolean) {
    this.transitioning = true;
    this.host.transitionChanged(inert);
  }
  private finish() {
    this.transitioning = false;
    this.host.transitionChanged(false);
  }
  async travel(work: () => Promise<void>, stopRun = false, skipSave = false) {
    const context = this.host.current();
    if (context.debugging) {
      this.host.message("Сначала завершите отладку · Shift+F5.");
      return;
    }
    this.host.closeDebugger();
    if (this.active || context.writing) {
      this.host.message("Дождитесь завершения текущего действия.");
      return;
    }
    this.host.cancelPreparation();
    this.begin(true);
    try {
      if (stopRun) await this.host.stopAndWait();
      await this.host.formatsIdle();
      if (skipSave) await this.host.savesIdle().catch(() => {});
      else {
        await this.host.persist();
        if (this.host.current().dirty) await this.host.persist();
      }
      await work();
    } finally {
      this.finish();
    }
  }

  async replaceDraft(next: () => Promise<Session | null>) {
    const context = this.host.current();
    if (context.debugging) {
      this.host.message("Сначала завершите отладку · Shift+F5.");
      return;
    }
    this.host.closeDebugger();
    if (
      this.active ||
      context.running ||
      context.preparing ||
      context.writing
    ) {
      this.host.message("Дождитесь завершения текущего действия.");
      return;
    }
    this.begin(false);
    try {
      if (context.opened) await this.host.persist();
      const at = this.host.current().epoch,
        draft = await next();
      if (!draft) return;
      await this.host.savesIdle();
      if (this.host.current().epoch !== at)
        throw Error(
          "Черновик изменился во время открытия. Повторите действие.",
        );
      const current = this.host.current(),
        snapshot = structuredClone(current.standalone ?? current.session);
      await this.bridge.invoke("checkpoint_draft", { session: snapshot });
      if (this.host.current().epoch !== at)
        throw Error("Черновик изменился; замена отменена.");
      draft.settings = structuredClone(this.host.current().session.settings);
      if (draft.docs[0].path) draft.settings.recent_files = [draft.docs[0].path, ...(draft.settings.recent_files ?? []).filter(p => p.toLowerCase() !== draft.docs[0].path!.toLowerCase())].slice(0, 20);
      draft.lastView = "editor";
      this.host.transitionChanged(true);
      await this.bridge.invoke("persist", { session: draft });
      if (this.host.current().epoch !== at) {
        await this.host.persist();
        throw Error("Код изменился; открытие отменено.");
      }
      try {
        await this.host.detachContest();
      } catch (error) {
        const live = this.host.current();
        await this.bridge.invoke("persist", {
          session: {
            ...snapshot,
            settings: structuredClone(live.session.settings),
            lastView: live.screen,
          },
        });
        throw error;
      }
      this.host.commitDraft(draft);
    } finally {
      this.finish();
    }
  }

  async newDraft() {
    await this.replaceDraft(async () => {
      const { session } = this.host.current();
      return freshDraft(
        session.settings,
        session.docs.find((d) => d.id === session.activeId)!.language,
      );
    });
  }
  async restoreDraft() {
    await this.replaceDraft(async () => {
      const old = restoreSession(await this.bridge.invoke("previous_draft"));
      if (!old) {
        this.host.message("Предыдущего черновика пока нет.");
        return null;
      }
      return old.editorLayout ? old : focusDraft(old);
    });
  }
  async openFile(recentPath?: string) {
    await this.replaceDraft(async () => {
      const choice = recentPath ? { path: recentPath, hash: null } : await this.bridge.invoke<FileChoice | null>(
        "choose_file",
        { kind: "open", suggested: null },
      );
      if (!choice) return null;
      const file = await this.bridge.invoke<{
        path: string;
        text: string;
        hash: string;
      }>("read_file", { path: choice.path });
      const next = freshDraft(
        this.host.current().session.settings,
        languageFromPath(file.path),
      );
      Object.assign(next.docs[0], file, {
        savedText: file.text,
        name: basename(file.path),
      });
      next.settings.recent_files = [file.path, ...(next.settings.recent_files ?? []).filter(p => p.toLowerCase() !== file.path.toLowerCase())].slice(0, 20);
      return next;
    });
  }
}
