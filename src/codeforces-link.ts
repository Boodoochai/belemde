import type { Bridge } from "./bridge";
import type { CodeforcesProblem, CodeforcesRound, Submission } from "./codeforces";
import type { Language } from "./model";
import { readableError } from "./model";
import { showDialog } from "./ui-navigation";

export type HistoryProvider = "browser" | "api";
export type HistoryPage = {
  problem: CodeforcesProblem; account: string; rows: Submission[];
  page: number; nextPage: number | null; provider: HistoryProvider;
};
type Draft = { problem: CodeforcesProblem; language: Language; source: string };
export type SubmissionAttempt = {
  id: string; url: string; language: Language; account: string | null;
  submissionId: number | null; state: string; verdict: string | null; program: string | null;
  createdAt: number;
};
export type MaterialStatus = { url: string; saved: number; total: number };
export type MonitorView = "standings" | "problems" | "submissions" | "hacks" | "rating";
export type BrowserMonitorCell = {
  text: string; detail?: string; problem?: string; submission?: number; tone?: "positive" | "preliminary" | "negative" | "own";
};
export type BrowserMonitorPage = {
  view: MonitorView; page: number; contest: string; phase?: string; remainingSeconds?: number; frozen: boolean;
  columns: BrowserMonitorCell[]; rows: BrowserMonitorCell[][]; hasMore: boolean; notice?: string;
  offset?: number; totalRows?: number;
};
export type BrowserMonitorQuery = { view: MonitorView; page: number; unofficial: boolean; offset: number };
export type BrowserMonitorResult = { page: BrowserMonitorPage; account: string };
type Outcome = {
  state: "ok" | "error" | "unknown" | "manual";
  message?: string | null; account?: string | null; submissionId?: number | null;
  rows?: Submission[]; nextPage?: number | null;
  monitor?: BrowserMonitorPage;
};
type MonitorJob = {
  id?: string; round: CodeforcesRound; request: BrowserMonitorQuery; until: number;
  finish: (result: BrowserMonitorResult | Error) => void;
};
type HistoryJob = {
  problem: CodeforcesProblem; page: number; provider?: HistoryProvider;
  explicit?: boolean; due?: number;
};
type Pending = { id: string; problem: CodeforcesProblem; history?: HistoryJob; language?: Language };
type Status = {
  paired: boolean; connected: boolean; code: string | null; port: number;
  protocol?: number;
  job: { id: string; delivered: boolean; saved?: number; total?: number } | null;
  result: { id: string; outcome: Outcome } | null;
};
type Follow = { problem: CodeforcesProblem; account: string; id: number; until: number; due: number };

const PERIOD = 20_000;
const PAGE_DELAY = 2400;

export class CodeforcesLink {
  private status: Status = { paired: false, connected: false, code: null, port: 27121, job: null, result: null };
  private watched?: CodeforcesProblem;
  private pending?: Pending;
  private submissionIssue?: { url: string; text: string; uncertain: boolean };
  private queued?: { draft: Draft; until: number };
  private requested?: HistoryJob;
  private monitorJob?: MonitorJob;
  private scan?: HistoryJob;
  private scanned = new Map<string, string>();
  private browserAccount = "";
  private atcoderAccount = "";
  private importing?: { id: string; done: (outcome: Outcome) => void; progress?: (saved: number, total: number) => void };
  private refreshAt = 0;
  private following = new Map<string, Follow>();
  private publicPending = false;
  private publicAt = 0;
  private operation = false;
  private disposed = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private bridge: Bridge,
    private root: HTMLElement,
    private handle: () => string,
    private historyChanged: (result: HistoryPage) => void,
    private historyStatus: (problem: CodeforcesProblem, text: string) => void,
    private message: (text: string) => void,
    private submissionChanged: () => void = () => {},
  ) {}

  get submitting() { return !!this.queued || !!(this.pending && !this.pending.history); }
  get submissionProblem() { return this.queued?.draft.problem.url ?? (this.pending?.history ? undefined : this.pending?.problem.url); }
  lastSubmissionIssue(url: string | undefined) { return this.submissionIssue?.url === url ? this.submissionIssue : undefined; }
  private accountFor(problem: CodeforcesProblem) { return problem.site ? this.atcoderAccount : this.browserAccount; }
  account(problem: CodeforcesProblem) {
    return (this.accountFor(problem) || (problem.site || problem.group ? "" : this.handle())).toLowerCase();
  }

  importUrl(url: string, done: (outcome: Outcome) => void) {
    return this.queueImport({ kind: "import", url }, done);
  }

  materialsStatus(urls: string[]) {
    return this.bridge.invoke<{ rows: MaterialStatus[] }>("codeforces_link", {
      action: "materials-status", request: { urls },
    });
  }

  importMaterials(urls: string[], done: (outcome: Outcome) => void, progress: (saved: number, total: number) => void) {
    return this.queueImport({ kind: "materials", url: urls[0], urls }, done, progress);
  }

  private async queueImport(request: object, done: (outcome: Outcome) => void,
    progress?: (saved: number, total: number) => void) {
    if (this.operation || this.status.job || this.submitting || this.importing) throw Error("Дождитесь ответа браузера.");
    this.operation = true;
    try {
      const status = await this.invoke("queue", request);
      if (!status.job) throw Error("Импорт не поставлен в очередь.");
      this.status = status;
      this.importing = { id: status.job.id, done, progress };
    } finally {
      this.operation = false;
      this.wake(0);
    }
  }

  attempts(problem: CodeforcesProblem) {
    return this.bridge.invoke<{ rows: SubmissionAttempt[]; error: string | null }>(
      "codeforces_link", { action: "attempts", request: { scope: problem.scope } },
    );
  }

  attempt(id: string) {
    return this.bridge.invoke<SubmissionAttempt & { source: string }>(
      "codeforces_link", { action: "attempt", request: { id } },
    );
  }
  dismissAttempt(id: string) {
    return this.invoke("dismiss-attempt", { id });
  }

  private node<T extends HTMLElement = HTMLElement>(id: string): T {
    return this.root.querySelector<T>("#" + id)!;
  }
  private get dialog() { return this.node<HTMLDialogElement>("cf-link-dialog"); }

  private invoke(action: string, request?: object) {
    return this.bridge.invoke<Status>("codeforces_link", { action, request: request ?? null });
  }

  watch(problem: CodeforcesProblem | null) {
    if (problem?.scope === this.watched?.scope) {
      this.watched = problem ?? undefined;
      return;
    }
    this.watched = problem ?? undefined;
    this.scan = undefined;
    this.refreshAt = 0;
    this.wake(0);
  }

  openConnection() {
    this.render();
    showDialog(this.dialog);
    this.wake(0);
  }

  readMonitor(round: CodeforcesRound, request: BrowserMonitorQuery, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.disposed || this.monitorJob) return Promise.reject(Error("Монитор ожидает ответ браузера."));
    return new Promise<BrowserMonitorResult>((resolve, reject) => {
      const abort = () => job.finish(Error("Запрос монитора отменён."));
      const job: MonitorJob = {
        round, request, until: Date.now() + 80_000,
        finish: result => {
          signal.removeEventListener("abort", abort);
          if (this.monitorJob === job) this.monitorJob = undefined;
          if (result instanceof Error) reject(result);
          else resolve(result);
        },
      };
      this.monitorJob = job;
      signal.addEventListener("abort", abort, { once: true });
      this.wake(0);
    });
  }

  submit(draft: Draft) {
    if (this.submitting) {
      this.message("Дождитесь результата предыдущей отправки.");
      return;
    }
    this.queued = { draft, until: Date.now() + 4500 };
    this.submissionIssue = undefined;
    this.submissionChanged();
    this.historyStatus(draft.problem, "Передаём решение…");
    this.wake(0);
  }

  refresh(problem: CodeforcesProblem, page = 1, provider?: HistoryProvider) {
    if (this.pending?.problem.scope === problem.scope && this.pending.history?.page === page) return;
    if (page === 1) {
      this.scanned.delete(problem.scope);
      this.scan = undefined;
    }
    if (this.scan?.problem.scope === problem.scope && this.scan.page === page) this.scan = undefined;
    this.requested = { problem, page, provider, explicit: true };
    this.historyStatus(problem, "Обновляем посылки…");
    this.wake(0);
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.queued = undefined;
    this.monitorJob?.finish(Error("Запрос монитора отменён."));
  }

  private wake(delay?: number) {
    clearTimeout(this.timer);
    if (this.disposed || (!this.watched && !this.pending && !this.queued && !this.requested
      && !this.following.size && !this.dialog.open && !this.importing && !this.monitorJob)) return;
    const next = Math.min(
      this.watched ? this.refreshAt : Infinity,
      this.scan?.due ?? Infinity,
      ...Array.from(this.following.values(), follow => follow.due),
    );
    const interval = this.pending || this.queued || this.requested || this.dialog.open || this.importing || this.monitorJob
      ? 750 : Math.min(10_000, Math.max(750, next - Date.now()));
    this.timer = setTimeout(() => { void this.tick(); }, delay ?? interval);
  }

  private async tick() {
    if (this.disposed) return;
    if (this.operation) { this.wake(); return; }
    this.operation = true;
    const wasSubmitting = this.submitting;
    try {
      this.status = await this.invoke("status").catch(() => ({ ...this.status, connected: false }));
      if (this.disposed) return;
      const now = Date.now();
      for (const [key, follow] of this.following) if (now >= follow.until) this.following.delete(key);
      const job = this.status.job;
      if (this.importing && job?.id === this.importing.id && job.total)
        this.importing.progress?.(job.saved ?? 0, job.total);
      const result = this.status.result;
      if (this.importing && result?.id === this.importing.id) {
        const { done } = this.importing;
        this.importing = undefined;
        done(result.outcome);
      }
      if (this.pending && result?.id === this.pending.id) {
        const completed = this.pending;
        this.pending = undefined;
        this.complete(completed, result.outcome);
      }
      const monitor = this.monitorJob;
      if (monitor?.id && result?.id === monitor.id) {
        const { outcome } = result;
        const page = outcome.monitor;
        const offsetMatches = page?.view === "problems" || (page?.offset !== undefined && page.totalRows !== undefined &&
          page.offset === Math.min(monitor.request.offset, Math.max(0, page.totalRows - 1)));
        if (outcome.state === "ok" && page?.view === monitor.request.view && page.page === monitor.request.page && offsetMatches) {
          monitor.finish({ page, account: outcome.account ?? "" });
        } else {
          monitor.finish(Error(outcome.message || "Браузер не вернул страницу монитора."));
        }
      } else if (monitor && now >= monitor.until) {
        monitor.finish(Error("Браузер не ответил вовремя. Обновите монитор."));
      }
      if (this.status.job || this.pending) return;
      if (this.queued) {
        if (this.status.connected) {
          const { draft } = this.queued;
          try {
            await this.queue(draft.problem, { kind: "submit", language: draft.language,
              source: draft.source, account: this.accountFor(draft.problem) || undefined }, undefined, draft.language);
          } catch (error) {
            const text = readableError(error);
            this.submissionIssue = { url: draft.problem.url, text, uncertain: false };
            this.historyStatus(draft.problem, text);
            this.message(text);
          } finally {
            this.queued = undefined;
          }
        } else if (!this.status.paired || now >= this.queued.until) {
          const { problem } = this.queued.draft;
          this.queued = undefined;
          const text = "Для отправки подключите расширение belemde.";
          this.submissionIssue = { url: problem.url, text, uncertain: false };
          this.historyStatus(problem, text);
          this.openConnection();
        }
        return;
      }
      if (this.requested) {
        const job = this.requested;
        if (await this.readHistory(job) && this.requested === job) this.requested = undefined;
        return;
      }
      if (monitor && this.monitorJob === monitor) {
        if (monitor.id) {
          monitor.finish(Error("Запрос монитора завершён. Обновите монитор."));
        } else if (!this.status.connected) {
          monitor.finish(Error("Подключите расширение belemde и откройте Codeforces в браузере."));
        } else if ((this.status.protocol ?? 0) < 6) {
          monitor.finish(Error("Обновите расширение belemde до 1.6.0 и снова откройте монитор."));
        } else {
          const { view, page, unofficial, offset } = monitor.request;
          try {
            this.status = await this.invoke("queue", { kind: "monitor", url: monitor.round.scope, page, monitor: { view, unofficial, offset } });
            if (!this.status.job) throw Error("Запрос монитора не поставлен в очередь.");
            monitor.id = this.status.job.id;
          } catch (error) {
            monitor.finish(Error(readableError(error)));
          }
        }
        return;
      }
      const follow = [...this.following.values()].find(item => now >= item.due);
      if (follow && this.status.connected) {
        for (const item of this.following.values())
          if (item.problem.scope === follow.problem.scope) item.due = now + 6000;
        await this.readHistory({ problem: follow.problem, page: 1 }, follow.account);
      } else if (this.scan && now >= (this.scan.due ?? 0)) {
        const scan = this.scan;
        this.scan = undefined;
        if (!await this.readHistory(scan) && !this.scan) this.scan = scan;
      } else if (this.watched && now >= this.refreshAt) {
        this.refreshAt = now + PERIOD;
        await this.readHistory({ problem: this.watched, page: 1 });
      }
      if (follow && !this.status.connected) follow.due = now + 3500;
    } catch (error) {
      if (this.watched) this.historyStatus(this.watched, readableError(error));
    } finally {
      this.operation = false;
      if (!this.disposed) {
        if (this.submitting !== wasSubmitting) this.submissionChanged();
        this.render();
        this.wake();
      }
    }
  }

  private async queue(problem: CodeforcesProblem, request: object, history?: HistoryJob, language?: Language) {
    const status = await this.invoke("queue", { ...request, url: problem.url });
    if (!status.job) throw Error("Запрос не поставлен в очередь.");
    this.status = status;
    this.pending = { id: status.job.id, problem, history, language };
  }

  private async readHistory(job: HistoryJob, account?: string) {
    const { problem, page } = job;
    if (this.status.connected && job.provider !== "api") {
      try { await this.queue(problem, { kind: "history", page, account }, job); }
      catch (error) { this.historyStatus(problem, readableError(error)); }
      return true;
    }
    if (job.provider === "browser") {
      this.historyStatus(problem, "Расширение отключено. Старые посылки сохранены в списке.");
      return true;
    }
    const handle = this.handle();
    if (problem.site === "atcoder" || problem.group || !handle) {
      this.historyStatus(problem, "Подключите браузер. Для публичного раунда можно указать ник.");
      return true;
    }
    if (this.publicPending || Date.now() - this.publicAt < PAGE_DELAY) return false;
    this.publicPending = true;
    this.publicAt = Date.now();
    void this.bridge.invoke<Submission[]>("codeforces_submissions", { contest: problem.contest, handle, page })
      .then(rows => {
        if (this.disposed || (this.status.connected && job.provider !== "api") || this.handle() !== handle) return;
        this.apply({ problem, page, account: handle, rows,
          provider: "api", nextPage: rows.length >= 100 && page < 2000 ? page + 1 : null });
      })
      .catch(error => { if (!this.disposed) this.historyStatus(problem, readableError(error)); })
      .finally(() => { this.publicPending = false; this.wake(); });
    return true;
  }

  private apply(result: HistoryPage) {
    this.historyChanged(result);
    this.historyStatus(result.problem, "");
    if (result.problem.scope === this.watched?.scope) {
      if (result.page === 1) this.refreshAt = Date.now() + PERIOD;
      const key = result.provider + "/" + result.account.toLowerCase();
      if (this.scanned.get(result.problem.scope) !== key && !this.scan) {
        if (result.nextPage && result.nextPage > result.page)
          this.scan = { problem: result.problem, page: result.nextPage, provider: result.provider, due: Date.now() + PAGE_DELAY };
        else this.scanned.set(result.problem.scope, key);
      }
    }
    if (result.provider === "browser") for (const [key, follow] of this.following) {
      if (follow.problem.scope !== result.problem.scope || follow.account.toLowerCase() !== result.account.toLowerCase()) continue;
      const row = result.rows.find(item => item.id === follow.id);
      if (row?.verdict && !["TESTING", "SUBMITTED", "PRETESTS_PASSED"].includes(row.verdict) &&
          !(row.verdict === "OK" && row.testset === "PRETESTS")) this.following.delete(key);
    }
  }

  private complete(request: Pending, outcome: Outcome) {
    if (outcome.account) {
      if (request.problem.site === "atcoder") this.atcoderAccount = outcome.account;
      else this.browserAccount = outcome.account;
    }
    if (outcome.account && (outcome.state === "ok" || outcome.state === "unknown")) {
      const rows = [...(outcome.rows ?? [])];
      const id = !request.history && outcome.state === "ok" ? outcome.submissionId : null;
      if (id && !rows.some(row => row.id === id))
        rows.push({ id, index: request.problem.index, verdict: "TESTING", language: request.language === "cpp" ? "C++" : "Python" });
      if (outcome.rows || id)
        this.apply({ problem: request.problem, account: outcome.account, rows,
          provider: "browser", page: request.history?.page ?? 1, nextPage: outcome.nextPage ?? null });
    }
    if (request.history) {
      if (outcome.state !== "ok") {
        this.historyStatus(request.problem, outcome.message ?? "История Codeforces недоступна.");
        if (!request.problem.site && !request.problem.group && this.handle() && request.history.page === 1)
          this.requested ??= { ...request.history, provider: "api" };
      }
      return;
    }
    if (outcome.state === "ok" && outcome.account && outcome.submissionId) {
      const key = JSON.stringify([request.problem.scope, outcome.account.toLowerCase(), outcome.submissionId]);
      this.following.set(key, { id: outcome.submissionId, account: outcome.account,
        problem: request.problem, due: Date.now() + 3000, until: Date.now() + 8 * 60_000 });
      this.message("Посылка #" + outcome.submissionId + " отправлена.");
    } else {
      const message = outcome.message ?? "Codeforces не подтвердил результат отправки.";
      this.submissionIssue = { url: request.problem.url, text: message, uncertain: outcome.state === "unknown" };
      this.historyStatus(request.problem, message);
      this.message(message);
      if (outcome.state === "unknown") this.requested ??= { problem: request.problem, page: 1 };
    }
  }

  private render() {
    const connection = this.node("cf-link-state");
    connection.dataset.tone = this.status.connected && (this.status.protocol ?? 0) >= 6 ? "success" : "warning";
    connection.textContent = this.status.connected
      ? [(this.status.protocol ?? 0) < 6 ? "Для монитора обновите расширение до 1.6.0" : "Фоновая связь работает", "Codeforces: " + (this.browserAccount || "проверьте вход"),
        "AtCoder: " + (this.atcoderAccount || "проверьте вход")].join(" · ")
      : this.status.paired ? "Ждём фоновый канал расширения" : "Подключите расширение 1.6.0";
    this.node("cf-link-port").textContent = String(this.status.port);
    const code = this.node<HTMLInputElement>("cf-link-code");
    this.node("cf-link-code-wrap").hidden = !this.status.code;
    if (code.value !== (this.status.code ?? "")) code.value = this.status.code ?? "";
    this.node<HTMLButtonElement>("cf-link-pair").disabled = !!this.status.job;
    this.node<HTMLButtonElement>("cf-link-forget").disabled = !!this.status.job;
    this.node("cf-link-forget").hidden = !this.status.paired;
  }

  async action(action: string) {
    if (action === "close") { this.dialog.close(); return; }
    if (this.operation || this.disposed || !["pair", "forget"].includes(action)) return;
    this.operation = true;
    try {
      this.status = await this.invoke(action);
      this.node("cf-link-notice").textContent = "";
      if (action === "forget") {
        this.browserAccount = "";
        this.atcoderAccount = "";
        this.following.clear();
        this.scan = undefined;
      }
    } catch (error) {
      this.node("cf-link-notice").textContent = readableError(error);
    } finally {
      this.operation = false;
      this.render();
      this.wake(0);
    }
  }
}
