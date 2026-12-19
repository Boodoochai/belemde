import type { Language, FileTemplate, Settings, DocumentModel } from "./model";
import { stressRoles } from "./stress-files";
import type { StressRole } from "./stress-files";
const selections = new WeakMap<
  DocumentModel,
  { text: string; anchor: number; head: number }
>();
export function defaultTemplates(): Record<Language, FileTemplate> {
  const cpp =
    "#include <iostream>\n\nint main() {\n    std::ios::sync_with_stdio(false);\n    std::cin.tie(nullptr);\n\n    \n}\n";
  const python =
    'import sys\n\n\ndef solve():\n    pass\n\n\nif __name__ == "__main__":\n    solve()\n';
  const pos = cpp.lastIndexOf("    \n") + 4,
    p = python.indexOf("pass");
  return {
    cpp: { text: cpp, anchor: pos, head: pos },
    python: { text: python, anchor: p, head: p + 4 },
  };
}
export type StressTemplates = Record<StressRole, {
  language: Language;
  templates: Record<Language, FileTemplate>;
}>;

function starter(text: string, selected = ""): FileTemplate {
  const anchor = selected ? text.indexOf(selected) : text.length;
  return { text, anchor, head: anchor + selected.length };
}

export function defaultStressTemplates(): StressTemplates {
  return {
    generator: {
      language: "cpp",
      templates: {
        cpp: starter(String.raw`#include <iostream>
#include <random>
#include <string>

int main(int argc, char** argv) {
    if (argc != 2) return 1;
    std::mt19937_64 rng(std::stoull(argv[1]));
    std::cout << std::uniform_int_distribution<int>(1, 100)(rng) << '\n';
}
`, "std::cout"),
        python: starter(`import random
import sys

rng = random.Random(int(sys.argv[1]))
print(rng.randint(1, 100))
`, "print"),
      },
    },
    reference: {
      language: "cpp",
      templates: {
        cpp: starter(`#include <iostream>

int main() {
    // Прочитайте тест из stdin и напечатайте точный ответ.
    std::cerr << "Implement the reference solution.";
    return 1;
}
`, "return 1;"),
        python: starter(`import sys


def solve():
    # Прочитайте тест из stdin и напечатайте точный ответ.
    raise NotImplementedError


if __name__ == "__main__":
    solve()
`, "raise NotImplementedError"),
      },
    },
    comparator: {
      language: "cpp",
      templates: {
        cpp: starter(`#include <algorithm>
#include <fstream>
#include <iterator>
#include <string>

int main(int argc, char** argv) {
    if (argc != 4) return 4;
    std::ifstream input(argv[1]), solution(argv[2]), reference(argv[3]);
    if (!input || !solution || !reference) return 4;
    // 0: принято, 1: решение ошиблось, 2: эталон, 3: оба.
    using Token = std::istream_iterator<std::string>;
    return std::equal(Token(solution), Token{}, Token(reference), Token{}) ? 0 : 1;
}
`, "std::equal"),
        python: starter(`import sys
from pathlib import Path

input_path, solution_path, reference_path = map(Path, sys.argv[1:])
# 0: принято, 1: решение ошиблось, 2: эталон, 3: оба.
same = solution_path.read_bytes().split() == reference_path.read_bytes().split()
sys.exit(0 if same else 1)
`, "same ="),
      },
    },
  };
}

export function validStressTemplates(value: unknown): value is StressTemplates {
  const v = value as StressTemplates;
  return !!v && typeof v === "object" && Object.keys(v).length === stressRoles.length &&
    stressRoles.every(role => {
      const entry = v[role];
      return !!entry && (entry.language === "cpp" || entry.language === "python") &&
        validTemplates(entry.templates);
    });
}
export function validTemplate(value: unknown): value is FileTemplate {
  const v = value as FileTemplate;
  return (
    !!v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    typeof v.text === "string" &&
    new TextEncoder().encode(v.text).length <= 1048576 &&
    [v.anchor, v.head].every(
      (n) => Number.isInteger(n) && n >= 0 && n <= v.text.length,
    )
  );
}
export function validTemplates(
  value: unknown,
): value is Record<Language, FileTemplate> {
  const v = value as Record<Language, FileTemplate>;
  return (
    !!v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.keys(v).length === 2 &&
    validTemplate(v.cpp) &&
    validTemplate(v.python)
  );
}
export function normalizedTemplate(template: FileTemplate): FileTemplate {
  if (!validTemplate(template))
    throw new Error("Шаблон должен быть до 1 МиБ, с позицией внутри текста.");
  const offset = (n: number) =>
    template.text.slice(0, n).replace(/\r\n?/g, "\n").length;
  return {
    text: template.text.replace(/\r\n?/g, "\n"),
    anchor: offset(template.anchor),
    head: offset(template.head),
  };
}
export function templateFor(
  settings: Settings,
  language: Language,
): FileTemplate {
  return normalizedTemplate(
    (settings.templates ?? defaultTemplates())[language],
  );
}
export function seedDocument(doc: DocumentModel, template: FileTemplate) {
  const t = normalizedTemplate(template);
  doc.text = t.text;
  selections.set(doc, { text: t.text, anchor: t.anchor, head: t.head });
  return doc;
}
export function creationSelection(doc: DocumentModel) {
  const stored = selections.get(doc);
  return stored?.text === doc.text
    ? { anchor: stored.anchor, head: stored.head }
    : { anchor: 0, head: 0 };
}
