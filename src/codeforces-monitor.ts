import type { Bridge } from "./bridge";
import { codeforcesRound, verdictLabel, verdictTone, type CodeforcesProblem, type CodeforcesRound, type Submission, type VerdictTone } from "./codeforces";
import type { BrowserMonitorCell, BrowserMonitorQuery, BrowserMonitorResult, MonitorView as View } from "./codeforces-link";
import { icon } from "./icons";
import { readableError } from "./model";
import { attribute, element, text } from "./rendering";
import { closeBrowsingPanels } from "./ui-navigation";

const views = [
  ["standings", "Таблица"], ["problems", "Задачи"], ["submissions", "Посылки"],
  ["hacks", "Взломы"], ["rating", "Рейтинг"],
] as const;
const PAGE_SIZE = 50;
const UPDATE_INTERVAL = 45_000;

type Board = {
  contest: { id: number; name: string; type: string; phase: string; frozen: boolean; startTimeSeconds: number | null; durationSeconds: number };
  problems: { index: string; name: string; points: number | null; rating: number | null }[];
  counts: { finalResults: number; preliminaryResults: number; participantsWithAttempts: number; rejectedAttempts: number; fullScores: number }[];
  rows: {
    rank: number; points: number; penalty: number; successfulHackCount: number; unsuccessfulHackCount: number;
    party: { members: { handle: string }[]; teamName: string | null };
    problemResults: { points: number; rejectedAttemptCount: number; type: "FINAL" | "PRELIMINARY"; bestSubmissionTimeSeconds: number | null }[];
  }[];
  participants: number; matched: number; updatedAt: number; hasMore: boolean;
};
type Feed = { rows: Record<string, unknown>[]; hasMore: boolean };
type BrowserData = BrowserMonitorResult & { receivedAt: number; hasMore: boolean };
type MonitorData = Board | Feed | BrowserData;
type Position = { page: number; offset: number };
type ViewResult = Position & { query: string; data: MonitorData; updatedAt: number };
type Cell = { value: string; className?: string; detail?: string; title?: string; target?: string };
const phases: Record<string, string> = {
  BEFORE: "До старта", CODING: "Идёт раунд", PENDING_SYSTEM_TEST: "Ожидание системного тестирования",
  SYSTEM_TEST: "Системное тестирование", FINISHED: "Раунд завершён",
};
const participantTypes: Record<string, string> = {
  CONTESTANT: "Участник", PRACTICE: "Дорешивание", VIRTUAL: "Виртуально",
  OUT_OF_COMPETITION: "Вне конкурса", MANAGER: "Организатор",
};
const hackVerdicts: Record<string, string> = {
  HACK_SUCCESSFUL: "Успешно", HACK_UNSUCCESSFUL: "Не удалось", INVALID_INPUT: "Некорректный тест",
  GENERATOR_INCOMPILABLE: "Ошибка компиляции генератора", GENERATOR_CRASHED: "Ошибка генератора",
  IGNORED: "Пропущен", TESTING: "Проверяется",
};
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const display = (value: unknown) => typeof value === "number" ? number.format(value) : typeof value === "string" && value ? value : "—";
const monitorTone: Record<VerdictTone, string> = {
  success: "monitor-positive", warning: "monitor-preliminary", danger: "monitor-negative", neutral: "",
};
const browserHeaders: Record<string, string> = {
  "#": "№", who: "Участник", participant: "Участник", penalty: "Штраф", problem: "Задача", verdict: "Вердикт",
  "=": "Итог", when: "Отправлено", lang: "Язык", time: "Время", memory: "Память", hacks: "Взломы", rating: "Рейтинг",
  hacker: "Кто", defender: "Чьё решение",
};
const clock = (seconds: number) => {
  const whole = Math.max(0, Math.ceil(seconds));
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
};
const clockAt = (seconds: unknown) => typeof seconds === "number" && Number.isFinite(seconds)
  ? new Date(seconds * 1000).toLocaleTimeString() : "—";
const apiView = (view: View) => view === "problems" ? "standings" : view;
const publicBoard = (round: CodeforcesRound) => !round.group && round.scope.startsWith("https://codeforces.com/contest/");

export const monitorMarkup = `
<section id="cf-monitor" class="cf-monitor" aria-labelledby="cf-monitor-contest" hidden>
 <div class="monitor-heading">
  <div class="monitor-navigation">
   <button type="button" class="monitor-back text-button" id="cf-monitor-close" title="Вернуться · Esc">${icon("back", 16)}<span id="cf-monitor-back-label">Назад</span></button>
   <button type="button" class="quiet-button" id="cf-monitor-mode" data-action="dock-monitor" hidden>Рядом с кодом</button>
  </div>
  <div class="monitor-headline">
   <div>
    <h1 id="cf-monitor-contest" class="monitor-contest" tabindex="-1">Монитор Codeforces</h1>
    <div class="monitor-meta">
     <span id="cf-monitor-phase"></span><span id="cf-monitor-clock"></span>
     <span id="cf-monitor-frozen" class="monitor-frozen" hidden>Таблица заморожена</span>
    </div>
   </div>
   <div class="monitor-actions" id="cf-monitor-round-actions" hidden>
    <button type="button" class="text-button" id="cf-monitor-change-round" aria-expanded="false" aria-controls="cf-monitor-round-picker">Другой раунд</button>
    <button type="button" class="text-button" id="cf-monitor-site">На Codeforces ${icon("external", 14)}</button>
    <button type="button" class="icon-button" id="cf-monitor-refresh" aria-label="Обновить данные" title="Обновить данные">${icon("refresh", 17)}</button>
   </div>
  </div>
  <form id="cf-monitor-round-picker" class="monitor-search" hidden>
   <input id="cf-monitor-round-url" type="url" maxlength="256" required aria-label="Ссылка на раунд Codeforces" placeholder="Ссылка на раунд Codeforces" autocomplete="off">
   <button class="primary-button" type="submit">Открыть раунд</button>
   <button type="button" class="text-button" id="cf-monitor-round-cancel" hidden>Отмена</button>
   <p id="cf-monitor-round-error" class="field-help" role="status"></p>
  </form>
 </div>
  <div id="cf-monitor-results" hidden>
   <nav id="cf-monitor-views" class="pane-tabs" role="tablist" aria-label="Разделы монитора">
    ${views.map(([key, label], i) => `<button id="cf-monitor-tab-${key}" type="button" data-monitor-view="${key}" role="tab" aria-controls="cf-monitor-view" aria-selected="${i === 0}" tabindex="${i === 0 ? "0" : "-1"}">${label}</button>`).join("")}
   </nav>
   <div id="cf-monitor-view" class="monitor-view" role="tabpanel" aria-labelledby="cf-monitor-tab-standings">
    <div class="monitor-filters" id="cf-monitor-filters" hidden>
     <form id="cf-monitor-search" class="monitor-search">
      <div class="monitor-search-field">${icon("search", 16)}<input id="cf-monitor-query" type="search" maxlength="80" aria-label="Ник или команда" placeholder="Ник или команда" autocomplete="off"></div>
      <button class="quiet-button" type="submit">Найти</button>
      <button type="button" class="text-button" id="cf-monitor-me" hidden>Мой результат</button>
     </form>
     <label id="cf-monitor-unofficial" hidden><input id="cf-monitor-all" type="checkbox"> Вне конкурса</label>
    </div>
    <div id="cf-monitor-feedback" class="monitor-feedback" hidden>
     <p id="cf-monitor-status" class="field-help" role="status"></p>
     <button type="button" class="quiet-button" id="cf-monitor-connect" hidden>Подключить браузер</button>
     <button type="button" class="text-button" id="cf-monitor-retry" hidden>Повторить</button>
    </div>
    <div id="cf-monitor-legend" class="monitor-legend" aria-label="Статусы задач" hidden>
     <span class="status-label" data-tone="success">✓ Зачтено</span>
     <span class="status-label" data-tone="warning">… Предварительно</span>
     <span class="status-label" data-tone="danger">− Отклонено</span>
     <span>— Без попыток</span>
    </div>
    <div id="cf-monitor-table" class="monitor-table" role="region" tabindex="0" aria-label="Данные раунда" hidden></div>
    <p id="cf-monitor-note" class="field-help monitor-note" hidden></p>
   </div>
   <div class="monitor-footer">
    <div class="monitor-source">
     <span id="cf-monitor-source" class="field-help"></span>
     <button type="button" class="text-button" id="cf-monitor-switch"></button>
     <span id="cf-monitor-updated" class="field-help"></span>
    </div>
    <nav id="cf-monitor-pages" class="monitor-pagination" aria-label="Страницы результатов" hidden>
     <button class="icon-button monitor-prev" type="button" id="cf-monitor-prev" aria-label="Предыдущая страница" title="Предыдущая страница">${icon("chevron", 16)}</button>
     <span id="cf-monitor-page" aria-live="polite"></span>
     <button class="icon-button" type="button" id="cf-monitor-next" aria-label="Следующая страница" title="Следующая страница">${icon("chevron", 16)}</button>
    </nav>
   </div>
  </div>
</section>`;

export class CodeforcesMonitor {
  private panel: HTMLElement;
  private mode: "screen" | "panel" = "screen";
  private suspended = false;
  private opener?: HTMLElement;
  private round?: CodeforcesRound;
  private contextScope?: string;
  private contextAccount = "";
  private view: View = "standings";
  private page = 0;
  private offset = 0;
  private readonly back = new Map<View, Position[]>();
  private query = "";
  private board?: Board;
  private browserHeader?: BrowserData;
  private source: "api" | "browser" = "api";
  private unofficial = false;
  private connectionHelp = false;
  private readonly cached = new Map<View, ViewResult>();
  private painted?: Position & { view: View; query: string; data: MonitorData; hasTable: boolean };
  private request?: AbortController;
  private generation = 0;
  private loading = false;
  private retry?: () => void;
  private tasks: Promise<void> = Promise.resolve();
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private clockTimer?: ReturnType<typeof setInterval>;

  constructor(
    private bridge: Bridge,
    private root: HTMLElement,
    private fail: (error: unknown) => void,
    private readBrowser: (round: CodeforcesRound, request: BrowserMonitorQuery, signal: AbortSignal) => Promise<BrowserMonitorResult>,
    connect: () => void,
    private requestClose: () => void,
  ) {
    this.panel = this.node("monitor");
    this.node<HTMLButtonElement>("monitor-close").onclick = requestClose;
    this.node<HTMLButtonElement>("monitor-refresh").onclick = () => { if (!this.loading) void this.load(); };
    this.node<HTMLButtonElement>("monitor-retry").onclick = () => { if (!this.loading) this.retry?.(); };
    this.node<HTMLButtonElement>("monitor-site").onclick = () => {
      if (!this.round) return;
      const path = { standings: "/standings", problems: "/standings", submissions: "/status", hacks: "/hacks", rating: "/ratings" }[this.view];
      const page = this.source === "browser" && this.page > 0 ? "/page/" + (this.page + 1) : "";
      const mode = this.source === "browser" && this.unofficial && this.isBoard() ? "?showUnofficial=true" : "";
      void this.bridge.invoke("open_location", { kind: "url", target: this.round.scope + path + page + mode }).catch(this.fail);
    };
    this.node<HTMLButtonElement>("monitor-switch").onclick = () => {
      this.source = this.source === "api" ? "browser" : "api";
      this.page = this.offset = 0;
      this.back.clear();
      this.cached.clear();
      this.connectionHelp = false;
      void this.load();
    };
    this.node<HTMLButtonElement>("monitor-connect").onclick = connect;
    this.node<HTMLButtonElement>("monitor-change-round").onclick = () => this.editRound(this.node("monitor-round-picker").hidden);
    this.node<HTMLButtonElement>("monitor-round-cancel").onclick = () => this.editRound(false);
    this.node<HTMLFormElement>("monitor-round-picker").onsubmit = event => {
      event.preventDefault();
      const round = codeforcesRound(this.node<HTMLInputElement>("monitor-round-url").value.trim());
      if (!round) {
        text(this.node("monitor-round-error"), "Введите ссылку на раунд Codeforces, Gym или контест группы.");
        return;
      }
      this.selectRound(round);
    };
    this.node<HTMLInputElement>("monitor-all").onchange = event => {
      this.unofficial = (event.currentTarget as HTMLInputElement).checked;
      this.page = this.offset = 0;
      this.back.delete("standings");
      this.back.delete("problems");
      this.cached.delete("standings");
      this.cached.delete("problems");
      this.browserHeader = undefined;
      void this.load();
    };
    this.node("monitor-views").querySelectorAll<HTMLButtonElement>("[data-monitor-view]").forEach(button => {
      button.onclick = () => {
        const view = button.dataset.monitorView as View;
        if (this.view === view) return;
        this.view = view;
        this.page = this.cached.get(view)?.page ?? 0;
        this.offset = this.cached.get(view)?.offset ?? 0;
        void this.load();
      };
    });
    this.node<HTMLFormElement>("monitor-search").onsubmit = event => {
      event.preventDefault();
      this.search(this.node<HTMLInputElement>("monitor-query").value);
    };
    this.node<HTMLButtonElement>("monitor-me").onclick = () => {
      const account = this.monitorAccount();
      this.node<HTMLInputElement>("monitor-query").value = account;
      this.search(account);
    };
    this.node<HTMLButtonElement>("monitor-prev").onclick = () => this.turnPage(-1);
    this.node<HTMLButtonElement>("monitor-next").onclick = () => this.turnPage(1);
  }

  private node<T extends HTMLElement = HTMLElement>(suffix: string): T {
    return this.root.querySelector<T>(`#cf-${suffix}`)!;
  }

  get fullscreen() { return !this.panel.hidden && this.mode === "screen"; }
  get docked() { return !this.panel.hidden && this.mode === "panel"; }
  private get running() { return !this.panel.hidden && !this.suspended; }

  open(round: CodeforcesProblem | null, account: string, backLabel: string, mode: "screen" | "panel" = "screen", useActiveRound = false) {
    const reuse = !this.panel.hidden && this.belongsTo(round) && (!useActiveRound || this.round?.scope === round?.scope);
    const selected = !useActiveRound && round?.scope === this.contextScope ? this.round ?? round : round;
    this.contextScope = round?.scope;
    this.contextAccount = account;
    if (!reuse) this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    this.mode = mode;
    const host = this.root.querySelector(mode === "screen" ? "#main-surface" : "#monitor-tool")!;
    if (this.panel.parentElement !== host) host.append(this.panel);
    this.panel.toggleAttribute("data-docked", mode === "panel");
    this.setVisible(true);
    text(this.node("monitor-back-label"), backLabel);
    if (reuse) {
      if (mode === "screen") {
        this.resume();
        this.focus();
      }
      return;
    }
    this.suspended = false;
    if (selected) {
      this.selectRound(selected);
    } else {
      this.round = undefined;
      this.node("monitor-results").hidden = true;
      this.node("monitor-round-actions").hidden = true;
      text(this.node("monitor-contest"), "Монитор Codeforces");
      text(this.node("monitor-phase"), "");
      text(this.node("monitor-clock"), "");
      this.node("monitor-frozen").hidden = true;
      this.editRound(true);
    }
  }

  close(restoreFocus = true, updateLaunchers?: () => void) {
    if (this.panel.hidden) return;
    this.stop();
    this.suspended = false;
    this.setVisible(false);
    updateLaunchers?.();
    const opener = this.opener;
    this.opener = undefined;
    if (!restoreFocus) return;
    const fallback = this.root.querySelector<HTMLElement>("#contest-monitor:not([hidden]), #contest-round-clock:not([hidden])");
    const target = opener && this.root.contains(opener) && !opener.closest("[hidden], [inert], :disabled, dialog:not([open])")
      ? opener : fallback;
    target?.focus({ preventScroll: true });
  }

  private setVisible(visible: boolean) {
    this.panel.hidden = !visible;
    this.root.toggleAttribute("data-monitor-active", this.fullscreen);
    closeBrowsingPanels(this.root);
  }

  setPanelAvailable(available: boolean) { this.node("monitor-mode").hidden = !available || this.docked; }

  setDockActive(active: boolean) {
    if (!this.docked) return;
    if (active) this.resume();
    else if (!this.suspended) {
      this.suspended = true;
      this.stop();
    }
  }

  focus() {
    this.node(this.node("monitor-round-picker").hidden ? "monitor-contest" : "monitor-round-url").focus({ preventScroll: true });
  }

  private resume() {
    if (!this.suspended) return;
    this.suspended = false;
    if (this.round) this.startRefresh();
  }

  private editRound(editing: boolean, restoreFocus = true) {
    this.node("monitor-round-picker").hidden = !editing;
    this.node("monitor-round-cancel").hidden = !this.round;
    const button = this.node<HTMLButtonElement>("monitor-change-round");
    attribute(button, "aria-expanded", editing);
    text(this.node("monitor-round-error"), "");
    if (editing) {
      const input = this.node<HTMLInputElement>("monitor-round-url");
      input.value = this.round?.scope ?? "";
      input.focus();
      input.select();
    } else if (restoreFocus) button.focus();
  }

  private selectRound(round: CodeforcesRound) {
    this.stop();
    if (round.scope !== this.round?.scope) {
      this.board = undefined;
      this.browserHeader = undefined;
      this.cached.clear();
      this.source = publicBoard(round) ? "api" : "browser";
      this.unofficial = false;
      this.connectionHelp = false;
      this.node<HTMLInputElement>("monitor-all").checked = false;
      this.view = "standings";
      this.page = this.offset = 0;
      this.back.clear();
      this.query = "";
      this.node<HTMLInputElement>("monitor-query").value = "";
    }
    this.round = round;
    this.editRound(false, false);
    this.node("monitor-results").hidden = false;
    this.node("monitor-round-actions").hidden = false;
    this.startRefresh();
    this.focus();
  }

  private startRefresh() {
    this.clockTimer = setInterval(() => this.renderHeader(), 1000);
    void this.load();
  }

  belongsTo(round: CodeforcesProblem | null) { return this.contextScope === (round?.site ? undefined : round?.scope); }

  handleKey(event: KeyboardEvent, target: HTMLElement | null, key: string) {
    if (event.key === "Escape") {
      if (this.round && !this.node("monitor-round-picker").hidden) this.editRound(false);
      else this.requestClose();
    } else if ((event.ctrlKey || event.metaKey) && key === "f" &&
      this.round && this.view === "standings" && this.node("monitor-round-picker").hidden) {
      const input = this.node<HTMLInputElement>("monitor-query");
      input.focus();
      input.select();
    } else if (target?.closest("#cf-monitor-views") && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      const index = views.findIndex(([view]) => view === this.view);
      const next = event.key === "Home" ? 0 : event.key === "End" ? views.length - 1 :
        (index + (event.key === "ArrowRight" ? 1 : -1) + views.length) % views.length;
      const button = this.node<HTMLButtonElement>("monitor-tab-" + views[next][0]);
      button.click();
      button.focus();
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  private search(query: string) {
    this.query = query.trim();
    if (this.source === "browser") {
      this.renderContent();
      return;
    }
    this.page = 0;
    void this.load();
  }

  private turnPage(delta: number) {
    const previous = { page: this.page, offset: this.offset };
    if (this.source === "api") {
      this.page += delta;
      void this.load(previous);
      return;
    }
    const data = this.cached.get(this.view)?.data;
    if (!data || !("receivedAt" in data)) return;
    const history = this.back.get(this.view) ?? [];
    this.back.set(this.view, history);
    const nextOffset = this.offset + data.page.rows.length;
    const destination = delta < 0 ? history.at(-1) : nextOffset < (data.page.totalRows ?? 0)
      ? { page: this.page, offset: nextOffset } : { page: this.page + 1, offset: 0 };
    if (!destination) return;
    ({ page: this.page, offset: this.offset } = destination);
    void this.load(previous, () => {
      if (delta < 0) history.pop();
      else history.push(previous);
    });
  }

  private problemLink(index: unknown) {
    return typeof index === "string" && /^[A-Za-z0-9]{1,12}$/.test(index)
      ? this.round!.scope + "/problem/" + index : undefined;
  }

  private renderHeader() {
    const browser = this.source === "browser" ? this.browserHeader : undefined;
    if (browser) {
      text(this.node("monitor-contest"), browser.page.contest);
      text(this.node("monitor-phase"), browser.page.phase ?? "");
      this.node("monitor-frozen").hidden = !browser.page.frozen;
      const seconds = (browser.page.remainingSeconds ?? 0) - (Date.now() - browser.receivedAt) / 1000;
      text(this.node("monitor-clock"), seconds > 0 ? `Осталось ${clock(seconds)}` : "");
      return;
    }
    const contest = this.source === "api" ? this.board?.contest : undefined;
    text(this.node("monitor-contest"), contest?.name ?? `Codeforces · ${this.round!.contest}`);
    text(this.node("monitor-phase"), contest ? `${phases[contest.phase] ?? contest.phase} · ${contest.type}` : "");
    this.node("monitor-frozen").hidden = !contest?.frozen;
    const now = Date.now() / 1000;
    const seconds = contest?.startTimeSeconds != null
      ? (contest.phase === "BEFORE" ? contest.startTimeSeconds : contest.startTimeSeconds + contest.durationSeconds) - now
      : 0;
    text(this.node("monitor-clock"), seconds > 0 && (contest?.phase === "BEFORE" || contest?.phase === "CODING")
      ? `${contest.phase === "BEFORE" ? "До старта" : "Осталось"} ${clock(seconds)}` : "");
  }

  private isBoard() { return this.view === "standings" || this.view === "problems"; }

  private monitorAccount() {
    if (this.source === "browser") return this.browserHeader?.account ?? "";
    return this.round?.scope === this.contextScope ? this.contextAccount : "";
  }

  private renderControls() {
    const viaBrowser = this.source === "browser";
    this.node("monitor-switch").hidden = !publicBoard(this.round!);
    text(this.node("monitor-switch"), viaBrowser ? "Через публичный API" : "Через браузер");
    text(this.node("monitor-source"), viaBrowser
      ? this.browserHeader?.account ? `Codeforces в браузере · ${this.browserHeader.account}` : "Codeforces в браузере"
      : "Публичный API Codeforces");
    this.node("monitor-connect").hidden = !viaBrowser || !this.connectionHelp;
    this.node("monitor-unofficial").hidden = !viaBrowser || !this.isBoard();
    this.node("monitor-search").hidden = this.view !== "standings";
    this.node("monitor-filters").hidden = this.view !== "standings" && !(viaBrowser && this.isBoard());
    const input = this.node<HTMLInputElement>("monitor-query");
    input.placeholder = viaBrowser ? "Ник или команда среди показанных строк" : "Ник или команда";
    attribute(input, "aria-label", input.placeholder);
    this.node("monitor-me").hidden = !this.monitorAccount();
    text(this.node("monitor-me"), viaBrowser ? "Найти мой ник" : "Мой результат");
    this.node("monitor-views").querySelectorAll<HTMLButtonElement>("[role=tab]").forEach(tab => {
      const selected = tab.dataset.monitorView === this.view;
      attribute(tab, "aria-selected", selected);
      tab.tabIndex = selected ? 0 : -1;
    });
    attribute(this.node("monitor-view"), "aria-labelledby", "cf-monitor-tab-" + this.view);
  }

  private feedback(message: string, tone?: "warning" | "danger") {
    const bar = this.node("monitor-feedback");
    bar.hidden = !message;
    bar.toggleAttribute("data-error", tone === "danger");
    bar.dataset.tone = tone ?? "";
    this.node("monitor-retry").hidden = !tone;
    text(this.node("monitor-status"), message);
  }

  private load(previous?: Position, onLoaded?: () => void) {
    clearTimeout(this.refreshTimer);
    const round = this.round;
    if (!round || !this.running) return Promise.resolve();
    this.request?.abort();
    const controller = new AbortController();
    this.request = controller;
    const generation = ++this.generation;
    const current = () => this.running && generation === this.generation;
    const view = this.view, page = this.page, offset = this.offset;
    const query = view === "standings" ? this.query : "";
    const source = this.source, unofficial = this.unofficial;
    this.retry = undefined;
    this.renderControls();
    this.renderHeader();
    this.loading = true;
    this.renderContent();
    this.feedback(this.node("monitor-table").hidden ? "Загружаем данные…" : "Обновляем данные…");
    const request = () => this.bridge.invoke<Board | Feed>("codeforces_monitor", {
      request: { contest: round.contest, view: apiView(view), page, query },
    });
    const readPage = async (index: number, offset: number): Promise<BrowserData> => {
      const result = await this.readBrowser(round, {
        view, page: index + 1, offset, unofficial: unofficial && (view === "standings" || view === "problems"),
      }, controller.signal);
      const next = (result.page.offset ?? 0) + result.page.rows.length;
      return { ...result, hasMore: result.page.hasMore || next < (result.page.totalRows ?? 0), receivedAt: Date.now() };
    };
    this.tasks = this.tasks.then(async () => {
      if (!current()) return;
      try {
        let data: MonitorData;
        if (source === "browser") {
          data = await readPage(page, offset);
        } else {
          try {
            try { data = await request(); }
            catch (error) {
              if (!current() || !/подождать|call limit exceeded|HTTP 429/i.test(String(error))) throw error;
              await new Promise(resolve => setTimeout(resolve, 2200));
              if (!current()) return;
              data = await request();
            }
          } catch (error) {
            if (!current() || view === "rating") throw error;
            try { data = await readPage(0, 0); }
            catch (browserError) {
              throw Error(`${readableError(error)} Браузер: ${readableError(browserError)}`);
            }
            if (!current()) return;
            this.source = "browser";
            this.page = this.offset = 0;
            this.back.clear();
            this.cached.clear();
          }
        }
        if (!current()) return;
        if ("receivedAt" in data) {
          this.browserHeader = data;
          this.offset = data.page.offset ?? 0;
          if (source === "browser") onLoaded?.();
        }
        if ("contest" in data) this.board = data;
        this.connectionHelp = false;
        this.cached.set(view, { page: this.page, offset: this.offset, query, data, updatedAt: Date.now() / 1000 });
        this.renderHeader();
        this.feedback("");
      } catch (error) {
        if (current()) {
          if (previous) ({ page: this.page, offset: this.offset } = previous);
          this.retry = () => {
            this.page = page;
            this.offset = offset;
            void this.load(previous, onLoaded);
          };
          const message = readableError(error);
          this.connectionHelp = /расширение|войдите|подключен/i.test(message);
          const cached = this.cached.get(view);
          const saved = cached?.page === this.page && cached.offset === this.offset &&
            (source === "browser" || cached.query === query);
          const pendingRating = view === "rating" && /rating changes are unavailable|rating changes are not available/i.test(message);
          this.feedback(pendingRating
            ? "Codeforces пока не опубликовал изменения рейтинга этого раунда."
            : saved ? `Показаны данные на ${clockAt(cached.updatedAt)}. ${message}` : `Не удалось загрузить данные. ${message}`,
          saved || pendingRating ? "warning" : "danger");
        }
      } finally {
        if (current()) {
          this.loading = false;
          this.renderControls();
          this.renderContent();
          if (view === "standings" || view === "problems" || (view === "submissions" && page === 0 && offset === 0))
            this.refreshTimer = setTimeout(() => {
              if (current()) void this.load();
            }, UPDATE_INTERVAL);
        }
      }
    });
    return this.tasks;
  }

  private renderContent() {
    const table = this.node("monitor-table"), pages = this.node("monitor-pages");
    const note = this.node("monitor-note");
    const item = this.cached.get(this.view);
    const browser = this.source === "browser";
    const data = !browser && this.view === "problems" ? this.board :
      item?.page === this.page && item.offset === this.offset &&
      (browser || this.view !== "standings" || item.query === this.query) ? item.data : undefined;
    const refresh = this.node<HTMLButtonElement>("monitor-refresh");
    attribute(refresh, "aria-disabled", this.loading);
    attribute(table, "aria-busy", this.loading);
    refresh.title = this.loading ? "Обновляем данные…" : "Обновить данные";
    text(this.node("monitor-updated"), !data ? "" : "contest" in data
      ? `${this.view === "standings" ? number.format(data.participants) + " в таблице · " : ""}Обновлено ${clockAt(data.updatedAt)}`
      : `Обновлено ${clockAt(item?.updatedAt)}`);
    const hasPrevious = browser ? !!this.back.get(this.view)?.length : this.page > 0;
    this.node<HTMLButtonElement>("monitor-prev").disabled = this.loading || !hasPrevious;
    this.node<HTMLButtonElement>("monitor-next").disabled = this.loading || !data?.hasMore;
    pages.hidden = this.view === "problems" || (!data?.hasMore && !hasPrevious);
    text(this.node("monitor-page"), data && "receivedAt" in data && data.page.totalRows
      ? `${this.offset + 1}–${this.offset + data.page.rows.length} из ${number.format(data.page.totalRows)} · стр. ${this.page + 1}`
      : data && "matched" in data && data.matched
      ? `${this.page * PAGE_SIZE + 1}–${Math.min(data.matched, (this.page + 1) * PAGE_SIZE)} из ${data.matched}`
      : `Страница ${this.page + 1}`);
    const rowCount = data && ("receivedAt" in data ? data.page.rows.length : data.rows.length);
    this.node("monitor-legend").hidden = this.view !== "standings" || !rowCount;
    const samePage = this.painted?.view === this.view && this.painted.page === this.page && this.painted.offset === this.offset && this.painted.query === this.query;
    if (data && samePage && this.painted!.data === data) {
      table.hidden = !this.painted!.hasTable;
      note.hidden = !note.textContent;
      return;
    }
    const top = samePage ? table.scrollTop : 0, left = samePage ? table.scrollLeft : 0;
    table.hidden = true;
    note.hidden = true;
    if (!data) return;
    if ("receivedAt" in data) {
      const { rows, columns, notice } = data.page;
      const query = this.view === "standings" ? this.query.toLowerCase() : "";
      const participant = this.view === "standings" ? columns.findIndex(column => /^(who|participant|участник|кто)$/i.test(column.text.trim())) : -1;
      const visibleRows = query ? rows.filter(row =>
        (participant < 0 ? row : [row[participant]]).some(cell => `${cell.text} ${cell.detail ?? ""}`.toLowerCase().includes(query))) : rows;
      const cell = (value: BrowserMonitorCell): Cell => ({
        value: value.text, detail: value.detail,
        target: this.problemLink(value.problem) ?? (value.submission
          ? this.round!.scope + "/submission/" + value.submission : undefined),
        className: value.tone ? "monitor-" + value.tone : undefined,
        title: value.tone === "positive" ? "Зачтено" : value.tone === "preliminary" ? "Предварительно"
          : value.tone === "negative" ? "Отклонено" : value.tone === "own" ? "Ваш аккаунт" : undefined,
      });
      this.renderTable(columns.map(column => ({ ...cell(column), value: browserHeaders[column.text.toLowerCase()] ?? column.text })),
        visibleRows.map(row => row.map(cell)), participant);
      text(note, query ? (visibleRows.length ? `Совпадений среди показанных строк: ${visibleRows.length}.`
        : "Среди показанных строк совпадений нет.") : notice ?? (visibleRows.length ? "" : "В этом разделе пока нет данных."));
    } else if ("contest" in data && this.view === "problems") {
      this.renderTable(
        ["Задача", "Пробовали", "Зачтено", "Предварительно", ...(data.contest.type === "IOI" ? ["Максимум"] : []), "Отклонено"],
        data.problems.map((problem, index) => {
          const counts = data.counts[index];
          return [{ value: `${problem.index}. ${problem.name}`, target: this.problemLink(problem.index),
            detail: [problem.points == null ? "" : `До ${display(problem.points)} баллов`,
              problem.rating == null ? "" : `Сложность ${display(problem.rating)}`].filter(Boolean).join(" · ") },
            ...[counts.participantsWithAttempts, counts.finalResults, counts.preliminaryResults,
              ...(data.contest.type === "IOI" ? [problem.points == null ? null : counts.fullScores] : []), counts.rejectedAttempts,
            ].map((value, column, values) => ({ value: display(value), className: value && column > 0
              ? column === values.length - 1 ? "monitor-negative" : column === 2 ? "monitor-preliminary" : "monitor-positive"
              : undefined }))];
        }),
      );
      text(note, "«Зачтено» и «Предварительно» показывают число участников с положительным результатом. «Отклонено» показывает число отклонённых попыток в таблице.");
    } else if ("contest" in data) {
      const icpc = data.contest.type === "ICPC";
      const cf = data.contest.type === "CF";
      const account = this.monitorAccount().toLowerCase();
      this.renderTable(
        ["Место", "Участник", icpc ? "Решено" : "Баллы", ...(icpc ? ["Штраф"] : cf ? ["Взломы"] : []),
          ...data.problems.map(problem => ({ value: problem.index, title: problem.name, target: this.problemLink(problem.index) }))],
        data.rows.map(row => {
          const handles = row.party.members.map(member => member.handle);
          const mine = account && handles.some(handle => handle.toLowerCase() === account);
          return [{ value: display(row.rank) },
            { value: row.party.teamName ?? handles.join(", "), detail: row.party.teamName ? handles.join(", ") : undefined, className: mine ? "monitor-own" : "" },
            { value: display(row.points) },
            ...(icpc ? [{ value: display(row.penalty) }] :
              cf ? [{ value: row.successfulHackCount || row.unsuccessfulHackCount ? `+${row.successfulHackCount} / −${row.unsuccessfulHackCount}` : "—" }] : []),
            ...row.problemResults.map(result => ({
              value: result.points > 0 ? (icpc ? `+${result.rejectedAttemptCount || ""}` : display(result.points)) :
                result.rejectedAttemptCount ? `−${result.rejectedAttemptCount}` : "—",
              detail: [result.bestSubmissionTimeSeconds == null ? "" : clock(result.bestSubmissionTimeSeconds),
                !icpc && result.rejectedAttemptCount > 0 ? `−${result.rejectedAttemptCount}` : ""].filter(Boolean).join(" · "),
              className: result.points > 0 ? (result.type === "PRELIMINARY" ? "monitor-preliminary" : "monitor-positive")
                : result.rejectedAttemptCount ? "monitor-negative" : "",
              title: result.points > 0 ? `${result.type === "PRELIMINARY" ? "Предварительный результат" : "Зачтено"} · отклонено: ${result.rejectedAttemptCount}`
                : result.rejectedAttemptCount ? `Отклонено: ${result.rejectedAttemptCount}` : "Без попыток",
            })),
          ];
        }), 1,
      );
      text(note, data.rows.length ? (data.counts.some(count => count.preliminaryResults)
        ? "Предварительные баллы могут измениться после системного тестирования." : "") :
        this.query ? "Совпадений в таблице нет." : "В таблице пока нет участников.");
    } else {
      this.renderFeed(data);
      text(note, data.rows.length ? "" : "В этом разделе пока нет данных.");
    }
    note.hidden = !note.textContent;
    this.painted = { view: this.view, page: this.page, offset: this.offset, query: this.query, data, hasTable: !table.hidden };
    table.scrollTop = top;
    table.scrollLeft = left;
  }

  private renderFeed(data: Feed) {
    const cell = (value: unknown): Cell => ({ value: display(value) });
    if (this.view === "submissions") {
      this.renderTable(["Отправлено", "Кто", "Задача", "Вердикт", "Язык", "Время", "Память"], data.rows.map(row => [
        cell(clockAt(row.time)), { value: display(row.author), detail: participantTypes[String(row.participantType)] },
        { ...cell(row.index), target: this.problemLink(row.index) }, {
          value: verdictLabel(row as unknown as Pick<Submission, "verdict" | "testset">),
          title: `Посылка ${display(row.id)} · тестов пройдено: ${display(row.passedTests)}`,
          target: typeof row.id === "number" && Number.isSafeInteger(row.id) && row.id > 0
            ? this.round!.scope + "/submission/" + row.id : undefined,
          detail: row.points == null ? undefined : `${display(row.points)} баллов`,
          className: monitorTone[verdictTone(row as unknown as Submission)],
        },
        cell(row.language), cell(row.timeMs == null ? null : `${display(row.timeMs)} мс`),
        cell(row.memoryKb == null ? null : `${display(row.memoryKb)} КиБ`),
      ]));
    } else if (this.view === "hacks") {
      this.renderTable(["Время", "Кто", "Чьё решение", "Задача", "Результат"], data.rows.map(row => [
        cell(clockAt(row.time)), cell(row.hacker), cell(row.defender), cell(row.index),
        { ...cell(hackVerdicts[String(row.verdict)] ?? row.verdict), className: row.verdict === "HACK_SUCCESSFUL" ? "monitor-positive"
          : row.verdict === "TESTING" ? "monitor-preliminary" : row.verdict === "IGNORED" ? "" : "monitor-negative" },
      ]));
    } else {
      this.renderTable(["Место", "Участник", "Было", "Стало", "Изменение"], data.rows.map(row => {
        const delta = typeof row.newRating === "number" && typeof row.oldRating === "number"
          ? row.newRating - row.oldRating : null;
        return [cell(row.rank), cell(row.handle), cell(row.oldRating), cell(row.newRating),
          { value: (delta != null && delta > 0 ? "+" : "") + display(delta), className: delta && delta > 0 ? "monitor-positive" : delta && delta < 0 ? "monitor-negative" : "" }];
      }));
    }
  }

  private renderTable(columns: (string | Cell)[], rows: Cell[][], participant = -1) {
    if (!rows.length) return;
    const region = this.node("monitor-table");
    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    columns.forEach((column, index) => {
      const th = element("th", "");
      if (index === participant) th.classList.add("monitor-participant");
      else if (participant >= 0) th.classList.add("monitor-number");
      th.setAttribute("scope", "col");
      this.fillCell(th, typeof column === "string" ? { value: column } : column);
      head.append(th);
    });
    const body = table.createTBody();
    for (const cells of rows) {
      const row = body.insertRow();
      row.classList.toggle("monitor-my-row", cells.some(cell => cell.className === "monitor-own"));
      cells.forEach((cell, index) => {
        const td = element("td", "", cell.className ?? "");
        if (index === participant) td.classList.add("monitor-participant");
        else if (participant >= 0) td.classList.add("monitor-number");
        this.fillCell(td, cell);
        row.append(td);
      });
    }
    region.replaceChildren(table);
    region.hidden = false;
  }

  private fillCell(node: HTMLElement, cell: Cell) {
    if (cell.target) {
      const button = element("button", cell.value, "monitor-link") as HTMLButtonElement;
      button.type = "button";
      button.onclick = () => { void this.bridge.invoke("open_location", { kind: "url", target: cell.target }).catch(this.fail); };
      if (cell.title) button.title = cell.title;
      node.append(button);
    } else {
      node.textContent = cell.value;
      if (cell.title) node.title = cell.title;
    }
    if (cell.detail) node.append(element("small", cell.detail));
  }

  private stop() {
    this.generation++;
    this.loading = false;
    this.request?.abort();
    this.request = undefined;
    clearTimeout(this.refreshTimer);
    clearInterval(this.clockTimer);
  }

  dispose() {
    this.close(false);
  }
}
