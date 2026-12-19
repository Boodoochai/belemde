// Domain controller contracts: no DOM, browser, native windows or user profile.
import test from "node:test";
import assert from "node:assert/strict";
import { frontend } from "./compile.mjs";
const { RunController } = await frontend("run-controller"),
  { SourceFiles } = await frontend("source-files"),
  { Navigation } = await frontend("navigation"),
  model = await frontend("model");
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  for (let n = 0; n < 24; n++) await Promise.resolve();
};

test("single test scope excludes no selected case and preserves only fresh other results", async () => {
  const s = session(), a = s.tasks[0].tests[0];
  const b = {...a, id: "second", stdin: "second", enabled: false};
  s.tasks[0].tests.push(b);
  let counter = 0;
  const h = runner(s, (command, args) => command === "run_batch"
    ? args.batch.tests.map(() => ({verdict:"executed", stdout:String(++counter), stderr:""})) : null);
  await h.controller.run();
  assert.deepEqual(h.calls.find(c => c.command === "run_batch").args.batch.tests.map(t => t.id), [a.id]);
  s.tasks[0].selectedTest = b.id;
  await h.controller.run("one");
  assert.deepEqual(h.calls.filter(c => c.command === "run_batch").at(-1).args.batch.tests.map(t => t.id), [b.id]);
  assert.equal(h.controller.selected.rows.get(a.id).stdout, "1");
  assert.equal(h.controller.selected.rows.get(b.id).stdout, "2");
  s.docs[0].text = "changed";
  assert.equal(h.controller.staleReason(b), "Код изменён после запуска");
  await h.controller.run("one");
  assert.equal(h.controller.selected.rows.has(a.id), false);
  h.controller.dispose();
});

test("filtered batch event indices map to the requested tests, not disabled predecessors", async () => {
  const s = session(), a = s.tasks[0].tests[0], wait = deferred();
  a.enabled = false;
  const b = {...a, id:"second", enabled:true}; s.tasks[0].tests.push(b);
  const h = runner(s, command => command === "run_batch" ? wait.promise : null);
  const running = h.controller.run(); await flush();
  h.controller.acceptResult({id:h.controller.active.id, test:0, response:{verdict:"executed", stdout:"second", stderr:""}});
  assert.equal(h.controller.selected.rows.has(a.id), false);
  assert.equal(h.controller.selected.rows.get(b.id).stdout, "second");
  wait.resolve([]); await running; h.controller.dispose();
});

test("local task time participates in freshness independently of comparison tolerances", async () => {
  const s = session(), t = s.tasks[0].tests[0]; s.tasks[0].localLimitMs = 1700;
  const h = runner(s, command => command === "run_batch" ? [{verdict:"executed",stdout:"1",stderr:""}] : null);
  await h.controller.run();
  assert.equal(h.calls.find(c => c.command === "run_batch").args.batch.run_ms, 1700);
  s.settings.absolute_epsilon = 1;
  assert.equal(h.controller.fresh(h.controller.selected, t), true);
  s.tasks[0].localLimitMs = 1900;
  assert.equal(h.controller.staleReason(t), "Параметры запуска изменены");
  s.tasks[0].localLimitMs = 1700; t.stdin += "changed";
  assert.equal(h.controller.staleReason(t), "Ввод изменён после запуска");
  h.controller.dispose();
});
function session() {
  const s = model.initialSession();
  Object.assign(s.docs[0], {
    text: "first",
    savedText: "previous",
    path: "C:/solution.cpp",
    hash: "disk-1",
  });
  s.settings.tools.cpp = { executable: "C:/tools/g++.exe", arguments: ["-O2"] };
  s.settings.format_on_save = false;
  return s;
}
function runner(s, invoke, overrides = {}) {
  const calls = [];
  const bridge = {
    async invoke(command, args) {
      calls.push({ command, args: structuredClone(args) });
      return invoke(command, args);
    },
  };
  const controller = new RunController(bridge, {
    session: () => s,
    available: () => true,
    alive: () => true,
    prepare: () => null,
    discoverTools: async () => [],
    toolChanged() {},
    preparing() {},
    changed() {},
    selectExample(id) {
      s.tasks[0].selectedTest = id;
    },
    message() {},
    fail(error) {
      throw error;
    },
    track: (action) => action(),
    ...overrides,
  });
  return { controller, calls };
}

test("configured F5 captures source before a subsequent edit, without an artificial preparation delay", async () => {
  const s = session(),
    h = runner(s, async (command) => (command === "run_batch" ? [] : null));
  const pending = h.controller.run();
  s.docs[0].text = "typed after F5";
  await pending;
  assert.equal(
    h.calls.find((c) => c.command === "run_batch").args.batch.source,
    "first",
  );
  assert.equal(
    h.controller.fresh(h.controller.selected, s.tasks[0].tests[0]),
    false,
  );
  h.controller.dispose();
});
test("Stop during persistence preparation prevents native execution after the save finishes", async () => {
  const s = session(),
    saved = deferred(),
    h = runner(s, async () => null, { prepare: () => saved.promise });
  const pending = h.controller.run();
  assert.ok(h.controller.preparing);
  await h.controller.stop();
  saved.resolve();
  await pending;
  assert.equal(h.controller.preparing, null);
  assert.equal(h.controller.active, null);
  assert.ok(h.calls.every((c) => c.command !== "run_batch"));
  h.controller.dispose();
});
test("late native events from a completed run cannot modify the next run", async () => {
  const s = session();
  let wait;
  const h = runner(s, (command) =>
    command === "run_batch" ? wait.promise : null,
  );
  wait = deferred();
  const first = h.controller.run(),
    firstId = h.controller.active.id;
  await flush();
  wait.resolve([]);
  await first;
  wait = deferred();
  const second = h.controller.run(),
    current = h.controller.active;
  await flush();
  h.controller.acceptProgress({ id: firstId, test: 0, phase: "running" });
  h.controller.acceptResult({
    id: firstId,
    test: 0,
    response: { verdict: "passed", stdout: "stale" },
  });
  assert.equal(h.controller.active.id, current.id);
  assert.equal(h.controller.active.phase, "Компиляция…");
  assert.equal(h.controller.selected.rows.size, 0);
  wait.resolve([]);
  await second;
  h.controller.dispose();
});
test("disposing execution prevents late native results from updating the detached workspace", async () => {
  const s = session(),
    native = deferred();
  let changes = 0,
    selected = 0;
  const h = runner(
    s,
    (command) => (command === "run_batch" ? native.promise : null),
    {
      changed() {
        changes++;
      },
      selectExample() {
        selected++;
      },
    },
  );
  const pending = h.controller.run();
  await flush();
  const record = h.controller.active,
    before = changes;
  h.controller.dispose();
  h.controller.acceptProgress({ id: record.id, test: 0, phase: "running" });
  h.controller.acceptResult({
    id: record.id,
    test: 0,
    response: { verdict: "mismatch", stdout: "late" },
  });
  native.resolve([{ verdict: "mismatch", stdout: "late" }]);
  await pending;
  assert.equal(changes, before);
  assert.equal(selected, 0);
  assert.equal(record.rows.size, 0);
  assert.equal(h.controller.active, null);
});

function saver(s, write) {
  const calls = [];
  const controller = new SourceFiles(
    {
      async invoke(command, args) {
        calls.push({ command, args: structuredClone(args) });
        if (command === "save_file") return write(args);
        return null;
      },
    },
    {
      current: () => ({
        doc: s.docs[0],
        contestRoot: null,
        editing: true,
        transitioning: false,
      }),
      persist: async () => {},
      remember() {},
      changed() {},
      analyze() {},
      statusChanged() {},
      message() {},
      quiet() {},
    },
  );
  return { controller, calls };
}
test("Ctrl+S snapshots source immediately and a second Save cannot overlap a pending disk write", async () => {
  const s = session(),
    disk = deferred(),
    h = saver(s, () => disk.promise);
  const first = h.controller.save();
  s.docs[0].text = "typed after Ctrl+S";
  await h.controller.save(true);
  await flush();
  assert.equal(h.calls.filter((c) => c.command === "save_file").length, 1);
  assert.equal(
    h.calls.find((c) => c.command === "save_file").args.text,
    "first",
  );
  disk.resolve("disk-2");
  await first;
  assert.equal(s.docs[0].text, "typed after Ctrl+S");
  assert.equal(s.docs[0].savedText, "first");
  assert.equal(s.docs[0].hash, "disk-2");
  assert.equal(h.controller.pending, 0);
});
test("a failed source write releases the gate and preserves the disk identity for retry", async () => {
  const s = session();
  let fail = true;
  const h = saver(s, async () => {
    if (fail) throw Error("CONFLICT");
    return "disk-2";
  });
  await assert.rejects(h.controller.save(), /CONFLICT/);
  assert.equal(h.controller.pending, 0);
  assert.equal(s.docs[0].savedText, "previous");
  assert.equal(s.docs[0].hash, "disk-1");
  fail = false;
  await h.controller.save();
  assert.equal(
    h.calls.filter((c) => c.command === "save_file").at(-1).args.expectedHash,
    "disk-1",
  );
  assert.equal(s.docs[0].hash, "disk-2");
});

function navigation(s, invoke = async () => null, overrides = {}) {
  const context = {
    session: s,
    standalone: null,
    opened: false,
    screen: "editor",
    epoch: 0,
    dirty: false,
    running: false,
    preparing: false,
    writing: false,
    debugging: false,
  };
  const calls = [],
    transitions = [],
    commits = [];
  const controller = new Navigation(
    {
      async invoke(command, args) {
        calls.push({ command, args: structuredClone(args) });
        return invoke(command, args);
      },
    },
    {
      current: () => context,
      persist: async () => {},
      savesIdle: async () => {},
      stopAndWait: async () => {},
      formatsIdle: async () => {},
      cancelPreparation() {},
      closeDebugger() {},
      detachContest: async () => {},
      commitDraft: (next) => commits.push(next),
      transitionChanged: (inert) => transitions.push(inert),
      message() {},
      ...overrides,
    },
  );
  return { controller, context, calls, transitions, commits };
}
test("editing while a draft checkpoint is pending cancels replacement and releases navigation", async () => {
  const saved = deferred(),
    h = navigation(session(), (command) =>
      command === "checkpoint_draft" ? saved.promise : null,
    );
  const pending = h.controller.replaceDraft(async () => session());
  await flush();
  h.context.session.docs[0].text = "keep edit";
  h.context.epoch++;
  saved.resolve();
  await assert.rejects(pending, /замена отменена/);
  assert.equal(h.controller.active, false);
  assert.equal(h.transitions.at(-1), false);
  assert.equal(h.commits.length, 0);
  assert.ok(h.calls.every((c) => c.command !== "persist"));
  assert.equal(h.context.session.docs[0].text, "keep edit");
});
test("failure to release a contest rolls the persisted draft back before navigation unlocks", async () => {
  const s = session(),
    h = navigation(s, async () => null, {
      detachContest: async () => {
        throw Error("release failed");
      },
    });
  const next = session();
  next.docs[0].text = "new draft";
  await assert.rejects(
    h.controller.replaceDraft(async () => next),
    /release failed/,
  );
  const writes = h.calls.filter((c) => c.command === "persist");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].args.session.docs[0].text, "new draft");
  assert.equal(writes[1].args.session.docs[0].text, "first");
  assert.equal(h.commits.length, 0);
  assert.equal(h.controller.active, false);
});
test("source writes and active debugging prevent both kinds of navigation", async () => {
  const h = navigation(session());
  let moved = 0;
  for (const flag of ["writing", "debugging"]) {
    h.context[flag] = true;
    await h.controller.travel(async () => {
      moved++;
    });
    await h.controller.replaceDraft(async () => {
      moved++;
      return session();
    });
    h.context[flag] = false;
  }
  assert.equal(moved, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.controller.active, false);
});
