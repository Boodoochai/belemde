import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const m = await frontend("model"),
  t = await frontend("templates"),
  c = await frontend("contest"),
  d = await frontend("draft");
test("starter templates contain portable main/solve and valid insertion selections", () => {
  const templates = t.defaultTemplates();
  assert.ok(t.validTemplates(templates));
  assert.match(templates.cpp.text, /int main/);
  assert.equal(
    templates.python.text.slice(templates.python.anchor, templates.python.head),
    "pass",
  );
  assert.equal(templates.cpp.text[templates.cpp.anchor], "\n");
});
test("template validation accepts empty text and rejects oversized text and invalid UTF-16 positions", () => {
  assert.ok(t.validTemplate({ text: "", anchor: 0, head: 0 }));
  assert.ok(t.validTemplate({ text: "🐍", anchor: 0, head: 2 }));
  for (const bad of [
    { text: "x", anchor: -1, head: 0 },
    { text: "x", anchor: 0.5, head: 1 },
    { text: "x", anchor: 0, head: 2 },
    { text: "x".repeat(1048577), anchor: 0, head: 0 },
    null,
  ])
    assert.equal(t.validTemplate(bad), false);
  const settings = m.defaults();
  assert.ok(m.validSettings(settings));
  settings.templates = {
    cpp: { text: "", anchor: 0, head: 0 },
    python: { text: "x", anchor: 0, head: 8 },
  };
  assert.equal(m.validSettings(settings), false);
});
test("CRLF and Unicode selections are normalized without inserting marker text", () => {
  const raw = { text: "// 🐍\r\nmain\r\n", anchor: 8, head: 12 };
  const normalized = t.normalizedTemplate(raw);
  assert.equal(normalized.text, "// 🐍\nmain\n");
  assert.equal(normalized.anchor, 7);
  assert.equal(normalized.head, 11);
});
test("seeding a fresh document preserves its unsaved baseline and remembers the creation selection", () => {
  const doc = m.newDocument("python"),
    template = { text: "print(123)\n", anchor: 6, head: 9 };
  t.seedDocument(doc, template);
  assert.equal(doc.text, template.text);
  assert.equal(doc.savedText, "");
  assert.deepEqual(t.creationSelection(doc), { anchor: 6, head: 9 });
});
test("new standard files use templates, while reopening even an empty file preserves its text and selection", () => {
  const task = c.newContest("Round", "cpp").tasks[0],
    template = { text: "int main(){}\n", anchor: 11, head: 11 };
  const file = c.standardFile(task, "cpp", template);
  assert.equal(file.text, template.text);
  assert.equal(file.anchor, 11);
  file.text = "";
  file.anchor = 0;
  assert.equal(c.standardFile(task, "cpp", template), file);
  assert.equal(file.text, "");
  assert.equal(file.anchor, 0);
  assert.equal(c.addFile(task, "import.py").text, "");
});
test("fresh standalone drafts use the selected language template without modifying preferences", () => {
  const settings = m.defaults();
  settings.templates = {
    cpp: { text: "C++", anchor: 0, head: 3 },
    python: { text: "Python", anchor: 6, head: 6 },
  };
  const before = structuredClone(settings);
  const fresh = d.freshDraft(settings, "python");
  assert.equal(fresh.docs[0].text, "Python");
  assert.deepEqual(t.creationSelection(fresh.docs[0]), { anchor: 6, head: 6 });
  assert.deepEqual(settings, before);
});
test("template changes do not invalidate execution or checker identities", () => {
  const session = m.initialSession(),
    program = d.programKey(session),
    check = d.checkKey(session.tasks[0].tests[0], session.settings);
  session.settings.templates = t.defaultTemplates();
  assert.equal(d.programKey(session), program);
  assert.equal(d.checkKey(session.tasks[0].tests[0], session.settings), check);
});
