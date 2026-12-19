// Actual DOM focus and keyboard handlers; no browser/desktop automation.
import test from "node:test";
import assert from "node:assert/strict";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";
const dom = createDom(),
  { showDialog, normalizeSearch } =
    await frontend("ui-navigation"),
  { readableDuration } = await frontend("result-view");
const tick = () => new Promise((r) => setTimeout(r, 10));
test("command search normalizes Russian labels", () => {
  assert.equal(normalizeSearch("  Ещё  "), "еще");
});
test("dialog cancellation returns focus to a visible menu summary, not its hidden item", async () => {
  const root = document.createElement("div");
  root.innerHTML =
    "<details open><summary>Файл</summary><button>История</button></details><dialog><button>Закрыть</button></dialog>";
  document.body.append(root);
  const opener = root.querySelector("details>button"),
    menu = root.querySelector("details"),
    dialog = root.querySelector("dialog");
  try {
    opener.focus();
    showDialog(dialog);
    dialog.querySelector("button").focus();
    menu.open = false;
    dialog.close();
    await tick();
    assert.equal(document.activeElement, menu.querySelector("summary"));
  } finally {
    root.remove();
  }
});
test("dialog close respects explicit editor focus and never steals focus from another modal", async () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<input id="opener"><input id="editor"><dialog id="a"><button>A</button></dialog><dialog id="b"><button>B</button></dialog>';
  document.body.append(root);
  const opener = root.querySelector("#opener"),
    editor = root.querySelector("#editor"),
    a = root.querySelector("#a"),
    b = root.querySelector("#b");
  try {
    opener.focus();
    showDialog(a);
    a.close();
    editor.focus();
    await tick();
    assert.equal(document.activeElement, editor);
    showDialog(a);
    showDialog(b);
    b.querySelector("button").focus();
    a.close();
    await tick();
    assert.equal(document.activeElement, b.querySelector("button"));
    b.close();
  } finally {
    root.remove();
  }
});
test("duration display is readable, bounded in precision and explicit about units", () => {
  assert.equal(readableDuration(0), "0 мс");
  assert.equal(readableDuration(3.123456), "3,1 мс");
  assert.equal(readableDuration(812.818), "813 мс");
  assert.equal(readableDuration(1250), "1,25 с");
  assert.equal(readableDuration(NaN), "");
  assert.equal(readableDuration(-1), "");
});
test.after(() => dom.happyDOM.abort());
