const button = document.querySelector("#import");
const status = document.querySelector("#status");
const port = document.querySelector("#port");
async function pool(values, width, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, values.length) }, async () => {
    while (next < values.length) await work(values[next++]);
  }));
}

async function send() {
  if (!port.reportValidity() || !port.value) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https:\/\/(www\.)?codeforces\.com\//.test(tab.url ?? ""))
    throw Error("Сначала открой задачу или раунд на Codeforces.");
  await chrome.storage.local.set({ port: port.value });
  const receiver = "http://127.0.0.1:" + port.value;
  let health;
  try {
    const response = await fetch(receiver + "/health", { signal: AbortSignal.timeout(2500) });
    health = await response.json();
  } catch {
    throw Error("Открой «Импорт задач из браузера» в belemde и проверь порт.");
  }
  if (health?.product !== "belemde" || !health.codeforcesStatements)
    throw Error("На этом порту не найден приёмник условий belemde.");

  status.textContent = "Читаю задачи. Оставь это окно открытым.";
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["capture.js"] });
  if (!result?.tasks) throw Error(result?.error ?? "Не удалось прочитать страницу.");
  let sent = 0;
  let missing = 0;
  const pending = [];
  let pendingBytes = 16;
  const encoder = new TextEncoder();
  async function transmit() {
    if (!pending.length) return;
    const response = await fetch(receiver + "/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: health.codeforcesBatch ? '{"problems":[' + pending.join(",") + "]}" : pending[0],
      signal: AbortSignal.timeout(16000),
    });
    if (!response.ok) throw Error((await response.json()).error ?? "Приёмник отклонил задачу.");
    sent += pending.length;
    pending.length = 0;
    pendingBytes = 16;
  }
  // Bound image memory and let belemde receive the first tasks while later images are loading.
  for (let start = 0; start < result.tasks.length; start += 8) {
    const group = result.tasks.slice(start, start + 8);
    status.textContent = "Готовлю изображения · передано " + sent + "/" + result.expected;
    const jobs = new Map();
    const sizes = new Map();
    for (const { problem, figures } of group) {
      sizes.set(problem, 0);
      for (const url of new Set(figures)) {
        if (!jobs.has(url)) jobs.set(url, []);
        jobs.get(url).push(problem);
      }
    }
    await pool([...jobs], 4, async ([url, problems]) => {
      const asset = await figure(url);
      for (const problem of problems) {
        const size = sizes.get(problem) + (asset?.data.length ?? 0);
        if (asset && size <= 2 * 1024 * 1024) {
          problem.statement.images.push(asset);
          sizes.set(problem, size);
        } else missing++;
      }
    });
    for (const { problem } of group) {
      const payload = JSON.stringify(problem);
      const bytes = encoder.encode(payload).length + 1;
      if (pending.length >= 16 || pendingBytes + bytes > 8 * 1024 * 1024) await transmit();
      pending.push(payload);
      pendingBytes += bytes;
      if (!health.codeforcesBatch) await transmit();
    }
    await transmit();
  }
  const incomplete = sent < result.expected ? " Доступные страницы переданы, остальные можно импортировать повторно." : "";
  const skippedImages = missing ? " Пропущено изображений: " + missing + "." : "";
  status.textContent = "Передано " + sent + "/" + result.expected + ". Подтверди импорт в belemde." + incomplete + skippedImages;
}

chrome.storage.local.get("port").then(({ port: saved }) => {
  if (saved) port.value = saved;
});
button.addEventListener("click", async () => {
  button.disabled = true;
  try {
    await send();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

const connectionForm = document.querySelector("#connection-form");
if (connectionForm) {
  const code = document.querySelector("#connection-code");
  const hint = document.querySelector("#connection-status");
  const forget = document.querySelector("#connection-forget");
  function showConnection(connected) {
    connectionForm.hidden = connected;
    forget.hidden = !connected;
    hint.textContent = connected ? "Расширение связано с IDE. Можно закрыть это меню."
      : "Введите код из belemde. Используется аккаунт Codeforces этого браузера.";
  }
  chrome.storage.local.get("codeforcesConnection").then(value => showConnection(!!value.codeforcesConnection));
  async function requestConnection(action, payload = {}) {
    try {
      const result = await chrome.runtime.sendMessage({ target: "belemde-background", action, ...payload });
      if (!result?.ok) throw Error(result?.error ?? "Связь с IDE недоступна.");
      showConnection(action === "pair");
    } catch (error) { hint.textContent = error.message; }
  }
  connectionForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!port.reportValidity() || !connectionForm.reportValidity()) return;
    await requestConnection("pair", { port: Number(port.value), code: code.value.trim().toLowerCase() });
  });
  forget.addEventListener("click", () => { void requestConnection("disconnect"); });
}
