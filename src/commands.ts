// Command availability is shared by menus, keyboard actions and the palette.
export type CommandContext = {
  editing: boolean;
  busy: boolean;
  cpp: boolean;
  hasContest: boolean;
  hasFailedContest: boolean;
  hasRecovery: boolean;
  hasExpected: boolean;
  debugActive: boolean;
  debugPaused: boolean;
  transitioning: boolean;
  closing: boolean;
  sourceWrites: number;
};
const editorOnly = new Set([
  "split-editor-right",
  "split-editor-down",
  "merge-editor-groups",
  "open-editor-tab",
  "new-editor-tab",
  "close-editor-tab",
  "run",
  "run-one",
  "next-failure",
  "show-tests",
  "edit-test",
  "test-sets",
  "task-note",
  "task-options",
  "code-outline",
  "code-references",
  "code-rename",
  "diff-file",
  "diff-clipboard",
  "compare-source-conflict",
  "duplicate-test",
  "delete-test",
  "toggle-test",
  "import-input",
  "import-expected",
  "expand-input",
  "expand-expected",
  "expand-output",
  "remove-expected",
  "open-problem",
  "codeforces-submit",
  "codeforces-direct",
  "task-run-settings",
  "reveal-file",
  "file-language",
  "debug",
  "breakpoint",
  "history",
  "structure-builder",
  "add-test",
  "compare",
  "format",
  "print",
  "copy-source",
  "copy-output",
  "template-current",
  "restore",
  "toggle-panel",
  "restart-analysis",
  "stress",
  "live",
  "diagnostic",
  "save",
  "save-as",
]);
const debugAllowed = new Set([
  "toggle-panel",
  "run",
  "stop",
  "save",
  "save-as",
  "settings",
  "help",
  "print",
  "standings",
  "copy-source",
  "palette",
]);
const busyBlocked = new Set([
  "recent",
  "new",
  "open",
  "close-editor-tab",
  "restore",
  "debug",
  "stress",
  "diagnostic",
  "live",
  "templates",
  "snippets",
  "structure-builder",
]);
const writingAllowed = new Set([
  "help",
  "settings",
  "palette",
  "stop",
  "print",
  "copy-source",
]);
export function availableCommand(action: string, c: CommandContext) {
  let visible = !editorOnly.has(action) || c.editing;
  if (action === "diagnostic") visible = c.editing && c.cpp;
  if (
    ["new-file", "import-solution", "file-cpp", "file-python"].includes(action)
  )
    visible = c.hasContest && c.editing;
  if (action === "attach-contest") visible = !c.hasContest && c.editing;
  if (["open-editor-tab", "new-editor-tab", "close-editor-tab"].includes(action))
    visible = !c.hasContest && c.editing;
  if (action === "file-language") visible = !c.hasContest && c.editing;
  if (["tasks", "draft", "reload-contest", "recover-contest"].includes(action))
    visible = c.hasContest;
  if (action === "task-note") visible = c.hasContest && c.editing;
  if (action === "export-contest") visible = c.hasContest;
  if (action === "copy-contest") visible = c.hasContest || c.hasFailedContest;
  if (action === "recovery") visible = !c.hasContest && c.hasRecovery;
  if (action === "stop") visible = c.busy;
  if (action === "compare") visible = c.editing && !c.hasExpected;
  if (["remove-expected", "expand-expected"].includes(action))
    visible = c.editing && c.hasExpected;
  let enabled = !c.transitioning && !c.closing;
  if (c.debugActive && !debugAllowed.has(action)) enabled = false;
  if (c.busy && busyBlocked.has(action)) enabled = false;
  if (action === "run" && c.busy)
    enabled = c.debugActive && c.debugPaused && enabled;
  if (c.sourceWrites > 0 && !writingAllowed.has(action)) enabled = false;
  if (["run-one", "next-failure", "edit-test"].includes(action)) {
    visible = c.editing;
    if (c.debugActive || (action === "run-one" && c.busy)) enabled = false;
  }
  const reason = enabled ? "" : c.closing ? "Приложение закрывается" : c.transitioning ? "Дождитесь перехода" : c.sourceWrites ? "Дождитесь сохранения" : c.debugActive ? "Завершите отладку" : "Дождитесь завершения запуска";
  return { visible, enabled, reason };
}
export function commandSearch(action: string, label: string, shortcut = "") {
  const aliases: Record<string, string> = {
    live: "терминал консоль ручной ввод stdin", history: "вернуть восстановить предыдущая версия история",
    restore: "вернуть восстановить черновик", recent: "последние недавние файлы контесты открыть",
    snippets: "фрагменты вставки код заготовки", templates: "код начальный файл заготовка",
    "structure-builder": "умные сниппеты конструктор массив дерево матрица запрос структура данных fenwick segment",
    "run-one": "пример ввод выбранный один тест", run: "все примеры вводы тесты проверить",
    compare: "пример тест ожидаемый ответ сравнение",
    "edit-test": "настройки теста переименовать отключить",
    "task-options": "файлы задачи заметки сменить язык",
    "browser-import": "из браузера вставить ссылку", diagnostic: "память sanitizer asan ubsan ошибки",
    debug: "отладка debugger пример ввод тест", "last-experiment": "последний эксперимент результат проверка",
    "split-editor-right": "панели группы редактора экран рядом вертикально split",
    "split-editor-down": "панели группы редактора экран горизонтально split",
  };
  return `${label} ${shortcut} ${aliases[action] ?? ""}`;
}
const fileCommands = new Set([
  "new", "open", "save", "save-as", "restore", "draft", "history", "format", "print",
  "copy-source", "file-language", "new-file", "file-cpp", "file-python", "import-solution",
  "template-current", "restart-analysis", "reveal-file", "breakpoint",
  "open-editor-tab", "new-editor-tab", "close-editor-tab",
]);
const contestCommands = new Set([
  "new-contest", "open-contest", "copy-contest", "reload-contest",
  "recover-contest", "tasks", "attach-contest", "codeforces-verdicts",
]);
const taskCommands = new Set([
  "task-options", "task-note", "open-problem", "dock-monitor", "run", "run-one", "stop", "next-failure", "show-tests", "add-test", "edit-test",
  "delete-test", "duplicate-test", "toggle-test", "compare", "remove-expected", "import-input",
  "import-expected", "expand-input", "expand-expected", "expand-output", "copy-output",
  "task-run-settings", "codeforces-submit", "codeforces-direct", "debug", "stress",
  "diagnostic", "live", "last-experiment",
]);
export function commandGroup(action: string) {
  if (contestCommands.has(action)) return "Контест";
  if (taskCommands.has(action)) return "Задача";
  if (fileCommands.has(action)) return "Файл";
  return "Приложение";
}
export const commands: [string, string, string?][] = [
  ["code-outline", "Функции и типы текущего файла…"],
  ["code-references", "Найти использования…"],
  ["code-rename", "Переименовать символ…", "F2"],
  ["diff-file", "Сравнить код с файлом…"],
  ["diff-clipboard", "Сравнить код с буфером обмена"],
  ["compare-source-conflict", "Сравнить с диском и разрешить конфликт…"],
  ["task-note", "Заметка о задаче…"],
  ["show-tests", "Показать тесты"],
  ["solved", "Отметка о решённой задаче"],
  ["task-options", "Файлы задачи"],
  ["cf-connection", "Подключение Codeforces и AtCoder…"],
  ["export-contest", "Экспортировать архив контеста…"],
  ["import-contest-archive", "Импортировать архив контеста…"],
  ["export-settings", "Экспортировать настройки…"],
  ["import-settings", "Импортировать настройки…"],
  ["judge-catalog", "Каталог задач Codeforces…"],
  ["keymap", "Настроить сочетания клавиш…"],
  ["reset-layout", "Сбросить расположение панелей"],
  ["split-editor-right", "Разделить редактор вправо"],
  ["split-editor-down", "Разделить редактор вниз"],
  ["merge-editor-groups", "Объединить группы редактора"],
  ["open-editor-tab", "Открыть файл во вкладке…"],
  ["new-editor-tab", "Новый файл во вкладке"],
  ["close-editor-tab", "Закрыть текущую вкладку"],
  ["debug", "Отладить выбранный тест", "F6"],
  ["breakpoint", "Точка останова", "F9"],
  ["history", "История кода…"],
  ["restart-analysis", "Перезапустить подсказки"],
  ["stress", "Стресс-тест…"],
  ["diagnostic", "Диагностический запуск C++…"],
  ["live", "Запуск программы"],
  ["last-experiment", "Последняя проверка…"],
  ["snippets", "Сниппеты и алгоритмы…"],
  ["structure-builder", "Подбор структуры данных"],
  ["browser-import", "Импорт задач из браузера…"],
  ["copy-source", "Копировать решение", "Ctrl+Shift+C"],
  ["new", "Новый файл", "Ctrl+N"],
  ["new-contest", "Новый контест…"],
  ["open-contest", "Открыть контест…"],
  ["copy-contest", "Сохранить копию контеста…"],
  ["reload-contest", "Перечитать файлы контеста с диска"],
  ["recover-contest", "Восстановить контест после конфликта…"],
  ["resolve-contest-conflicts", "Сравнить конфликтующие файлы…"],
  ["recovery", "Файлы из прежней версии…"],
  ["tasks", "Выбрать задачу"],
  ["draft", "Вернуться к отдельному файлу"],
  ["attach-contest", "Добавить файл в контест…"],
  ["import-solution", "Добавить копию файла в задачу…"],
  ["new-file", "Новый файл в задаче…"],
  ["file-cpp", "Добавить решение C++ в задачу"],
  ["file-python", "Добавить решение Python в задачу"],
  ["file-language", "Изменить язык файла…"],
  ["open-problem", "Открыть условие задачи"],
  ["codeforces-submit", "Копировать код и открыть отправку Codeforces"],
  ["codeforces-direct", "Отправить решение на площадку"],
  ["codeforces-verdicts", "Посылки"],
  ["standings", "Монитор Codeforces"],
  ["task-run-settings", "Параметры запуска · лимиты и чекер"],
  ["reveal-file", "Открыть папку файла"],
  ["open", "Открыть файл…", "Ctrl+O"],
  ["recent", "Главная · файлы и контесты"],
  ["toggle-panel", "Показать или свернуть панель", "Ctrl+J"],
  ["save", "Сохранить код…", "Ctrl+S"],
  ["save-as", "Сохранить как…"],
  ["print", "Печать…", "Ctrl+P"],
  ["run", "Запустить все тесты", "F5"],
  ["run-one", "Запустить выбранный тест", "Ctrl+Enter"],
  ["next-failure", "Следующий проблемный тест"],
  ["edit-test", "Параметры теста"],
  ["duplicate-test", "Дублировать тест"],
  ["delete-test", "Удалить выбранный тест"],
  ["test-sets", "Наборы тестов, импорт и экспорт"],
  ["import-input", "Загрузить ввод из файла…"],
  ["import-expected", "Загрузить ответ из файла…"],
  ["expand-input", "Развернуть ввод…"],
  ["expand-expected", "Развернуть ожидаемый ответ…"],
  ["expand-output", "Показать полный вывод…"],
  ["copy-output", "Копировать вывод"],
  ["remove-expected", "Убрать ожидаемый ответ"],
  ["stop", "Остановить", "Shift+F5"],
  ["add-test", "Добавить тест", "Ctrl+Shift+Enter"],
  ["compare", "Добавить ответ для проверки"],
  ["format", "Форматировать", "Shift+Alt+F"],
  ["restore", "Вернуть предыдущий файл", "Ctrl+Shift+T"],
  ["templates", "Шаблоны файлов…"],
  ["template-current", "Сделать текущий файл шаблоном…"],
  ["settings", "Настройки…", "Ctrl+,"],
  ["help", "Справка"],
];
