import { cppLanguage } from "@codemirror/lang-cpp";
import { syntaxTree } from "@codemirror/language";
import type { ChangeSpec, EditorState, Text } from "@codemirror/state";
import type { Language } from "./model";
import { asEditorText } from "./code-navigation";

const includeLine = /^[ \t]*#[ \t]*include[ \t]*<([^>\r\n]+)>/;
const directiveName = /^\s*#\s*(\w+)/;
const conditional = new Set(["if", "ifdef", "ifndef"]);
const preambleNodes = new Set(["UsingDeclaration", "AliasDeclaration", "TypeDefinition"]);

function afterLine(doc: Text, end: number) {
  if (!end || doc.sliceString(end - 1, end) === "\n") return end;
  const line = doc.lineAt(end), suffix = doc.sliceString(end, line.to);
  return /^\s*(?:\/\/.*)?$/.test(suffix) ? Math.min(doc.length, line.to + 1) : end;
}

function cppPreamble(state: EditorState, bom: number) {
  const { doc } = state;
  const source = doc.toString();
  // Parse on demand so a folded or newly opened file gives the same insertion point.
  const tree = cppLanguage.parser.parse(bom ? source.slice(bom) : source);
  type Node = typeof tree.topNode;
  const nodes: Node[] = [];
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) nodes.push(node);
  const isComment = (name: string) => name === "LineComment" || name === "BlockComment";
  const top = nodes.filter(node => !isComment(node.name));
  const nodeText = (node: Node) => doc.sliceString(node.from + bom, node.to + bom);
  const macros = top[0] && nodeText(top[0]).match(/^\s*#\s*ifndef\s+([a-zA-Z_]\w*)\b/);
  let guard = false;
  const define = top[1] && /^\s*#\s*define\s+([a-zA-Z_]\w*)\b/.exec(nodeText(top[1]));
  if (macros && define?.[1] === macros[1]) {
    // Only recognise a file guard when its closing #endif is the last top-level item.
    let depth = 0;
    for (const node of top) {
      if (node.name !== "PreprocDirective") continue;
      const name = directiveName.exec(nodeText(node))?.[1] ?? "";
      if (conditional.has(name)) depth++;
      if (depth === 1 && (name === "else" || name === "elif")) break;
      if (name === "endif" && --depth === 0) {
        guard = node.from === top.at(-1)?.from;
        break;
      }
    }
  }
  const headers = new Set<string>();
  let body = bom, header = bom, depth = 0;
  let declarations = false, leading = true, headerOpen = true;
  for (const node of nodes) {
    const end = afterLine(doc, node.to + bom);
    if (node.name === "PreprocDirective") {
      const directive = directiveName.exec(nodeText(node))?.[1] ?? "";
      if (guard && node === top[0]) { body = header = end; continue; }
      if (guard && node === top[1]) { body = header = end; leading = false; continue; }
      if (conditional.has(directive)) { depth++; continue; }
      if (directive === "endif") {
        if (!depth) break;
        if (--depth === 0) {
          body = end;
          if (headerOpen) header = end;
        }
        continue;
      }
      if (depth) continue;
      if (!["include", "define", "undef", "pragma", "line"].includes(directive)) break;
      const dependency = includeLine.exec(nodeText(node))?.[1];
      if (dependency) headers.add(dependency.trim());
      body = end;
      // Standard headers must precede common contest macros such as #define int long long.
      if (directive === "define" || directive === "undef") headerOpen = false;
      if (headerOpen) header = end;
      leading = false;
      continue;
    }

    if (isComment(node.name)) {
      // A comment after the preamble may document the first declaration.
      if (leading && !depth && !declarations) body = header = end;
      continue;
    }
    const text = nodeText(node);
    const isConstant = node.name === "Declaration" &&
      /^\s*(?:(?:static|inline)\s+)*(?:const|constexpr)\b/.test(text) && !node.getChild("FunctionDeclarator");
    if (depth) continue;
    if (!preambleNodes.has(node.name) && !isConstant) break;
    declarations = true;
    headerOpen = false;
    leading = false;
    body = end;
  }
  return { body, header, headers };
}

const pythonImport = /^from (\w+) import ([\w, ]+)(?:\s*#.*)?$/;

function rememberImport(imports: Map<string, Set<string>>, line: string) {
  const match = pythonImport.exec(line.trim());
  if (!match || match[2].includes(" as ")) return;
  const names = imports.get(match[1]) ?? new Set<string>();
  for (const name of match[2].split(",")) names.add(name.trim());
  imports.set(match[1], names);
}

function pythonPreamble(state: EditorState, bom: number) {
  const { doc } = state;
  const imports = new Map<string, Set<string>>();
  let cursor = bom, firstStatement = true;
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    let expression = node.name === "ExpressionStatement" ? node.firstChild : null;
    while (expression?.name === "ParenthesizedExpression") expression = expression.firstChild?.nextSibling ?? null;
    const docstring = firstStatement && (expression?.name === "String" || expression?.name === "ContinuedString");
    if (node.name !== "Comment" && node.name !== "ImportStatement" && !docstring) break;
    if (node.name === "ImportStatement") rememberImport(imports, doc.sliceString(node.from, node.to));
    if (node.name !== "Comment") firstStatement = false;
    cursor = afterLine(doc, node.to);
  }
  return { cursor, imports };
}

function pythonSnippet(imports: Map<string, Set<string>>, code: string) {
  // Generated snippets have single-line absolute imports. Match whole names,
  // so an aliased import or a similarly named module does not satisfy them.
  const lines = code.trimEnd().split("\n");
  const dependencies: string[] = [];
  let i = 0;
  for (; i < lines.length && lines[i].startsWith("from "); ++i) {
    const match = pythonImport.exec(lines[i]);
    if (!match) break;
    const names = match[2].split(",").map(name => name.trim()).filter(name => !imports.get(match[1])?.has(name));
    if (names.length) dependencies.push("from " + match[1] + " import " + names.join(", "));
    rememberImport(imports, lines[i]);
  }
  const body = lines.slice(i).join("\n").trimStart();
  return { content: dependencies.length ? dependencies.join("\n") + "\n\n\n" + body : body, body };
}

function withSpacing(doc: Text, at: number, content: string, bom: number) {
  const before = doc.sliceString(Math.max(bom, at - 2), at);
  const after = doc.sliceString(at, Math.min(doc.length, at + 1));
  const lead = at === bom || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  return lead + content + (after === "\n" || at === doc.length ? "\n" : "\n\n");
}

export function structureInsertion(state: EditorState, language: Language, code: string): {
  changes: ChangeSpec[];
  anchor: number;
} {
  const { doc } = state;
  const bom = doc.sliceString(0, 1) === "\uFEFF" ? 1 : 0;
  if (language === "python") {
    const { cursor: from, imports } = pythonPreamble(state, bom);
    const { content, body } = pythonSnippet(imports, code);
    const insert = withSpacing(doc, from, content, bom);
    return { changes: [{ from, insert: asEditorText(insert) }], anchor: from + insert.indexOf(body) };
  }
  const { body, header, headers } = cppPreamble(state, bom);
  const lines = code.trimEnd().split("\n");
  const news: string[] = [];
  let i = 0;
  for (; i < lines.length; ++i) {
    const dependency = includeLine.exec(lines[i])?.[1];
    if (!dependency) break;
    // Only our generated ISO standard headers are eligible for the GCC umbrella.
    if (!headers.has(dependency) && !headers.has("bits/stdc++.h") && !news.includes(lines[i])) news.push(lines[i]);
  }
  const implementation = lines.slice(i).join("\n").trimStart();
  const dependencies = news.join("\n");
  if (header === body || !dependencies) {
    const content = dependencies ? dependencies + "\n\n" + implementation : implementation;
    const insert = withSpacing(doc, body, content, bom);
    return { changes: [{ from: body, insert: asEditorText(insert) }],
      anchor: body + insert.indexOf(implementation) };
  }
  const insertHeaders = (header > bom && doc.sliceString(header - 1, header) !== "\n" ? "\n" : "") + dependencies + "\n";
  const insert = withSpacing(doc, body, implementation, bom);
  return {
    changes: [{ from: header, insert: asEditorText(insertHeaders) },
      { from: body, insert: asEditorText(insert) }],
    anchor: body + insertHeaders.length + insert.indexOf(implementation),
  };
}
