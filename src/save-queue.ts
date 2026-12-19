/** Explicit writes stay ordered; repeated timer requests share one pending save. */
export class SaveQueue {
  private tail: Promise<void> = Promise.resolve();
  private automatic: Promise<void> | undefined;
  enqueue(write: () => Promise<void>): Promise<void> {
    this.tail = this.tail.catch(() => {}).then(write);
    return this.tail;
  }
  autosave(write: () => Promise<void>): Promise<void> {
    if (this.automatic) return this.automatic;
    const pending = this.enqueue(write).finally(() => {
      if (this.automatic === pending) this.automatic = undefined;
    });
    this.automatic = pending;
    return pending;
  }
  idle() {
    return this.tail;
  }
}
