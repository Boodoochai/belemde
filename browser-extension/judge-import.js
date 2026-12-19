const judgeHosts = new Set(["codeforces.com", "atcoder.jp"]);

function judgeLocation(source) {
  const url = new URL(source);
  if (url.protocol !== "https:" || !judgeHosts.has(url.hostname) || url.port || url.username || url.password)
    throw Error("Нужна HTTPS-ссылка Codeforces или AtCoder.");
  let path = url.pathname.replace(/\/$/, "");
  path = path.replace(/^\/problemset\/problem\/(\d+)\//, "/contest/$1/problem/");
  const atcoder = url.hostname === "atcoder.jp";
  const match = atcoder ? /^(\/contests\/[a-z0-9_-]{1,64})(?:\/tasks(?:\/([a-z0-9_]{1,80}))?)?$/i.exec(path)
    : /^(\/(?:(?:group\/[a-z0-9]{1,32}\/)?contest|gym)\/\d{1,10})(?:\/problem\/([a-z0-9]{1,12})|\/problems)?$/i.exec(path);
  if (!match) throw Error("Вставьте ссылку на задачу или раунд.");
  return { origin: url.origin, scope: url.origin + match[1], key: match[2], atcoder,
    url: url.origin + path, list: url.origin + match[1] + (atcoder ? "/tasks" : "") };
}

async function judgePage(source, signal) {
  const deadline = AbortSignal.timeout(9000);
  const response = await fetch(source, { credentials: "include", redirect: "error",
    signal: signal ? AbortSignal.any([deadline, signal]) : deadline });
  if (!response.ok) throw Error(`Страница вернула HTTP ${response.status}. Проверьте доступ в браузере.`);
  const html = await response.text();
  if (html.length > 4 * 1024 * 1024) throw Error("Страница слишком большая.");
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

const cleanImportText = text => (text ?? "").replace(/\s+/g, " ").trim();
function sampleText(pre) {
  const node = pre.cloneNode(true);
  const lines = node.querySelectorAll(".test-example-line");
  if (lines.length) return Array.from(lines, line => line.textContent).join("\n") + "\n";
  node.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
  return node.textContent;
}

function importStatement(page, location, group, label, fallback) {
  const atcoder = location.atcoder;
  const statement = page.querySelector(atcoder ? "#task-statement" : ".problem-statement");
  const original = atcoder ? statement?.querySelector(".lang-en") ?? statement?.querySelector(".lang-ja") ?? statement : statement;
  if (!original) throw Error("Условие недоступно. Откройте задачу на сайте.");
  const clone = original.cloneNode(true);
  const title = cleanImportText(atcoder ? page.querySelector(".h2")?.textContent : clone.querySelector(".title")?.textContent) || fallback;
  if (!title) throw Error("В условии отсутствует название задачи.");
  const tests = [];
  if (atcoder) {
    const pairs = new Map();
    for (const section of clone.querySelectorAll("section")) {
      const heading = cleanImportText(section.querySelector("h3")?.textContent);
      const match = /^(Sample Input|Sample Output|入力例|出力例)\s*(\d+)$/i.exec(heading);
      const pre = section.querySelector("pre");
      if (!pre || !match) continue;
      const pair = pairs.get(match[2]) ?? {};
      pair[/Input|入力/i.test(match[1]) ? "input" : "output"] = sampleText(pre);
      pairs.set(match[2], pair);
    }
    tests.push(...[...pairs.values()].filter(row => row.input !== undefined && row.output !== undefined));
  } else {
    for (const block of clone.querySelectorAll(".sample-test")) {
      const outputs = block.querySelectorAll(".output pre");
      [...block.querySelectorAll(".input pre")].forEach((pre, i) => {
        if (outputs[i]) tests.push({ input: sampleText(pre), output: sampleText(outputs[i]) });
      });
    }
  }
  const atcoderLimits = cleanImportText(page.querySelector("#main-container > p")?.textContent);
  const time = atcoder ? /Time Limit:\s*([\d.]+)\s*(msec|ms|sec|s)/i.exec(atcoderLimits) : null;
  const memory = atcoder ? /Memory Limit:\s*([\d.]+)\s*(MiB|MB|GiB|GB)/i.exec(atcoderLimits) : null;
  function property(selector) {
    const node = clone.querySelector(selector)?.cloneNode(true);
    node?.querySelector(".property-title")?.remove();
    return cleanImportText(node?.textContent);
  }
  const timeText = time ? time[1] + " " + time[2] : property(".time-limit");
  const memoryText = memory ? memory[1] + " " + memory[2] : property(".memory-limit");
  const number = value => Number(value.match(/[\d.,]+/)?.[0].replace(",", ".") ?? 0);
  const timeLimit = Math.round(number(timeText) * (/\bm(?:s|sec)\b|millisecond|миллисекунд/i.test(timeText) ? 1 : 1000));
  const memoryLimit = Math.round(number(memoryText) * (/gi?b|gigabyte|гигабайт/i.test(memoryText) ? 1024 : 1));
  const input = property(".input-file"), output = property(".output-file");
  const interactive = !!clone.querySelector(".interaction") || /interactive|интерактив/i.test(title);
  clone.querySelectorAll("script").forEach(node => {
    if (/^math\/tex\b/.test(node.type)) node.replaceWith("$$$" + node.textContent + "$$$");
    else node.remove();
  });
  clone.querySelectorAll("style, iframe, object, embed, form, button, picture > source").forEach(node => node.remove());
  if (atcoder) {
    for (const heading of clone.querySelectorAll("h3")) {
      const title = document.createElement("div");
      title.className = "section-title";
      title.textContent = heading.textContent;
      heading.replaceWith(title);
    }
    const header = document.createElement("div");
    header.className = "header";
    for (const [className, value] of [["title", title], ["time-limit", timeText], ["memory-limit", memoryText]]) {
      if (!value) continue;
      const node = document.createElement("div");
      node.className = className;
      node.textContent = value;
      header.append(node);
    }
    clone.className = "problem-statement";
    clone.prepend(header);
  }
  const figures = new Set();
  for (const image of clone.querySelectorAll("img")) {
    const raw = image.getAttribute("data-src") || image.getAttribute("src");
    for (const name of ["src", "srcset", "data-src", "data-srcset", "data-original"]) image.removeAttribute(name);
    if (!raw) continue;
    try {
      const url = new URL(raw, location.url);
      if (url.protocol === "https:" && figureHosts.has(url.hostname) && !url.port &&
          !url.username && !url.password && url.href.length <= 2048 && (figures.has(url.href) || figures.size < 32)) {
        image.setAttribute("src", url.href);
        figures.add(url.href);
      }
    } catch { /* Keep the condition even when one illustration is invalid. */ }
  }
  const name = label && !/^\w+\s*[.\-–:]\s/.test(title) ? label + ". " + title : title;
  return { name: name.slice(0, 512), group, url: location.url, timeLimit, memoryLimit, interactive,
    input: { type: input && !/standard|стандарт/i.test(input) ? "file" : "stdin" },
    output: { type: output && !/standard|стандарт/i.test(output) ? "file" : "stdout" },
    tests: tests.slice(0, 64), statement: { html: clone.outerHTML, images: [], imageCount: figures.size },
    figures: [...figures] };
}

function statementImages(signal) {
  const recent = new Map();
  return async (statement, urls, known = []) => {
    let bytes = 0;
    for (const url of urls) {
      if (signal.aborted) return;
      if (known.includes(url)) continue;
      if (!recent.has(url)) {
        if (recent.size >= 16) recent.delete(recent.keys().next().value);
        recent.set(url, figure(url, signal));
      }
      const asset = await recent.get(url);
      if (!asset || bytes + asset.data.length > 2 * 1024 * 1024) continue;
      bytes += asset.data.length;
      statement.images.push(asset);
    }
  };
}

async function judgeMaterials(request, port, token, id, signal) {
  const loadImages = statementImages(signal);
  const locations = request.urls.map(judgeLocation);
  let next = 0, saved = 0, figuresSaved = 0, figuresTotal = 0;
  let firstError;
  await Promise.all(Array.from({ length: Math.min(locations.length, 4) }, async () => {
    while (next < locations.length && !signal.aborted) {
      const location = locations[next++];
      try {
        const page = await judgePage(location.url, signal);
        const { statement, figures } = importStatement(page, location, "", "", location.key);
        await loadImages(statement, figures, request.knownImages?.[location.url]);
        const result = await localRelay(port, "materials", { token, id, url: location.url, statement }, 13000, signal);
        saved++;
        figuresSaved += result.saved;
        figuresTotal += result.total;
      } catch (error) {
        firstError ??= String(error.message || error).slice(0, 100);
      }
    }
  }));
  return { state: saved ? "ok" : "error", message: [
    "Условия: " + saved + " из " + locations.length,
    figuresTotal ? "Иллюстрации: " + figuresSaved + " из " + figuresTotal : "",
    firstError ?? "",
  ].filter(Boolean).join(" · ") };
}

async function judgeImport(request, port, signal) {
  const location = judgeLocation(request.url);
  const page = await judgePage(location.key ? location.url : location.list, signal);
  const title = cleanImportText(page.querySelector("title")?.textContent);
  const group = (cleanImportText(page.querySelector(".contest-title, .contest-name")?.textContent) ||
    title.replace(/^(Tasks|Dashboard) - /, "").replace(/ - Codeforces$/, "") ||
    (location.atcoder ? "AtCoder" : "Codeforces")).slice(0, 512);
  const tasks = new Map();
  if (location.key) tasks.set(location.url, { location, label: "", title: title || location.key });
  else for (const anchor of page.querySelectorAll(location.atcoder ? "table tbody a[href]" : "table.problems a[href]")) {
    let task;
    try { task = judgeLocation(new URL(anchor.getAttribute("href"), location.origin).href); } catch { continue; }
    if (!task.key || task.scope !== location.scope) continue;
    const row = anchor.closest("tr");
    const label = cleanImportText(row?.querySelector("td")?.textContent).slice(0, 16);
    const name = cleanImportText(row?.querySelector("td:nth-child(2) a")?.textContent || anchor.textContent);
    if (name) tasks.set(task.url, { location: task, label, title: name });
  }
  const entries = [...tasks.values()].slice(0, 128);
  if (!entries.length) throw Error("Список задач ещё недоступен. Проверьте доступ и время старта.");
  const batch = { id: crypto.randomUUID(), size: entries.length };
  async function send(problems) {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ problems }),
      signal: AbortSignal.any([AbortSignal.timeout(13000), signal]), redirect: "error",
    });
    if (!response.ok) throw Error((await response.json()).error || "IDE отклонила импорт.");
  }
  if (!location.key) for (let start = 0; start < entries.length; start += 16)
    await send(entries.slice(start, start + 16).map(task => ({
      name: (task.label ? task.label + ". " + task.title : task.title).slice(0, 512), group,
      url: task.location.url, tests: [], batch,
    })));
  const loadImages = statementImages(signal);
  let next = 0, saved = 0;
  await Promise.all(Array.from({ length: Math.min(entries.length, 4) }, async () => {
    while (next < entries.length && !signal.aborted) {
      const task = entries[next++];
      try {
        const condition = importStatement(location.key ? page : await judgePage(task.location.url, signal),
          task.location, group, task.label, task.title);
        const { figures, ...problem } = condition;
        await loadImages(problem.statement, figures);
        await send([{ ...problem, batch }]);
        saved++;
      } catch (error) {
        if (location.key) throw error;
      }
    }
  }));
  return { state: "ok", message: `Задач: ${entries.length} · Условий с примерами: ${saved}` };
}
