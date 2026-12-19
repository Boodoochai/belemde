import { id } from "./model";
import { dockEdges, dockTools, type DockLayout, type ToolPane } from "./dock-layout";

export type EditorEdge = "left" | "right" | "top" | "bottom";
export type EditorGroup = { id: string; tabs: string[]; active: string | null; awaitingFile?: true };
export type EditorSplit = {
  id: string;
  axis: "columns" | "rows";
  ratio: number;
  first: EditorNode;
  second: EditorNode;
};
export type EditorNode = EditorGroup | EditorSplit;
export type EditorLayout = { root: EditorNode; focused: string; workspace?: true };

const maxGroups = 16;
const maxDepth = 9;
export const toolTab = (name: ToolPane) => `@${name === "workbench" ? "stress" : name}`;
const toolTabs = [...new Set(dockTools.map(toolTab))];
const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9-]{1,64}$/i.test(value);
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export const isSplit = (node: EditorNode): node is EditorSplit => "axis" in node;
export const splitRatio = (value: number) => Math.round(Math.max(18, Math.min(82, value)));
export function editorGroups(node: EditorNode): EditorGroup[] {
  return isSplit(node) ? [...editorGroups(node.first), ...editorGroups(node.second)] : [node];
}

/** A damaged layout can be reset independently of the files and their content. */
export function readEditorLayout(value: unknown, ids: readonly string[], activeId: string): EditorLayout {
  const raw = object(value), allowed = new Set(ids), seen = new Set<string>();
  let count = 0;
  function read(value: unknown, depth: number): EditorNode {
    const node = object(value);
    if (depth > maxDepth || !validId(node.id) || seen.has(node.id)) throw new Error("Invalid editor layout");
    seen.add(node.id);
    if (node.axis === "columns" || node.axis === "rows") {
      return {
        id: node.id,
        axis: node.axis,
        ratio: typeof node.ratio === "number" && Number.isFinite(node.ratio) ? splitRatio(node.ratio) : 50,
        first: read(node.first, depth + 1),
        second: read(node.second, depth + 1),
      };
    }
    if (++count > maxGroups || !Array.isArray(node.tabs)) throw new Error("Invalid editor group");
    const tabs = node.tabs.filter((key): key is string => typeof key === "string" && allowed.delete(key));
    return {
      id: node.id, tabs, active: tabs.find(key => key === node.active) ?? tabs[0] ?? null,
      ...(node.awaitingFile === true && !tabs.length ? { awaitingFile: true } : {}),
    };
  }
  let root: EditorNode;
  try {
    root = read(raw.root, 0);
  } catch {
    return { root: { id: "main", tabs: [...ids], active: activeId }, focused: "main" };
  }
  const groups = editorGroups(root);
  const preferred = groups.find(group => group.id === raw.focused) ?? groups[0];
  const fileGroup = preferred.tabs.some(tab => !tab.startsWith("@")) ? preferred
    : groups.find(group => group.tabs.some(tab => !tab.startsWith("@"))) ?? preferred;
  fileGroup.tabs.push(...[...allowed].filter(tab => !toolTabs.includes(tab)));
  return { root, focused: preferred.id };
}

export function workspaceLayout(value: unknown, files: string[], active: string, dock: DockLayout, width: number, height: number) {
  const layout = readEditorLayout(value, [...files, ...toolTabs], active);
  const groups = editorGroups(layout.root), testGroup = groups.find(group => group.tabs.includes("@tests"));
  if (testGroup && object(value).workspace === true) {
    for (const tab of toolTabs) {
      if (groups.some(group => group.tabs.includes(tab))) continue;
      if (tab === "@run") testGroup.tabs.splice(testGroup.tabs.indexOf("@tests") + 1, 0, tab);
      else testGroup.tabs.push(tab);
    }
    layout.root = prune(layout.root, group => !!group.tabs.length || !!group.awaitingFile)!;
    return { ...layout, workspace: true as const };
  }
  for (const group of editorGroups(layout.root)) group.tabs = group.tabs.filter(tab => !toolTabs.includes(tab));
  layout.root = prune(layout.root, group => !!group.tabs.length || !!group.awaitingFile)!;
  const order = [...new Set(dock.order.map(toolTab))];
  for (const edge of dockEdges) {
    const tabs = order.filter(tab => {
      const tool = tab.slice(1) as ToolPane;
      const zone = dock.tools[tool] ?? (tool === "stress" ? dock.tools.workbench : undefined) ?? "right";
      return zone === edge || (zone === "float" && edge === "right");
    });
    if (!tabs.length) continue;
    const columns = edge === "left" || edge === "right", leading = edge === "left" || edge === "top";
    const fraction = splitRatio(dock.sizes[edge] / (columns ? width : height) * 100);
    const tools: EditorGroup = { id: id("group"), tabs, active: tabs.includes("@tests") ? "@tests" : tabs[0] };
    layout.root = {
      id: id("split"), axis: columns ? "columns" : "rows", ratio: leading ? fraction : 100 - fraction,
      first: leading ? tools : layout.root, second: leading ? layout.root : tools,
    };
  }
  layout.focused = editorGroups(layout.root).find(group => group.tabs.includes(active))!.id;
  selectEditorFile(layout, active);
  return { ...layout, workspace: true as const };
}

function prune(node: EditorNode, keep: (group: EditorGroup) => boolean): EditorNode | undefined {
  if (!isSplit(node)) return keep(node) ? node : undefined;
  const first = prune(node.first, keep), second = prune(node.second, keep);
  return first && second ? { ...node, first, second } : first ?? second;
}

export function visibleEditorTree(node: EditorNode, available: ReadonlySet<string>) {
  return prune(node, group => !!group.awaitingFile || group.tabs.some(tab => available.has(tab)))!;
}

export function visibleTab(group: EditorGroup, available: ReadonlySet<string>) {
  return (group.active && available.has(group.active) ? group.active : group.tabs.find(tab => available.has(tab))) ?? null;
}

function replace(node: EditorNode, target: string, update: (group: EditorGroup) => EditorNode): EditorNode {
  if (!isSplit(node)) return node.id === target ? update(node) : node;
  node.first = replace(node.first, target, update);
  node.second = replace(node.second, target, update);
  return node;
}

function depth(node: EditorNode, target: string, level = 0): number {
  if (!isSplit(node)) return node.id === target ? level : -1;
  return Math.max(depth(node.first, target, level + 1), depth(node.second, target, level + 1));
}

export function canSplitEditor(layout: EditorLayout, target: string) {
  const level = depth(layout.root, target);
  return level >= 0 && level < maxDepth && editorGroups(layout.root).length < maxGroups;
}

function detach(group: EditorGroup, file: string) {
  const at = group.tabs.indexOf(file);
  if (at < 0) return;
  group.tabs.splice(at, 1);
  if (group.active === file) group.active = group.tabs[at] ?? group.tabs[at - 1] ?? null;
}

export function selectEditorFile(layout: EditorLayout, file: string, target?: string, before?: string) {
  const groups = editorGroups(layout.root);
  const source = groups.find(group => group.tabs.includes(file));
  const group = target ? groups.find(group => group.id === target) : source;
  if (!group) return false;
  if (group !== source || (before && before !== file && group.tabs.includes(before))) {
    if (source) detach(source, file);
    const index = before ? group.tabs.indexOf(before) : -1;
    group.tabs.splice(index < 0 ? group.tabs.length : index, 0, file);
  }
  group.active = file;
  delete group.awaitingFile;
  layout.focused = group.id;
  return true;
}

export function splitEditor(layout: EditorLayout, target: string, edge: EditorEdge, file?: string) {
  if (!canSplitEditor(layout, target)) return false;
  const source = editorGroups(layout.root).find(group => file && group.tabs.includes(file));
  const moved = source && (source.id !== target || source.tabs.length > 1) ? file : undefined;
  const group: EditorGroup = { id: id("group"), tabs: moved ? [moved] : [], active: moved ?? null, ...(!moved ? { awaitingFile: true } : {}) };
  if (source && moved) detach(source, moved);
  const leading = edge === "top" || edge === "left";
  layout.root = replace(layout.root, target, other => ({
    id: id("split"),
    axis: edge === "left" || edge === "right" ? "columns" : "rows",
    ratio: 50,
    first: leading ? group : other,
    second: leading ? other : group,
  }));
  if (moved) layout.focused = group.id;
  return true;
}

export function moveEditorTab(layout: EditorLayout, tab: string, target: string, edge?: EditorEdge, before?: string, visible?: ReadonlySet<string>) {
  const source = editorGroups(layout.root).find(group => group.tabs.includes(tab));
  if (!source) return false;
  if (edge && source.id === target && !source.tabs.some(other => other !== tab && (!visible || visible.has(other)))) return false;
  const moved = edge ? splitEditor(layout, target, edge, tab) : selectEditorFile(layout, tab, target, before);
  if (moved) layout.root = prune(layout.root, group => !!group.tabs.length || (group.id !== source.id && !!group.awaitingFile))!;
  return moved;
}

export function mergeEditor(layout: EditorLayout, groupId: string, activeFile: string) {
  function collapse(node: EditorNode): EditorNode {
    if (!isSplit(node)) return node;
    for (const [group, rest] of [[node.first, node.second], [node.second, node.first]]) {
      if (isSplit(group) || group.id !== groupId) continue;
      const neighbor = editorGroups(rest).find(item => item.id === layout.focused) ?? editorGroups(rest)[0];
      neighbor.tabs.push(...group.tabs);
      if (group.tabs.includes(activeFile) || !neighbor.active) neighbor.active = group.active;
      if (layout.focused === groupId) layout.focused = neighbor.id;
      return rest;
    }
    node.first = collapse(node.first);
    node.second = collapse(node.second);
    return node;
  }
  layout.root = collapse(layout.root);
}
