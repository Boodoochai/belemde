import { StateEffect, StateField, EditorState } from "@codemirror/state";
import {
  EditorView,
  Decoration,
  gutter,
  GutterMarker,
  hoverTooltip,
} from "@codemirror/view";
export type Breakpoint = { line: number; enabled: boolean; condition: string };
type Located = Breakpoint & { from: number };
export const setPoints = StateEffect.define<Breakpoint[]>();
export const pointsField = StateField.define<Located[]>({
  create: () => [],
  update(value, tr) {
    if (tr.docChanged) {
      const seen = new Set<number>();
      value = value
        .map((p) => {
          const from = tr.newDoc.lineAt(tr.changes.mapPos(p.from, 1)).from;
          return { ...p, from, line: tr.newDoc.lineAt(from).number };
        })
        .filter((p) => !seen.has(p.line) && !!seen.add(p.line));
    }
    for (const e of tr.effects)
      if (e.is(setPoints))
        value = e.value
          .filter((p) => p.line > 0 && p.line <= tr.newDoc.lines)
          .map((p) => ({ ...p, from: tr.newDoc.line(p.line).from }));
    return value;
  },
});
export const debugPosition = StateEffect.define<{
  line: number;
  verified: Map<number, boolean>;
  values: Map<string, string>;
}>();
const debugField = StateField.define({
  create: () => ({
    line: 0,
    verified: new Map<number, boolean>(),
    values: new Map<string, string>(),
  }),
  update(v, tr) {
    for (const e of tr.effects) if (e.is(debugPosition)) v = e.value;
    return v;
  },
});
// The current-line decoration is computed from the document, rather than a stale absolute offset.
const trace = EditorView.decorations.compute([debugField], (state) => {
  const n = state.field(debugField).line;
  return n > 0 && n <= state.doc.lines
    ? Decoration.set([
        Decoration.line({ class: "cm-debug-line" }).range(
          state.doc.line(n).from,
        ),
      ])
    : Decoration.none;
});
class Marker extends GutterMarker {
  constructor(
    readonly enabled: boolean,
    readonly verified: boolean,
    readonly condition: string,
  ) {
    super();
  }
  eq(other: Marker) {
    return (
      this.enabled === other.enabled &&
      this.verified === other.verified &&
      this.condition === other.condition
    );
  }
  toDOM() {
    const d = document.createElement("span");
    d.className = `breakpoint ${this.enabled ? "" : "disabled"} ${this.verified ? "" : "unverified"}`;
    d.textContent = "●";
    d.title = this.condition ? `Условие: ${this.condition}` : "Точка останова";
    return d;
  }
}
export function breakpointExtensions(
  changed: (points: Breakpoint[]) => void,
  toggle: (line: number, condition: boolean) => void,
) {
  return [
    pointsField,
    debugField,
    trace,
    gutter({
      class: "cm-breakpoints",
      initialSpacer: () => new Marker(false, true, ""),
      lineMarker(view, line) {
        const p = view.state
          .field(pointsField)
          .find((p) => p.from === line.from);
        if (!p) return null;
        const verification = view.state.field(debugField).verified;
        return new Marker(
          p.enabled,
          verification.get(p.line) !== false,
          p.condition,
        );
      },
      lineMarkerChange: (u) =>
        u.docChanged ||
        u.transactions.some((t) =>
          t.effects.some((e) => e.is(setPoints) || e.is(debugPosition)),
        ),
      domEventHandlers: {
        mousedown(view, line, event) {
          if ((event as MouseEvent).button === 0) {
            event.preventDefault();
            toggle(view.state.doc.lineAt(line.from).number, false);
            return true;
          }
          return false;
        },
        contextmenu(view, line, event) {
          event.preventDefault();
          toggle(view.state.doc.lineAt(line.from).number, true);
          return true;
        },
      },
    }),
    EditorView.updateListener.of((u) => {
      if (
        (u.docChanged &&
          Boolean(
            u.startState.field(pointsField, false)?.length ||
              u.state.field(pointsField, false)?.length,
          )) ||
        u.transactions.some((t) => t.effects.some((e) => e.is(setPoints)))
      )
        changed(
          u.state.field(pointsField).map(({ line, enabled, condition }) => ({
            line,
            enabled,
            condition,
          })),
        );
    }),
    hoverTooltip((view, pos) => {
      const values = view.state.field(debugField).values;
      if (!values.size) return null;
      const line = view.state.doc.lineAt(pos),
        col = pos - line.from;
      const word = /[\p{L}_$][\p{L}\p{N}_$]*/gu;
      let match;
      while ((match = word.exec(line.text))) {
        if (col >= match.index && col <= match.index + match[0].length) {
          const value = values.get(match[0]);
          if (value === undefined) return null;
          return {
            pos: line.from + match.index,
            end: line.from + match.index + match[0].length,
            above: true,
            create() {
              const dom = document.createElement("pre");
              dom.className = "debug-hover";
              dom.textContent = `${match![0]} = ${value}`;
              return { dom };
            },
          };
        }
      }
      return null;
    }),
  ];
}
export const debuggerReadOnly = [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
];
