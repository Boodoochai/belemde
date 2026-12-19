import type { Bridge } from "./bridge";
import { readableError } from "./model";
import { text } from "./rendering";

export type UpdateMode = "installed" | "portable";
type Offer = { version: string; portableUrl: string | null };

export class Updates {
  private offer: Offer | null = null;
  private phase: "idle" | "checking" | "downloading" | "installing" = "idle";
  private status = "Ожидается проверка обновлений.";
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private unlisten?: () => void;

  constructor(
    private bridge: Bridge,
    private root: HTMLElement,
    private mode: UpdateMode,
    private busy: () => boolean,
    private install: (version: string) => Promise<void>,
    private notify: (message: string) => void,
  ) {
    this.root.querySelector<HTMLElement>('[data-settings-tab="updates"]')!.hidden = false;
    this.render();
  }

  start() {
    this.timer = setTimeout(() => void this.check(), 1800);
    void this.bridge.on("update-progress", (percent) => {
      if (this.phase !== "downloading" || this.disposed || !Number.isInteger(percent)) return;
      this.status = `Скачивание обновления · ${percent}%`;
      this.render();
    }).then(unlisten => {
      if (this.disposed) unlisten();
      else this.unlisten = unlisten;
    }).catch(() => {});
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.unlisten?.();
  }

  async check(applyIfAvailable = false) {
    if (this.disposed || this.phase !== "idle") return;
    clearTimeout(this.timer);
    this.phase = "checking";
    this.status = "Проверяем обновления…";
    this.render();
    let offer: Offer | null = null;
    try {
      offer = await this.bridge.invoke<Offer | null>("check_update");
      if (this.disposed) return;
      this.offer = offer;
      this.status = offer ? `Доступна версия ${offer.version}.` : "Установлена актуальная версия.";
    } catch (error) {
      if (this.disposed) return;
      this.status = "Не удалось проверить обновления.";
      if (applyIfAvailable) this.status += " " + readableError(error);
    } finally {
      this.phase = "idle";
      if (!this.disposed) {
        this.render();
        this.timer = setTimeout(() => void this.check(), 4 * 60 * 60 * 1000);
      }
    }
    if (applyIfAvailable && offer) await this.apply();
  }

  async apply() {
    const offer = this.offer;
    if (!offer || this.phase !== "idle" || this.disposed) return;
    if (this.mode === "installed" && this.busy()) {
      this.status = "Завершите запуск, отладку или текущее действие перед обновлением.";
      this.notify(this.status);
      this.render();
      return;
    }
    this.phase = "downloading";
    this.status = "Скачиваем обновление…";
    this.render();
    try {
      if (this.mode === "portable") {
        if (!offer.portableUrl) throw Error("В выпуске нет portable ZIP.");
        await this.bridge.invoke("open_location", { kind: "url", target: offer.portableUrl });
        this.status = "Ссылка на ZIP открыта в браузере.";
      } else {
        await this.bridge.invoke("download_update", { version: offer.version });
        if (this.disposed) return;
        this.phase = "installing";
        this.status = "Сохраняем сессию и запускаем обновление…";
        this.render();
        await this.install(offer.version);
      }
    } catch (error) {
      if (this.disposed) return;
      this.status = readableError(error);
      this.notify(this.status);
    } finally {
      this.phase = "idle";
      if (!this.disposed) this.render();
    }
  }

  private render() {
    text(this.root.querySelector<HTMLElement>("#update-status")!, this.status);
    const portable = this.mode === "portable";
    const entry = this.root.querySelector<HTMLButtonElement>("#header-update")!;
    entry.hidden = !this.offer;
    text(entry, this.offer ? `Доступна ${this.offer.version}` : "");
    entry.title = "Открыть настройки обновлений";
    const update = this.root.querySelector<HTMLButtonElement>("#check-update")!;
    update.disabled = this.phase !== "idle";
    update.dataset.action = this.offer ? "apply-update" : "check-update";
    const ready = this.offer ? `${portable ? "Скачать ZIP" : "Обновить до"} ${this.offer.version}`
      : portable ? "Проверить и скачать ZIP" : "Проверить и обновить";
    text(update, this.phase === "checking" ? "Проверяем…"
      : this.phase === "downloading" ? "Скачиваем…" : this.phase === "installing" ? "Обновляем…" : ready);
  }
}
