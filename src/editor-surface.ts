import type { CodeEditor } from "./editor";
import {
  canSplitEditor, editorGroups, isSplit, moveEditorTab, splitRatio, visibleEditorTree, visibleTab,
  type EditorEdge, type EditorGroup, type EditorLayout, type EditorNode, type EditorSplit,
} from "./editor-layout";
import { icon } from "./icons";
import type { DocumentModel } from "./model";
import { attribute, keyedChildren, text } from "./rendering";
import type { ToolTab } from "./work-area";
import type { ToolPane } from "./dock-layout";

type Pane = {
  element: HTMLElement;
  header: HTMLElement;
  tabs: HTMLElement;
  add: HTMLButtonElement;
  close: HTMLButtonElement;
  closeTool: HTMLButtonElement;
  body: HTMLElement;
  empty: HTMLButtonElement;
};
type Branch = { element: HTMLElement; divider: HTMLElement };
type SurfaceHost = {
  enabled(): boolean;
  select(id: string, focusEditor: boolean): void;
  changed(): void;
  add(group: string): void;
  close(group: string): void;
  dismiss(id: ToolPane): void;
};
type Drop = { pane: HTMLElement; edge?: EditorEdge; before?: string };
type ToolStatus = { label: string; tone: string; symbol: string };

const edgeLabel = { left: "Слева", right: "Справа", top: "Сверху", bottom: "Снизу" };
const toolIcon: Record<ToolPane, string> = {
  tests: "check", run: "terminal", statement: "file", submissions: "history", monitor: "table", notes: "file",
  "task-files": "folder", stress: "repeat", workbench: "terminal", debug: "debug", structures: "file",
};
function control(label: string, symbol?: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-button";
  button.title = label;
  button.setAttribute("aria-label", label);
  if (symbol) button.innerHTML = icon(symbol, 15);
  else button.textContent = label;
  return button;
}

/** The layout moves live editor instances between groups without reopening files. */
export class EditorSurface {
  private toolStatus = new Map<ToolPane, ToolStatus>();
  private layout?: EditorLayout;
  private shownTree?: EditorNode;
  private visibleKeys = new Set<string>();
  private toolTabs: ReadonlyMap<string, ToolTab> = new Map();
  private knownTools = new Set<HTMLElement>();
  private panes = new Map<string, Pane>();
  private branches = new Map<string, Branch>();
  private parking = document.createElement("div");
  private tree = document.createElement("div");
  private events = new AbortController();
  private resizing?: AbortController;
  private dragged?: string;
  private preview?: Drop;
  private observer: ResizeObserver;
  private editorsForMeasure: CodeEditor[] = [];

  constructor(root: HTMLElement, private host: SurfaceHost) {
    this.tree.className = "editor-tree";
    this.parking.hidden = true;
    root.querySelector("#editors")!.append(this.tree, this.parking);
    this.observer = new ResizeObserver(entries => {
      for (const entry of entries)
        for (const editor of this.editorsForMeasure)
          if (editor.container.parentElement === entry.target) editor.view.requestMeasure();
    });
    const signal = this.events.signal;
    root.addEventListener("dragstart", this.startDrag, { signal });
    root.addEventListener("dragover", this.dragOver, { signal });
    root.addEventListener("drop", this.drop, { signal });
    root.addEventListener("dragend", this.clearDrag, { signal });
    root.addEventListener("dragleave", event => {
      if (this.preview && !this.preview.pane.contains(event.relatedTarget as Node | null))
        this.paintDrop();
    }, { signal });
  }

  get storage() { return this.parking; }

  private pane(group: EditorGroup): Pane {
    const previous = this.panes.get(group.id);
    if (previous) return previous;
    const element = document.createElement("section");
    element.className = "editor-pane";
    element.dataset.editorGroup = group.id;
    element.setAttribute("aria-label", "Группа редактора");
    const header = document.createElement("div");
    header.className = "editor-pane-heading";
    const tabs = document.createElement("nav");
    tabs.className = "editor-pane-tabs pane-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Вкладки группы");
    tabs.addEventListener("click", event => {
      const file = (event.target as HTMLElement).closest<HTMLElement>("[data-editor-tab]")?.dataset.editorTab;
      if (file && this.host.enabled()) this.host.select(file, true);
    });
    tabs.addEventListener("keydown", event => {
      if (!this.host.enabled() || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const items = Array.from(tabs.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const current = items.indexOf(event.target as HTMLButtonElement);
      if (current < 0) return;
      const next = event.key === "Home" ? items[0] : event.key === "End" ? items.at(-1)!
        : items[(current + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length];
      event.preventDefault();
      this.host.select(next.dataset.editorTab!, false);
      next.focus({ preventScroll: true });
    });
    const add = control("Добавить файл в группу", "plus");
    const close = control("Объединить группу с соседней", "panel");
    const closeTool = control("Закрыть инструмент", "close");
    closeTool.dataset.closeTool = "";
    closeTool.addEventListener("click", () => {
      const item = this.toolTabs.get(tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.editorTab ?? "");
      if (item?.transient) this.host.dismiss(item.id);
    });
    const body = document.createElement("div");
    body.className = "editor-pane-body";
    body.id = `editor-pane-${group.id}`;
    const empty = control("Добавить файл…");
    empty.className = "quiet-button editor-pane-empty";
    add.addEventListener("click", () => this.host.add(group.id));
    empty.addEventListener("click", () => this.host.add(group.id));
    close.addEventListener("click", () => this.host.close(group.id));
    header.append(tabs, closeTool, add, close);
    body.append(empty);
    element.append(header, body);
    const pane = { element, header, tabs, add, close, closeTool, body, empty };
    this.panes.set(group.id, pane);
    this.observer.observe(body);
    return pane;
  }

  private branch(split: EditorSplit): Branch {
    const previous = this.branches.get(split.id);
    if (previous) return previous;
    const element = document.createElement("div"), divider = document.createElement("div");
    element.className = "editor-split";
    divider.className = "editor-divider";
    divider.tabIndex = 0;
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-label", "Изменить размеры групп редактора");
    divider.setAttribute("aria-valuemin", "18");
    divider.setAttribute("aria-valuemax", "82");
    const branch = { element, divider };
    divider.addEventListener("pointerdown", event => this.resize(event, split.id, branch));
    divider.addEventListener("keydown", event => {
      const current = this.findSplit(split.id);
      if (!current || !this.host.enabled()) return;
      const [less, more] = current.axis === "columns" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
      if (event.key !== less && event.key !== more) return;
      event.preventDefault();
      current.ratio = splitRatio(current.ratio + (event.key === more ? 4 : -4));
      this.paintSplit(current, branch);
      this.host.changed();
    });
    this.branches.set(split.id, branch);
    return branch;
  }

  private findSplit(id: string, node = this.layout?.root): EditorSplit | undefined {
    if (!node || !isSplit(node)) return;
    return node.id === id ? node : this.findSplit(id, node.first) ?? this.findSplit(id, node.second);
  }

  private paintSplit(split: EditorSplit, { element, divider }: Branch) {
    element.dataset.axis = split.axis;
    element.style.setProperty("--editor-ratio-first", `${split.ratio}fr`);
    element.style.setProperty("--editor-ratio-second", `${100 - split.ratio}fr`);
    divider.setAttribute("aria-orientation", split.axis === "columns" ? "vertical" : "horizontal");
    divider.setAttribute("aria-valuenow", String(split.ratio));
  }

  private resize(event: PointerEvent, id: string, branch: Branch) {
    if (event.button !== 0 || !this.host.enabled()) return;
    const split = this.findSplit(id);
    if (!split) return;
    const bounds = branch.element.getBoundingClientRect();
    const columns = split.axis === "columns", extent = columns ? bounds.width : bounds.height;
    if (extent <= 0) return;
    event.preventDefault();
    branch.divider.focus();
    this.resizing?.abort();
    const resize = new AbortController();
    this.resizing = resize;
    branch.divider.dataset.resizing = "";
    resize.signal.addEventListener("abort", () => delete branch.divider.dataset.resizing, { once: true });
    const start = columns ? event.clientX : event.clientY;
    const initial = split.ratio;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      const current = this.findSplit(id);
      if (!current) return;
      const position = columns ? next.clientX : next.clientY;
      current.ratio = splitRatio(initial + (position - start) * 100 / extent);
      this.paintSplit(current, branch);
    };
    const finish = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      resize.abort();
      this.resizing = undefined;
      if (this.findSplit(id)?.ratio !== initial) this.host.changed();
    };
    window.addEventListener("pointermove", move, { signal: resize.signal });
    window.addEventListener("pointerup", finish, { signal: resize.signal });
    window.addEventListener("pointercancel", finish, { signal: resize.signal });
    window.addEventListener("blur", () => {
      resize.abort();
      this.resizing = undefined;
      if (this.findSplit(id)?.ratio !== initial) this.host.changed();
    }, { signal: resize.signal });
  }

  render(layout: EditorLayout, docs: DocumentModel[], resolve: (doc: DocumentModel) => CodeEditor, instances: ReadonlyMap<string, CodeEditor>, tools: ReadonlyMap<string, ToolTab>) {
    const focused = document.activeElement as HTMLElement | null;
    const restoreFocus = !!focused && this.tree.contains(focused);
    this.layout = layout;
    this.toolTabs = tools;
    const documents = new Map(docs.map(doc => [doc.id, doc]));
    const keys = new Set([...documents.keys(), ...tools.keys()]);
    const tree = this.shownTree = visibleEditorTree(layout.root, keys);
    this.visibleKeys = keys;
    const leaves = new Set<string>(), splits = new Set<string>(), visible = new Map<string, HTMLElement>();
    const divided = isSplit(tree);
    const build = (node: EditorNode): HTMLElement => {
      if (isSplit(node)) {
        const branch = this.branch(node);
        splits.add(node.id);
        this.paintSplit(node, branch);
        const children = [build(node.first), branch.divider, build(node.second)];
        children.forEach((child, index) => {
          if (branch.element.children[index] !== child)
            branch.element.insertBefore(child, branch.element.children[index] ?? null);
        });
        while (branch.element.children.length > 3) branch.element.lastElementChild!.remove();
        return branch.element;
      }
      const pane = this.pane(node);
      leaves.add(node.id);
      const hasFiles = node.tabs.some(id => documents.has(id));
      pane.close.hidden = !divided || (!hasFiles && !node.awaitingFile);
      pane.element.toggleAttribute("data-focused", node.id === layout.focused);
      const selected = visibleTab(node, keys);
      pane.empty.hidden = !!selected;
      pane.add.hidden = !selected || !hasFiles;
      pane.closeTool.hidden = !tools.get(selected ?? "")?.transient;
      pane.element.dataset.active = tools.get(selected ?? "")?.id ?? selected ?? "";
      if (selected) visible.set(selected, pane.body);
      return pane.element;
    };
    const next = build(tree);
    if (this.tree.firstElementChild !== next) this.tree.replaceChildren(next);
    for (const [id, pane] of this.panes) {
      if (leaves.has(id)) continue;
      this.observer.unobserve(pane.body);
      this.panes.delete(id);
    }
    for (const id of this.branches.keys()) if (!splits.has(id)) this.branches.delete(id);
    for (const [id, instance] of instances) {
      if (visible.has(id)) continue;
      instance.hide();
      if (instance.container.parentElement !== this.parking) this.parking.append(instance.container);
    }
    this.editorsForMeasure = [];
    const visibleTools = new Set<ToolPane>(), toolContents = new Set<HTMLElement>();
    tools.forEach(item => this.knownTools.add(item.content));
    for (const [id, body] of visible) {
      const tool = tools.get(id);
      if (tool) {
        const content = tool.content;
        if (content.parentElement !== body) body.append(content);
        content.hidden = false;
        content.dataset.workTool = tool.id;
        content.setAttribute("role", "tabpanel");
        content.setAttribute("aria-labelledby", `work-tab-${tool.id}`);
        visibleTools.add(tool.id);
        toolContents.add(content);
        continue;
      }
      const editor = resolve(documents.get(id)!);
      if (editor.container.parentElement !== body) body.append(editor.container);
      editor.reveal();
      this.editorsForMeasure.push(editor);
    }
    for (const content of this.knownTools) {
      if (toolContents.has(content)) continue;
      content.hidden = true;
      if (content.parentElement !== this.parking) this.parking.append(content);
    }
    this.renderTabs(docs);
    if (restoreFocus && focused !== document.activeElement && this.tree.contains(focused) && !focused!.closest("[hidden], [inert]"))
      focused!.focus({ preventScroll: true });
    return visibleTools;
  }

  renderTabs(docs: DocumentModel[]) {
    if (!this.layout || !this.shownTree) return;
    const documents = new Map(docs.map(doc => [doc.id, doc]));
    const enabled = this.host.enabled();
    for (const group of editorGroups(this.shownTree)) {
      const pane = this.panes.get(group.id)!;
      const selected = visibleTab(group, this.visibleKeys);
      const name = selected ? documents.get(selected)?.name ?? this.toolTabs.get(selected)?.title : undefined;
      attribute(pane.element, "aria-label", name ? `Группа · ${name}` : "Пустая группа");
      pane.add.disabled = pane.close.disabled = pane.empty.disabled = !enabled;
      pane.body.inert = !enabled && !!selected && documents.has(selected) && group.id !== this.layout.focused;
      keyedChildren(pane.tabs, group.tabs.filter(id => this.visibleKeys.has(id)), id => id, () => {
        const button = control("");
        button.className = "file-tab";
        button.setAttribute("role", "tab");
        button.append(document.createElement("span"), document.createElement("span"));
        return button;
      }, (button, id) => {
        const tab = button as HTMLButtonElement;
        const doc = documents.get(id), tool = this.toolTabs.get(id);
        const label = doc?.name ?? tool?.title ?? "";
        const glyph = tool && ["tests", "statement", "run", "submissions"].includes(tool.id)
          ? "" : tool ? toolIcon[tool.id] : "code";
        if (tab.dataset.glyph !== glyph) {
          (tab.firstElementChild as HTMLElement).innerHTML = glyph ? icon(glyph, 14) : "";
          tab.dataset.glyph = glyph;
        }
        text(tab.lastElementChild as HTMLElement, label);
        tab.dataset.editorTab = id;
        tab.id = tool ? `work-tab-${tool.id}` : `source-tab-${id}`;
        tab.title = doc?.path ?? label;
        tab.setAttribute("aria-label", label);
        if (tool) this.applyToolStatus(tab, tool);
        attribute(tab, "aria-controls", tool?.content.id ?? pane.body.id);
        attribute(tab, "aria-selected", selected === id);
        tab.tabIndex = selected === id ? 0 : -1;
        tab.draggable = enabled;
        tab.disabled = !enabled;
      });
      const tab = pane.tabs.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab && documents.has(selected ?? "")) {
        attribute(pane.body, "role", "tabpanel");
        attribute(pane.body, "aria-labelledby", tab.id);
      } else {
        pane.body.removeAttribute("role");
        pane.body.removeAttribute("aria-labelledby");
      }
      if (pane.tabs.dataset.activeTab !== (selected ?? "")) {
        pane.tabs.dataset.activeTab = selected ?? "";
        if (tab && pane.tabs.clientWidth && pane.tabs.scrollWidth > pane.tabs.clientWidth) {
          const left = tab.offsetLeft, right = left + tab.offsetWidth;
          if (left < pane.tabs.scrollLeft) pane.tabs.scrollLeft = left;
          else if (right > pane.tabs.scrollLeft + pane.tabs.clientWidth)
            pane.tabs.scrollLeft = right - pane.tabs.clientWidth;
        }
      }
    }
  }

  setToolStatus(id: ToolPane, label: string, tone: string, symbol: string) {
    this.toolStatus.set(id, { label, tone, symbol });
    const tab = this.tree.querySelector<HTMLButtonElement>(`#work-tab-${id}`);
    const tool = this.toolTabs.get(`@${id}`);
    if (tab && tool) this.applyToolStatus(tab, tool);
  }

  private applyToolStatus(tab: HTMLButtonElement, tool: ToolTab) {
    const status = this.toolStatus.get(tool.id);
    tab.dataset.status = status?.symbol ?? "";
    tab.dataset.statusTone = status?.tone ?? "neutral";
    tab.title = status?.label ? `${tool.title} · ${status.label}` : tool.title;
    tab.setAttribute("aria-label", tab.title);
  }

  private startDrag = (event: DragEvent) => {
    const file = (event.target as HTMLElement).closest<HTMLElement>("[data-editor-tab]")?.dataset.editorTab;
    if (!file || !this.host.enabled() || !event.dataTransfer) return;
    this.dragged = file;
    event.dataTransfer.setData("application/x-belemde-editor", file);
    event.dataTransfer.effectAllowed = "move";
  };

  private dropTarget(event: DragEvent): Drop | undefined {
    const target = event.target as HTMLElement;
    const pane = target.closest<HTMLElement>("[data-editor-group]");
    if (!pane || !this.tree.contains(pane) || !this.layout || !this.dragged || !this.host.enabled()) return;
    const bounds = pane.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width, y = (event.clientY - bounds.top) / bounds.height;
    let edge: EditorEdge | undefined;
    const group = editorGroups(this.layout.root).find(group => group.id === pane.dataset.editorGroup);
    const soleTab = !!group?.tabs.includes(this.dragged) && !group.tabs.some(tab => tab !== this.dragged && this.visibleKeys.has(tab));
    if (!soleTab && !target.closest(".editor-pane-heading") && canSplitEditor(this.layout, pane.dataset.editorGroup!)) {
      const closest = Math.min(x, 1 - x, y, 1 - y);
      if (closest < .23) edge = closest === x ? "left" : closest === 1 - x ? "right" : closest === y ? "top" : "bottom";
    }
    return { pane, edge, before: target.closest<HTMLElement>("[data-editor-tab]")?.dataset.editorTab };
  }

  private paintDrop(drop?: Drop) {
    if (this.preview?.pane !== drop?.pane) {
      this.preview?.pane.removeAttribute("data-editor-drop");
      this.preview?.pane.removeAttribute("data-editor-drop-label");
    }
    this.preview = drop;
    if (!drop) return;
    drop.pane.dataset.editorDrop = drop.edge ?? "center";
    drop.pane.dataset.editorDropLabel = drop.edge ? edgeLabel[drop.edge] : "В эту группу";
  }

  private dragOver = (event: DragEvent) => {
    const drop = this.dropTarget(event);
    this.paintDrop(drop);
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    if (!drop) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  };

  private drop = (event: DragEvent) => {
    const drop = this.dropTarget(event), file = this.dragged, layout = this.layout;
    this.clearDrag();
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    if (!drop || !file || !layout) return;
    event.preventDefault();
    const id = drop.pane.dataset.editorGroup!;
    if (moveEditorTab(layout, file, id, drop.edge, drop.before, this.visibleKeys)) this.host.select(file, true);
  };

  private clearDrag = () => {
    this.paintDrop();
    this.dragged = undefined;
  };

  dispose() {
    this.clearDrag();
    this.resizing?.abort();
    this.events.abort();
    this.observer.disconnect();
  }
}
