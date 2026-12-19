import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const m = await frontend("model");
const { applyPalette, syntaxColorLabels, themePresets } = await frontend("theme");
const task = (s, doc = s.docs[0]) => m.taskFor(s, doc);

test("valid initial session and missing/empty expected stay distinct", () => {
  const session = m.initialSession();
  assert.equal(m.validSession(session), true);
  const test = m.newTest(4);
  assert.equal(test.expected, null);
  assert.equal(test.has_expected, false);
  const doc = session.docs[0];
  task(session, doc).tests[0].has_expected = true;
  task(session, doc).tests[0].expected = "";
  assert.equal(m.validSession(session), true);
  task(session, doc).tests[0].has_expected = false;
  assert.equal(m.validSession(session), false);
});
test("session rejects corrupt objects, duplicate documents/tests and invalid selection", () => {
  for (const mutation of [
    (s) => s.docs.push(s.docs[0]),
    (s) => s.tasks[0].tests.push(s.tasks[0].tests[0]),
    (s) => (s.activeId = "missing"),
    (s) => (s.tasks[0].selectedTest = "missing"),
    (s) => (s.settings.output_bytes = 1.5),
    (s) => (s.settings.absolute_epsilon = Infinity),
  ]) {
    const session = m.initialSession();
    mutation(session);
    assert.equal(m.validSession(session), false);
  }
  for (const bad of [null, {}, [], { version: 2 }])
    assert.equal(m.validSession(bad), false);
});
test("fingerprint tracks execution inputs, keeps theme/font/selection independent", () => {
  const session = m.initialSession(),
    doc = session.docs[0],
    other = m.independentDocument(session, "python");
  task(session, doc).tests.push(m.newTest(1));
  const first = m.fingerprint(doc, session.settings, task(session, doc));
  session.settings.theme = "dark";
  session.settings.font_size = 17;
  task(session, doc).selectedTest = task(session, doc).tests[1].id;
  assert.equal(m.fingerprint(doc, session.settings, task(session, doc)), first);
  task(session, doc).tests[0].stdin += "0";
  assert.notEqual(
    m.fingerprint(doc, session.settings, task(session, doc)),
    first,
  );
  task(session, doc).tests[0].stdin = task(session, doc).tests[0].stdin.slice(
    0,
    -1,
  );
  doc.text += "# change";
  assert.notEqual(
    m.fingerprint(doc, session.settings, task(session, doc)),
    first,
  );
  doc.text = doc.savedText;
  session.settings.tools.cpp.arguments = ["-O0"];
  assert.notEqual(
    m.fingerprint(doc, session.settings, task(session, doc)),
    first,
  );
  assert.notEqual(
    m.fingerprint(
      session.docs[1],
      session.settings,
      task(session, session.docs[1]),
    ),
    first,
  );
});
test("argument editing roundtrips Windows paths, quotes, empty strings and literal metacharacters", () => {
  const cases = [
    [],
    ["-std=c++20", "-O0"],
    [
      "-IC:\\Folder with spaces\\",
      'say"hello',
      "",
      "O'Brien",
      "$(do-not-run);&|>",
    ],
    ["\\\\server\\a b\\", "Привет 🐍"],
  ];
  let seed = 17;
  for (let n = 0; n < 100; n++) {
    let text = "";
    for (let i = 0; i < 18; i++) {
      seed = (seed * 48271) % 2147483647;
      text += "abc \\\"'&;"[seed % 10];
    }
    cases.push([text]);
  }
  for (const args of cases)
    assert.deepEqual(m.splitArguments(m.joinArguments(args)), args);
  assert.deepEqual(m.splitArguments('-O0 -DNAME="hello world"'), [
    "-O0",
    "-DNAME=hello world",
  ]);
  assert.throws(() => m.splitArguments('-I"bad path'), /кавычка/);
});
test("all built-in palettes meet 4.5:1 contrast in both modes", () => {
  const roles = Object.keys(syntaxColorLabels);
  const luminance = (color) => {
    const c = color
      .match(/[0-9a-f]{2}/g)
      .map((x) => parseInt(x, 16) / 255)
      .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  };
  for (const preset of Object.keys(themePresets)) {
    for (const mode of ["light", "dark"]) {
      const colors = new Map();
      applyPalette({ style: { setProperty: (name, value) => colors.set(name, value) } }, { preset }, mode);
      for (const [fg, bg] of [
        ["text", "surface"],
        ["text", "selection"],
        ["muted", "surface-2"],
        ["muted", "surface-3"],
        ["on-accent", "accent"],
        ["danger", "danger-soft"],
        ["warning", "warning-soft"],
        ...roles.flatMap(role => [
          [`syntax-${role}`, "surface"],
          [`syntax-${role}`, "selection"],
        ]),
      ]) {
        const a = luminance(colors.get(`--${fg}`));
        const b = luminance(colors.get(`--${bg}`));
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        assert.ok(ratio >= 4.5, `${preset} ${mode} ${fg}/${bg}: ${ratio.toFixed(2)}`);
      }
    }
  }
});

test("code roles have distinct colors in every built-in palette", () => {
  function oklab(hex) {
    const [r, g, b] = hex.match(/[0-9a-f]{2}/g)
      .map(channel => parseInt(channel, 16) / 255)
      .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
    const l = Math.cbrt(.41222147 * r + .53633254 * g + .05144599 * b);
    const m = Math.cbrt(.21190350 * r + .68069955 * g + .10739696 * b);
    const s = Math.cbrt(.08830246 * r + .28171884 * g + .62997870 * b);
    return [
      .21045426 * l + .79361779 * m - .00407205 * s,
      1.97799850 * l - 2.42859221 * m + .45059371 * s,
      .02590404 * l + .78277177 * m - .80867577 * s,
    ];
  }
  const roles = Object.keys(syntaxColorLabels).filter(role => role !== "comment");
  const pairs = roles.flatMap((first, index) => roles.slice(index + 1).map(second => [first, second]));
  pairs.push(["text", "literal"]);
  for (const [preset, variants] of Object.entries(themePresets)) {
    for (const mode of ["light", "dark"]) {
      for (const [first, second] of pairs) {
        const a = oklab(variants[mode][first]);
        const b = oklab(variants[mode][second]);
        const distance = Math.hypot(...a.map((channel, index) => channel - b[index]));
        assert.ok(distance >= .075, `${preset} ${mode} ${first}/${second}: ${distance.toFixed(3)}`);
      }
    }
  }
});
