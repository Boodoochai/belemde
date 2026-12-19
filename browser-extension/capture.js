(async () => {
  const problemPattern = /^\/(?:problemset\/problem\/\d+|(?:(?:group\/[a-z0-9]+\/)?contest|gym)\/\d+\/problem)\/[a-z0-9]+\/?$/i;
  const contestPattern = /^\/(?:(?:group\/[a-z0-9]+\/)?contest|gym)\/\d+(?:\/problems)?\/?$/i;
  const page = new URL(location.href);
  const isProblem = problemPattern.test(page.pathname);
  if (!isProblem && !contestPattern.test(page.pathname))
    return { error: "Открой страницу задачи или список задач раунда." };
  function problemLink(raw) {
    try {
      const url = new URL(raw, page);
      if (url.origin !== page.origin || !problemPattern.test(url.pathname)) return null;
      url.hash = "";
      return url;
    } catch { return null; }
  }
  function sample(pre) {
    const lines = pre.querySelectorAll(".test-example-line");
    if (lines.length) return Array.from(lines, line => line.textContent).join("\n") + "\n";
    const copy = pre.cloneNode(true);
    copy.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
    const text = copy.textContent;
    return text && !text.endsWith("\n") ? text + "\n" : text;
  }
  const batch = crypto.randomUUID();
  const embedded = new Map();
  if (/\/problems\/?$/i.test(page.pathname)) {
    for (const holder of document.querySelectorAll(".problemindexholder[problemindex]")) {
      const index = holder.getAttribute("problemindex");
      const statement = holder.querySelector(".problem-statement");
      if (statement && /^[a-z0-9]{1,12}$/i.test(index ?? "")) {
        const url = new URL(page.href);
        url.pathname = page.pathname.replace(/\/problems\/?$/i, "/problem/" + index);
        url.hash = "";
        embedded.set(url.pathname, { url, statement });
      }
    }
  }
  const links = isProblem ? [page] : Array.from(document.querySelectorAll("table.problems a[href]"), a => problemLink(a.href))
    .filter(Boolean);
  const urls = [...new Map([...links, ...Array.from(embedded.values(), row => row.url)]
    .map(url => [url.pathname.replace(/\/$/, ""), url])).values()].slice(0, 128);
  if (!urls.length)
    return { error: "На странице пока нет списка задач. Проверь, что раунд начался и доступен." };
  const compact = text => text.replace(/\s+/g, " ").trim();
  const group = document.querySelector(".contest-name")?.textContent.trim()
    || document.querySelector(".sidebox .caption a")?.textContent.trim()
    || (isProblem ? "Codeforces" : document.title.replace(/^Dashboard - | - Codeforces$/g, ""));

  async function read(url) {
    try {
      let statement = embedded.get(url.pathname)?.statement;
      if (!statement && isProblem) statement = document.querySelector(".problem-statement");
      if (!statement) {
        const response = await fetch(url.href, { credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(9000) });
        if (!response.ok) return null;
        const html = await response.text();
        if (html.length > 2 * 1024 * 1024) return null;
        const template = document.createElement("template");
        template.innerHTML = html;
        statement = template.content.querySelector(".problem-statement");
      }
      const name = statement?.querySelector(".header .title")?.textContent.trim();
      if (!statement || !name) return null;
      const property = selector => {
        const node = statement.querySelector(selector)?.cloneNode(true);
        node?.querySelectorAll(".property-title").forEach(label => label.remove());
        return compact(node?.textContent ?? "");
      };
      const time = property(".time-limit"), memory = property(".memory-limit");
      const number = text => Number(text.match(/\d+(?:[.,]\d+)?/)?.[0].replace(",", ".") ?? 0);
      const samples = statement.querySelectorAll(".sample-tests .sample-test, .sample-test");
      const tests = Array.from(samples).flatMap(block => {
        const inputs = block.querySelectorAll(".input pre");
        const outputs = block.querySelectorAll(".output pre");
        return Array.from(inputs).flatMap((input, index) => outputs[index] ? [{ input: sample(input), output: sample(outputs[index]) }] : []);
      }).slice(0, 64);
      const copy = statement.cloneNode(true);
      copy.querySelectorAll("mjx-container").forEach(math => {
        const tex = math.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
        if (tex) math.replaceWith("$$$" + tex + "$$$");
      });
      if (copy.querySelector('script[type^="math/tex"]')) {
        copy.querySelectorAll(".MathJax, .MathJax_Preview, .MJX_Assistive_MathML").forEach(node => node.remove());
      }
      copy.querySelectorAll("script").forEach(script => {
        if (/^math\/tex\b/.test(script.type)) script.replaceWith("$$$" + script.textContent + "$$$");
        else script.remove();
      });
      copy.querySelectorAll("style, iframe, object, embed, form, button, picture > source").forEach(node => node.remove());
      const figures = new Set();
      for (const image of copy.querySelectorAll("img")) {
        const lazy = image.getAttribute("data-src") || image.getAttribute("data-original");
        const srcset = image.getAttribute("data-srcset") || image.getAttribute("srcset");
        const fallback = image.getAttribute("src");
        const src = lazy || (fallback && !fallback.startsWith("data:") ? fallback : srcset?.trim().split(/\s|,/)[0]);
        for (const attribute of ["src", "srcset", "data-src", "data-srcset", "data-original"])
          image.removeAttribute(attribute);
        if (!src) continue;
        try {
          const asset = new URL(src, url);
          if (asset.protocol !== "https:" || asset.href.length > 2048) continue;
          asset.hash = "";
          image.setAttribute("src", asset.href);
          figures.add(asset.href);
        } catch { /* One broken image must not drop its task. */ }
      }
      const html = copy.outerHTML;
      if (new TextEncoder().encode(html).length > 512 * 1024) return null;
      const source = new URL(url.pathname.replace(/\/$/, ""), "https://codeforces.com");
      const input = property(".input-file"), output = property(".output-file");
      return { problem: {
        name: compact(name).slice(0, 512),
        group: compact(group).slice(0, 512),
        url: source.href,
        timeLimit: Math.round(number(time) * (/\bms\b|millisecond|миллисекунд/i.test(time) ? 1 : 1000)),
        memoryLimit: Math.round(number(memory) * (/\bgb\b|gigabyte|гигабайт/i.test(memory) ? 1024 : 1)),
        interactive: !!statement.querySelector(".interaction") || /interactive|интерактив/i.test(name),
        input: { type: !input || /^(standard input|stdin|стандартный ввод|стандартный поток ввода)$/i.test(input) ? "stdin" : "file" },
        output: { type: !output || /^(standard output|stdout|стандартный вывод|стандартный поток вывода)$/i.test(output) ? "stdout" : "file" },
        tests,
        batch: { id: batch, size: urls.length },
        statement: { html, images: [], imageCount: Math.min(figures.size, 32) },
      }, figures: [...figures].slice(0, 32) };
    } catch {
      // Keep the rest of the round available if one task failed to load.
      return null;
    }
  }
  const results = new Array(urls.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, async () => {
    while (next < urls.length) {
      const index = next++;
      results[index] = await read(urls[index]);
    }
  }));
  const tasks = results.filter(Boolean);
  return tasks.length ? { tasks, expected: urls.length } : { error: "Не удалось прочитать условия. Проверь доступ к задачам в браузере." };
})();
