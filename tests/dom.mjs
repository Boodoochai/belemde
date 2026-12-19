// A headless DOM for actual CodeMirror API tests; no browser or native input.
import { Window } from "happy-dom";
export function createDom() {
  const dom = new Window({
    url: "http://localhost/",
    settings: {
      disableCSSFileLoading: true,
      disableJavaScriptFileLoading: true,
    },
  });
  for (const name of [
    "window",
    "document",
    "navigator",
    "MutationObserver",
    "ResizeObserver",
    "DOMRect",
    "HTMLElement",
    "HTMLDialogElement",
    "Event",
    "KeyboardEvent",
    "InputEvent",
    "MouseEvent",
    "Node",
    "Element",
    "Text",
    "Range",
    "DocumentFragment",
    "CSSStyleSheet",
    "ShadowRoot",
  ]) {
    const value = name === "window" ? dom : dom[name];
    if (value)
      Object.defineProperty(globalThis, name, {
        value,
        configurable: true,
        writable: true,
      });
  }
  for (const name of [
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ])
    globalThis[name] = dom[name].bind(dom);
  return dom;
}
