import { readDockLayout, type DockLayout, type ToolPane } from "./dock-layout";
import { toolTab } from "./editor-layout";
import { dockedPanel, requestPanelClose, updatePanelToggle } from "./ui-navigation";

export type ToolTab = { key: string; id: ToolPane; title: string; content: HTMLElement; transient: boolean };
type Host = {
  activate(key: string): void;
  deactivate(key: string): void;
  refresh(): void;
  changed(layout: DockLayout): void;
};

/** Provides live tool contents to the same surface that renders files. */
export class WorkArea {
  layout = readDockLayout();
  private panes = new Map<ToolPane, HTMLElement>();
  private offered = new Map<ToolPane, string>([["tests", "Тесты"], ["run", "Запуск"]]);
  private temporary = new Map<ToolPane, string>();
  private callbacks = new Map<ToolPane, () => void>();
  private visible = new Set<ToolPane>();
  private context?: string;

  constructor(private root: HTMLElement, private host: Host) {
    root.querySelector("#panel-toggle")!.addEventListener("click", () => this.togglePanel());
  }

  register(id: ToolPane, pane: HTMLElement, onShow?: () => void) {
    this.panes.set(id, pane);
    if (onShow) this.callbacks.set(id, onShow);
    pane.id ||= `work-${id}`;
    this.host.refresh();
  }

  items() {
    const entries = new Map<string, ToolTab>();
    if (!this.layout.collapsed) {
      for (const [id, title] of [...this.offered, ...this.temporary]) {
        const content = this.panes.get(id);
        const key = toolTab(id);
        if (content) entries.set(key, { key, id, title, content, transient: !this.offered.has(id) });
      }
    }
    return entries;
  }

  sync(visible: Set<ToolPane>, context: string) {
    const previous = this.visible, changed = this.context !== context;
    this.visible = visible;
    this.context = context;
    for (const id of visible) {
      const callback = this.callbacks.get(id);
      if (callback && (changed || !previous.has(id))) queueMicrotask(() => {
        if (this.context === context && this.visible.has(id)) callback();
      });
    }
  }

  selected(id: ToolPane) { return this.visible.has(id); }

  offer(id: ToolPane, title?: string) {
    if (this.offered.get(id) === title) return false;
    if (title) this.offered.set(id, title);
    else this.offered.delete(id);
    return true;
  }

  show(id: ToolPane, title?: string) {
    if (!this.offered.has(id)) this.temporary.set(id, title ?? this.temporary.get(id) ?? id);
    this.reveal();
    this.host.activate(toolTab(id));
  }

  close(id: ToolPane) {
    if (this.temporary.delete(id)) this.host.deactivate(toolTab(id));
  }

  restore(value?: DockLayout, legacyWidth?: number) {
    this.layout = readDockLayout(value, legacyWidth);
    this.updateToggle();
  }

  reset() {
    this.restore();
    this.host.changed(this.layout);
  }

  private updateToggle() {
    this.root.toggleAttribute("data-tools-collapsed", this.layout.collapsed);
    updatePanelToggle(this.root);
  }

  private collapse(value: boolean) {
    if (this.layout.collapsed === value) return;
    this.layout.collapsed = value;
    this.updateToggle();
    this.host.changed(structuredClone(this.layout));
    this.host.refresh();
  }

  reveal() { this.collapse(false); }

  togglePanel() {
    const dialog = dockedPanel(this.root);
    if (dialog) requestPanelClose(dialog);
    else {
      if (!this.layout.collapsed && (document.activeElement as HTMLElement)?.closest("[data-work-tool]"))
        this.root.querySelector<HTMLElement>("#panel-toggle")?.focus();
      this.collapse(!this.layout.collapsed);
    }
  }

  dispose() { this.visible.clear(); }
}
