import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createDom } from "./dom.mjs";
import { frontend } from "./compile.mjs";

const { codeforcesProblem, codeforcesRound, renderCodeforcesStatement } = await frontend("codeforces");

test("browser monitor reads Gym standings and group feeds with the existing session", async () => {
  const dom = createDom();
  try {
    const files = ["codeforces-monitor.js", "codeforces-exchange.js"];
    const sources = await Promise.all(files.map(file => readFile(new URL("../browser-extension/" + file, import.meta.url), "utf8")));
    const gym = "/gym/100001", group = "/group/Team42/contest/456";
    const start = '<title>Practice Round - Codeforces</title><div id="header"><a href="/profile/Tester">Tester</a></div>';
    const table = '<div id="pageContent"><div class="contest-state"><div class="contest-state-phase">Running</div><span class="countdown">01:02:03</span></div>' +
      '<div class="notice">Standings are frozen</div><table class="standings"><tr><th>#</th><th>Who</th><th>=</th><th>Penalty</th>' +
      '<th><a href="' + gym + '/problem/A" title="Example">A</a></th><th><a href="' + gym + '/problem/B">B</a></th></tr>' +
      '<tr><td>1</td><td><a href="/profile/Tester">Tester</a></td><td>2</td><td>17</td><td class="cell-passed-system-test"><div>+1</div><div>00:17</div></td><td>+</td></tr>' +
      '<tr><td colspan="4"><div>Accepted</div><div>Tried</div></td><td><div>56</div><div>65</div></td><td>31 / 48</td></tr></table></div>';
    const listings = {
      [gym + "/standings"]: table + '<div class="pagination"><span class="page-index active">1</span><a href="' + gym + '/standings/page/2?showUnofficial=true">2</a></div>',
      [gym + "/standings/page/2"]: table + '<div class="pagination"><span class="page-index active">2</span><a href="' + gym + '/standings/page/1">1</a></div>',
      [group + "/status"]: '<table class="status-frame-datatable"><tr><th>#</th><th>Who</th><th>Problem</th><th>Verdict</th></tr>' +
        '<tr data-submission-id="704"><td>704</td><td>someone</td><td><a href="' + group + '/problem/A">A. Example</a></td><td>Pretests passed</td></tr></table>',
      [group + "/hacks"]: '<table><tr><th>#</th><th>Hacker</th><th>Defender</th><th>Verdict</th><th>Test</th></tr>' +
        '<tr><td>5</td><td>Alice</td><td>Bob</td><td>Successful</td><td>raw test data</td></tr></table>',
      [group + "/ratings"]: '<table><tr><th>#</th><th>Who</th><th>Δ</th><th>Rating</th></tr>' +
        '<tr><td>1</td><td>Tester</td><td>+10</td><td>1510</td></tr></table>',
    };
    let redirect, status = 200;
    const calls = [];
    const exchange = runInNewContext(sources.join("\n") + "\ncodeforcesExchange", {
      document, URL, TextEncoder, AbortSignal,
      fetch: async (address, options) => {
        const url = new URL(address);
        assert.equal(url.origin, "https://codeforces.com");
        assert.equal(options.credentials, "include");
        assert.equal(options.method ?? "GET", "GET");
        calls.push(url.pathname + url.search);
        return { ok: status === 200, status, url: new URL(redirect ?? url.href, url).href,
          headers: new Headers(), text: async () => start + (listings[url.pathname] ?? "") };
      },
    });
    const read = async (scope, view, page = 1, unofficial = false, offset) =>
      JSON.parse(JSON.stringify(await exchange({ kind: "monitor", url: "https://codeforces.com" + scope, page, monitor: { view, unofficial, offset } })));
    const board = await read(gym, "standings", 1, true);
    assert.equal(board.account, "Tester");
    assert.equal(board.monitor.contest, "Practice Round");
    assert.equal(board.monitor.remainingSeconds, 3723);
    assert.equal(board.monitor.frozen, true);
    assert.equal(board.monitor.hasMore, true);
    assert.equal(board.monitor.rows.length, 1);
    assert.equal(board.monitor.rows[0][1].tone, "own");
    assert.equal(board.monitor.rows[0][4].tone, "positive");
    assert.equal((await read(gym, "standings", 2, true)).monitor.hasMore, false);
    assert.deepEqual(calls, [gym + "/standings?showUnofficial=true", gym + "/standings/page/2?showUnofficial=true"]);
    const problems = await read(gym, "problems");
    assert.deepEqual(problems.monitor.rows.map(row => row.map(cell => cell.text)), [["A", "56", "65"], ["B", "31", "48"]]);
    assert.equal(problems.monitor.hasMore, false);
    const statusFeed = await read(group, "submissions");
    assert.equal(statusFeed.monitor.rows[0][0].submission, 704);
    assert.equal(statusFeed.monitor.rows[0][2].problem, "A");
    assert.equal(statusFeed.monitor.rows[0][3].tone, "preliminary");
    assert.equal((await read(group, "hacks")).monitor.rows[0].some(cell => cell.text === "raw test data"), false);
    assert.equal((await read(group, "rating")).monitor.rows[0].at(-1).text, "1510");
    const longTable = table.replace('<tr><td colspan="4">', Array.from({ length: 254 }, (_, index) =>
      `<tr><td>${index + 2}</td><td>Player ${index + 2}</td><td>0</td><td>0</td><td>−1</td><td>—</td></tr>`
    ).join("") + '<tr><td colspan="4">');
    listings[gym + "/standings"] = longTable;
    const ranks = [];
    for (let offset = 0; offset < 255; ) {
      const segment = (await read(gym, "standings", 1, false, offset)).monitor;
      assert.equal(segment.offset, offset);
      assert.equal(segment.totalRows, 255);
      assert.equal(segment.hasMore, false);
      assert.ok(segment.rows.length > 0 && segment.rows.length <= 50);
      assert.equal(segment.rows.at(-1)[4].tone, "negative");
      ranks.push(...segment.rows.map(row => Number(row[0].text)));
      offset += segment.rows.length;
    }
    assert.deepEqual(ranks, Array.from({ length: 255 }, (_, index) => index + 1));
    status = 403;
    assert.match((await read(group, "standings")).message, /HTTP 403/);
    status = 200;
    redirect = "/enter";
    assert.match((await read(group, "standings")).message, /Войдите/);
    redirect = "/contest/999/standings";
    assert.equal((await read(group, "standings")).state, "error");
  } finally {
    await dom.happyDOM.abort();
    dom.close();
  }
});

test("offscreen submission uses browser cookies, chooses the language and finds the verdict after one POST", async () => {
  const dom = createDom();
  try {
    const source = await readFile(new URL("../browser-extension/codeforces-exchange.js", import.meta.url), "utf8");
    const scope = "/group/Club/contest/42";
    const url = "https://codeforces.com" + scope + "/problem/B";
    const header = '<div id="header"><a href="/profile/Tester">Tester</a></div>';
    const form = header + '<form method="post" action="' + scope + '/submit"><input name="csrf_token" value="form-token"><select name="submittedProblemIndex"><option>A</option><option>B</option></select><select name="programTypeId"><option value="91">GNU C++23</option><option value="31">Python 3</option><option value="0" disabled>Python</option></select><textarea name="source"></textarea><input type="submit" name="action" value="submit"></form>';
    const table = (id, verdict) => header + '<table class="status-frame-datatable"><tr data-submission-id="' + id + '"><td>' + id + '</td><td>now</td><td>Tester</td><td><a href="' + scope + '/problem/B">B</a></td><td>Python 3</td><td class="status-verdict-cell"><span>' + verdict + '</span></td><td>32 ms</td><td>1 024 KB</td></tr></table>';
    const posts = [];
    let interrupt = false, submitted = false;
    const exchange = runInNewContext(source + "\ncodeforcesExchange", {
      document, URL, URLSearchParams, TextEncoder, AbortSignal, FormData: dom.FormData,
      fetch: async (address, options) => {
        const target = new URL(address, "https://codeforces.com");
        let html = form;
        if (options.method === "POST") {
          posts.push({ target: target.pathname, values: Object.fromEntries(options.body), options });
          if (interrupt) throw Error("network lost");
          submitted = true;
          return { type: "opaqueredirect" };
        } else if (target.pathname.endsWith("/my")) {
          html = (submitted ? table(102, "Pretests passed") : table(101, "Accepted")) +
            '<div class="pagination"><a href="' + scope + '/my/page/2">2</a></div>';
        } else if (target.pathname.endsWith("/my/page/2")) html = table(100, "Accepted");
        return { ok: true, url: target.href, redirected: false, headers: new Headers(), text: async () => html };
      },
    });
    const prepared = await exchange({ kind: "prepare", url, language: "python" });
    assert.equal(prepared.account, "Tester");
    assert.deepEqual(JSON.parse(JSON.stringify(prepared.languages)), [{ id: "31", label: "Python 3" }]);
    assert.equal(posts.length, 0);
    const input = { kind: "submit", url, language: "python", source: "print('🐍')\n" };
    const changedAccount = await exchange({ ...input, account: "SomeoneElse" });
    assert.equal(changedAccount.state, "error");
    assert.equal(posts.length, 0);
    const sent = await exchange({ ...input, account: "Tester" });
    assert.equal(posts.length, 1);
    assert.equal(posts[0].target, scope + "/submit");
    assert.equal(posts[0].options.credentials, "include");
    assert.equal(posts[0].options.redirect, "manual");
    assert.equal(posts[0].values.programTypeId, "31");
    assert.equal(posts[0].values.source, input.source);
    assert.equal(posts[0].values.csrf_token, "form-token");
    assert.equal(posts[0].values.submittedProblemIndex, "B");
    assert.equal(sent.submissionId, 102);
    assert.equal(sent.rows[0].verdict, "PRETESTS_PASSED");
    assert.equal(sent.rows[0].memoryKb, 1024);
    assert.equal(sent.nextPage, 2);
    const history = await exchange({ kind: "history", url, account: "Tester", page: 2 });
    assert.equal(history.rows[0].id, 100);
    assert.equal(history.rows[0].verdict, "OK");
    assert.equal(history.nextPage, null);
    interrupt = true;
    assert.equal((await exchange({ ...input, account: "Tester" })).state, "unknown");
    assert.equal(posts.length, 2);
  } finally {
    await dom.happyDOM.abort();
    dom.close();
  }
});

test("the paired worker resumes its offscreen relay at startup with no browser tabs", async () => {
  const background = await readFile(new URL("../browser-extension/background.js", import.meta.url), "utf8");
  const offscreen = await readFile(new URL("../browser-extension/offscreen.js", import.meta.url), "utf8");
  const id = "belemde";
  const getURL = path => "chrome-extension://" + id + "/" + path;
  const connection = { token: "a".repeat(64), port: 27121 };
  let start, onMessage, create, finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const job = { id: "b".repeat(32), request: { kind: "submit", url: "https://codeforces.com/contest/42/problem/A", source: "print(5)" } };
  let next = 0;
  runInNewContext(offscreen, {
    AbortController, setTimeout, validConnection: value => value?.token === connection.token,
    localRelay: async (port, action, body) => {
      assert.equal(port, connection.port);
      assert.equal(body.token, connection.token);
      if (action === "next") {
        assert.equal(body.protocol, 6);
        if (++next === 1) return { job };
        return new Promise(() => {});
      }
      assert.equal(body.id, job.id);
      assert.equal(body.outcome.submissionId, 700);
      finish();
    },
    codeforcesExchange: async request => {
      assert.equal(request.source, "print(5)");
      return { state: "ok", submissionId: 700 };
    },
    chrome: { runtime: { id, getURL, onMessage: { addListener: listener => { onMessage = listener; } } } },
  });
  const hook = { addListener() {} };
  runInNewContext(background, {
    importScripts() {}, validConnection: value => value === connection,
    chrome: {
      runtime: { id, getURL, onStartup: { addListener: listener => { start = listener; } },
        onInstalled: hook, onMessage: hook, getContexts: async () => [],
        sendMessage: async message => onMessage(message, { id, url: getURL("background.js") }, () => {}) },
      storage: { local: { get: async () => ({ codeforcesConnection: connection }) }, onChanged: hook },
      alarms: { get: async () => null, create: async () => {}, onAlarm: hook },
      offscreen: { createDocument: async options => { create = options; } },
    },
  });
  start();
  await finished;
  assert.equal(create.url, "offscreen.html");
  assert.equal(create.reasons[0], "DOM_PARSER");
});

test("Codeforces task links select the correct contest, Gym and group submission form", () => {
  assert.equal(codeforcesProblem("https://codeforces.com/problemset/problem/42/A").submit,
    "https://codeforces.com/contest/42/submit?submittedProblemIndex=A");
  assert.equal(codeforcesProblem("https://codeforces.com/gym/12345/problem/B1").index, "B1");
  assert.equal(codeforcesProblem("https://codeforces.com/group/Test123/contest/42/problem/C").submit,
    "https://codeforces.com/group/Test123/contest/42/submit?submittedProblemIndex=C");
  for (const url of ["https://codeforces.com.evil.test/contest/42/problem/A", "https://codeforces.com/contest/0/problem/A", "https://codeforces.com:1234/contest/42/problem/A", "https://codeforces.com/contest/42/problem/%2F"])
    assert.equal(codeforcesProblem(url), null);
});

test("monitor accepts links to a round, problem, or section and keeps the group scope", () => {
  const scope = "https://codeforces.com/group/Team42/contest/123";
  for (const url of [scope, scope + "/standings/page/2?showUnofficial=true", scope + "/status", scope + "/problem/A"])
    assert.deepEqual(codeforcesRound(url), { scope, contest: "123", group: true });
  assert.equal(codeforcesRound("https://codeforces.com/gym/100001/ratings").contest, "100001");
  assert.equal(codeforcesRound("https://codeforces.com/problemset/problem/42/A").scope, "https://codeforces.com/contest/42");
  for (const url of [scope + "/submit", "https://example.com/gym/12", "https://codeforces.com/contest/0", "https://atcoder.jp/contests/abc001/tasks/abc001_a"])
    assert.equal(codeforcesRound(url), null);
});

test("AtCoder import renders one language and sends the task list before its examples", async () => {
  const dom = createDom();
  try {
    const figures = await readFile(new URL("../browser-extension/figures.js", import.meta.url), "utf8");
    const script = figures + "\n" + await readFile(new URL("../browser-extension/judge-import.js", import.meta.url), "utf8");
    const posts = [];
    const base = "https://atcoder.jp/contests/abc400";
    const source = base + "/tasks/abc400_a";
    const taskList = '<table><tbody><tr><td><a href="/contests/abc400/tasks/abc400_a">A</a></td><td><a href="/contests/abc400/tasks/abc400_a">ABC400 Party</a></td></tr></tbody></table>';
    const task = '<main id="main-container"><span class="h2">A - ABC400 Party</span><p>Time Limit: 2 sec / Memory Limit: 1024 MiB</p><div id="task-statement"><span class="lang-ja"><section><h3>入力例 1</h3><pre>99</pre></section></span><span class="lang-en"><section><h3>Sample Input 1</h3><pre>10</pre></section><section><h3>Sample Output 1</h3><pre>40</pre></section></span></div></main>';
    const run = runInNewContext(script + "\njudgeImport", {
      document, URL, crypto, AbortSignal, Blob, TextEncoder,
      fetch: async (url, options) => {
        if (url === base + "/tasks") return new Response(taskList);
        if (url === source) return new Response(task);
        assert.equal(url, "http://127.0.0.1:27121/");
        posts.push(JSON.parse(options.body).problems[0]);
        return Response.json({ status: "accepted" });
      },
    });
    const result = await run({ url: base + "/tasks" }, 27121, new AbortController().signal);
    assert.equal(result.state, "ok");
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[0].tests, []);
    assert.deepEqual(posts[1].tests, [{ input: "10", output: "40" }]);
    assert.equal(posts[1].timeLimit, 2000);
    assert.equal(posts[1].memoryLimit, 1024);
    assert.match(posts[1].statement.html, /section-title/);
    assert.equal(codeforcesProblem(source).submit, base + "/submit?taskScreenName=abc400_a");
  } finally {
    await dom.happyDOM.abort();
    dom.close();
  }
});

test("bulk download saves both judges independently and reuses shared and cached illustrations", async () => {
  const dom = createDom();
  try {
    const code = await readFile(new URL("../browser-extension/figures.js", import.meta.url), "utf8");
    const script = code + "\n" + await readFile(new URL("../browser-extension/judge-import.js", import.meta.url), "utf8");
    const cf = "https://codeforces.com/contest/42/problem/A";
    const at = "https://atcoder.jp/contests/abc400/tasks/abc400_a";
    const locked = "https://codeforces.com/contest/42/problem/B";
    const shared = "https://espresso.codeforces.com/shared";
    const known = "https://espresso.codeforces.com/known";
    const pages = new Map([
      [cf, '<div class="problem-statement"><div class="title">A</div><img src="' + known + '"><img src="' + shared + '"></div>'],
      [at, '<div id="task-statement"><span class="lang-en"><p>A</p><img src="' + shared + '"></span></div>'],
    ]);
    const posts = [], requests = [];
    const run = runInNewContext(script + "\njudgeMaterials", {
      document, URL, AbortSignal, Blob, Uint8Array,
      FileReader: class {
        async readAsDataURL(blob) {
          this.result = "data:" + blob.type + ";base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
          this.onload();
        }
      },
      fetch: async (url, options) => {
        requests.push(url);
        if (pages.has(url)) return new Response(pages.get(url));
        if (url === locked) return new Response("", { status: 403 });
        assert.equal(url, shared);
        assert.equal(options.credentials, "omit");
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { "content-type": "application/octet-stream" },
        });
      },
      localRelay: async (port, action, body) => {
        assert.equal(port, 27121);
        assert.equal(action, "materials");
        posts.push(body);
        return { saved: body.statement.imageCount, total: body.statement.imageCount };
      },
    });
    const result = await run({ urls: [cf, at, locked], knownImages: { [cf]: [known] } },
      27121, "paired-token", "job-id", new AbortController().signal);
    assert.equal(result.state, "ok");
    assert.match(result.message, /2 из 3.*3 из 3.*HTTP 403/);
    assert.deepEqual(new Set(posts.map(row => row.url)), new Set([cf, at]));
    assert.equal(requests.filter(url => url === shared).length, 1);
    assert.equal(requests.includes(known), false);
    for (const post of posts) {
      assert.equal(post.id, "job-id");
      assert.equal(post.token, "paired-token");
      assert.equal(post.statement.images.length, 1);
    }
  } finally {
    await dom.happyDOM.abort();
    dom.close();
  }
});

test("statement renders local MathML and figures without carrying active remote markup into the IDE", async () => {
  const dom = createDom();
  try {
    const content = await renderCodeforcesStatement({
      html: '<div class="problem-statement"><div class="header"><div class="title">A. Diagram</div><div class="time-limit"><div class="property-title">time limit per test</div>11 seconds</div><div class="memory-limit"><div class="property-title">memory limit per test</div>1024 megabytes</div><div class="input-file"><div class="property-title">input</div>standard input</div><div class="output-file"><div class="property-title">output</div>result.txt</div></div><div class="section-title">Input</div><p onclick="alert(1)">Example $$$x^2$$$</p><script>evil</script><a href="https://bad.test">text</a><img src="//espresso.codeforces.com/diagram"><img src="https://bad.test/track"><pre>$$$literal$$$</pre><svg><script>bad</script></svg></div>',
      images: [{ url: "https://espresso.codeforces.com/diagram", data: "data:image/png;base64,AA==" }],
    }, "https://codeforces.com/gym/106788/problem/A");
    assert.equal(content.querySelector(".cf-problem-header h2").textContent, "A. Diagram");
    assert.deepEqual(Array.from(content.querySelectorAll("dt"), field => field.textContent), ["Время", "Память", "Ввод", "Вывод"]);
    assert.deepEqual(Array.from(content.querySelectorAll("dd"), field => field.textContent), ["11 с", "1024 МБ", "Стандартный ввод", "result.txt"]);
    assert.equal(content.querySelector("h3").textContent, "Input");
    assert.equal(content.querySelectorAll("math").length, 1);
    assert.equal(content.querySelector("img").getAttribute("src"), "data:image/png;base64,AA==");
    assert.match(content.querySelector(".cf-missing-image").textContent, /недоступно/);
    assert.equal(content.querySelector("pre").textContent, "$$$literal$$$");
    assert.equal(content.querySelector("[onclick],script,svg,a,[href]"), null);
  } finally {
    await dom.happyDOM.abort();
    dom.close();
  }
});

test("browser capture imports accessible contest tasks and reports incomplete batches", async () => {
  const dom = createDom();
  try {
    document.body.innerHTML = '<div class="contest-name">Mock Round</div><table class="problems"><tr><td><a href="https://codeforces.com/contest/42/problem/A">A</a></td></tr><tr><td><a href="https://codeforces.com/contest/42/problem/B">B</a></td></tr></table>';
    const html = '<div class="problem-statement"><div class="header"><div class="title">A. Mock problem</div><div class="time-limit"><div class="property-title">time limit</div>1500 ms</div><div class="input-file"><div class="property-title">input</div>test.in</div></div><p>Text</p><div class="sample-test"><div class="input"><pre>1<br>2</pre></div><div class="output"><pre>3</pre></div></div><img src="data:invalid" data-src="/predownloaded/mock.png"><img src="https://["><img srcset="//espresso.codeforces.com/tiny.png 1x, //espresso.codeforces.com/large.png 2x"></div>';
    const script = await readFile(new URL("../browser-extension/capture.js", import.meta.url), "utf8");
    let concurrent = 0, peak = 0;
    const result = await runInNewContext(script, {
      document, URL, TextEncoder, AbortSignal, crypto,
      location: { href: "https://codeforces.com/contest/42" },
      fetch: async url => {
        peak = Math.max(peak, ++concurrent);
        await new Promise(resolve => setTimeout(resolve, 5));
        concurrent--;
        return { ok: url.endsWith("/A"), text: async () => html };
      },
    });
    assert.equal(result.expected, 2);
    assert.equal(result.tasks.length, 1);
    const { problem, figures } = result.tasks[0];
    assert.equal(problem.batch.size, 2);
    assert.equal(problem.timeLimit, 1500);
    assert.equal(problem.input.type, "file");
    assert.equal(peak, 2);
    assert.equal(problem.tests[0].input, "1\n2\n");
    assert.equal(problem.tests[0].output, "3\n");
    assert.equal(figures[0], "https://codeforces.com/predownloaded/mock.png");
    assert.equal(figures[1], "https://espresso.codeforces.com/tiny.png");
    assert.equal(problem.statement.imageCount, 2);
    assert.match(problem.statement.html, /<p>Text<\/p>/);
  } finally {
    await dom.happyDOM.abort();
    dom.close();
  }
});

test("extension batches tasks, deduplicates shared illustrations, and fits large rasters to the offline budget", async () => {
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const large = new Uint8Array(900 * 1024);
  large.set(png);
  const webp = new Blob(["RIFF0000WEBP"], { type: "image/webp" });
  const image = "https://espresso.codeforces.com/diagram.png";
  const oversized = "https://upload.wikimedia.org/diagram.png";
  const blocked = "https://example.test/track.png";
  const tasks = [image, oversized].map((url, index) => ({
    problem: { name: "Task " + index, statement: { html: "", images: [] } },
    figures: [...new Set([image, url, blocked])],
  }));
  const posts = [], requests = [];
  const status = {};
  const figures = await readFile(new URL("../browser-extension/figures.js", import.meta.url), "utf8");
  const script = figures + "\n" + await readFile(new URL("../browser-extension/popup.js", import.meta.url), "utf8");
  const send = runInNewContext(script + "\nsend", {
    URL, AbortSignal, Blob, Uint8Array, TextEncoder,
    document: {
      querySelector: selector => ({
        "#import": { addEventListener() {} }, "#status": status,
        "#port": { value: "27121", reportValidity: () => true },
      })[selector],
      createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: callback => callback(webp) }),
    },
    FileReader: class {
      async readAsDataURL(blob) {
        this.result = "data:" + blob.type + ";base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
        this.onload();
      }
    },
    createImageBitmap: async () => ({ width: 2400, height: 2000, close() {} }),
    chrome: {
      tabs: { query: async () => [{ id: 1, url: "https://codeforces.com/contest/42" }] },
      storage: { local: { set: async () => {}, get: async () => ({}) } },
      scripting: { executeScript: async () => [{ result: { tasks, expected: 2 } }] },
    },
    fetch: async (url, options) => {
      if (url.endsWith("/health")) return Response.json({ product: "belemde", codeforcesStatements: true, codeforcesBatch: true });
      if (options.method === "POST") {
        posts.push(JSON.parse(options.body));
        return Response.json({ status: "accepted" });
      }
      requests.push(url);
      return new Response(url === image ? png : large, { headers: { "content-type": "application/octet-stream" } });
    },
  });
  await send();
  assert.deepEqual(requests, [image, oversized]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].problems.length, 2);
  assert.match(posts[0].problems[0].statement.images[0].data, /^data:image\/png;base64,/);
  assert.ok(posts[0].problems[1].statement.images.some(figure => figure.url === oversized && /^data:image\/webp;base64,/.test(figure.data)));
  assert.match(status.textContent, /Передано 2\/2/);
});
