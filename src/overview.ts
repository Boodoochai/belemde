import { StateEffect, StateField } from "@codemirror/state";
import type { EditorState } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { forEachDiagnostic } from "@codemirror/lint";
import { quickWarningField } from "./editor-checks";

export type LineMark = {
  line: number;
  severity: "error" | "warning" | "match";
  message: string;
  from: number;
};
export const compilerMarks = StateEffect.define<LineMark[]>();
const runMarks = StateField.define<LineMark[]>({
  create: () => [],
  update(value, tr) {
    if (tr.docChanged) value = [];
    for (const effect of tr.effects)
      if (effect.is(compilerMarks)) value = effect.value;
    return value;
  },
});
const refresh = StateEffect.define<null>();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function selectionPattern(state: EditorState): string | null {
  const selection = state.selection.main;
  if (
    state.selection.ranges.length !== 1 ||
    selection.empty ||
    selection.to - selection.from > 256
  )
    return null;
  const text = state.doc.sliceString(selection.from, selection.to);
  if (!text || /[\r\n]/.test(text) || text.trim() !== text) return null;
  return `(?<![\\p{L}\\p{N}\\p{M}_])${escape(text)}(?![\\p{L}\\p{N}\\p{M}_])`;
}
export function selectedLines(state: EditorState): LineMark[] {
  const pattern = selectionPattern(state);
  if (
    !pattern ||
    state.doc.length > 2 * 1024 * 1024 ||
    state.doc.lines > 200000
  )
    return [];
  const expression = new RegExp(pattern, "u"),
    buckets = new Map<number, LineMark>();
  const iterator = state.doc.iterLines();
  let line = 1,
    from = 0;
  while (!iterator.next().done) {
    const value = iterator.value,
      match = expression.exec(value);
    if (match) {
      const bucket = Math.floor(
        ((line - 1) * 399) / Math.max(1, state.doc.lines - 1),
      );
      if (!buckets.has(bucket))
        buckets.set(bucket, {
          line,
          from: from + match.index,
          severity: "match",
          message: `Совпадение · строка ${line}`,
        });
    }
    from += value.length + 1;
    line++;
  }
  return [...buckets.values()];
}
export function diagnosticLines(state: EditorState): LineMark[] {
  const marks = [...(state.field(runMarks, false) ?? [])];
  forEachDiagnostic(state, (d, from) => {
    if (d.severity === "error" || d.severity === "warning")
      marks.push({
        line: state.doc.lineAt(Math.max(0, Math.min(from, state.doc.length)))
          .number,
        from,
        severity: d.severity,
        message: d.message,
      });
  });
  for (const warning of state.field(quickWarningField, false) ?? []) {
    marks.push({ ...warning, line: state.doc.lineAt(warning.from).number, severity: "warning" });
  }
  const buckets = new Map<number, LineMark>();
  for (const mark of marks) {
    const key = Math.floor(
      ((mark.line - 1) * 399) / Math.max(1, state.doc.lines - 1),
    );
    if (!buckets.has(key) || mark.severity === "error") buckets.set(key, mark);
  }
  return [...buckets.values()];
}
const matchStyle = Decoration.mark({ class: "cm-selectionMatch" });
export const overview = [
  runMarks,
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      rail: HTMLDivElement;
      timer: ReturnType<typeof setTimeout> | undefined;
      cachedDoc: EditorState["doc"] | undefined;
      cachedPattern: string | null | undefined;
      matches: LineMark[] = [];
      signature = "";
      marks: LineMark[] = [];
      constructor(readonly view: EditorView) {
        this.rail = document.createElement("div");
        this.rail.className = "overview-ruler";
        this.rail.tabIndex = 0;
        this.rail.setAttribute("role", "group");
        this.rail.setAttribute(
          "aria-label",
          "Ошибки, предупреждения и совпадения. Стрелки — переход между пометками.",
        );
        this.rail.addEventListener("keydown", (event) => {
          const pos = view.state.selection.main.head,
            sorted = [...this.marks].sort((a, b) => a.from - b.from);
          const mark =
            event.key === "ArrowDown"
              ? (sorted.find((m) => m.from > pos) ?? sorted[0])
              : event.key === "ArrowUp"
                ? ([...sorted].reverse().find((m) => m.from < pos) ??
                  sorted.at(-1))
                : undefined;
          if (mark) {
            event.preventDefault();
            this.go(mark);
          }
        });
        view.dom.append(this.rail);
        this.schedule();
      }
      go(mark: LineMark) {
        const line = this.view.state.doc.line(
          Math.max(1, Math.min(mark.line, this.view.state.doc.lines)),
        );
        const anchor = mark.severity === "match" ? mark.from : line.from;
        const size =
          mark.severity === "match"
            ? this.view.state.selection.main.to -
              this.view.state.selection.main.from
            : 0;
        this.view.dispatch({
          selection: {
            anchor,
            head: Math.min(this.view.state.doc.length, anchor + size),
          },
          effects: EditorView.scrollIntoView(anchor, { y: "center" }),
        });
        this.view.focus();
      }
      schedule() {
        clearTimeout(this.timer);
        this.timer = setTimeout(
          () => this.view.dispatch({ effects: refresh.of(null) }),
          80,
        );
      }
      update(update: ViewUpdate) {
        if (
          update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(refresh)),
          )
        )
          this.draw();
        else if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.transactions.some((tr) => tr.effects.length)
        )
          this.schedule();
        if (update.docChanged)
          this.decorations = this.decorations.map(update.changes);
      }
      draw() {
        const state = this.view.state,
          pattern = selectionPattern(state);
        if (state.doc !== this.cachedDoc || pattern !== this.cachedPattern) {
          this.matches = selectedLines(state);
          this.cachedDoc = state.doc;
          this.cachedPattern = pattern;
        }
        this.marks = [...diagnosticLines(state), ...this.matches];
        const signature = JSON.stringify([state.doc.lines, this.marks]);
        if (signature !== this.signature) {
          this.signature = signature;
          this.rail.replaceChildren();
          for (const mark of this.marks) {
            const button = document.createElement("button");
            button.className = `overview-mark ${mark.severity}`;
            button.tabIndex = -1;
            button.style.top = `${((mark.line - 1) / Math.max(1, state.doc.lines - 1)) * 99}%`;
            button.title = `${mark.severity === "error" ? "Ошибка" : mark.severity === "warning" ? "Предупреждение" : "Совпадение"} · строка ${mark.line}\n${mark.message.slice(0, 160)}`;
            button.setAttribute("aria-label", button.title);
            button.onclick = () => this.go(mark);
            this.rail.append(button);
          }
        }
        const ranges = [];
        if (pattern && this.matches.length) {
          const regex = new RegExp(pattern, "gu");
          for (const range of this.view.visibleRanges) {
            // Include neighbours when checking word boundaries at viewport edges.
            const whole = state.doc.sliceString(
              Math.max(0, range.from - 2),
              Math.min(state.doc.length, range.to + 2),
            );
            const base = Math.max(0, range.from - 2);
            let match;
            regex.lastIndex = 0;
            while ((match = regex.exec(whole)) && ranges.length < 2000) {
              const from = base + match.index,
                to = from + match[0].length;
              if (
                from >= range.from &&
                to <= range.to &&
                !(
                  from === state.selection.main.from &&
                  to === state.selection.main.to
                )
              )
                ranges.push(matchStyle.range(from, to));
            }
          }
        }
        this.decorations = Decoration.set(ranges, true);
      }
      destroy() {
        clearTimeout(this.timer);
        this.rail.remove();
      }
    },
    { decorations: (value) => value.decorations },
  ),
];
