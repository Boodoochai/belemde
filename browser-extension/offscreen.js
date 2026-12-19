let active = null;

async function listen(connection, signal) {
  const { port, token } = connection;
  let protocol = 6, receipt = null;
  while (!signal.aborted) {
    try {
      if (receipt) {
        if (Date.now() < receipt.until) await localRelay(port, "finish", receipt.payload, 6000, signal);
        receipt = null;
      }
      const next = await localRelay(port, "next", { token, protocol }, 21000, signal);
      if (signal.aborted) return;
      if (!next.job || !/^[0-9a-f]{32}$/.test(next.job.id) || !next.job.request) continue;
      const request = next.job.request;
      let outcome;
      if (request.kind === "import" || request.kind === "materials") {
        try { outcome = request.kind === "materials"
          ? await judgeMaterials(request, port, token, next.job.id, signal)
          : await judgeImport(request, port, signal); }
        catch (error) { outcome = { state: "error", message: String(error.message || error).slice(0, 300) }; }
      } else outcome = request.url.startsWith("https://atcoder.jp/") ? await atcoderExchange(request) : await codeforcesExchange(request);
      if (protocol === 2) delete outcome.program;
      receipt = { payload: { token, id: next.job.id, outcome }, until: Date.now() + 600_000 };
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 403) {
        active = null;
        await chrome.runtime.sendMessage({ target: "belemde-background", action: "revoked", port, token });
        return;
      }
      if (error.status === 426 && protocol > 2) protocol--;
      if (error.status === 400) receipt = null;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "belemde-offscreen" || sender.id !== chrome.runtime.id || sender.tab ||
      (sender.url && ![chrome.runtime.getURL("background.js"), chrome.runtime.getURL("")].includes(sender.url)) ||
      !validConnection(message.connection)) return;
  const { port, token } = message.connection;
  if (active?.port !== port || active?.token !== token) {
    active?.controller.abort();
    const controller = new AbortController();
    active = { port, token, controller };
    void listen(message.connection, controller.signal).catch(() => {
      if (active?.controller === controller) active = null;
    });
  }
  reply({ ok: true });
});
