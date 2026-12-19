import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, hoverTooltip, ViewPlugin } from "@codemirror/view";
import type { ViewUpdate } from "@codemirror/view";
import type { Language } from "./model";

type Warning = { from: number; to: number; message: string };
const cppMask = /R"(\w{0,16})\([\s\S]*?\)\1"|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\.|[^'\\\n]){1,12}'/g;
const pythonMask = /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|#[^\n]*/g;

export function quickWarnings(source: string, language: Language): Warning[] {
  if (source.length > 192_000) return [];
  const code = source.replace(language === "cpp" ? cppMask : pythonMask, value => value.replace(/[^\n]/g, " "));
  const warnings: Warning[] = [];
  function scan(pattern: RegExp, message: string, plausible: (match: RegExpMatchArray) => boolean = () => true) {
    for (const match of code.matchAll(pattern)) {
      if (warnings.length >= 40) break;
      if (plausible(match)) warnings.push({ from: match.index!, to: match.index! + match[0].length, message });
    }
  }
  if (language === "cpp") {
    scan(/\b1(?:[uU])?[ \t]*<<[ \t]*(\d+)\b/g,
      "Сдвигается 32-битное значение. Для битовой маски используйте 1ULL и проверьте, что сдвиг меньше 64.",
      match => Number(match[1]) >= 32);
    scan(/\b([A-Za-z_]\w*)\s*\[\s*\1\s*\.\s*size\s*\(\s*\)\s*\]/g,
      "У стандартного контейнера индекс size() находится за концом. Последний элемент доступен через back() после проверки на пустоту.");
    scan(/\bfor\s*\(\s*(?:std::)?size_t\s+(\w+)\s*=[^;\n]*;\s*\1\s*>=\s*0\b/g,
      "Беззнаковый индекс всегда ≥ 0. После декремента нуля цикл продолжится с большим значением.");
    scan(/\b(?:long\s+long|(?:std::)?u?int64_t)\s+\w+\s*=\s*(?:std::)?accumulate\s*\([^;\n]*,\s*0\s*\)/g,
      "Начальный 0 задаёт тип суммы int. Используйте 0LL, чтобы накапливать в long long.");
    if (!/^\s*#\s*define\s+int\b/m.test(code)) {
      const types = new Map<string, boolean>();
      for (const decl of code.matchAll(/\b(?:(unsigned\s+int|long(?:\s+long)?(?:\s+int)?|auto|double|float|short|(?:std::)?u?int64_t)|(int))\s+(\w+)\b/g)) {
        const narrow = !!decl[2] && types.get(decl[3]) !== false;
        types.set(decl[3], narrow);
      }
      const narrow = (value: string) => /^\d+$/.test(value) ? Number(value) <= 2147483647 : types.get(value) === true;
      scan(/\b(?:long\s+long|(?:std::)?u?int64_t)\s+\w+\s*=\s*(\w+)\s*\*\s*(\w+)\s*;/g,
        "Произведение вычисляется в int до присваивания. Расширьте один множитель, например 1LL * a * b.",
        match => narrow(match[1]) && narrow(match[2]) &&
          (!/^\d+$/.test(match[1]) || !/^\d+$/.test(match[2]) || Number(match[1]) * Number(match[2]) > 2147483647));
    }
  } else {
    scan(/\[\s*(?:\[[^\[\]\n]*\](?:\s*\*\s*\w+)?|\{[^{}\n]*\})\s*\]\s*\*\s*\w+/g,
      "Повторение копирует ссылки на один изменяемый объект. Для матрицы создайте каждую строку отдельно через comprehension.");
    scan(/\b([A-Za-z_]\w*)\s*\[\s*len\s*\(\s*\1\s*\)\s*\]/g,
      "Для списка или строки индекс len() находится за концом. Перед обращением к последнему элементу проверьте, что последовательность не пуста.");
    scan(/\brange\(\s*[^,()\n]+\s*,\s*[^,()\n]+\s*,\s*0\s*\)/g,
      "Третий аргумент range не может равняться нулю.");
  }
  return warnings.sort((a, b) => a.from - b.from || a.to - b.to);
}

const updateWarnings = StateEffect.define<Warning[]>();
export const quickWarningField = StateField.define<Warning[]>({
  create: () => [],
  update(value, transaction) {
    if (transaction.docChanged) value = [];
    for (const effect of transaction.effects)
      if (effect.is(updateWarnings)) value = effect.value;
    return value;
  },
  provide: field => EditorView.decorations.from(field, warnings =>
    Decoration.set(warnings.map(warning => Decoration.mark({ class: "cm-contest-warning" }).range(warning.from, warning.to)))),
});

export function editorChecks(language: Language, enabled: boolean) {
  if (!enabled) return [];
  return [
    quickWarningField,
    ViewPlugin.fromClass(class {
      private timer?: ReturnType<typeof setTimeout>;
      constructor(private view: EditorView) { this.schedule(); }
      update(update: ViewUpdate) { if (update.docChanged) this.schedule(); }
      destroy() { clearTimeout(this.timer); }
      private schedule() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          const doc = this.view.state.doc;
          if (doc.length <= 192_000)
            this.view.dispatch({ effects: updateWarnings.of(quickWarnings(doc.toString(), language)) });
        }, 260);
      }
    }),
    hoverTooltip((view, position) => {
      const warning = view.state.field(quickWarningField, false)?.find(item => item.from <= position && position < item.to);
      if (!warning) return null;
      return {
        pos: warning.from,
        end: warning.to,
        above: true,
        create() {
          const dom = document.createElement("div");
          dom.className = "cm-contest-warning-tooltip";
          dom.textContent = warning.message;
          return { dom };
        },
      };
    }),
  ];
}
