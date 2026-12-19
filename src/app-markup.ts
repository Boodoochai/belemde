import { themeColorLabels, themePresets } from "./theme";
import { icon } from "./icons";
import { choices } from "./choices";
import { testCategories } from "./model";
import { monitorMarkup } from "./codeforces-monitor";
import { runConsoleMarkup } from "./run-console";
const languages = [["cpp", "C++20"], ["python", "Python 3"]] as const;
const editorModes = [["inherit", "Как интерфейс"], ["light", "Светлая"], ["dark", "Тёмная"]] as const;
const modes = [["light", "Светлый"], ["dark", "Тёмный"]] as const;
export const markup = `
<section id="print-source" class="print-source" aria-hidden="true"><h1 id="print-title"></h1><pre id="print-code"></pre></section>
<div id="app-layout">
<div id="main-surface">
<header class="app-header">
 <nav id="document-actions" class="toolbar-actions" aria-label="Рабочее пространство">
  <button class="workspace-launcher" data-action="recent" id="workspace-button" aria-label="Главная" title="Главная · файлы и контесты">${icon("home", 16)}<span>Главная</span></button>
  <button id="contest-monitor" class="workspace-launcher" type="button" data-action="standings" aria-controls="cf-monitor" title="Монитор Codeforces">${icon("table", 16)}<span>Монитор</span></button>
  <button class="quiet-button" id="inbox-status" data-action="browser-import" hidden>${icon("inbox", 16)}<span id="inbox-count"></span></button>
 </nav>
 <div id="contest-strip" hidden>
  <button class="quiet-button" id="contest-title" data-action="tasks"><span id="contest-title-name"></span></button>
  <span id="standalone-round" hidden></span>
  <nav id="contest-nav" aria-label="Задачи контеста"></nav>
  <button id="contest-round-clock" type="button" class="quiet-button" data-action="round-monitor" aria-controls="cf-monitor" hidden>${icon("history", 15)}<span></span></button>
 </div>
 <span class="header-space" aria-hidden="true"></span>
 <button id="save-state" class="text-button save-state danger" data-action="save-as" aria-live="polite" hidden></button>
 <button class="quiet-button" data-action="codeforces-direct" id="cf-direct-submit" title="Отправить текущий код на Codeforces" hidden>Отправить</button>
 <div id="background-run" hidden></div>
 <button id="header-update" class="quiet-button" data-action="update-settings" hidden></button>
 <button class="text-button" id="analysis-status" data-action="analysis-settings" hidden>Подсказки недоступны</button>
 <nav class="toolbar-actions" aria-label="Команды и панель">
  <button class="icon-button" data-action="palette" aria-label="Все команды" title="Все команды · Ctrl+Shift+P">${icon("search", 17)}</button>
  <button id="panel-toggle" class="icon-button" aria-controls="editors" aria-expanded="true" aria-label="Скрыть инструменты" title="Скрыть инструменты · Ctrl+J">${icon("panel", 17)}</button>
 </nav>
</header>
<div id="file-actions-home" hidden>
 <div id="file-actions" class="file-actions" hidden>
  <span id="document-change" aria-live="polite" hidden>●</span>
  <button class="icon-button" id="save-button" data-action="save" aria-label="Сохранить" title="Сохранить · Ctrl+S">${icon("save", 16)}</button>
  <button type="button" class="icon-button task-options-button" id="active-task-options" data-action="task-options" aria-label="Файлы задачи" title="Файлы задачи" aria-controls="task-files-tool" hidden>${icon("folder", 16)}</button>
 </div>
</div>
<p id="task-helper-hint" class="visually-hidden" hidden></p>
<span id="run-outcome" class="visually-hidden" role="status" hidden></span>
<span id="current-task-verdict" class="visually-hidden" role="status" hidden></span>
<div id="message" role="status" aria-live="polite" hidden><span id="message-text"></span><button class="text-button" data-action="settings" id="message-settings" hidden>Настроить</button><button class="text-button" data-action="resolve-contest-conflicts" id="conflict-resolve" hidden>Сравнить файлы…</button><button class="text-button" data-action="copy-contest" id="conflict-copy" hidden>Сохранить копию…</button><button class="icon-button" data-action="dismiss" aria-label="Скрыть сообщение">${icon("close", 15)}</button></div>
<div id="work-body">
<section id="contest-screen" class="contest-screen" hidden>
 <div class="contest-overview">
  <div class="contest-screen-top"><h1 id="contest-heading" tabindex="-1">Главная</h1><button class="primary-button" id="contest-resume" hidden></button><button id="overview-submissions" class="quiet-button" data-action="codeforces-verdicts" aria-controls="cf-history-panel" hidden>Посылки</button><button class="quiet-button" data-action="browser-import" id="home-import">Импорт задач…</button></div>
  <div class="contest-overview-meta">
  <section id="contest-import-overview" class="contest-import-overview" aria-label="Импорт контеста" hidden><strong id="contest-import-origin"></strong><span id="contest-import-summary"></span><button class="text-button" id="refresh-missing-materials" data-action="refresh-missing-materials" hidden>Загрузить недостающее</button><span id="contest-materials-progress" role="status" hidden></span></section>
  <section id="round-overview" class="contest-import-overview" hidden><span id="round-clock" role="status"></span><span id="round-last-attempt"></span><div class="toolbar-actions"><button class="text-button" data-action="atcoder-standings" id="round-standings" hidden>Таблица ↗</button><button class="text-button" data-action="training" id="round-training">Тренировка…</button></div></section>
  </div>
  <div class="contest-task-toolbar" id="contest-task-toolbar" hidden>
   <div class="contest-progress"><span id="contest-solved-count" class="solved-count"></span><progress id="contest-progress" aria-label="Решённые задачи"></progress></div>
  <div class="contest-task-filters"><input id="task-filter" type="search" class="task-filter" placeholder="Найти задачу…" aria-label="Поиск задачи по букве, названию или заметке" autocomplete="off"><button class="quiet-button" id="filter-unsolved" data-action="filter-unsolved" aria-pressed="false">Нерешённые</button><button class="quiet-button" id="next-unsolved" hidden>К следующей нерешённой</button></div>
  </div>
  <div id="home-workspace" class="home-workspace" hidden>
   <section class="home-resume" aria-labelledby="home-current-title">
    <span class="home-current-icon" aria-hidden="true">${icon("code", 27)}</span>
    <div class="home-current"><h2 id="home-current-title">Продолжить работу</h2><strong id="home-current-name"></strong><span id="home-current-detail"></span></div>
    <button class="primary-button" id="home-return" data-action="resume-work" aria-describedby="home-current-name">К редактору</button>
   </section>
   <nav class="home-actions" aria-label="Файлы и контесты">
    <h2>Начать работу</h2>
    <button data-action="new" id="new-button">${icon("plus")}Новый файл</button>
    <button data-action="open" id="open-button">${icon("folder")}Открыть файл…</button>
    <button data-action="new-contest" id="home-create">${icon("contest")}Создать контест…</button>
    <button data-action="open-contest" id="home-open">${icon("folder")}Открыть контест…</button>
    <button data-action="settings">${icon("settings")}Настройки</button>
   </nav>
   <section class="home-library" aria-labelledby="home-recent-title">
    <div class="home-library-head"><h2 id="home-recent-title">Недавние</h2>
     <label class="home-search" id="home-search-box" hidden>${icon("search", 15)}<input id="home-search" type="search" aria-label="Найти недавний файл или контест" placeholder="Поиск по имени или пути" autocomplete="off"></label>
    </div>
    <section id="home-file-group" aria-labelledby="home-files-title" hidden><h3 id="home-files-title">Файлы</h3><div id="recent-content"></div></section>
    <section id="home-contest-group" aria-labelledby="home-contests-title" hidden><h3 id="home-contests-title">Контесты</h3><div id="home-contests" class="contest-list"></div></section>
    <div class="home-empty" id="home-empty"><p id="home-empty-message" role="status"></p><button class="text-button" type="button" id="home-clear-search" hidden>Сбросить поиск</button></div>
   </section>
  </div>
  <div id="contest-content"></div>
 </div>
</section>
<dialog id="contest-statement-dialog" data-browse class="contest-statement-dialog" aria-labelledby="contest-statement-title">
 <div class="dialog-top"><h2 id="contest-statement-title">Условие</h2><button class="primary-button" id="solve-from-statement" data-action="solve-from-statement"></button><button class="icon-button" data-action="close-contest-statement" aria-label="Закрыть условие">${icon("close",16)}</button></div>
 <section class="cf-statement"><p id="contest-statement-status" role="status" class="field-help"></p><article id="contest-statement-body"></article></section>
</dialog>
<dialog id="contest-archive-dialog" data-browse aria-labelledby="contest-archive-title">
 <div class="dialog-top"><h2 id="contest-archive-title">Импорт архива</h2><button class="icon-button" data-action="close-contest-archive" aria-label="Закрыть">${icon("close")}</button></div>
 <div class="simple-form"><p id="contest-archive-summary"></p><p class="field-help">Контест откроется в новой папке.</p></div>
 <div class="dialog-bottom"><button class="primary-button" data-action="apply-contest-archive">Выбрать папку и открыть…</button></div>
</dialog>
<dialog id="round-dialog" data-browse aria-labelledby="round-dialog-title">
 <div class="dialog-top"><h2 id="round-dialog-title">Раунд</h2><button class="icon-button" data-action="close-round" aria-label="Закрыть">${icon("close")}</button></div>
 <div class="simple-form"><p id="round-dialog-status" class="field-help" role="status"></p><ol id="round-dialog-list"></ol>
 <form id="round-training-form" hidden><label for="training-minutes">Длительность, минут</label><div class="browse-row"><input id="training-minutes" type="number" min="1" max="1440" required value="120"><button type="submit" class="primary-button">Начать офлайн</button></div></form>
 <button class="text-button" id="round-check-virtual" data-action="check-virtual" hidden>Проверить виртуальное участие</button>
 <button class="text-button" id="round-open-site" hidden>Открыть на площадке ↗</button></div>
</dialog>
<dialog id="judge-catalog-dialog" data-browse aria-labelledby="judge-catalog-title">
 <div class="dialog-top"><h2 id="judge-catalog-title">Каталог Codeforces</h2><button class="icon-button" data-action="close-judge-catalog" aria-label="Закрыть">${icon("close")}</button></div>
 <div class="simple-form"><div class="settings-grid"><label>Название<input id="judge-catalog-query" type="search"></label><label>Рейтинг от<input id="judge-catalog-rating" type="number" min="0" max="4000" step="100"></label><label>Тема<input id="judge-catalog-tag" type="search" placeholder="Например, graphs" maxlength="80" autocomplete="off"></label></div>
 <div class="toolbar-actions"><label class="toggle-label"><input id="judge-catalog-unsolved" type="checkbox">Нерешённые</label><label class="toggle-label"><input id="judge-catalog-queued" type="checkbox">Решить позже</label></div>
 <p id="judge-catalog-status" class="field-help" role="status"></p><ul id="judge-catalog-list"></ul></div>
</dialog>
<dialog id="keymap-dialog" data-browse aria-labelledby="keymap-title">
 <div class="dialog-top"><h2 id="keymap-title">Сочетания клавиш</h2><button class="icon-button" data-action="close-keymap" aria-label="Закрыть">${icon("close")}</button></div>
 <div class="simple-form"><p id="keymap-status" class="field-help" role="status">Выберите поле и нажмите сочетание.</p><div id="keymap-list"></div></div>
</dialog>
<main class="workspace">
<section class="code-column" aria-label="Код"><div id="editors"></div></section>
<div hidden>
 <div id="submissions-tool" hidden></div>
 <div id="monitor-tool" hidden></div>
 <div id="task-files-tool" hidden></div>
 <section class="check-panel" aria-label="Тесты и вывод">
  <div id="test-data-view">
  <div class="test-toolbar pane-toolbar">
   <div id="test-main-action" class="test-main-action" role="group" aria-label="Проверка решения">
    <div class="run-group" id="run-group"><button class="run-button" id="run-button" data-action="run"><span id="run-icon">${icon("play", 15)}</span><span id="run-label">Запустить</span><kbd id="run-key"></kbd></button></div>
    <details id="test-tools-menu" class="test-tools-menu" hidden>
     <summary aria-label="Действия с тестами" title="Действия с тестами">${icon("more", 16)}</summary>
     <div><button type="button" class="text-button" data-action="stress">Стресс-тест</button><button type="button" class="text-button" id="task-checker" data-action="task-checker">Свой чекер</button></div>
    </details>
   </div>
   <div class="test-cases">
    <nav id="test-selector" class="pane-tabs" aria-label="Выбор теста" role="tablist" hidden></nav>
    <span id="test-name"></span>
    <button type="button" class="icon-button" id="add-test" data-action="add-test" aria-label="Добавить тест" title="Добавить тест · Ctrl+Shift+Enter">${icon("plus", 16)}</button>
   </div>
   <div id="test-execution" class="toolbar-actions" role="group" aria-label="Выбранный тест">
    <button type="button" class="toolbar-button" id="run-one" data-action="run-one">${icon("play", 16)}<span id="run-one-label"></span><kbd id="run-one-key"></kbd></button>
    <button type="button" class="icon-button" id="debug-test" data-action="debug" aria-label="Отладить выбранный тест">${icon("debug", 16)}</button>
    <button type="button" class="toolbar-button" id="edit-test" data-action="edit-test" aria-label="Параметры тестов" aria-controls="test-settings" aria-expanded="false">${icon("settings", 16)}<span>Настроить</span></button>
   </div>
  </div>
  <div class="test-context">
   <button type="button" id="test-experiment" class="text-button" hidden></button>
   <button type="button" id="assign-test-output" class="text-button" data-action="assign-test-output" hidden>Выбрать выходной файл…</button>
  </div>
  <p id="custom-checker-active" class="field-help" hidden>Ответ проверяет check.cpp.</p>
  <p id="no-test-errors" class="field-help" hidden>Нет проблемных тестов.</p>
  <div class="batch-heading"><span id="batch-summary" role="status" aria-live="polite" hidden></span><div id="test-list-tools" hidden><label class="toggle-label"><input id="test-errors-only" type="checkbox">Только ошибки</label></div><button class="text-button" id="next-failure" data-action="next-failure" hidden>Следующая ошибка ↓</button></div>
  <div id="example-undo-notice" class="example-undo-notice" role="status" hidden><span>Тест удалён.</span><button class="text-button" id="message-undo" data-action="undo-example">Вернуть</button></div>
  <section id="result-pane" class="result-pane" aria-label="Результат" hidden>
   <div class="result-heading"><span id="result-test"></span><span id="result-badge" role="status" aria-live="polite">Вывод</span><span id="result-time"></span></div>
   <p id="result-stale" class="result-stale" hidden></p><div id="result-body"></div>
   <div id="result-actions" class="result-actions" hidden><button class="text-button" data-action="expand-output" id="expand-output" hidden>Полный вывод…</button><button class="text-button" data-action="expand-diff" id="expand-diff" hidden>Все различия…</button></div>
  </section>
  <div class="test-fields">
   <section><div class="field-heading"><label for="test-input">Ввод</label><button class="text-button compare-button" data-action="compare" id="compare-button">Добавить ответ</button></div>
    <textarea id="test-input" class="test-data" aria-label="Входные данные" placeholder="Вставьте входные данные" spellcheck="false"></textarea></section>
   <section id="expected-controls" hidden><div class="field-heading"><label for="test-expected">Ожидаемый ответ</label></div><textarea id="test-expected" class="test-data" aria-label="Ожидаемый ответ" placeholder="Пустое поле — ожидается пустой вывод" spellcheck="false"></textarea></section>
  </div>
  <section id="test-settings" class="test-settings" aria-label="Параметры тестов" hidden>
   <div class="test-settings-head">
    <nav id="test-suite-tools" class="pane-tabs" aria-label="Разделы параметров">
     <button type="button" id="test-settings-current" data-action="edit-test" aria-controls="test-settings-test" aria-pressed="false">Тест</button>
     <button type="button" id="test-sets-button" data-action="test-sets" aria-controls="test-settings-sets" aria-pressed="false">Наборы</button>
     <button type="button" id="task-run-settings" data-action="task-run-settings" aria-controls="test-settings-run" aria-pressed="false">Запуск</button>
    </nav>
   </div>
   <section id="test-settings-test" data-test-settings-page="test" aria-label="Выбранный тест" hidden>
    <form id="test-form">
     <div class="test-setting-fields">
      <label>Название теста<input id="test-title-input" maxlength="120" required></label>
      <label class="toggle-label"><input id="test-enabled-input" type="checkbox">Включать в общий запуск</label>
      ${choices("test-category", "Категория", Object.entries(testCategories))}
      <div id="test-answer-options" hidden>
       ${choices("checker", "Сравнение ответа", [["tokens", "По токенам"], ["exact", "Точно"], ["float", "Числа ± ε"], ["unordered-lines", "Без порядка строк"]])}
       <fieldset id="float-options" class="choices" hidden disabled>
        <legend>Общая погрешность</legend>
        <div class="settings-grid">
         <label>Абсолютная<input id="test-absolute" type="number" min="0" step="any" required></label>
         <label>Относительная<input id="test-relative" type="number" min="0" step="any" required></label>
        </div>
       </fieldset>
       <div id="test-alternative-fields"></div>
       <div class="test-answer-actions">
        <button type="button" class="text-button" data-action="add-test-alternative">Добавить допустимый ответ</button>
        <button type="button" class="text-button" data-action="remove-expected">Убрать ожидаемый ответ</button>
       </div>
      </div>
     </div>
     <div class="test-settings-actions"><button type="button" class="text-button" id="delete-test" data-action="delete-test" hidden>Удалить тест</button><button class="primary-button" type="submit">Сохранить тест</button></div>
    </form>
   </section>
   <section id="test-settings-sets" data-test-settings-page="sets" aria-label="Наборы тестов" hidden><div class="simple-form">
  ${choices("test-set-category", "Категория", Object.entries(testCategories))}
  <div class="browse-row">
   <button class="quiet-button" data-action="run-test-set">Запустить набор</button>
   <button class="quiet-button" data-action="run-failed-tests">Повторить упавшие</button>
   <button class="text-button" data-action="export-test-set">Экспорт ZIP…</button>
  </div>
  <button class="text-button" data-action="preview-test-folder">Импорт папки .in/.out…</button>
  <section id="test-import-preview" hidden aria-label="Предпросмотр импорта">
   <p id="test-import-summary" class="field-help"></p><ul id="test-import-pairs"></ul>
   <button class="primary-button" data-action="apply-test-folder">Добавить тесты</button>
  </section>
 </div></section>
   <section id="test-settings-run" data-test-settings-page="run" aria-label="Запуск и проверка" hidden><div class="simple-form">
  ${choices("task-run-profile", "Профиль запуска", [["fast", "Быстрый"], ["diagnostic", "Диагностический"], ["judge", "Под площадку"]])}
  <label class="toggle-label"><input id="task-output-only" type="checkbox">Проверять готовые выходные файлы</label>
  <label for="task-score-max">Максимум баллов за тест</label><input id="task-score-max" type="number" min="0.001" max="1000000" step="any" placeholder="Обычный вердикт">
  <p class="field-help" id="task-scorer-help" hidden>Добавьте scorer.cpp или scorer.py. Аргументы: ввод, вывод, ожидаемый ответ (если задан). Первая строка stdout — балл, затем сообщение.</p>
  <button type="button" class="text-button" id="configure-judge-profile" data-action="configure-judge-profile" hidden>Настроить профиль площадки…</button>
  <label for="task-run-limit">Лимит времени, секунды</label><input id="task-run-limit" type="number" min="0.001" max="600" step="0.001" placeholder="По умолчанию">
  <p id="local-run-summary" class="field-help"></p><p id="limit-source" class="field-help"></p><p id="limit-error" role="alert" hidden></p>
  <button type="button" id="reset-task-limit" data-action="reset-task-limit" class="text-button" hidden>Сбросить лимит</button>
  <button type="button" class="quiet-button" data-action="diagnostic" hidden>Диагностика тестов C++</button>
 </div></section>
  </section>
  </div>
 </section>
 ${runConsoleMarkup}
 <section id="statement-tool" class="statement-tool" hidden>
  <div id="statement-notes" class="statement-notes" hidden>
   <details id="statement-note"><summary>Заметка</summary><div id="statement-note-content"></div></details>
   <button class="text-button" type="button" id="mark-local-task" data-action="solved" hidden>Отметить решённой</button>
  </div>
  <button type="button" class="text-button" id="external-statement" data-action="open-problem-browser" hidden>Условие на сайте ↗</button>
  <section id="cf-statement" class="cf-statement" aria-label="Условие задачи" hidden>
  <div id="cf-statement-heading"></div>
  <div class="cf-links"><button class="text-button" data-action="open-problem-browser">Условие на сайте ↗</button></div>
  <p id="cf-statement-status" role="status" class="field-help"></p>
  <div id="cf-statement-error" hidden><p id="cf-statement-detail" role="status"></p><button class="text-button" data-action="browser-import">Подключить импорт условий…</button><button class="text-button" data-action="cf-retry">Повторить</button></div>
  <p id="cf-statement-media" class="field-help" hidden>Часть иллюстраций недоступна. <button class="text-button" data-action="import-current-problem">Загрузить материалы…</button></p>
  <article id="cf-statement-body"></article>
  </section>
 </section>
</div></main>
<aside id="cf-history-panel" class="cf-history-panel" aria-labelledby="cf-history-title" hidden>
 <div class="cf-history-toolbar">
  <h2 id="cf-history-title" tabindex="-1">Посылки</h2>
  <button class="icon-button" type="button" data-action="cf-refresh" title="Обновить посылки" aria-label="Обновить посылки">${icon("refresh", 16)}</button>
  <button class="icon-button" type="button" id="close-cf-history" data-action="close-cf-history" title="Скрыть посылки · Esc" aria-label="Скрыть посылки">${icon("close", 16)}</button>
 </div>
 <div id="cf-history-scope" class="pane-tabs" role="group" aria-label="Какие посылки показать">
  <button type="button" data-action="cf-filter-task" id="cf-filter-task" aria-pressed="true">Эта задача</button>
  <button type="button" data-action="cf-filter-round" id="cf-filter-round" aria-pressed="false">Весь раунд</button>
 </div>
 <nav id="cf-history-rounds" aria-label="Раунды" hidden></nav>
 <div id="cf-submissions" class="cf-submissions">
  <p id="cf-submission-issue" class="field-help" role="status" hidden></p>
  <p id="cf-verdict-status" class="field-help" role="status"></p>
  <button class="text-button" type="button" data-action="cf-connection" id="cf-history-connect" hidden>Подключить площадку</button>
  <p id="cf-attempt-error" class="field-help" role="status" hidden></p>
  <ul id="cf-attempt-alerts" class="cf-attempt-list" aria-label="Посылки, требующие внимания" hidden></ul>
  <ol id="cf-verdict-list" aria-label="Посылки от новых к старым"></ol>
  <button class="text-button" id="cf-history-more" data-action="cf-history-more" hidden>Показать более ранние</button>
  <details id="cf-attempts" hidden><summary>Локальные попытки</summary><ul id="cf-attempt-list" class="cf-attempt-list"></ul></details>
 </div>
</aside>
</div>
${monitorMarkup}
</div>
<div id="panel-backdrop" hidden aria-hidden="true"></div>
<aside id="panel-dock" aria-label="Окна инструментов"></aside>
</div>
<dialog id="cf-link-dialog" class="cf-link-dialog" aria-labelledby="cf-link-title">
 <div class="dialog-top"><h2 id="cf-link-title">Подключение площадок</h2><button class="icon-button" data-cf-link="close" aria-label="Закрыть">${icon("close",16)}</button></div>
 <div class="cf-link-content">
  <p id="cf-link-state" class="field-help"></p>
  <div id="cf-link-setup">
   <p>Войдите в Codeforces или AtCoder в Chrome или Edge и в меню расширения belemde откройте «Связь с IDE». После подключения расширение работает в фоне.</p>
   <button class="quiet-button" id="cf-link-pair" data-cf-link="pair">Получить код подключения</button>
   <button class="text-button" data-action="open-cf-extension">Папка расширения</button>
   <div id="cf-link-code-wrap" hidden><label for="cf-link-code">Код для расширения</label><input id="cf-link-code" readonly spellcheck="false"><p class="field-help">Порт <span id="cf-link-port"></span> · код действует 5 минут</p></div>
  </div>
  <details><summary>Публичная история по нику</summary><form id="cf-handle-form"><label for="cf-handle">Ник</label><input id="cf-handle" maxlength="24" autocomplete="off"><button type="submit" class="quiet-button">Сохранить</button></form></details>
  <p id="cf-link-notice" role="status"></p>
  <div class="cf-link-alternatives">
   <button class="text-button" data-action="cf-login">Войти на Codeforces ↗</button><button class="text-button" data-action="atcoder-login">Войти на AtCoder ↗</button>
   <button class="text-button" id="cf-link-forget" data-cf-link="forget" hidden>Отвязать браузер</button>
  </div>
 </div>
</dialog>
<dialog id="language-dialog" aria-labelledby="language-title"><div class="dialog-top"><h2 id="language-title">Язык файла</h2><button class="icon-button" data-action="close-language" aria-label="Закрыть">${icon("close",16)}</button></div><div class="simple-form">${choices("language", "Язык", languages)}</div></dialog>
<dialog id="new-contest-dialog" class="new-contest-dialog"><form id="new-contest-form"><div class="dialog-top"><h2 id="new-contest-title">Новый контест</h2><button type="button" class="icon-button" data-action="close-new-contest" aria-label="Закрыть">${icon("close")}</button></div><div class="simple-form"><label for="contest-name">Название</label><input id="contest-name" maxlength="120" required autocomplete="off"><label for="contest-parent">Папка</label><div class="browse-row"><input id="contest-parent" readonly><button type="button" class="quiet-button" data-action="contest-parent">Изменить…</button></div>${choices("new-contest-language", "Язык первого решения", languages)}<p id="new-contest-error" class="inline-error" role="alert" hidden></p></div><div class="dialog-bottom"><button class="primary-button" type="submit">Создать</button></div></form></dialog>
<dialog id="attach-dialog" class="new-contest-dialog" aria-labelledby="attach-title"><div class="dialog-top"><h2 id="attach-title">Добавить файл в контест</h2><button class="icon-button" data-action="close-attach" aria-label="Закрыть">${icon("close")}</button></div><div class="simple-form"><label for="attach-target">Контест</label><select id="attach-target" size="4" class="choice-list"></select><div id="attach-new-fields"><label for="attach-name">Название нового контеста</label><input id="attach-name" maxlength="120"><p id="attach-parent" class="field-help"></p></div><p class="field-help">В контест скопируются файл и примеры.</p><p id="attach-error" class="inline-error" role="alert" hidden></p></div><div class="dialog-bottom"><button class="primary-button" id="apply-attach" data-action="apply-attach">Добавить</button></div></dialog>
<dialog id="new-file-dialog" class="new-file-dialog"><form id="new-file-form"><div class="dialog-top"><h2>Новый файл</h2><button type="button" class="icon-button" data-action="close-new-file" aria-label="Закрыть">${icon("close")}</button></div><div class="simple-form"><label for="new-file-name">Имя файла</label><input id="new-file-name" maxlength="96" placeholder="brute.cpp" required autocomplete="off"><label class="toggle-label template-option"><input id="new-file-template" type="checkbox" checked>Использовать шаблон языка</label><p id="new-file-error" class="inline-error" role="alert" hidden></p></div><div class="dialog-bottom"><button type="submit" class="primary-button">Создать</button></div></form></dialog>
<dialog id="templates-dialog" class="templates-dialog" aria-labelledby="templates-title">
 <div class="dialog-top"><h2 id="templates-title">Шаблоны</h2><button class="icon-button" data-action="close-templates" aria-label="Закрыть шаблоны">${icon("close")}</button></div>
 <div class="template-tabs" role="tablist" aria-label="Тип файла"><button data-template-role="solution" role="tab">Решение</button><button data-template-role="generator" role="tab">Генератор</button><button data-template-role="reference" role="tab">Эталон</button><button data-template-role="comparator" role="tab">Компаратор</button></div>
 <div class="template-language-row"><div class="template-tabs" role="tablist" aria-label="Язык шаблона"><button data-template-language="cpp" role="tab">C++</button><button data-template-language="python" role="tab">Python</button></div><button class="text-button" id="template-default" hidden>Сделать языком по умолчанию</button></div>
 <p class="template-hint">Поставьте курсор там, где начнёте писать. Выделенный фрагмент станет местом замены.</p>
 <div id="template-editor"></div><p id="templates-error" class="inline-error" role="alert" hidden></p>
 <div class="dialog-bottom"><button class="quiet-button" data-action="close-templates">Отмена</button><button class="primary-button" data-action="save-templates" id="save-templates">Сохранить</button></div>
</dialog>
<dialog id="task-files-dialog" class="task-files-dialog" aria-labelledby="task-files-title"><div id="task-files-content"><div class="dialog-top"><h2 id="task-files-title"></h2><button class="icon-button" data-action="close-task-files" aria-label="Закрыть">${icon("close")}</button></div><div class="task-options-summary"><p id="task-materials" class="field-help" hidden></p></div><div id="task-extra-files"></div><div class="dialog-bottom"><button class="primary-button" data-action="new-task-file">Новый файл…</button></div></div></dialog>
<dialog id="task-note-dialog" data-browse aria-labelledby="task-note-title">
 <form id="task-note-form"><div class="dialog-top"><h2 id="task-note-title">Заметка</h2><button type="button" class="icon-button" data-action="close-task-note" aria-label="Закрыть">${icon("close")}</button></div>
 <div class="simple-form"><textarea id="task-note-text" aria-label="Заметка о задаче" rows="12" maxlength="32768" placeholder="Идея, сложность, разбор ошибки"></textarea></div>
 <div class="dialog-bottom"><button type="submit" class="primary-button">Сохранить</button></div></form>
</dialog>
<dialog id="task-file-operation" aria-labelledby="task-file-operation-title"><form id="task-file-operation-form">
 <div class="dialog-top"><h2 id="task-file-operation-title"></h2><button type="button" class="icon-button" data-action="close-file-operation" aria-label="Закрыть">${icon("close")}</button></div>
 <div class="simple-form"><div id="task-file-operation-name"><label for="task-file-name">Имя файла</label><input id="task-file-name" maxlength="96"></div><p id="task-file-operation-info" class="field-help"></p><p id="task-file-operation-error" class="inline-error" role="alert" hidden></p></div>
 <div class="dialog-bottom"><button class="primary-button" id="task-file-operation-submit" type="submit">Применить</button></div>
</form></dialog>
<dialog id="import-dialog" class="import-dialog" aria-labelledby="import-title"><div class="dialog-top"><h2 id="import-title">Импорт задач</h2><button class="icon-button" data-action="close-import" aria-label="Закрыть импорт">${icon("close")}</button></div><div class="import-content" id="import-content"><p id="import-receiver" role="status"></p><form id="import-link-form" class="simple-form"><label for="import-link">Ссылка на задачу или раунд</label><div class="browse-row"><input id="import-link" type="url" maxlength="256" placeholder="https://…" required><button class="primary-button" type="submit">Загрузить</button></div><p id="import-link-status" class="field-help" role="status"></p></form><details id="import-setup" class="import-help"><summary>Как подключить</summary><button type="button" class="text-button" data-action="cf-connection">Подключение Codeforces и AtCoder…</button><p> В Chrome или Edge открой «Расширения», включи режим разработчика и нажми «Загрузить распакованное расширение». Выбери папку из поставки.</p><button class="text-button" data-action="open-cf-extension">Открыть папку расширения</button><p>На странице раунда или задачи нажми значок belemde, затем «Импортировать в belemde».</p><p>Competitive Companion также принимает примеры из Codeforces и других площадок.</p><button class="text-button" data-action="companion-help">Установить Competitive Companion ↗</button><details><summary>Порт и входящие</summary><div class="browse-row"><label for="import-port">Локальный порт</label><input id="import-port" type="number" min="1024" max="65535" value="27121"><button class="quiet-button" data-action="toggle-import" id="import-toggle">Включить приём</button></div><p class="field-help">27121 доступен расширению по умолчанию. Другой порт добавьте в его Custom ports.</p><button class="text-button" data-action="clear-import">Очистить все входящие</button></details></details><p id="import-waiting" class="field-help">Ждём задачи из браузера. Окно можно закрыть: полученные задачи останутся во входящих.</p><div id="import-received" hidden><p id="import-progress" class="field-help" role="status"></p><label class="field-label" for="import-batch">Полученные задачи</label><select id="import-batch" size="3" class="choice-list"></select>${choices("import-target", "Куда импортировать", [["standalone", "Отдельно"], ["current", "В открытый контест"], ["new", "В новый контест"]])}<div id="import-new-fields"><label class="field-label" for="import-name">Название контеста</label><input id="import-name" maxlength="120"><div class="browse-row"><span id="import-parent" class="field-help"></span><button class="quiet-button" data-action="import-parent">Папка…</button></div></div><button type="button" class="text-button" id="import-mapping" aria-expanded="false" aria-controls="import-rows" hidden>Изменить назначение задач</button><div id="import-rows"></div><p class="field-help" id="import-preserve-hint">Решения и пользовательские тесты сохраняются. Совпадающие примеры не дублируются. Файлы решений появятся при выборе языка.</p></div><p id="import-error" class="inline-error" role="alert" hidden></p></div><div class="dialog-bottom"><button class="quiet-button" data-action="close-import">Закрыть</button><button class="primary-button" data-action="apply-import" id="apply-import" disabled>Импортировать</button></div></dialog>
<dialog id="settings-dialog" class="settings-dialog" aria-labelledby="settings-title"><form id="settings-form">
  <div class="dialog-top"><div><h2 id="settings-title">Настройки</h2></div><button type="button" class="icon-button" data-action="close-settings" aria-label="Закрыть настройки">${icon("close")}</button></div>
  <p class="dialog-description" id="settings-description">Инструменты запускаются локально. Код и тесты остаются на вашем компьютере.</p>
  <div class="settings-tabs" role="tablist" aria-label="Разделы настроек"><button type="button" data-settings-tab="tools" class="selected">Инструменты</button><button type="button" data-settings-tab="editor">Редактор</button><button type="button" data-settings-tab="run">Запуск</button><button type="button" data-settings-tab="updates" hidden>Обновления</button></div>
  <section data-settings-page="tools"><div class="section-action"><p>Для запуска нужны Python и/или компилятор C++.</p><button type="button" class="text-button" data-action="discover" id="discover-button">Найти автоматически</button></div><div id="tool-fields"></div><details class="form-details"><summary>Отладка C++</summary><label for="setting-gdb">Внешний GDB</label><div class="browse-row"><input id="setting-gdb" placeholder="Автоматически рядом с g++.exe"><button type="button" class="quiet-button" data-action="browse-gdb">Обзор…</button></div><p class="field-help">GDB устанавливается отдельно. Python-отладчик входит в поставку. F9 — точка, F6 — запуск, F10/F11 — шаги, Shift+F5 — Stop.</p></details><button type="button" class="text-button" data-action="tool-help">Как установить инструменты</button></section>
  <section data-settings-page="editor" hidden><div class="settings-grid">${choices("setting-theme", "Тема интерфейса", [["system", "Как в системе"], ...modes])}<label>Размер шрифта кода<input id="setting-font" type="number" min="11" max="24" required></label>${choices("setting-scale", "Масштаб интерфейса", [100, 110, 125, 150].map(value => [String(value), value + "%"]))}</div><details class="form-details"><summary>Автовосстановление</summary><label>Интервал, секунды<input id="setting-autosave" type="number" min="0.5" max="60" step="0.5" required></label><p class="field-help">Сохраняет черновик в IDE. Исходный файл записывается по Ctrl+S.</p></details>${choices("setting-palette", "Палитра", Object.entries(themePresets).map(([value, preset]) => [value, preset.label]))}
<pre id="palette-preview" class="palette-preview" aria-label="Предпросмотр палитры"><span class="code-comment">// Счёт игрока</span>
<span class="code-type">Player</span> player = <span class="code-constructor">Player</span><span class="code-bracket code-bracket-0">(</span><span class="code-literal">3</span><span class="code-bracket code-bracket-0">)</span>;
<span class="code-type">int</span> <span class="code-function code-definition">score</span>(<span class="code-keyword">const</span> <span class="code-type">Player</span>&amp; player) {
    <span class="code-keyword">return</span> player.<span class="code-property">points</span> + <span class="code-function">bonus</span>(<span class="code-string">"win"</span>, <mark><span class="code-literal">3</span></mark>);
}</pre>
<details class="form-details"><summary>Свои цвета</summary>${choices("palette-mode", "Режим для настройки", modes)}<div id="palette-colors" class="palette-colors">${Object.entries(themeColorLabels).map(([name, label]) => `<label>${label}<input id="palette-${name}" type="color" data-palette-color="${name}"></label>`).join("")}</div><button id="palette-reset" type="button" class="text-button">Вернуть цвета палитры для этого режима</button></details>
<details class="form-details"><summary>Поведение и темы по языкам</summary><div class="settings-grid language-themes">${choices("setting-theme-cpp", "Тема редактора C++", editorModes)}${choices("setting-theme-python", "Тема редактора Python", editorModes)}</div><label class="toggle-label option-line"><input id="setting-pairs" type="checkbox">Автоматические скобки и кавычки</label><label class="toggle-label option-line"><input id="setting-intelligence" type="checkbox">Умные подсказки C++ и Python</label><label class="toggle-label option-line"><input id="setting-diagnostics" type="checkbox">Показывать ошибки при наборе</label><label class="toggle-label option-line"><input id="setting-inline-completion" type="checkbox">Полупрозрачные подсказки в строке</label><label class="toggle-label option-line"><input id="setting-completion-enter" type="checkbox">Подтверждать подсказку по Enter</label></details>
<div class="tool-card"><div class="tool-card-heading"><strong>Локальные подсказки</strong></div><label for="setting-qwen-model">Модель автодополнения</label><select id="setting-qwen-model" disabled></select><p id="setting-qwen-status" class="field-help" role="status"></p><div id="qwen-install-actions" class="toolbar-actions"><button id="qwen-install-download" type="button" class="secondary-button" data-action="qwen-install-download">Скачать и включить</button><button id="qwen-install-archive" type="button" class="quiet-button" data-action="qwen-install-archive">Установить из ZIP…</button></div><label id="setting-qwen-option" class="toggle-label option-line" hidden><input id="setting-qwen-completion" type="checkbox">Включить локальную модель для C++ и Python</label><label id="setting-qwen-parallel-option" class="toggle-label option-line" hidden><input id="setting-qwen-parallel" type="checkbox">Пробовать второй вариант на сложных местах</label></div></section>
  <section data-settings-page="run" hidden><div class="settings-grid"><label>Время решения, секунды<input id="setting-run" type="number" min="0.001" max="600" step="0.001" required></label><label>Время компиляции, секунды<input id="setting-compile" type="number" min="0.001" max="600" step="0.001" required></label><label>Общий вывод, КиБ<input id="setting-output" type="number" min="1" max="1024" step="1" required></label></div><details class="form-details" id="number-comparison-settings"><summary>Сравнение чисел</summary><div class="settings-grid"><label>Абсолютная погрешность<input id="setting-absolute" type="number" min="0" step="any" required></label><label>Относительная погрешность<input id="setting-relative" type="number" min="0" step="any" required></label></div></details><p class="field-help">Время — локальное, с учётом запуска процесса. Результаты могут отличаться от серверных проверок соревнования.</p><label class="toggle-label option-line"><input id="setting-problem-limits" type="checkbox">Использовать время из условия для импортированных задач</label><details class="form-details" id="judge-profile-settings"><summary>Профиль под площадку</summary><div class="settings-grid"><label>Время решения, секунды<input id="judge-run" type="number" min="0.001" max="600" step="0.001" required></label><label>Время компиляции, секунды<input id="judge-compile" type="number" min="0.001" max="600" step="0.001" required></label><label>Общий вывод, КиБ<input id="judge-output" type="number" min="1" max="1024" required></label></div>${languages.map(([lang, label]) => `<label for="judge-tool-${lang}">${label} · инструмент</label><div class="browse-row"><input id="judge-tool-${lang}" placeholder="Основной инструмент" maxlength="4096"><button type="button" class="quiet-button" data-action="judge-browse-${lang}">Обзор…</button></div><label for="judge-args-${lang}">Аргументы ${label}</label><input id="judge-args-${lang}" spellcheck="false" placeholder="${lang === "cpp" ? "-std=c++20 -O2" : ""}">`).join("")}</details></section>
  <section data-settings-page="updates" hidden>
   <p class="field-help">Текущая версия <span id="update-current-version"></span></p>
   <p id="update-status" role="status"></p>
   <div class="toolbar-actions">
    <button type="button" class="primary-button" id="check-update" data-action="check-update">Проверить и обновить</button>
   </div>
  </section>
  <p id="settings-error" class="inline-error" role="alert" hidden></p><div class="dialog-bottom"><button type="button" class="quiet-button" data-action="close-settings" id="settings-cancel">Отмена</button><button type="submit" class="primary-button" id="settings-submit">Сохранить</button></div>
</form></dialog>
<dialog id="help-dialog" data-browse class="help-dialog"><div class="dialog-top"><h2>belemde <span id="app-version"></span></h2><button class="icon-button" data-action="close-help" aria-label="Закрыть">${icon("close")}</button></div><div class="help-content"><p>Напишите код, вставьте ввод в «Тест» и нажмите <kbd data-shortcuts="run">F5</kbd>. Файлы, контесты, поиск команд и настройки доступны на верхней панели.</p><p>«Добавить ответ» включает сравнение вывода, «+» добавляет тест. Код и тесты восстанавливаются автоматически. <kbd data-shortcuts="save">Ctrl+S</kbd> сохраняет исходник на диск.</p><details class="form-details"><summary>Клавиши</summary><div class="shortcut-list"><span>Новый / открыть файл</span><kbd data-shortcuts="new open">Ctrl+N / Ctrl+O</kbd><span>Запустить / остановить</span><kbd data-shortcuts="run stop">F5 / Shift+F5</kbd><span>Запустить выбранный тест</span><kbd data-shortcuts="run-one">Ctrl+Enter</kbd><span>Добавить тест</span><kbd data-shortcuts="add-test">Ctrl+Shift+Enter</kbd><span>Печать / все команды</span><kbd data-shortcuts="print palette">Ctrl+P / Ctrl+Shift+P</kbd><span>Копировать решение</span><kbd data-shortcuts="copy-source">Ctrl+Shift+C</kbd><span>Форматировать</span><kbd data-shortcuts="format">Shift+Alt+F</kbd><span>Найти / заменить / строка</span><kbd>Ctrl+F / Ctrl+H / Ctrl+G</kbd><span>Подсказка / объявление</span><kbd>Ctrl+Space / F12</kbd><span>Qwen целиком / по слову</span><kbd>Alt+→ / Alt+Shift+→</kbd></div></details><details class="form-details"><summary>Контесты и импорт</summary><p>В «Контестах» выберите задачу и C++ или Python. В редакторе задачи видны на полосе над кодом, а кнопка «Все задачи» открывает полный список. «+» у файлов добавляет решение или копию с диска.</p><p><kbd data-shortcuts="new open">Ctrl+N / Ctrl+O</kbd> открывают отдельный файл. Действия с файлами контеста доступны в поиске команд.</p><p>Команда «Импорт задач из браузера» принимает задачи Competitive Companion. Одна задача открывается отдельно, пакет — в контесте. Перед открытием подтвердите импорт.</p></details><details class="form-details"><summary>Инструменты и хранение</summary><p>Для запуска нужны Python и компилятор C++. IDE ищет их автоматически; путь можно указать в настройках. Подсказки работают через clangd и Pyright.</p><button class="text-button" data-action="reference-python">Python ↗</button><button class="text-button" data-action="reference-cpp">C++ / MSYS2 ↗</button><p>Код выполняется локально. Автовосстановление не перезаписывает исходные файлы. Последние секунды перед аварией могут не восстановиться.</p></details></div></dialog>
<dialog id="contest-conflicts" class="contest-conflicts" aria-labelledby="contest-conflict-title">
  <div class="dialog-top"><h2 id="contest-conflict-title">Конфликты файлов</h2><button class="icon-button" data-action="close-contest-conflicts" aria-label="Закрыть">${icon("close",16)}</button></div>
  <form id="contest-conflict-form">
    <p class="field-help" id="contest-conflict-hint"></p>
    <div id="contest-conflict-list"></div>
    <p class="inline-error" id="contest-conflict-error" role="alert" hidden></p>
    <div class="dialog-bottom">
      <button class="text-button" type="button" data-action="resolve-contest-conflicts">Обновить сравнение</button>
      <button class="primary-button" id="contest-conflict-submit" type="submit">Применить выбор</button>
    </div>
  </form>
</dialog>
<dialog id="recovery-dialog" class="recovery-dialog"><div class="dialog-top"><h2>Черновики из прежней версии</h2><button class="icon-button" data-action="close-recovery" aria-label="Закрыть">${icon("close")}</button></div><div id="recovery-list"></div></dialog>
<dialog id="peek-dialog" data-browse class="peek-dialog"><div class="dialog-top"><h2 id="peek-title"></h2><button class="icon-button" data-action="close-peek" aria-label="Закрыть">${icon("close")}</button></div><div id="peek-editor"></div></dialog>
<dialog id="code-navigation-dialog" data-browse aria-labelledby="code-navigation-title">
 <div class="dialog-top"><h2 id="code-navigation-title"></h2><button class="icon-button" data-action="close-code-navigation" aria-label="Закрыть">${icon("close")}</button></div>
 <div class="simple-form"><form id="code-rename-form" hidden><label for="code-rename-name">Новое имя</label><div class="browse-row"><input id="code-rename-name" maxlength="128" required spellcheck="false"><button type="submit" class="quiet-button">Предпросмотр</button></div></form>
 <p id="code-navigation-status" role="status" class="field-help"></p><ul id="code-navigation-list"></ul></div>
 <div class="dialog-bottom" id="code-rename-footer" hidden><button class="primary-button" data-action="apply-code-rename">Применить переименование</button></div>
</dialog>

<dialog id="text-dialog" class="text-dialog" aria-labelledby="text-title"><div class="dialog-top"><h2 id="text-title"></h2><button class="icon-button" data-action="close-text" aria-label="Закрыть">${icon("close",16)}</button></div><textarea id="expanded-text" spellcheck="false"></textarea><div id="expanded-diff"></div><p id="text-error" class="inline-error" role="alert" hidden></p><div class="dialog-bottom"><div id="conflict-source-actions" class="toolbar-actions" hidden><button class="quiet-button" id="conflict-use-disk">Взять с диска</button><button class="primary-button" id="conflict-keep-buffer">Записать буфер</button></div><button class="quiet-button" id="output-from-diff" data-action="expand-output" hidden>Полный вывод…</button><button class="quiet-button" id="copy-output" data-action="copy-output" hidden>Копировать вывод</button><button class="primary-button" data-action="apply-text" id="apply-text">Применить</button></div></dialog>
<dialog id="palette-dialog" data-browse class="palette-dialog" aria-label="Все команды"><div class="palette-input">${icon("search")}<input id="palette-input" role="combobox" aria-controls="palette-results" aria-autocomplete="list" aria-expanded="false" placeholder="Найти команду или сочетание клавиш…" aria-label="Поиск команды" autocomplete="off"><button type="button" class="icon-button palette-close" data-action="close-palette" aria-label="Закрыть команды" title="Закрыть · Esc">${icon("close",16)}</button></div><div id="palette-results" role="listbox" aria-label="Команды"></div><p id="palette-empty" class="palette-empty" hidden>Команда не найдена. Попробуйте другое название.</p><div class="palette-hint"><span><kbd>↑</kbd> <kbd>↓</kbd> выбрать</span><span><kbd>Enter</kbd> выполнить</span></div></dialog>`;
