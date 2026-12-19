import type { Bridge } from "./bridge";
import type { DocumentModel } from "./model";
import { readableError } from "./model";

export function sourceKey(doc: DocumentModel) {
  const path = doc.historyPath ?? doc.path;
  return path
    ? "file:" + path.replaceAll("/", "\\").toLowerCase()
    : "draft:" + doc.id;
}
export async function snapshot(
  bridge: Bridge,
  doc: DocumentModel,
  reason: string,
  text = doc.text,
) {
  await bridge.invoke("history", {
    action: "record",
    key: sourceKey(doc),
    text,
    reason,
  });
}
// History is auxiliary. A corrupt/unwritable journal must not disable Save,
// Run or Debug; restoration still uses the strict snapshot above.
export class HistoryRecorder {
  warning = "";
  constructor(private bridge: Bridge) {}
  private async attempt(action: () => Promise<unknown>) {
    if (this.warning) return;
    try {
      await action();
    } catch (error) {
      this.warning = `История кода недоступна: ${readableError(error)}`;
    }
  }
  record(doc: DocumentModel, reason: string, text = doc.text) {
    return this.attempt(() => snapshot(this.bridge, doc, reason, text));
  }
  inherit(doc: DocumentModel, previous: string) {
    return this.attempt(() =>
      this.bridge.invoke("history", {
        action: "inherit",
        key: sourceKey(doc),
        text: previous,
      }),
    );
  }
}
