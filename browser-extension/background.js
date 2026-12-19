importScripts("relay.js");

const storageKey = "codeforcesConnection";
const alarm = "belemde-codeforces";
const offscreenPath = "offscreen.html";
const offscreenUrl = chrome.runtime.getURL(offscreenPath);
let update = Promise.resolve();

function configure() {
  update = update.catch(() => {}).then(async () => {
    const stored = (await chrome.storage.local.get(storageKey))[storageKey];
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl],
    });
    if (!validConnection(stored)) {
      await chrome.alarms.clear(alarm);
      if (contexts.length) await chrome.offscreen.closeDocument();
      return;
    }
    if (!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm, { periodInMinutes: 0.5 });
    if (!contexts.length) await chrome.offscreen.createDocument({
      url: offscreenPath, reasons: ["DOM_PARSER"],
      justification: "Read Codeforces forms and submission history for belemde without opening tabs.",
    });
    await chrome.runtime.sendMessage({ target: "belemde-offscreen", connection: stored });
  });
  return update;
}

function wake() { void configure().catch(() => {}); }

chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(wake);
chrome.alarms.onAlarm.addListener(event => { if (event.name === alarm) wake(); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[storageKey]) wake();
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "belemde-background" || sender.id !== chrome.runtime.id) return;
  const popup = sender.url === chrome.runtime.getURL("popup.html");
  const offscreen = sender.url === offscreenUrl;
  if (!(popup && ["pair", "disconnect"].includes(message.action)) &&
      !(offscreen && message.action === "revoked")) return;
  (async () => {
    if (message.action === "pair") {
      const { port, code } = message;
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[0-9a-f]{32}$/.test(code))
        throw Error("Проверьте порт и код подключения из IDE.");
      const { token } = await localRelay(port, "pair", { code }, 6000);
      const connection = { port, token };
      if (!validConnection(connection)) throw Error("Ответ получен от другого локального сервиса.");
      await chrome.storage.local.set({ [storageKey]: connection, port: String(port) });
      await configure();
    } else {
      const stored = (await chrome.storage.local.get(storageKey))[storageKey];
      if (popup || (stored?.port === message.port && stored?.token === message.token))
        await chrome.storage.local.remove(storageKey);
    }
    reply({ ok: true });
  })().catch(error => reply({ error: error.message }));
  return true;
});
