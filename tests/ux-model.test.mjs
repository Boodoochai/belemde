import test from "node:test";
import assert from "node:assert/strict";
import {frontend} from "./compile.mjs";
const {testSummary} = await frontend("test-status");
const {commandSearch, availableCommand} = await frontend("commands");
const model = await frontend("model");
test("batch summary distinguishes unchecked, excluded and stale results and reports a build failure once", () => {
  const summary = testSummary(["passed", "executed", "stale", "mismatch", "excluded"]);
  for (const part of ["Совпадений 1", "Без проверки 1", "До изменений 1", "Расхождений 1", "Исключено 1"]) assert.ok(summary.includes(part));
  assert.equal(testSummary(["compile_error", "excluded", "not_run"]), "Ошибка компиляции · тесты не выполнены");
  assert.equal(testSummary(["passed", "compile_error"]), "Совпадений 1 · Ошибок 1");
});
test("new preferences survive validation and malformed persisted preferences are rejected", () => {
  const s = model.initialSession();
  Object.assign(s.settings,{ui_scale:125,panel_width:480,recent_files:["C:/work/solution.cpp"]});
  s.tasks[0].localLimitMs = 1250;
  assert.ok(model.restoreSession(s));
  for (const [name,value] of [["ui_scale",99],["panel_width",1],["recent_files",["relative.cpp"]]]) {
    const broken = structuredClone(s); broken.settings[name] = value;
    assert.equal(model.restoreSession(broken),null,name);
  }
  const broken = structuredClone(s); broken.tasks[0].localLimitMs = -1;
  assert.equal(model.restoreSession(broken),null);
});
test("palette aliases include common terms and disabled actions have a readable reason", () => {
  assert.match(commandSearch("live","Живая консоль"), /терминал/);
  assert.match(commandSearch("history","История"), /восстановить/);
  assert.match(availableCommand("recent",{editing:true,busy:true}).reason, /Дождитесь/);
});
