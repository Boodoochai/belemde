type Choice = readonly [value: string, label: string];

// Markup is generated only from predefined options. Radio inputs keep native
// keyboard navigation and expose the selection without opening a popup.
export function choices(id: string, label: string, options: readonly Choice[]) {
  return `<fieldset id="${id}" class="choices"><legend>${label}</legend><div class="choice-options">${options.map(([value, text], index) =>
    `<label><input type="radio" name="${id}" value="${value}"${index ? "" : " checked"}><span>${text}</span></label>`,
  ).join("")}</div></fieldset>`;
}

export function choiceInput(group: HTMLElement, value: string) {
  return Array.from(group.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    .find(input => input.value === value);
}

export function choiceValue(group: HTMLElement) {
  return Array.from(group.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    .find(input => input.checked)?.value ?? "";
}

export function selectChoice(group: HTMLElement, value: string) {
  const input = choiceInput(group, value);
  if (input) input.checked = true;
}
