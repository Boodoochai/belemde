import { createApplication } from "./app";
import { nativeBridge } from "./bridge";
import "./style.css";
import "./debugger.css";
import "./workflow.css";
import "./ux.css";
import "./codeforces.css";
import "./dock.css";
import "./editor-surface.css";

export async function startWorkspace(container: HTMLElement) {
  await createApplication(nativeBridge, container);
  await nativeBridge.invoke("window_ready");
}
