function validConnection(value) {
  return value && Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535
    && /^[0-9a-f]{64}$/.test(value.token ?? "");
}

async function localRelay(port, action, body, timeout, signal) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch("http://127.0.0.1:" + port + "/cf/" + action, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    mode: "cors", cache: "no-store", redirect: "error",
    signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
  });
  const reply = await response.json();
  if (!response.ok) {
    const error = new Error(reply.error || "Приёмник belemde недоступен.");
    error.status = response.status;
    throw error;
  }
  return reply;
}
