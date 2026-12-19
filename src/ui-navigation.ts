// Shared focus and keyboard behavior. These helpers do not depend on layout measurements.
const dialogOpeners = new WeakMap<HTMLDialogElement, HTMLElement | null>();
const observedDialogs = new WeakSet<HTMLDialogElement>();
function visibleOpener(element: HTMLElement | null): HTMLElement | null {
  if (!element?.isConnected) return null;
  if (element.matches("[hidden], :disabled")) return null;
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (parent.hidden || parent.inert) return null;
    if (parent.tagName === "DETAILS" && !(parent as HTMLDetailsElement).open) {
      const summary = parent.querySelector<HTMLElement>(":scope > summary");
      if (summary && !summary.contains(element)) element = summary;
    }
  }
  return element;
}

export function dockedPanel(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLDialogElement>("#panel-dock > dialog[open]")).at(-1);
}

export function updatePanelToggle(root: HTMLElement) {
  const button = root.querySelector<HTMLButtonElement>("#panel-toggle")!;
  const panel = dockedPanel(root);
  const expanded = !!panel || !root.hasAttribute("data-tools-collapsed");
  const label = panel ? "Закрыть окно" : expanded ? "Скрыть инструменты" : "Показать инструменты";
  button.setAttribute("aria-controls", panel ? "panel-dock" : "editors");
  button.setAttribute("aria-expanded", String(expanded));
  button.setAttribute("aria-label", label);
  button.title = label + " · " + (button.dataset.shortcut ?? "Ctrl+J");
}

export function syncDock(root: HTMLElement) {
  const panel = dockedPanel(root);
  const dock = root.querySelector<HTMLElement>("#panel-dock")!;
  const editing = !!root.querySelector("#panel-dock > dialog[open]:not([data-browse])") || panel?.id === "palette-dialog";
  root.querySelector<HTMLElement>("#main-surface")!.inert = editing;
  root.querySelector<HTMLElement>("#panel-backdrop")!.hidden = !editing || panel?.id === "settings-dialog";
  panel?.setAttribute("aria-modal", String(editing));
  if (panel) {
    const compact = ["new-file-dialog", "language-dialog"].includes(panel.id);
    dock.dataset.presentation = panel.id === "settings-dialog" ? "settings" : panel.id === "palette-dialog" ? "palette"
      : compact ? "compact" : panel.hasAttribute("data-browse") ? "browse" : "form";
    if (compact) {
      const host = dock.parentElement!, bounds = host.getBoundingClientRect();
      const opener = dialogOpeners.get(panel);
      const anchor = opener?.isConnected ? opener.getBoundingClientRect() : undefined;
      const scale = bounds.width / host.clientWidth || 1;
      const fromBottom = !!anchor && anchor.top > bounds.top + bounds.height / 2;
      dock.toggleAttribute("data-anchor-above", fromBottom);
      dock.style.setProperty("--panel-anchor-x", `${anchor ? (anchor.left - bounds.left) / scale : 12}px`);
      const offset = anchor ? (fromBottom ? bounds.bottom - anchor.top : anchor.bottom - bounds.top) / scale + 8 : 12;
      dock.style.setProperty("--panel-anchor-y", `${offset}px`);
    }
  }
  updatePanelToggle(root);
}

export function requestPanelClose(panel: HTMLDialogElement) {
  if (panel.inert || !panel.dispatchEvent(new Event("cancel", { cancelable: true }))) return;
  panel.close();
  const root = panel.closest<HTMLElement>("#app");
  if (root && panel.parentElement?.id === "panel-dock") syncDock(root);
}

export function closeBrowsingPanels(root: HTMLElement, keep?: HTMLElement) {
  root.querySelectorAll<HTMLDialogElement>("#panel-dock > dialog[data-browse][open]")
    .forEach(panel => { if (panel !== keep) panel.close(); });
  syncDock(root);
}

function panelControls(panel: HTMLDialogElement) {
  const candidates = panel.querySelectorAll<HTMLElement>(
    'button, input:not([type="hidden"]), select, textarea, a[href], summary, [tabindex], [contenteditable="true"]',
  );
  const visible = Array.from(candidates).filter(node =>
    !node.matches(":disabled, [tabindex^='-']") && visibleOpener(node) === node);
  return visible.filter(node => {
    if (!node.matches('input[type="radio"][name]')) return true;
    const radio = node as HTMLInputElement;
    const group = visible.filter((el): el is HTMLInputElement =>
      el.matches('input[type="radio"]') && (el as HTMLInputElement).name === radio.name && (el as HTMLInputElement).form === radio.form);
    return node === (group.find(input => input.checked) ?? group[0]);
  });
}

function focusPanel(panel: HTMLDialogElement) {
  const controls = panelControls(panel);
  const control = controls.find(el => el.hasAttribute("autofocus"))
    ?? controls.find(el => el.matches('input:not([readonly]), select, textarea:not([readonly]), [aria-selected="true"]'))
    ?? panel.querySelector<HTMLElement>("h2") ?? controls[0] ?? panel;
  if (control.matches("h2")) control.tabIndex = -1;
  control.focus({ preventScroll: true });
}

export function wrapPanelFocus(panel: HTMLDialogElement, event: KeyboardEvent) {
  if (event.key !== "Tab" || panel.getAttribute("aria-modal") !== "true") return false;
  const controls = panelControls(panel);
  const current = controls.indexOf(document.activeElement as HTMLElement);
  if (controls.length && current >= 0 && (event.shiftKey ? current > 0 : current < controls.length - 1)) return false;
  event.preventDefault();
  (event.shiftKey ? controls.at(-1) : controls[0])?.focus({ preventScroll: true });
  return true;
}

export function showDialog(dialog: HTMLDialogElement) {
  if (!dialog.hasAttribute("aria-label") && !dialog.hasAttribute("aria-labelledby")) {
    const title = dialog.querySelector("h2");
    if (title && dialog.id) {
      title.id ||= dialog.id + "-heading";
      dialog.setAttribute("aria-labelledby", title.id);
    }
  }
  const root = dialog.closest<HTMLElement>("#app");
  const dock = root?.querySelector<HTMLElement>("#panel-dock");
  if (dialog.open) {
    if (root && dock) syncDock(root);
    return;
  }
  let opener = document.activeElement as HTMLElement | null;
  if (root && dock) {
    const previous = dockedPanel(root);
    if (previous && !previous.contains(opener)) closeBrowsingPanels(root);
    // A command panel may already have closed before it opens the next form.
    const previousOpener = opener?.closest<HTMLDialogElement>("dialog:not([open])");
    if (previousOpener) opener = dialogOpeners.get(previousOpener) ?? null;
    dock.append(dialog);
  }
  dialogOpeners.set(dialog, opener);
  if (!observedDialogs.has(dialog)) {
    observedDialogs.add(dialog);
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      const opener = dialogOpeners.get(dialog) ?? null;
      if (root && dock) syncDock(root);
      queueMicrotask(() => {
        const current = root && dock ? dockedPanel(root) : undefined;
        if (current) {
          if (current.contains(opener)) visibleOpener(opener)?.focus({ preventScroll: true });
          else if (!current.contains(document.activeElement)) focusPanel(current);
          return;
        }
        if (!dock && document.querySelector("dialog[open]:not(.lab-dialog)")) return;
        const focused = document.activeElement;
        // Respect focus explicitly placed by the dialog's action (e.g. restored code).
        if (
          focused &&
          focused !== document.body &&
          focused !== opener &&
          !dialog.contains(focused)
        )
          return;
        visibleOpener(opener)?.focus({ preventScroll: true });
      });
    });
  }
  if (root && dock) {
    dialog.show();
    syncDock(root);
    focusPanel(dialog);
  } else dialog.showModal();
}
export function normalizeSearch(text: string) {
  return text.toLowerCase().replaceAll("ё", "е").trim();
}
