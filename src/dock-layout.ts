export const dockEdges = ["left", "top", "right", "bottom"] as const;
export const dockZones = [...dockEdges, "float"] as const;
export const dockTools = ["statement", "tests", "run", "submissions", "monitor", "notes", "task-files", "stress", "workbench", "debug", "structures"] as const;
export type Edge = typeof dockEdges[number];
export type Zone = typeof dockZones[number];
export type ToolPane = typeof dockTools[number];
type Box = { x: number; y: number; width: number; height: number };
export type DockLayout = {
  tools: Partial<Record<ToolPane, Zone>>;
  order: ToolPane[];
  sizes: Record<Edge, number>;
  floating: Box;
  dialog: { zone: Zone; size: number; box: Box };
  collapsed: boolean;
};

const isZone = (value: unknown): value is Zone => dockZones.some(zone => zone === value);
const isTool = (value: unknown): value is ToolPane => dockTools.some(id => id === value);
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const number = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(clamp(value, min, max)) : fallback;
const box = (value: unknown, fallback: Box): Box => {
  const r = object(value);
  return {
    x: number(r.x, fallback.x, 0, 16384), y: number(r.y, fallback.y, 0, 16384),
    width: number(r.width, fallback.width, 250, 1600), height: number(r.height, fallback.height, 150, 1200),
  };
};

export function readDockLayout(value?: unknown, legacyWidth?: number): DockLayout {
  const raw = object(value), tools = object(raw.tools), sizes = object(raw.sizes), dialog = object(raw.dialog);
  const defaultBox = { x: 80, y: 60, width: 460, height: 360 };
  return {
    tools: Object.fromEntries(dockTools.flatMap(id => isZone(tools[id]) ? [[id, tools[id]]] : [])),
    order: [...new Set([...(Array.isArray(raw.order) ? raw.order.filter(isTool) : []), ...dockTools])],
    sizes: {
      left: number(sizes.left, 320, 200, 1600), top: number(sizes.top, 220, 140, 1200),
      right: number(sizes.right, legacyWidth ?? 360, 200, 1600), bottom: number(sizes.bottom, 250, 140, 1200),
    },
    floating: box(raw.floating, defaultBox),
    dialog: {
      zone: isZone(dialog.zone) ? dialog.zone : "right",
      size: number(dialog.size, 0, 0, 1600),
      box: box(dialog.box, { ...defaultBox, width: 540, height: 460 }),
    },
    collapsed: raw.collapsed === true,
  };
}
