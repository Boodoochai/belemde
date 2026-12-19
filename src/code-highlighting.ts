import { cppLanguage } from "@codemirror/lang-cpp";
import { python, pythonLanguage } from "@codemirror/lang-python";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { countColumn } from "@codemirror/state";
import { Decoration, ViewPlugin } from "@codemirror/view";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { styleTags, tags } from "@lezer/highlight";

const call = tags.function(tags.variableName);
const methodCall = tags.function(tags.propertyName);
const definition = tags.function(tags.definition(tags.variableName));

// Fill gaps in the bundled grammars using syntax context. Ordinary identifiers
// keep their normal styling outside declarations, calls and type annotations.
const cppSyntax = cppLanguage.configure({
  props: [styleTags({
    "FunctionDeclarator/FieldIdentifier FunctionDeclarator/ScopedIdentifier/Identifier": definition,
    "CallExpression/TemplateFunction/Identifier CallExpression/TemplateFunction/ScopedIdentifier/Identifier": call,
    "CallExpression/FieldExpression/TemplateMethod/FieldIdentifier": methodCall,
  })],
});
const pythonSyntax = pythonLanguage.configure({
  props: [styleTags({
    "TypeDef/VariableName TypeDef/BinaryExpression/VariableName TypeDef/MemberExpression/VariableName": tags.typeName,
    "TypeDef/MemberExpression/PropertyName TypeDef/MemberExpression/MemberExpression/PropertyName": tags.typeName,
    "TypeDef/MemberExpression/MemberExpression/VariableName TypeDef/MemberExpression/BinaryExpression/VariableName": tags.typeName,
  })],
});
export const codeLanguages = {
  cpp: cppSyntax.extension,
  python: [pythonSyntax.extension, python().support],
};

export const codeHighlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.processingInstruction], class: "code-keyword" },
  { tag: [call, methodCall], class: "code-function" },
  { tag: definition, class: "code-function code-definition" },
  { tag: [tags.typeName, tags.className], class: "code-type" },
  { tag: [tags.literal, tags.null, tags.atom], class: "code-literal" },
  { tag: [tags.string, tags.regexp, tags.escape], class: "code-string" },
  { tag: tags.propertyName, class: "code-property" },
  { tag: tags.comment, class: "code-comment" },
  { tag: tags.invalid, color: "var(--danger)" },
]));

type Node = ReturnType<typeof syntaxTree>["topNode"];
const brackets = new Map([["(", ")"], ["[", "]"], ["{", "}"], ["<", ">"]]);
const closingBrackets = new Set(brackets.values());
const bracketStyles = [0, 1, 2, 3].map(level =>
  Decoration.mark({ class: `code-bracket code-bracket-${level}` }),
);
const constructorStyle = Decoration.mark({ class: "code-constructor" });
const classNodes = ["ClassSpecifier", "StructSpecifier", "UnionSpecifier", "ClassDefinition"];
const constructorNodes = new Set([
  "FunctionDeclarator", "FunctionDefinition", "NewExpression", "CompoundLiteralExpression", "CallExpression",
]);
const pythonTypes = new Set([
  "bool", "bytearray", "bytes", "complex", "dict", "float", "frozenset",
  "int", "list", "object", "range", "set", "str", "tuple", "type",
]);

function isTemplateList(node: Node | null) {
  return node?.name === "TemplateArgumentList" || node?.name === "TemplateParameterList";
}

function bracketLevel(node: Node) {
  let level = 0;
  let branch = node.parent;
  for (let scope = branch?.parent; scope && branch; branch = scope, scope = scope.parent) {
    for (const [open, close] of brackets) {
      if (open === "<" && !isTemplateList(scope)) continue;
      const left = scope.getChild(open), right = scope.getChild(close);
      if (left && right && left.to <= branch.from && branch.to <= right.from) level++;
    }
  }
  return level % bracketStyles.length;
}

function nameIn(node: Node | null): Node | null {
  if (!node) return null;
  switch (node.name) {
    case "ScopedIdentifier":
    case "ScopedTypeIdentifier":
      return nameIn(node.lastChild);
    case "TemplateType":
    case "TemplateFunction":
      return nameIn(node.firstChild);
    case "VariableName":
    case "Identifier":
    case "TypeIdentifier":
    case "PrimitiveType":
    case "DestructorName":
      return node;
    default:
      return null;
  }
}

function constructorName(node: Node, names: Set<string>, read: (node: Node) => string) {
  const first = node.firstChild;
  if (!first) return null;
  const name = nameIn(first);
  switch (node.name) {
    case "FunctionDeclarator": {
      if (!name) return null;
      const spelling = read(name).replace(/^~\s*/, "");
      if (first.name === "ScopedIdentifier") {
        const scope = name.prevSibling?.prevSibling;
        const owner = nameIn(scope ?? null) ?? scope;
        return owner && read(owner) === spelling ? name : null;
      }
      const fields = node.parent?.parent;
      const owner = fields?.name === "FieldDeclarationList" ? fields.parent : null;
      const className = owner?.getChild("TypeIdentifier");
      return owner && className && classNodes.includes(owner.name) && read(className) === spelling ? name : null;
    }
    case "FunctionDefinition": {
      const body = node.parent?.name === "DecoratedStatement" ? node.parent.parent : node.parent;
      const method = body?.name === "Body" && body.parent?.name === "ClassDefinition";
      const identifier = node.getChild("VariableName");
      return method && identifier && ["__init__", "__new__"].includes(read(identifier)) ? identifier : null;
    }
    case "NewExpression":
      return nameIn(first.nextSibling?.name === "ArgumentList" ? first.nextSibling.nextSibling : first.nextSibling);
    case "CompoundLiteralExpression":
      return name;
    case "CallExpression":
      return name && (name.name === "PrimitiveType" || names.has(read(name)) ||
        (name.name === "VariableName" && pythonTypes.has(read(name)))) ? name : null;
    default:
      return null;
  }
}

export const codeStructure = ViewPlugin.fromClass(class {
  decorations;
  private tree: ReturnType<typeof syntaxTree> | undefined;
  private names = new Set<string>();

  constructor(view: EditorView) {
    this.decorations = this.build(view);
  }

  update({ view, docChanged, viewportChanged, startState, state }: ViewUpdate) {
    if (docChanged || viewportChanged || syntaxTree(startState) !== syntaxTree(state))
      this.decorations = this.build(view);
  }

  private build(view: EditorView) {
    const { state } = view;
    const tree = syntaxTree(state);
    const read = (node: Node) => state.doc.sliceString(node.from, node.to);
    if (this.tree !== tree) {
      this.tree = tree;
      this.names.clear();
      tree.iterate({ enter: ref => {
        if (!classNodes.includes(ref.name)) return;
        const name = ref.node.getChild("TypeIdentifier") ?? ref.node.getChild("VariableName");
        if (name) this.names.add(read(name));
      } });
    }
    const marks = [];
    const seen = new Set<number>();
    for (const { from, to } of view.visibleRanges) {
      let line = state.doc.lineAt(from);
      while (true) {
        const prefix = line.text.match(/^[ \t]+/)?.[0];
        if (prefix && !seen.has(line.from)) {
          const columns = countColumn(prefix, state.tabSize);
          if (columns >= 4) {
            marks.push(Decoration.line({ attributes: {
              class: "code-indent-guides",
              style: `--indent-width: ${Math.floor(columns / 4) * 4}ch`,
            } }).range(line.from));
          }
          seen.add(line.from);
        }
        if (line.to >= to || line.to === state.doc.length) break;
        line = state.doc.line(line.number + 1);
      }
      tree.iterate({ from, to, enter: ref => {
        const node = ref.node;
        if (node.to <= from || node.from >= to || node.from === node.to) return;
        if ((node.name === "<" || node.name === ">") && !isTemplateList(node.parent)) return;
        if (brackets.has(node.name) || closingBrackets.has(node.name)) {
          marks.push(bracketStyles[bracketLevel(node)].range(node.from, node.to));
        } else if (constructorNodes.has(node.name)) {
          const name = constructorName(node, this.names, read);
          if (name && name.from >= from && name.to <= to)
            marks.push(constructorStyle.range(name.from, name.to));
        }
      } });
    }
    return Decoration.set(marks, true);
  }
}, { decorations: plugin => plugin.decorations });
