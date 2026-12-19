import type { HistoryPage, HistoryProvider } from "./codeforces-link";
import type { Bridge } from "./bridge";
import { readableError } from "./model";
import { attribute, element, keyedChildren, text } from "./rendering";
import { renderStatementHints } from "./statement-insights";

export type CodeforcesProblem = { url: string; contest: string; index: string; submit: string; scope: string; group: boolean; site?: "atcoder" };
export type CodeforcesRound = Pick<CodeforcesProblem, "contest" | "scope" | "group">;

export function codeforcesRound(source: string): CodeforcesRound | null {
  const problem = codeforcesProblem(source);
  if (problem && !problem.site) return { contest: problem.contest, scope: problem.scope, group: problem.group };
  try {
    const url = new URL(source);
    if (url.origin !== "https://codeforces.com" || url.username || url.password) return null;
    const match = /^\/((?:group\/[A-Za-z0-9]{1,32}\/contest|contest|gym)\/([0-9]{1,10}))(?:\/(?:problems|standings|status|hacks|ratings)(?:\/page\/[0-9]+)?)?\/?$/.exec(url.pathname);
    if (!match || +match[2] === 0 || +match[2] > 0xffffffff) return null;
    return { contest: match[2], scope: url.origin + "/" + match[1], group: match[1].startsWith("group/") };
  } catch { return null; }
}

export function codeforcesProblem(source: string | undefined): CodeforcesProblem | null {
  if (!source) return null;
  try {
    const url = new URL(source);
    if (url.origin === "https://atcoder.jp" && !url.username && !url.password) {
      const match = /^\/contests\/([a-z0-9_-]{1,64})\/tasks\/([a-z0-9_]{1,80})\/?$/i.exec(url.pathname);
      if (!match) return null;
      const [, contest, index] = match;
      const scope = url.origin + "/contests/" + contest;
      return { url: scope + "/tasks/" + index, contest, index, scope, group: false, site: "atcoder",
        submit: scope + "/submit?taskScreenName=" + encodeURIComponent(index) };
    }
    if (url.protocol !== "https:" || url.hostname !== "codeforces.com" || url.port || url.username || url.password)
      return null;
    const path = url.pathname.replace(/^\/problemset\/problem\/(\d+)\//, "/contest/$1/problem/");
    const match = /^\/((?:group\/[a-zA-Z0-9]{1,32}\/)?contest|gym)\/([0-9]{1,10})\/problem\/([a-zA-Z0-9]{1,12})$/.exec(path);
    if (!match || +match[2] === 0 || +match[2] > 0xffffffff) return null;
    const [, scope, contest, index] = match;
    const submit = new URL("/" + scope + "/" + contest + "/submit", url.origin);
    submit.searchParams.set("submittedProblemIndex", index);
    return { url: url.origin + path, contest, index, submit: submit.href,
      scope: url.origin + "/" + scope + "/" + contest, group: scope.startsWith("group/") };
  } catch {
    return null;
  }
}

export function judgeName(problem: CodeforcesProblem) {
  return problem.site === "atcoder" ? "AtCoder" : "Codeforces";
}

type Figure = { url: string; data: string };
export type CodeforcesStatement = { html: string; images: Figure[]; imageCount?: number };
export type Submission = {
  id: number; index: string; verdict: string | null; testset?: string | null; language: string;
  label?: string; timeMs?: number | null; memoryKb?: number | null;
};

const tags = new Set("div p span strong b em i u s br hr pre code ul ol li dl dt dd blockquote table caption thead tbody tr th td sub sup".split(" "));
const classes = new Set("title input-specification output-specification sample-tests sample-test input output section-title note tex-span tex-font-style-it tex-font-style-bf test-example-line".split(" "));
const discard = new Set("script style iframe object embed svg math form button input select textarea link meta template".split(" "));

function statementHeader(source: Element) {
  const original = source.querySelector(".header");
  if (!original) return null;
  const header = document.createElement("header");
  header.className = "cf-problem-header";
  const title = original.querySelector(".title")?.textContent?.trim();
  if (title) {
    const heading = document.createElement("h2");
    heading.textContent = title;
    header.append(heading);
  }
  const limits = document.createElement("dl");
  limits.className = "cf-problem-properties";
  const fields = [
    [".time-limit", "Время", /^(?:time limit per test|ограничение по времени на тест)\s*/i],
    [".memory-limit", "Память", /^(?:memory limit per test|ограничение по памяти на тест)\s*/i],
    [".input-file", "Ввод", /^(?:input|ввод)(?=\s|standard)\s*/i],
    [".output-file", "Вывод", /^(?:output|вывод)(?=\s|standard)\s*/i],
  ] as const;
  for (const [selector, label, prefix] of fields) {
    const property = original.querySelector(selector)?.cloneNode(true) as Element | undefined;
    if (!property) continue;
    const explicit = property.querySelector(".property-title");
    explicit?.remove();
    let value = (property.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!explicit) value = value.replace(prefix, "").trim();
    if (!value) continue;
    value = value.replace(/^(standard input|stdin)$/i, "Стандартный ввод")
      .replace(/^(standard output|stdout)$/i, "Стандартный вывод")
      .replace(/^([\d.,]+)\s*(seconds?|sec|s)$/i, "$1 с")
      .replace(/^([\d.,]+)\s*(milliseconds?|ms)$/i, "$1 мс")
      .replace(/^([\d.,]+)\s*(megabytes?|mb)$/i, "$1 МБ")
      .replace(/^([\d.,]+)\s*(gigabytes?|gb)$/i, "$1 ГБ");
    const item = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = label;
    const detail = document.createElement("dd");
    detail.textContent = value;
    item.append(term, detail);
    limits.append(item);
  }
  if (limits.children.length) header.append(limits);
  return { original, header };
}

function imageKey(source: string, base?: string) {
  try {
    const url = new URL(source, base);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    url.hash = "";
    return url.href;
  } catch { return ""; }
}

/** Rebuild the statement in an inert template. Source markup never enters the live document. */
export async function renderCodeforcesStatement(statement: CodeforcesStatement, base?: string): Promise<DocumentFragment> {
  const template = document.createElement("template");
  template.innerHTML = statement.html;
  const source = template.content.querySelector(".problem-statement");
  if (!source) throw Error("Codeforces не вернул текст условия.");
  const katex = source.textContent?.includes("$$$") ? (await import("katex")).default : undefined;
  const result = document.createDocumentFragment();
  const images = new Map(statement.images.filter(image =>
    /^data:image\/(png|jpeg|gif|webp);base64,[a-zA-Z0-9+/=]+$/.test(image.data),
  ).flatMap(image => {
    const key = imageKey(image.url, base);
    return key ? [[key, image.data] as const] : [];
  }));
  let formulaCount = 0;
  let visited = 0;
  function appendText(target: Node, text: string, math: boolean) {
    if (!math || !text.includes("$$$")) {
      target.appendChild(document.createTextNode(text));
      return;
    }
    let start = 0;
    for (const match of text.matchAll(/\$\$\$([\s\S]*?)\$\$\$/g)) {
      target.appendChild(document.createTextNode(text.slice(start, match.index)));
      const formula = document.createElement("span");
      formula.className = "cf-formula";
      try {
        if (!katex || ++formulaCount > 256 || match[1].length > 2048) throw Error();
        formula.innerHTML = katex.renderToString(match[1], {
          output: "mathml", trust: false, maxExpand: 100, maxSize: 10, strict: "ignore",
        });
      } catch {
        formula.textContent = match[1];
      }
      target.appendChild(formula);
      start = match.index + match[0].length;
    }
    target.appendChild(document.createTextNode(text.slice(start)));
  }
  function copy(node: Node, target: Node, math: boolean, depth: number) {
    if (++visited > 30000 || depth > 48) return;
    if (node.nodeType === 3) {
      appendText(target, node.textContent ?? "", math);
      return;
    }
    if (node.nodeType !== 1) return;
    const source = node as Element;
    const name = source.localName.toLowerCase();
    if (source.namespaceURI !== "http://www.w3.org/1999/xhtml" || discard.has(name)) return;
    if (name === "img") {
      const alt = source.getAttribute("alt") || "Иллюстрация";
      const data = images.get(imageKey(source.getAttribute("src") ?? "", base));
      if (data) {
        const image = document.createElement("img");
        image.src = data;
        image.alt = alt;
        image.decoding = "async";
        image.loading = "lazy";
        target.appendChild(image);
      } else {
        const missing = document.createElement("span");
        missing.className = "cf-missing-image";
        missing.textContent = alt + " · изображение недоступно";
        target.appendChild(missing);
      }
      return;
    }
    if (tags.has(name)) {
      const element = document.createElement(source.classList.contains("section-title") ? "h3" : name);
      for (const className of Array.from(source.classList)) {
        if (classes.has(className)) element.classList.add(className);
      }
      target.appendChild(element);
      target = element;
    }
    for (const child of Array.from(source.childNodes))
      copy(child, target, math && name !== "pre" && name !== "code", depth + 1);
  }
  const heading = statementHeader(source);
  if (heading) {
    result.append(heading.header);
    heading.original.remove();
  }
  for (const node of Array.from(source.childNodes)) copy(node, result, true, 0);
  renderStatementHints(result);
  return result;
}

export function verdictLabel(row: Pick<Submission, "verdict" | "testset" | "label">): string {
  const labels: Record<string, string> = {
    TESTING: "Проверяется", SUBMITTED: "В очереди", WRONG_ANSWER: "Неверный ответ",
    TIME_LIMIT_EXCEEDED: "Лимит времени", MEMORY_LIMIT_EXCEEDED: "Лимит памяти",
    RUNTIME_ERROR: "Ошибка выполнения", COMPILATION_ERROR: "Ошибка компиляции",
    PRETESTS_PASSED: "Претесты пройдены", SKIPPED: "Пропущена", REJECTED: "Отклонена",
  };
  if (row.verdict === "OK") return row.testset === "PRETESTS" ? "Претесты пройдены" : "Принято";
  return row.verdict ? labels[row.verdict] ?? row.label ?? row.verdict : row.label || "В очереди";
}

export function acceptedSubmission(row: Submission) {
  return row.verdict === "OK" && row.testset !== "PRETESTS";
}

export type VerdictTone = "success" | "warning" | "danger" | "neutral";
export function verdictTone(row: Pick<Submission, "verdict" | "testset">): VerdictTone {
  if (row.verdict === "OK" && row.testset !== "PRETESTS") return "success";
  if (!row.verdict || ["OK", "TESTING", "SUBMITTED", "PRETESTS_PASSED", "PARTIAL"].includes(row.verdict)) return "warning";
  if (row.verdict === "SKIPPED") return "neutral";
  return "danger";
}

type History = {
  account: string; provider: HistoryProvider; rows: Submission[];
  lastPage: number; nextPage: number | null;
};

export class CodeforcesPanel {
  private problem: CodeforcesProblem | null = null;
  private viewedRound: CodeforcesProblem | null = null;
  private taskOnly = true;
  private request = 0;
  private phase: "idle" | "loading" | "ready" | "error" = "idle";
  private histories = new Map<string, History>();
  private historyNotes = new Map<string, string>();

  constructor(
    private bridge: Bridge,
    private root: HTMLElement,
    private active: () => boolean,
    private renderTools?: (container: HTMLElement, row: Submission, problem: CodeforcesProblem, account: string) => void,
    private renderLocalAttempts?: (problem: CodeforcesProblem, rows: readonly Submission[], account: string) => void,
  ) {}

  private node<T extends HTMLElement = HTMLElement>(id: string): T {
    return this.root.querySelector<T>("#" + id)!;
  }

  setProblem(problem: CodeforcesProblem | null) {
    if (problem?.url === this.problem?.url) return;
    this.problem = problem;
    this.resetStatement();
    if (problem && this.active()) this.show();
  }

  get historyProblem() { return this.viewedRound; }
  get taskHistory() { return this.taskOnly; }

  showHistory(problem: CodeforcesProblem, taskOnly: boolean) {
    const sameRoundView = this.viewedRound?.scope === problem.scope && !this.taskOnly && !taskOnly;
    this.viewedRound = problem;
    if (sameRoundView) this.renderVerdicts();
    else this.setHistoryScope(taskOnly);
  }

  setHistoryScope(taskOnly: boolean) {
    this.taskOnly = taskOnly;
    this.node("cf-submissions").scrollTop = 0;
    this.renderVerdicts();
  }

  hideHistory() { this.viewedRound = null; }

  imported(urls: readonly string[]) {
    if (this.problem && urls.includes(this.problem.url)) {
      this.resetStatement();
      if (this.active()) this.show();
    }
  }

  private resetStatement() {
    ++this.request;
    this.phase = "idle";
    this.node("cf-statement-body").replaceChildren();
    this.node("cf-statement-heading").replaceChildren();
    this.node("cf-statement-media").hidden = true;
    this.node("cf-statement").scrollTop = 0;
    this.node("cf-statement-error").hidden = true;
    this.node("cf-statement-status").textContent = "";
  }

  show() {
    if (this.phase === "idle") void this.load();
  }

  async load() {
    if (!this.problem || this.phase === "loading") return;
    const request = ++this.request;
    const error = this.node("cf-statement-error");
    this.phase = "loading";
    error.hidden = true;
    this.node("cf-statement-status").textContent = "Загружаем условие…";
    try {
      const statement = await this.bridge.invoke<CodeforcesStatement>("codeforces_statement", { url: this.problem.url });
      if (request !== this.request) return;
      const body = await renderCodeforcesStatement(statement, this.problem.url);
      if (request !== this.request) return;
      const header = body.querySelector(".cf-problem-header");
      if (header) this.node("cf-statement-heading").replaceChildren(header);
      this.node("cf-statement-media").hidden = !body.querySelector(".cf-missing-image");
      this.node("cf-statement-body").replaceChildren(body);
      this.phase = "ready";
    } catch (failure) {
      if (request !== this.request) return;
      this.phase = "error";
      this.node("cf-statement-detail").textContent = readableError(failure);
      error.hidden = false;
    } finally {
      if (request === this.request) this.node("cf-statement-status").textContent = "";
    }
  }

  latestSubmission(source: string | undefined) {
    const problem = codeforcesProblem(source);
    return problem ? this.histories.get(problem.scope)?.rows.find(
      item => item.index.toUpperCase() === problem.index.toUpperCase()) : undefined;
  }

  latest(source: string | undefined): string {
    const row = this.latestSubmission(source);
    return row ? verdictLabel(row) : "";
  }

  receiveHistory(result: HistoryPage) {
    const { problem, account, provider, page, nextPage } = result;
    const previous = this.histories.get(problem.scope);
    const same = previous?.provider === provider && previous.account.toLowerCase() === account.toLowerCase();
    const rows = new Map((same ? previous.rows : []).map(row => [row.id, row]));
    for (const row of result.rows) rows.set(row.id, row);
    this.histories.set(problem.scope, {
      account, provider, rows: Array.from(rows.values()).sort((a, b) => b.id - a.id),
      lastPage: Math.max(same ? previous.lastPage : 0, page),
      nextPage: same && previous.lastPage > page ? previous.nextPage : nextPage,
    });
    this.renderVerdicts();
  }

  historyStatus(problem: CodeforcesProblem, note: string) {
    if ((this.historyNotes.get(problem.scope) ?? "") === note) return;
    if (note) this.historyNotes.set(problem.scope, note);
    else this.historyNotes.delete(problem.scope);
    if (this.viewedRound?.scope === problem.scope) this.renderVerdicts();
  }

  more() {
    const history = this.viewedRound && this.histories.get(this.viewedRound.scope);
    return history?.nextPage ? { page: history.nextPage, provider: history.provider } : null;
  }

  renderVerdicts() {
    const status = this.node("cf-verdict-status");
    const list = this.node("cf-verdict-list");
    const problem = this.viewedRound;
    if (!problem) return;
    const history = this.histories.get(problem.scope);
    attribute(this.node("cf-filter-task"), "aria-pressed", this.taskOnly);
    attribute(this.node("cf-filter-round"), "aria-pressed", !this.taskOnly);
    this.node("cf-history-more").hidden = !this.more();
    const note = this.historyNotes.get(problem.scope);
    this.node("cf-history-connect").hidden = !note || !/подключ|расширени|ник/i.test(note);
    const rows = history?.rows.filter(row => !this.taskOnly || row.index.toUpperCase() === problem.index.toUpperCase()) ?? [];
    if (history) {
      text(status, [history.account, rows.length ? "" : this.taskOnly ? "У этой задачи пока нет посылок." : "В этом раунде пока нет посылок.", note].filter(Boolean).join(" · "));
      keyedChildren(list, rows, row => problem.scope + "/" + row.id,
        row => this.createRow(row, problem), (item, row) => {
          this.updateRow(item, row);
          this.renderTools?.(item.lastElementChild as HTMLElement, row, problem, history.account);
        });
    } else {
      text(status, note || "Загружаем посылки…");
      list.replaceChildren();
    }
    this.renderLocalAttempts?.(problem, rows, history?.account ?? "");
  }

  private createRow(row: Submission, problem: CodeforcesProblem) {
    const item = element("li", "");
    const open = document.createElement("button");
    open.className = "text-button cf-row-link";
    open.textContent = "↗";
    open.title = "Открыть посылку #" + row.id;
    open.setAttribute("aria-label", open.title);
    open.addEventListener("click", () => {
      const path = problem.site === "atcoder" ? "/submissions/" : "/submission/";
      void this.bridge.invoke("open_location", { kind: "url", target: problem.scope + path + row.id }).catch(error => {
        this.node("cf-verdict-status").textContent = readableError(error);
      });
    });
    const tools = element("div", "", "cf-row-tools");
    tools.hidden = true;
    item.append(element("span", row.index, "cf-row-task"), element("strong", ""),
      element("span", "", "cf-row-meta"), open, tools);
    return item;
  }

  private updateRow(item: HTMLElement, row: Submission) {
    const [task, verdict, meta] = Array.from(item.children) as HTMLElement[];
    text(task, row.index);
    text(verdict, verdictLabel(row));
    verdict.classList.add("status-label");
    verdict.dataset.tone = verdictTone(row);
    const details = ["#" + row.id, row.language];
    const test = row.label?.match(/(?:on (?:pre)?test|на (?:пре)?тесте)\s+(\d+)/i)?.[1];
    if (test) details.push("тест " + test);
    if (row.timeMs != null) details.push(row.timeMs + " мс");
    if (row.memoryKb != null) details.push(row.memoryKb + " КБ");
    text(meta, details.filter(Boolean).join(" · "));
  }

  dispose() {
    ++this.request;
    this.problem = null;
  }
}
