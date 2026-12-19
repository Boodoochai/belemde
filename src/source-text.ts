import {
  Compartment,
  EditorState,
  StateEffect,
  Text,
  Transaction,
} from "@codemirror/state";
import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";

const setLineBreak = StateEffect.define<string>();

// Line separators are a static CodeMirror facet. Reconfigure them in the same
// transaction as a full source replacement and invert that effect with Undo.
export function sourceTextExtensions(text: string) {
  const separator = new Compartment();
  return [
    separator.of(EditorState.lineSeparator.of(lineBreak(text))),
    EditorState.transactionExtender.of((tr) => {
      const effect = [...tr.effects].reverse().find((e) => e.is(setLineBreak));
      return effect
        ? {
            effects: separator.reconfigure(
              EditorState.lineSeparator.of(effect.value),
            ),
          }
        : null;
    }),
    invertedEffects.of((tr) =>
      tr.effects.some((e) => e.is(setLineBreak))
        ? [setLineBreak.of(tr.startState.lineBreak)]
        : [],
    ),
    EditorView.clipboardInputFilter.of((text, state) =>
      text.replace(/\r\n?|\n/g, state.lineBreak),
    ),
  ];
}

function lineBreak(text: string, fallback = "\n") {
  return text.match(/\r\n|\n|\r/)?.[0] ?? fallback;
}

export function replaceSource(view: EditorView, text: string) {
  if (view.state.readOnly) throw Error("Код зафиксирован на время отладки.");
  const separator = lineBreak(text, view.state.lineBreak);
  view.dispatch({
    changes: {
      from: 0,
      to: view.state.doc.length,
      insert: Text.of(text.split(separator)),
    },
    effects: setLineBreak.of(separator),
    annotations: [
      Transaction.userEvent.of("input.restore"),
      isolateHistory.of("full"),
    ],
  });
}
