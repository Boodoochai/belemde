/** Reuse keyed controls so background updates preserve focus, scroll and menus. */
export function keyedChildren<T>(
  parent: HTMLElement,
  rows: readonly T[],
  key: (row: T) => string,
  create: (row: T) => HTMLElement,
  update: (node: HTMLElement, row: T, index: number) => void,
) {
  const existing = new Map(
    Array.from(parent.children, (node) => [
      (node as HTMLElement).dataset.key!,
      node as HTMLElement,
    ]),
  );
  rows.forEach((row, index) => {
    const id = key(row);
    let node = existing.get(id);
    if (!node) {
      node = create(row);
      node.dataset.key = id;
    }
    existing.delete(id);
    update(node, row, index);
    if (parent.children[index] !== node)
      parent.insertBefore(node, parent.children[index] ?? null);
  });
  existing.forEach((node) => node.remove());
}
export function text(node: HTMLElement, value: string) {
  if (node.textContent !== value) node.textContent = value;
}
export function attribute(
  node: HTMLElement,
  name: string,
  value: string | boolean,
) {
  if (node.getAttribute(name) !== String(value))
    node.setAttribute(name, String(value));
}
export function element(tag: string, value: string, className = "") {
  const node = document.createElement(tag);
  node.textContent = value;
  node.className = className;
  return node;
}
