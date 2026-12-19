import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const { SaveQueue } = await frontend("save-queue");
test("autosave coalesces timer requests while explicit writes retain order and current snapshots", async () => {
  const q = new SaveQueue(),
    calls = [];
  let release,
    text = "old";
  const first = q.autosave(async () => {
    calls.push(text);
    await new Promise((r) => (release = r));
  });
  const again = q.autosave(async () => calls.push("duplicate"));
  assert.equal(first, again);
  await Promise.resolve();
  await Promise.resolve();
  text = "new";
  const next = q.enqueue(async () => {
    calls.push(text);
  });
  release();
  await next;
  await first;
  assert.deepEqual(calls, ["old", "new"]);
});
test("a failed save does not poison later explicit or automatic writes", async () => {
  const q = new SaveQueue();
  await assert.rejects(
    q.autosave(async () => {
      throw Error("disk");
    }),
    /disk/,
  );
  let n = 0;
  await q.enqueue(async () => {
    n++;
  });
  await q.autosave(async () => {
    n++;
  });
  await q.idle();
  assert.equal(n, 2);
});
