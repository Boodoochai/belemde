// Runs in the extension's offscreen document using the browser's Codeforces session.
async function codeforcesExchange(request) {
  const origin = "https://codeforces.com";
  const fail = (message, state = "error") => ({ state, message: message.slice(0, 300) });
  const clean = (text, length = 160) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, length);
  let task;
  try { task = new URL(request.url); } catch { return fail("Неверная ссылка задачи."); }
  const match = request.kind === "monitor"
    ? /^\/((?:(?:group\/[a-zA-Z0-9]{1,32}\/)?contest|gym)\/[0-9]{1,10})$/.exec(task.pathname)
    : /^\/((?:(?:group\/[a-z0-9]{1,32}\/)?contest|gym)\/[0-9]{1,10})\/problem\/([a-z0-9]{1,12})$/i.exec(task.pathname);
  if (task.origin !== origin || task.username || task.password || !match)
    return fail(request.kind === "monitor" ? "Нужна ссылка на раунд Codeforces." : "Нужна точная ссылка на задачу Codeforces.");
  const scope = "/" + match[1], problem = match[2];
  const submitPath = scope + "/submit", historyPath = scope + "/my";
  const submitting = request.kind === "submit";
  let attempted = false, submittedAccount, submittedProgram;

  function account(page) {
    for (const link of page.querySelectorAll('#header a[href^="/profile/"], #header a[href^="https://codeforces.com/profile/"]')) {
      const url = new URL(link.getAttribute("href"), origin);
      const handle = /^\/profile\/([A-Za-z0-9_.-]{1,24})\/?$/.exec(url.pathname)?.[1];
      if (handle && url.origin === origin) return handle;
    }
    return null;
  }
  function sameAccount(actual, expected) {
    return !!actual && (!expected || actual.toLowerCase() === expected.toLowerCase());
  }
  function parse(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    return template.content;
  }
  async function load(url, options = {}) {
    const target = new URL(url, origin);
    if (target.origin !== origin) throw Error("Неверный адрес Codeforces.");
    const response = await fetch(target.href, {
      ...options, credentials: "include", mode: "cors",
      cache: "no-store", redirect: options.method === "POST" ? "manual" : "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (response.type === "opaqueredirect" && options.method === "POST") return { redirected: true };
    const final = new URL(response.url);
    if (final.origin !== origin || /^\/(?:enter|register)(?:\/|$)/i.test(final.pathname))
      throw Error("Войдите в Codeforces в этом браузере.");
    if (!response.ok)
      throw Error("Codeforces вернул HTTP " + response.status + ". Проверьте доступ к контесту в браузере.");
    if (Number(response.headers.get("content-length")) > 4 * 1024 * 1024)
      throw Error("Страница Codeforces слишком большая.");
    const html = await response.text();
    if (html.length > 4 * 1024 * 1024) throw Error("Страница Codeforces слишком большая.");
    return { page: parse(html), path: final.pathname, redirected: response.redirected };
  }
  function languageAllowed(label, family) {
    return family === "cpp" ? /C\+\+|G\+\+/i.test(label) : /\b(?:Python|PyPy)\b/i.test(label);
  }
  function submissionRows(page) {
    const rows = new Map();
    const types = [
      [/pretests?\s+(?:passed|accepted)|претест.*пройден/i, "PRETESTS_PASSED"],
      [/in queue|judg(?:ing|ing queue)|running|в очереди|выполняется|проверяется/i, "TESTING"],
      [/^accepted\b|^принято\b|^полное решение/i, "OK"],
      [/wrong answer|неправильный ответ|неверный ответ/i, "WRONG_ANSWER"],
      [/time limit|превышено время/i, "TIME_LIMIT_EXCEEDED"],
      [/memory limit|превышена память/i, "MEMORY_LIMIT_EXCEEDED"],
      [/runtime error|ошибка выполнения/i, "RUNTIME_ERROR"],
      [/compilation error|ошибка компиляции/i, "COMPILATION_ERROR"],
    ];
    for (const row of page.querySelectorAll("tr[data-submission-id], table.status-frame-datatable tr")) {
      const cells = Array.from(row.querySelectorAll(":scope > td"));
      if (cells.length < 6) continue;
      const id = Number(row.getAttribute("data-submission-id")
        || cells[0].querySelector("[submissionid]")?.getAttribute("submissionid")
        || clean(cells[0].textContent, 20));
      if (!Number.isSafeInteger(id) || id < 1 || rows.has(id)) continue;
      let index = "";
      for (const link of cells[3].querySelectorAll("a[href]")) {
        const path = new URL(link.getAttribute("href"), origin).pathname;
        const prefix = scope + "/problem/";
        const ordinary = /^\/contest\/(\d+)$/.exec(scope)?.[1];
        const alias = ordinary ? "/problemset/problem/" + ordinary + "/" : "";
        const indexPath = path.startsWith(prefix) ? path.slice(prefix.length)
          : alias && path.startsWith(alias) ? path.slice(alias.length) : "";
        if (/^[a-z0-9]{1,12}$/i.test(indexPath)) {
          index = indexPath;
          break;
        }
      }
      if (!index) {
        const shown = /^([a-z]{1,3}\d{0,2})(?:\s*[.\-–:]|\s*$)/i.exec(clean(cells[3].textContent))?.[1];
        if (shown) index = shown;
      }
      if (!index) continue;
      const verdictCell = row.querySelector(".status-verdict-cell") || cells[5];
      const label = clean(verdictCell.textContent, 100);
      const marked = verdictCell.querySelector("[submissionverdict]")?.getAttribute("submissionverdict");
      const textVerdict = types.find(([pattern]) => pattern.test(label))?.[1];
      const verdict = textVerdict === "PRETESTS_PASSED" ? textVerdict
        : /^[A-Z_]{2,36}$/.test(marked ?? "") ? marked : textVerdict ?? null;
      const measure = cell => {
        const first = cell?.textContent?.replace(/[ \u00a0\u202f](?=\d)/g, "").match(/\d+/)?.[0];
        return first ? Number(first) : null;
      };
      rows.set(id, { id, index, verdict, label, language: clean(cells[4].textContent, 100),
        timeMs: measure(cells[6]), memoryKb: measure(cells[7]) });
    }
    return Array.from(rows.values()).sort((a, b) => b.id - a.id).slice(0, 50);
  }
  async function history(expected, page = 1) {
    const path = page > 1 ? historyPath + "/page/" + page : historyPath;
    const result = await load(path);
    const handle = account(result.page);
    if (!sameAccount(handle, expected)) throw Error(handle
      ? "Аккаунт Codeforces изменился. Проверьте, под кем открыт браузер."
      : "Войдите в Codeforces в этом браузере.");
    if (result.path !== path && !(page === 1 && result.path === historyPath + "/page/1"))
      throw Error("Страница посылок недоступна. Проверьте регистрацию в контесте.");
    const pages = Array.from(result.page.querySelectorAll(".pagination a[href]")).flatMap(link => {
      const url = new URL(link.getAttribute("href"), origin);
      const prefix = historyPath + "/page/";
      const number = url.origin === origin && url.pathname.startsWith(prefix) ? Number(url.pathname.slice(prefix.length)) : 0;
      return Number.isInteger(number) && number > page && number <= 2000 ? [number] : [];
    });
    return { account: handle, rows: submissionRows(result.page), nextPage: pages.length ? Math.min(...pages) : null };
  }

  try {
    if (request.kind === "monitor") return await readCodeforcesMonitor(request, { scope, load, account, clean });
    if (request.kind === "history") return { state: "ok", ...await history(request.account, request.page ?? 1) };
    if (!submitting && request.kind !== "prepare") return fail("Неподдерживаемый запрос.");
    if (request.account != null && !/^[a-z0-9_.-]{1,24}$/i.test(request.account))
      return fail("Подтвердите аккаунт в IDE.");
    const before = submitting ? await history(request.account).catch(() => null) : null;
    const result = await load(submitPath + "?submittedProblemIndex=" + encodeURIComponent(problem));
    const handle = account(result.page);
    if (!sameAccount(handle, request.account || before?.account)) return fail(handle
      ? "Аккаунт Codeforces изменился. Подготовьте отправку заново."
      : "Войдите в Codeforces в этом браузере.");
    if (result.path !== submitPath) return fail("Форма отправки недоступна. Проверьте регистрацию в контесте.", "manual");
    const form = Array.from(result.page.querySelectorAll("form")).find(candidate =>
      candidate.querySelector('select[name="programTypeId"]') &&
      candidate.querySelector('textarea[name="source"]') &&
      candidate.querySelector('input[name="csrf_token"]'));
    if (!form) return fail("Codeforces не показал обычную форму отправки. Проверьте доступ или отправьте через сайт.", "manual");
    const target = new URL(form.getAttribute("action") || submitPath, origin + submitPath);
    if (target.origin !== origin || target.pathname !== submitPath || form.method.toLowerCase() !== "post")
      return fail("Формат отправки Codeforces изменился. Откройте форму на сайте.", "manual");
    const problemField = form.querySelector('[name="submittedProblemIndex"]');
    const knownProblem = problemField?.tagName === "SELECT"
      ? Array.from(problemField.options).some(option => !option.disabled && option.value.toUpperCase() === problem.toUpperCase())
      : problemField && (problemField.type === "text" || problemField.value.toUpperCase() === problem.toUpperCase());
    if (!knownProblem) return fail("В форме Codeforces не найдена выбранная задача.", "manual");
    const languageField = form.querySelector('select[name="programTypeId"]');
    const languages = Array.from(languageField.options).flatMap(option => {
      const label = clean(option.textContent, 50);
      return !option.disabled && /^\d{1,8}$/.test(option.value) && languageAllowed(label, request.language)
        ? [{ id: option.value, label }] : [];
    }).slice(0, 40);
    if (!languages.length) return fail("В этом контесте нет доступного варианта языка решения.", "manual");
    if (!submitting) return { state: "ok", account: handle, languages };
    const preferred = request.language === "cpp" ? /GNU.*(?:C\+\+|G\+\+)\s*(?:23|20)/i : /(?:Python|PyPy)\s*3/i;
    const program = request.program || (languages.some(language => language.id === languageField.value)
      ? languageField.value : languages.find(language => preferred.test(language.label))?.id ?? languages[0].id);
    if (!languages.some(language => language.id === program))
      return fail("Выбранный язык больше недоступен. Подготовьте отправку заново.");
    if (typeof request.source !== "string" || !request.source.trim() || new TextEncoder().encode(request.source).length > 256 * 1024)
      return fail("Размер исходника для отправки должен быть от 1 байта до 256 КиБ.");
    const fields = new FormData(form);
    const token = fields.get("csrf_token");
    if (typeof token !== "string" || !token.trim()) return fail("Форма Codeforces не готова к отправке.", "manual");
    fields.set("submittedProblemIndex", problem);
    fields.set("programTypeId", program);
    fields.set("source", request.source);
    const submitter = form.querySelector('button[type="submit"][name], input[type="submit"][name]');
    if (submitter?.name && !fields.has(submitter.name)) fields.set(submitter.name, submitter.value);
    let body = fields;
    if (form.enctype !== "multipart/form-data") {
      body = new URLSearchParams();
      for (const [key, value] of fields) body.append(key, typeof value === "string" ? value : value.name);
    }
    attempted = true;
    submittedAccount = handle;
    submittedProgram = languages.find(language => language.id === program).label;
    const sent = await load(target.href, { method: "POST", body });
    if (!sent.redirected) {
      const error = Array.from(sent.page.querySelectorAll(".error, .error__field")).map(node => clean(node.textContent, 220)).find(Boolean);
      if (error) return fail(error);
      return fail("Codeforces не подтвердил отправку. Проверьте историю перед повтором.", "unknown");
    }
    const after = await history(handle);
    const baseline = before?.rows[0]?.id ?? 0;
    const fresh = before ? after.rows.filter(row => row.id > baseline && row.index.toUpperCase() === problem.toUpperCase()
      && languageAllowed(row.language, request.language)) : [];
    if (fresh.length === 1) return { state: "ok", submissionId: fresh[0].id, program: submittedProgram, ...after };
    return { ...fail("Codeforces вернул перенаправление, но номер новой посылки пока не подтверждён.", "unknown"), program: submittedProgram, ...after };
  } catch (error) {
    return attempted
      ? { ...fail("Ответ после отправки потерян. Проверьте историю перед повторной отправкой.", "unknown"),
        account: submittedAccount, program: submittedProgram }
      : fail(error instanceof Error ? error.message : "Codeforces недоступен.");
  }
}
