import type { Language } from "./model";
import { cppAlgorithms, pythonAlgorithms } from "./algorithm-snippets";
export type Snippet = { prefix: string; description: string; body: string; tags?: string[]; complexity?: string; example?: string; requires?: string[] };
export type Snippets = Record<Language, Snippet[]>;
export function validSnippets(value: unknown): value is Snippets {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Snippets;
  if (Object.keys(v).length !== 2) return false;
  let size = 0;
  for (const language of ["cpp", "python"] as const) {
    if (!Array.isArray(v[language]) || v[language].length > 100) return false;
    const prefixes = new Set<string>();
    for (const s of v[language]) {
      if (
        !s ||
        typeof s.prefix !== "string" ||
        !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(s.prefix) ||
        prefixes.has(s.prefix) ||
        typeof s.description !== "string" ||
        s.description.length > 120 ||
        typeof s.body !== "string" ||
        s.body.length > 65536 ||
        (s.complexity !== undefined && (typeof s.complexity !== "string" || s.complexity.length > 120)) ||
        (s.example !== undefined && (typeof s.example !== "string" || s.example.length > 4096)) ||
        (s.tags !== undefined && (!Array.isArray(s.tags) || s.tags.length > 12 ||
          s.tags.some(tag => typeof tag !== "string" || !tag.trim() || tag.length > 32))) ||
        (s.requires !== undefined && (!Array.isArray(s.requires) || s.requires.length > 12 ||
          s.requires.some(name => typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(name))))
      )
        return false;
      const bytes = new TextEncoder().encode(s.body).length;
      if (bytes > 65536) return false;
      prefixes.add(s.prefix);
      size += bytes;
    }
  }
  return size <= 1048576;
}
export function snippetParts(prefix: string, language: Language, custom: Snippets) {
  const entries = new Map(languageSnippets(language, custom).map(snippet => [snippet.prefix, snippet]));
  const pending = new Set<string>(), done = new Set<string>(), list: Snippet[] = [];
  function visit(name: string) {
    if (done.has(name)) return;
    if (pending.has(name)) throw Error(`Цикл зависимостей у ${name}.`);
    const snippet = entries.get(name);
    if (!snippet) throw Error(`Не найдена заготовка ${name}.`);
    pending.add(name);
    for (const dependency of snippet.requires ?? []) visit(dependency);
    pending.delete(name);
    done.add(name);
    list.push(snippet);
  }
  visit(prefix);
  return list;
}
export function builtins(language: Language): Snippet[] {
  return language === "cpp"
    ? [
        {
          prefix: "fori",
          description: "цикл по индексу",
          body: "for (int ${i} = 0; ${i} < ${n}; ++${i}) {\n\t${}\n}",
        },
        {
          prefix: "main",
          description: "точка входа C++",
          body: "int main() {\n\t${}\n\treturn 0;\n}",
        },
        ...cppAlgorithms,
      ]
    : [
        {
          prefix: "def",
          description: "определение функции",
          body: "def ${name}(${args}):\n\t${}",
        },
        ...pythonAlgorithms,
      ];
}
export function languageSnippets(
  language: Language,
  custom?: Snippets,
): Snippet[] {
  const list = new Map(builtins(language).map((s) => [s.prefix, s]));
  for (const s of custom?.[language] ?? []) list.set(s.prefix, s);
  return [...list.values()];
}
