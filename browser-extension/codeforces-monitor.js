// Read the visible round tables using the paired browser's Codeforces session.
async function readCodeforcesMonitor(request, { scope, load, account, clean }) {
  const origin = "https://codeforces.com";
  const routes = { standings: "standings", problems: "standings", submissions: "status", hacks: "hacks", rating: "ratings" };
  const { view, unofficial, offset } = request.monitor ?? {};
  const pageNumber = request.page;
  const board = view === "standings" || view === "problems";
  if (!Object.hasOwn(routes, view) || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 2000 ||
      (unofficial && !board) || (offset !== undefined && (!Number.isInteger(offset) || offset < 0 || offset > 100000)) ||
      (view === "problems" && (pageNumber !== 1 || offset))) {
    throw Error("Некорректный запрос монитора.");
  }
  const base = scope + "/" + routes[view];
  const path = pageNumber > 1 ? base + "/page/" + pageNumber : base;
  const { page, path: landed } = await load(path + (unofficial ? "?showUnofficial=true" : ""));
  const unavailable = "Раздел недоступен. Проверьте, что он открыт для вашего аккаунта на Codeforces.";
  if (landed !== path && !(pageNumber === 1 && landed === base + "/page/1")) throw Error(unavailable);

  const roundId = scope.split("/").at(-1);
  const handle = account(page);
  const links = cell => Array.from(cell.querySelectorAll("a[href]")).flatMap(link => {
    try {
      const target = new URL(link.getAttribute("href"), origin + landed);
      return target.origin === origin ? [target] : [];
    } catch { return []; }
  });
  const prefixes = [scope + "/problem/"];
  if (!scope.startsWith("/gym/")) prefixes.push("/problemset/problem/" + roundId + "/", "/contest/" + roundId + "/problem/");
  const problemIndex = cell => {
    for (const link of links(cell)) {
      const prefix = prefixes.find(value => link.pathname.startsWith(value));
      const index = prefix && link.pathname.slice(prefix.length);
      if (index && /^[a-z0-9]{1,12}$/i.test(index)) return index;
    }
    return undefined;
  };
  const cells = row => Array.from(row.cells);
  const labels = new WeakMap();
  const label = cell => {
    const cached = labels.get(cell);
    if (cached !== undefined) return cached;
    const copy = cell.cloneNode(true);
    copy.querySelectorAll("script, style, template, [hidden], pre").forEach(node => node.remove());
    copy.querySelectorAll("br, div").forEach(node => node.before(" "));
    const value = clean(copy.textContent, 160);
    labels.set(cell, value);
    return value;
  };
  const countLabel = cell => {
    const value = label(cell);
    return /accepted|принято|решили/i.test(value) && /tried|пытались|попыт/i.test(value);
  };
  const rowText = row => clean(row.map(label).join(" "), 900);
  const hasHeader = row => {
    if (row.length < 2 || !row.some(cell => cell.tagName === "TH")) return false;
    if (board) return row.some(cell => problemIndex(cell));
    const text = rowText(row);
    if (view === "submissions") return /verdict|вердикт/i.test(text) && /problem|задач/i.test(text);
    if (view === "hacks") return /hacker|defender|hacked|hack|взлом/i.test(text) && /verdict|result|вердикт|результат|problem|задач/i.test(text);
    return /rating|рейтинг/i.test(text) && /who|handle|participant|участник|пользователь|[Δ∆]/i.test(text);
  };
  let header, allRows;
  for (const candidate of page.querySelectorAll("table")) {
    const rows = Array.from(candidate.rows, cells);
    const index = rows.findIndex(hasHeader);
    if (index < 0) continue;
    header = rows[index];
    allRows = rows.slice(index + 1);
    break;
  }
  if (!header || header.length > 128) throw Error(unavailable);

  const active = clean(page.querySelector(".pagination .page-index.active, .pagination [aria-current='page']")?.textContent);
  if (/^\d+$/.test(active) && Number(active) !== pageNumber) throw Error("Эта страница таблицы недоступна.");
  const pagePrefix = base + "/page/";
  const hasMore = pageNumber < 2000 && Array.from(page.querySelectorAll(".pagination")).some(pagination =>
    links(pagination).some(link => link.pathname === pagePrefix + (pageNumber + 1)));
  const countdown = clean(page.querySelector(".contest-state .countdown, .contest-state-regular .countdown, #pageContent .countdown")?.textContent);
  const clockParts = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(countdown);
  const remainingSeconds = clockParts ? Number(clockParts[1]) * 3600 + Number(clockParts[2]) * 60 + Number(clockParts[3]) : undefined;
  const phase = clean(page.querySelector(".contest-state-phase, .contest-state-regular .caption, .contest-state .caption")?.textContent, 90);
  const frozen = Array.from(page.querySelectorAll("#pageContent .caption, #pageContent .notice, #pageContent .info"))
    .some(node => /standings\s+(?:are\s+)?frozen|таблица\s+заморожена|результаты\s+заморожены/i.test(clean(node.textContent, 180))) ||
    !!page.querySelector(".standings-frozen");
  const namedRound = Array.from(page.querySelectorAll("#pageContent a[href]"))
    .find(link => link.getAttribute("href") === scope || link.getAttribute("href") === origin + scope);
  const title = clean(page.querySelector(".contest-name, .contest-title")?.textContent ?? namedRound?.textContent, 160) ||
    clean(page.querySelector("title")?.textContent, 160).replace(/\s*[-–]\s*Codeforces\s*$/i, "");
  const monitor = {
    view, page: pageNumber, contest: title || "Раунд " + roundId, phase: phase || undefined,
    remainingSeconds, frozen, columns: [], rows: [], hasMore: view !== "problems" && hasMore,
  };
  const encoder = new TextEncoder();
  const outcome = { state: "ok", account: handle, monitor };
  const payloadLimit = 245 * 1024;

  if (view === "problems") {
    const totals = allRows.filter(row => row.some(countLabel)).map(row =>
      row.flatMap(cell => Array.from({ length: Math.min(cell.colSpan, 128) }, () => cell)))
      .find(row => row.length === header.length);
    monitor.columns = [{ text: "Задача" }, { text: "Принято" }, { text: "Пробовали" }];
    let shown = 0;
    monitor.rows = header.flatMap((cell, i) => {
      const problem = problemIndex(cell);
      if (!problem) return [];
      const numbers = totals ? label(totals[i]).match(/\d+/g) : null;
      const valid = numbers?.length === 2 && numbers.every(value => value.length <= 9) && Number(numbers[0]) <= Number(numbers[1]);
      if (valid) shown++;
      return [
        [{ text: problem, detail: clean(cell.querySelector("a[title]")?.getAttribute("title"), 120) || undefined, problem },
          { text: valid ? numbers[0] : "—" }, { text: valid ? numbers[1] : "—" }],
      ];
    });
    monitor.notice = shown
      ? "Сводка Codeforces по выбранному режиму таблицы. Колонки без опубликованных чисел отмечены прочерком."
      : "Codeforces пока не показывает итоговые числа для этого раунда.";
  } else {
    const picked = header.flatMap((cell, i) =>
      view === "hacks" && /^(?:test|тест)(?:\s+.*)?$/i.test(label(cell)) ? [] : [i]);
    const verdictColumn = header.findIndex(cell => /^(?:verdict|result|вердикт|результат)$/i.test(label(cell)));
    monitor.columns = picked.map(i => ({ text: label(header[i]) || "—", problem: problemIndex(header[i]) }));
    const rows = allRows.filter(row => row.length === header.length &&
      row.every(cell => cell.tagName === "TD") && !row.some(countLabel));
    const readRow = row => picked.map((i, column) => {
      const cell = row[i];
      const text = label(cell);
      const targets = links(cell);
      const problem = problemIndex(cell);
      const submissionPrefix = scope + "/submission/";
      const shownId = targets.find(link => link.pathname.startsWith(submissionPrefix))?.pathname.slice(submissionPrefix.length);
      const statusId = view === "submissions" && i === 0 ? cell.parentElement.getAttribute("data-submission-id") : null;
      const id = /^\d{1,16}$/.test(shownId || statusId || "") ? Number(shownId || statusId) : 0;
      const own = handle && targets.some(link => link.pathname.toLowerCase() === "/profile/" + handle.toLowerCase());
      const preliminary = ".cell-passed-pretests, .verdict-waiting, .verdict-testing";
      const positive = ".cell-passed-system-test, .verdict-accepted";
      const negative = ".cell-rejected, .cell-failed-system-test, .verdict-rejected";
      const taskColumn = board && monitor.columns[column].problem;
      const verdictText = !board && i === verdictColumn ? text : "";
      const tone = own ? "own" :
        cell.matches(preliminary) || cell.querySelector(preliminary) || /pretests? passed|претест.*пройден|in queue|running|testing|в очереди|проверяется/i.test(verdictText) ? "preliminary" :
        cell.matches(positive) || cell.querySelector(positive) || (taskColumn && /^\+\d*(?:\s|$)/.test(text)) ||
          /^(?:accepted\b|successful\b|принято|успешно)/i.test(verdictText) ? "positive" :
        offset !== undefined && (cell.matches(negative) || cell.querySelector(negative) ||
          (taskColumn && /^[-−]\d/.test(text)) ||
          /wrong answer|error|limit exceeded|unsuccessful|неверный ответ|ошибка|превышен|отклонено/i.test(verdictText)) ? "negative" : undefined;
      return { text: text || "—", problem, submission: Number.isSafeInteger(id) && id > 0 ? id : undefined, tone };
    });
    if (offset !== undefined) {
      monitor.offset = Math.min(offset, Math.max(0, rows.length - 1));
      monitor.totalRows = rows.length;
    }
    let size = encoder.encode(JSON.stringify(outcome)).length;
    const start = monitor.offset ?? 0;
    const end = Math.min(rows.length, start + (offset === undefined ? 200 : 50));
    for (let index = start; index < end; index++) {
      const row = readRow(rows[index]);
      size += encoder.encode(JSON.stringify(row)).length + 1;
      if (size > payloadLimit) break;
      monitor.rows.push(row);
    }
    if (start < rows.length && !monitor.rows.length) throw Error("Строка таблицы слишком большая.");
    if (offset === undefined && monitor.rows.length < rows.length)
      monitor.notice = `Показаны первые ${monitor.rows.length} из ${rows.length} строк. Обновите belemde для просмотра всей таблицы.`;
  }
  if (encoder.encode(JSON.stringify(outcome)).length > payloadLimit)
    throw Error("Данные этой страницы слишком велики для монитора. Откройте её на сайте.");
  return outcome;
}
