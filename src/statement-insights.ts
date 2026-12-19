const integer = String.raw`[-+]?\d{1,24}(?:\s*\*\s*10\s*\^\s*\d{1,2}|\s*\^\s*\d{1,2})?`;
const limitPattern = new RegExp(
  String.raw`(?:${integer}\s*<=\s*)?\b([a-zA-Z][a-zA-Z0-9_]{0,12})\s*<=\s*(${integer})(?![\d^]|[.,]\d)`, "g",
);

function normalize(text: string) {
  return text.slice(0, 32_000)
    .replace(/\\(?:leqslant|leq|le)(?![a-zA-Z])|≤/g, "<=")
    .replace(/\\(?:cdot|times)(?![a-zA-Z])|[×·]/g, "*")
    .replace(/[{}$]/g, "")
    .replace(/[−–]/g, "-")
    .replace(/\\[,;!]|[\u2009\u202f]/g, "");
}

function value(raw: string): bigint | undefined {
  const parts = /^([-+]?)(?:(\d{1,24})\*10|10)\^(\d{1,2})$/.exec(raw.replace(/\s/g, ""));
  if (parts) {
    if (+parts[3] > 24) return undefined;
    return (parts[1] === "-" ? -1n : 1n) * BigInt(parts[2] ?? 1) * 10n ** BigInt(parts[3]);
  }
  return /^[-+]?\d{1,24}$/.test(raw) ? BigInt(raw) : undefined;
}

export function statementHints(input: string, output: string): string[] {
  input = normalize(input);
  output = normalize(output);
  const bounds = new Map<string, bigint>();
  for (const match of input.matchAll(limitPattern)) {
    const bound = value(match[2]);
    if (bound !== undefined && bound > (bounds.get(match[1]) ?? -(10n ** 24n))) bounds.set(match[1], bound);
  }
  const hints: string[] = [];
  const groups = /test\s*cases|набор(?:ов|ы|а)\s+(?:входных\s+)?(?:данных|тестов)/i;
  if (groups.test(input)) {
    const total = /(?:sum|total)\s+of\s+[^.!?]{1,80}(?:over|across|in)\s+all|сумм[^.!?]{0,80}по\s+всем/i.test(input);
    hints.push(total ? "Несколько наборов. При оценке времени учтите суммарное ограничение из ввода и очищайте состояние между наборами."
      : "Несколько наборов. Проверьте чтение их количества и сброс состояния между наборами.");
  }
  const size = [...bounds].filter(([name, bound]) => /^[nmq]$/i.test(name) && bound >= 20_000n)
    .sort((a, b) => a[1] > b[1] ? -1 : a[1] < b[1] ? 1 : 0)[0];
  if (size)
    hints.push(`При ${size[0]} до ${size[1].toLocaleString("ru-RU")} два полных вложенных цикла могут быть слишком дорогими. Проверьте сложность.`);
  const wide = [...bounds].filter(([, bound]) => bound > 2_147_483_647n)
    .sort((a, b) => a[1] > b[1] ? -1 : a[1] < b[1] ? 1 : 0)[0];
  if (wide) {
    const type = wide[1] > 9_223_372_036_854_775_807n ? "даже знаковый long long" : "знаковый int";
    hints.push(`Граница ${wide[0]} = ${wide[1].toLocaleString("ru-RU")} превышает ${type} в C++. Проверьте типы чтения и промежуточных вычислений.`);
  } else if (bounds.size >= 2 && [...bounds.values()].some(n => n >= 1_000_000_000n)) {
    hints.push("Во вводе есть значения порядка миллиарда. Отдельно оцените диапазоны сумм и произведений в C++.");
  }
  if (/absolute\s+or\s+relative\s+error|абсолютн[^.!?]{0,55}относительн[^.!?]{0,30}погрешност/i.test(output))
    hints.push("Вывод проверяется с погрешностью. Для своих тестов выберите сравнение чисел и сверьте допуск с условием.");
  return hints;
}

function sectionText(section: Element | null) {
  if (!section) return "";
  const copy = section.cloneNode(true) as Element;
  copy.querySelectorAll("script, style, pre, code, template, .section-title").forEach(node => node.remove());
  copy.querySelectorAll(".cf-formula").forEach(node => {
    const formula = node.querySelector("annotation")?.textContent ?? node.textContent ?? "";
    node.replaceWith(document.createTextNode(" " + formula + " "));
  });
  copy.querySelectorAll("p, li, br").forEach(node => node.after(" "));
  return copy.textContent ?? "";
}

export function renderStatementHints(statement: DocumentFragment) {
  const hints = statementHints(sectionText(statement.querySelector(".input-specification")),
    sectionText(statement.querySelector(".output-specification")));
  if (!hints.length) return;
  const aside = document.createElement("aside");
  aside.className = "cf-insights";
  const title = document.createElement("h3");
  title.textContent = "Проверки по условию";
  const list = document.createElement("ul");
  for (const hint of hints) {
    const item = document.createElement("li");
    item.textContent = hint;
    list.append(item);
  }
  aside.append(title, list);
  const header = statement.querySelector(".cf-problem-header");
  if (header) header.after(aside);
  else statement.prepend(aside);
}
