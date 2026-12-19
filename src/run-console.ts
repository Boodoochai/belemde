import type { Bridge } from "./bridge";
import { icon } from "./icons";
import { readableError, verdicts } from "./model";
import { attribute, text } from "./rendering";
import type { LabState } from "./workbench";

type Mode = "field" | "live";
type Draft = { input: string; mode: Mode; sent: string; closed?: string; error: string };
type Target = { context: string; file: string | undefined; live: boolean; example: string };
const statusLabels: Record<string, string> = {
  executed: "Завершено", cancelled: "Остановлено", budget: "Лимит времени", input_limit: "Лимит ввода", error: "Ошибка запуска",
};
type Host = {
  target(): Target;
  state(): LabState | undefined;
  busy(): boolean;
  start(input?: string): Promise<void>;
  stop(): Promise<void>;
};

export const runConsoleMarkup = `
<section id="run-console" class="run-console" aria-label="Запуск программы" hidden>
 <header class="console-bar">
  <div class="console-target"><strong id="console-file"></strong><p id="console-status" role="status"></p></div>
  <button class="run-button" type="button" id="console-start"><span id="console-start-icon">${icon("play", 16)}</span><span id="console-start-label">Запустить</span></button>
 </header>
 <div class="pane-tabs console-modes" role="group" aria-label="Режим ввода">
  <button type="button" data-console-mode="field" aria-pressed="true">Из поля</button>
  <button type="button" data-console-mode="live" aria-pressed="false">Во время работы</button>
 </div>
 <p class="inline-error" id="console-error" role="alert" hidden></p>
 <div class="console-fields">
  <section class="console-field console-input">
   <div class="console-field-head"><label for="console-stdin">Ввод</label><button type="button" class="text-button" id="console-example">Из теста</button></div>
   <textarea id="console-stdin" spellcheck="false" maxlength="1048576" aria-describedby="console-input-hint"></textarea>
   <div class="console-input-actions" id="console-input-actions" hidden>
    <button type="button" class="quiet-button" id="console-send" title="Отправить · Ctrl+Enter">Отправить</button>
    <button type="button" class="text-button" id="console-eof" title="Закрыть стандартный ввод программы (EOF)">Закрыть ввод</button>
   </div>
   <p class="field-help" id="console-input-hint"></p>
   <details id="console-sent" hidden><summary>Отправленный ввод</summary><pre id="console-sent-text" class="raw-log"></pre></details>
  </section>
  <section class="console-field console-output">
   <div class="console-field-head"><label for="console-stdout">Вывод</label><span id="console-output-file" hidden></span></div>
   <textarea id="console-stdout" readonly spellcheck="false" placeholder="Здесь появится вывод программы"></textarea>
  </section>
 </div>
</section>`;

export class RunConsole {
  private drafts = new Map<string, Draft>();
  private context?: string;
  private writing?: string;
  private outputId?: string;

  constructor(readonly element: HTMLElement, private bridge: Bridge, private host: Host) {
    for (const mode of ["field", "live"] as const)
      this.modeButton(mode).onclick = () => this.setMode(mode);
    this.node<HTMLButtonElement>("start").onclick = () => this.perform(() => this.startOrStop());
    this.node<HTMLButtonElement>("send").onclick = () => this.perform(() => this.write(false));
    this.node<HTMLButtonElement>("eof").onclick = () => this.perform(() => this.write(true));
    this.input.oninput = () => { this.draft().input = this.input.value; };
    this.node<HTMLButtonElement>("example").onclick = () => {
      if (this.input.readOnly) return;
      this.input.value = this.draft().input = this.host.target().example;
      this.input.focus();
    };
  }

  private node<T extends HTMLElement = HTMLElement>(name: string) {
    return this.element.querySelector<T>(`#console-${name}`)!;
  }

  private modeButton(mode: Mode) {
    return this.element.querySelector<HTMLButtonElement>(`[data-console-mode="${mode}"]`)!;
  }

  private get input() { return this.node<HTMLTextAreaElement>("stdin"); }

  private draft(target = this.host.target()): Draft {
    let draft = this.drafts.get(target.context);
    if (!draft) {
      draft = { input: "", mode: target.live ? "live" : "field", sent: "", error: "" };
      if (this.drafts.size >= 12) this.drafts.delete(this.drafts.keys().next().value!);
      this.drafts.set(target.context, draft);
    }
    return draft;
  }

  private run(target = this.host.target()) {
    const state = this.host.state();
    return state?.spec?.context === target.context ? state : undefined;
  }

  setMode(mode: Mode) {
    if (this.run()?.active) return;
    const draft = this.draft();
    draft.mode = mode;
    draft.error = "";
    this.render();
  }

  handleKey(event: KeyboardEvent, target: HTMLElement | null) {
    if (target !== this.input || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key !== "Enter") return false;
    event.preventDefault();
    event.stopPropagation();
    if (this.draft().mode === "live") {
      if (this.run()?.active) this.perform(() => this.write(false));
    } else if (!this.node<HTMLButtonElement>("start").disabled && !this.run()?.active) {
      this.perform(() => this.startOrStop());
    }
    return true;
  }

  private perform(action: () => Promise<void>) {
    const draft = this.draft();
    draft.error = "";
    void action().catch(error => {
      draft.error = readableError(error);
      this.render();
    });
  }

  private async startOrStop() {
    const target = this.host.target(), draft = this.draft(target);
    if (this.run(target)?.active) { await this.host.stop(); return; }
    if (this.host.busy() || !target.file) return;
    draft.input = this.input.value;
    if (draft.mode === "field" && new TextEncoder().encode(draft.input).length > 1048576)
      throw Error("В поле ввода можно передать до 1 МиБ.");
    draft.sent = "";
    if (draft.mode === "live") this.input.focus();
    await this.host.start(draft.mode === "field" ? draft.input : undefined);
  }

  private canWrite(run: LabState | undefined, draft: Draft) {
    return !!run?.active && !!run.id && !!run.progress?.ready && !run.spec?.inputFromField &&
      draft.closed !== run.id && this.writing !== run.id;
  }

  private async write(eof: boolean) {
    const target = this.host.target(), draft = this.draft(target), run = this.run(target);
    if (!this.canWrite(run, draft)) return;
    const id = run!.id!, original = this.input.value;
    draft.input = original;
    const line = original.endsWith("\n") ? original : original + "\n";
    this.writing = id;
    this.render();
    try {
      await this.bridge.invoke("workbench", { action: eof ? "eof" : "input", id, ...(eof ? {} : { text: line }) });
      if (this.host.state()?.id !== id) return;
      if (eof) draft.closed = id;
      else {
        draft.sent = (draft.sent + line).slice(-65536);
        if (draft.input === original && (this.context !== target.context || this.input.value === original)) {
          draft.input = "";
          if (this.context === target.context) this.input.value = "";
        }
      }
    } finally {
      if (this.writing === id) this.writing = undefined;
      this.render();
    }
  }

  render() {
    const target = this.host.target(), draft = this.draft(target), run = this.run(target);
    if (this.context !== target.context) {
      this.context = target.context;
      this.input.value = draft.input;
      this.node<HTMLDetailsElement>("sent").open = false;
    }
    const active = !!run?.active, result = run?.result;
    const live = active ? !run?.spec?.inputFromField : draft.mode === "live";
    this.element.dataset.mode = live ? "live" : "field";
    const ready = this.canWrite(run, draft);
    for (const mode of ["field", "live"] as const) {
      const button = this.modeButton(mode);
      button.disabled = active;
      attribute(button, "aria-pressed", live === (mode === "live"));
    }
    const start = this.node<HTMLButtonElement>("start"), startIcon = this.node("start-icon");
    start.disabled = !active && (this.host.busy() || !target.file);
    start.classList.toggle("is-stop", active);
    const iconName = active ? "stop" : "play";
    if (startIcon.dataset.icon !== iconName) {
      startIcon.dataset.icon = iconName;
      startIcon.innerHTML = icon(iconName, 16);
    }
    text(this.node("start-label"), active ? "Остановить" : "Запустить");
    const file = this.node("file"), status = this.node("status");
    text(file, active ? run?.spec?.solution.name ?? target.file ?? "" : target.file ?? "Откройте файл решения");
    file.title = file.textContent ?? "";
    const verdict: string = result?.verdict ?? result?.status ?? "";
    status.dataset.tone = active ? "warning" : verdict === "executed" ? "success"
      : verdict && verdict !== "cancelled" ? "danger" : "neutral";
    text(status, active ? run?.progress?.phase ?? "Подготовка…"
      : verdict === "runtime_error" && Number.isInteger(result?.exitCode) ? `Код выхода ${result?.exitCode}`
        : statusLabels[verdict] ?? verdicts[verdict]?.text ?? verdict);
    const issue = this.node("error");
    text(issue, draft.error || (result?.status === "error" ? result.error : "") || run?.storageError || "");
    issue.hidden = !issue.textContent;
    this.input.readOnly = active && (!live || draft.closed === run?.id);
    this.input.placeholder = live ? "Введите строку или несколько строк" : "Данные для стандартного ввода";
    this.node<HTMLButtonElement>("example").disabled = this.input.readOnly;
    this.node("input-actions").hidden = !active || !live;
    this.node<HTMLButtonElement>("send").disabled = !ready;
    this.node<HTMLButtonElement>("eof").disabled = !ready;
    text(this.node("input-hint"), live
      ? active ? this.input.readOnly ? "Программа больше не принимает ввод." : "Ctrl+Enter отправляет ввод. Enter добавляет строку."
        : "Можно вводить данные после запуска. Лимит включает ожидание ввода."
      : "При запуске поле целиком передаётся программе, затем ввод закрывается.");
    this.node("sent").hidden = !draft.sent;
    text(this.node("sent-text"), draft.sent);
    const outputFile = this.node("output-file"), name = run?.spec?.solution.name;
    outputFile.hidden = !result || !name || name === target.file;
    text(outputFile, name ?? "");
    outputFile.title = name ?? "";
    const output = this.node<HTMLTextAreaElement>("stdout"), stream = active ? run?.progress : result;
    const value = [stream?.stdout, stream?.stderr ? `[stderr]\n${stream.stderr}` : ""].filter(Boolean).join("\n");
    if (output.value !== value) {
      const follow = this.outputId !== run?.id || output.scrollHeight - output.clientHeight - output.scrollTop < 24;
      const top = output.scrollTop, start = output.selectionStart, end = output.selectionEnd;
      output.value = value;
      if (!follow) output.setSelectionRange(start, end);
      output.scrollTop = follow ? output.scrollHeight : top;
    }
    this.outputId = run?.id;
  }
}
