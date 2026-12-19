async function atcoderExchange(request) {
  const origin = "https://atcoder.jp";
  let task;
  try { task = new URL(request.url); } catch { return { state: "error", message: "Некорректная ссылка AtCoder." }; }
  const match = /^\/contests\/([a-z0-9_-]{1,64})\/tasks\/([a-z0-9_]{1,80})$/i.exec(task.pathname);
  if (!match || task.origin !== origin || task.username || task.password)
    return { state: "error", message: "Нужна точная ссылка на задачу AtCoder." };
  const [, contest, index] = match;
  const scope = "/contests/" + contest;
  const historyPath = scope + "/submissions/me";
  const submitPath = scope + "/submit";
  let attempted = false, confirmedAccount, submittedProgram;
  const clean = (value, length = 160) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, length);
  const fail = (message, state = "error") => ({ state, message: message.slice(0, 300), account: confirmedAccount });
  const languageMatches = (text, family) => family === "cpp" ? /C\+\+|G\+\+/i.test(text) : /Python|PyPy/i.test(text);

  async function load(path, body) {
    const response = await fetch(origin + path, {
      method: body ? "POST" : "GET", body, credentials: "include", cache: "no-store",
      redirect: body ? "manual" : "follow", signal: AbortSignal.timeout(10000),
    });
    if (body && response.type === "opaqueredirect") return null;
    const url = new URL(response.url);
    if (url.origin !== origin || url.pathname === "/login") throw Error("Войдите в AtCoder в этом браузере.");
    if (!response.ok) throw Error(`AtCoder вернул HTTP ${response.status}. Проверьте доступ к раунду.`);
    const html = await response.text();
    if (html.length > 4 * 1024 * 1024) throw Error("Страница AtCoder слишком большая.");
    const template = document.createElement("template");
    template.innerHTML = html;
    return { page: template.content, url };
  }
  function account(page, expected) {
    const link = page.querySelector('#navbar-collapse ul.navbar-right a[href^="/users/"], #navbar-collapse a[href*="/settings"]');
    const direct = /^\/users\/([a-z0-9_.-]{1,24})\/?$/i.exec(link?.getAttribute("href") ?? "")?.[1];
    const settings = page.querySelector('#navbar-collapse ul.navbar-right a.dropdown-toggle');
    const label = clean(settings?.textContent, 28);
    const name = direct ?? (/^[a-z0-9_.-]{1,24}$/i.test(label) ? label : null);
    if (!name) throw Error("Войдите в AtCoder в этом браузере.");
    if (expected && name.toLowerCase() !== expected.toLowerCase()) throw Error("В браузере открыт другой аккаунт AtCoder.");
    confirmedAccount = name;
    return name;
  }
  async function history(expected, pageNumber = 1) {
    const result = await load(historyPath + "?page=" + pageNumber);
    if (!result || result.url.pathname !== historyPath) throw Error("Личная история AtCoder недоступна.");
    const name = account(result.page, expected);
    const verdicts = { AC: "OK", WA: "WRONG_ANSWER", TLE: "TIME_LIMIT_EXCEEDED", MLE: "MEMORY_LIMIT_EXCEEDED",
      RE: "RUNTIME_ERROR", CE: "COMPILATION_ERROR", OLE: "OUTPUT_LIMIT_EXCEEDED", IE: "FAILED",
      WJ: "TESTING", WR: "TESTING", Q: "TESTING", Judging: "TESTING" };
    const rows = [];
    for (const line of result.page.querySelectorAll("table tbody tr")) {
      const cells = [...line.querySelectorAll(":scope > td")];
      const taskLink = line.querySelector(`a[href^="${scope}/tasks/"]`);
      const submission = line.querySelector(`a[href^="${scope}/submissions/"]`);
      const taskId = taskLink?.getAttribute("href")?.slice(scope.length + 7);
      const id = Number(submission?.getAttribute("href")?.slice(scope.length + 13));
      if (!taskId || !/^[a-z0-9_]{1,80}$/i.test(taskId) || !Number.isSafeInteger(id) || id < 1 || cells.length < 7) continue;
      const label = clean(cells[6].querySelector(".label")?.textContent ?? cells[6].textContent, 100);
      const metric = cell => Number(clean(cell?.textContent).replace(/[,\s]/g, "").match(/^\d+/)?.[0]) || null;
      rows.push({ id, index: taskId, verdict: verdicts[label] ?? (/^\d+\/\d+/.test(label) ? "TESTING" : null),
        label, language: clean(cells[3].textContent), timeMs: metric(cells[7]), memoryKb: metric(cells[8]) });
    }
    const pages = [...result.page.querySelectorAll(".pagination a[href]")].map(link =>
      Number(new URL(link.getAttribute("href"), result.url).searchParams.get("page")))
      .filter(n => Number.isInteger(n) && n > pageNumber && n <= 2000);
    return { account: name, rows: rows.slice(0, 50), nextPage: pages.length ? Math.min(...pages) : null };
  }

  try {
    if (request.kind === "history") return { state: "ok", ...await history(request.account, request.page ?? 1) };
    if (!["prepare", "submit"].includes(request.kind)) return fail("Неизвестное действие.");
    const before = request.kind === "submit" ? await history(request.account) : null;
    const loaded = await load(submitPath + "?taskScreenName=" + encodeURIComponent(index));
    const name = account(loaded.page, request.account || before?.account);
    const form = [...loaded.page.querySelectorAll("form")].find(node =>
      node.querySelector('[name="data.TaskScreenName"]') && node.querySelector('[name="data.LanguageId"]') &&
      node.querySelector('[name="sourceCode"]') && node.querySelector('[name="csrf_token"]'));
    if (!form || loaded.url.pathname !== submitPath) return fail("Штатная форма отправки AtCoder недоступна.", "manual");
    const action = new URL(form.getAttribute("action") || submitPath, loaded.url);
    if (action.origin !== origin || action.pathname !== submitPath || form.method.toLowerCase() !== "post")
      return fail("Форма отправки AtCoder изменилась. Откройте её на сайте.", "manual");
    const tasks = form.querySelector('[name="data.TaskScreenName"]');
    if (tasks.tagName === "SELECT" ? ![...tasks.options].some(option => !option.disabled && option.value === index) : tasks.value !== index)
      return fail("Задача отсутствует в форме отправки.", "manual");
    const language = form.querySelector('select[name="data.LanguageId"]');
    const languages = [...(language?.options ?? [])].filter(option => !option.disabled && /^\d{1,8}$/.test(option.value) &&
      languageMatches(option.textContent, request.language)).map(option => ({ id: option.value, label: clean(option.textContent) })).slice(0, 40);
    if (!languages.length) return fail("Нет подходящего языка в форме AtCoder.", "manual");
    if (request.kind === "prepare") return { state: "ok", account: name, languages };
    const selected = languages.find(item => item.id === (request.program || language.value)) ?? (request.program ? undefined : languages[0]);
    if (!selected) return fail("Выбранный язык недоступен.");
    const fields = new FormData(form);
    if (!fields.get("csrf_token")) return fail("Форма AtCoder не готова к отправке.", "manual");
    fields.set("data.TaskScreenName", index);
    fields.set("data.LanguageId", selected.id);
    fields.set("sourceCode", request.source);
    const body = new URLSearchParams();
    for (const [key, value] of fields) if (typeof value === "string") body.append(key, value);
    attempted = true;
    submittedProgram = selected.label;
    const response = await load(action.pathname + action.search, body);
    if (response) {
      const message = clean(response.page.querySelector(".alert-danger, .field-validation-error")?.textContent, 220);
      if (message) return fail(message);
      return fail("AtCoder не подтвердил отправку. Проверьте историю.", "unknown");
    }
    const after = await history(name);
    const baseline = Math.max(0, ...before.rows.map(row => row.id));
    const fresh = after.rows.filter(row => row.id > baseline && row.index === index && languageMatches(row.language, request.language));
    return fresh.length === 1 ? { state: "ok", submissionId: fresh[0].id, program: selected.label, ...after }
      : { ...fail("Номер новой посылки AtCoder пока не подтверждён.", "unknown"), program: selected.label, ...after };
  } catch (error) {
    return attempted ? { ...fail("Ответ после отправки AtCoder потерян. Проверьте историю перед повтором.", "unknown"), program: submittedProgram }
      : fail(error instanceof Error ? error.message : "AtCoder недоступен.");
  }
}
