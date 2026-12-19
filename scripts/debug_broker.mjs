// Private debugger broker. Native parent owns the kill-on-close Job containing this entire tree.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StringDecoder } from "node:string_decoder";

export function parseMI(line) {
  if (line.length > 2 * 1024 * 1024) throw Error("GDB record exceeds limit");
  const m = /^(\d*)([\^*=+~@&])(.*)$/.exec(line);
  if (!m) return null;
  let s = m[3],
    i = 0,
    nodes = 0;
  function str() {
    if (s[i++] !== '"') throw Error("Expected MI string");
    const bytes = [];
    while (i < s.length) {
      let c = s[i++];
      if (c === '"') return Buffer.concat(bytes).toString("utf8");
      if (c === "\\") {
        c = s[i++];
        const table = {
          n: "\n",
          r: "\r",
          t: "\t",
          b: "\b",
          f: "\f",
          v: "\v",
          a: "\x07",
          e: "\x1b",
          "\\": "\\",
          '"': '"',
          "'": "'",
        };
        if (/[0-7]/.test(c ?? "")) {
          let code = c;
          while (code.length < 3 && /[0-7]/.test(s[i] ?? "")) code += s[i++];
          bytes.push(Buffer.from([parseInt(code, 8)]));
        } else if (c === "x") {
          const h = /^[a-f\d]{1,2}/i.exec(s.slice(i));
          if (!h) throw Error("Invalid MI hex");
          i += h[0].length;
          bytes.push(Buffer.from([parseInt(h[0], 16)]));
        } else if (Object.hasOwn(table, c)) bytes.push(Buffer.from(table[c]));
        else throw Error("Invalid MI escape");
      } else {
        if (c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdbff) c += s[i++];
        bytes.push(Buffer.from(c));
      }
    }
    throw Error("Truncated MI string");
  }
  function key() {
    const a = i;
    while (/[a-zA-Z\d_\-.]/.test(s[i] ?? "")) i++;
    if (i === a || s[i++] !== "=") throw Error("Invalid MI key");
    return s.slice(a, i - 1);
  }
  function value(depth = 0) {
    if (depth > 32 || ++nodes > 100000) throw Error("MI nesting limit");
    if (s[i] === '"') return str();
    if (s[i] === "{") {
      i++;
      const o = {};
      while (s[i] !== "}") {
        const k = key();
        o[k] = value(depth + 1);
        if (s[i] !== ",") break;
        i++;
      }
      if (s[i++] !== "}") throw Error("Truncated MI tuple");
      return o;
    }
    if (s[i] === "[") {
      i++;
      const a = [];
      while (s[i] !== "]") {
        if (s[i] !== "{" && s[i] !== "[" && s[i] !== '"') key();
        a.push(value(depth + 1));
        if (s[i] !== ",") break;
        i++;
      }
      if (s[i++] !== "]") throw Error("Truncated MI list");
      return a;
    }
    throw Error("Invalid MI value");
  }
  if ("~@&".includes(m[2])) {
    const text = str();
    return { type: m[2], text };
  }
  const end = s.indexOf(",");
  const cls = end < 0 ? s : s.slice(0, end),
    data = {};
  i = end < 0 ? s.length : end + 1;
  while (i < s.length) {
    const k = key();
    data[k] = value();
    if (i === s.length) break;
    if (s[i++] !== ",") throw Error("Invalid MI result");
  }
  return { token: m[1] ? Number(m[1]) : null, type: m[2], cls, data };
}
const quote = (v) => JSON.stringify(String(v));
const short = (s, n = 4096) => String(s ?? "").slice(0, n);
const samePath = (a, b) =>
  a && b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

class Protocol {
  constructor(child, onEvent, kind) {
    this.child = child;
    this.onEvent = onEvent;
    this.kind = kind;
    this.serial = 0;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    child.on("error", (e) => this.fail(e));
    child.on("exit", (code) =>
      this.fail(Error(`${kind} завершился (${code})`)),
    );
    if (kind === "GDB") {
      let buffer = "";
      child.stdout.on("data", (b) => {
        buffer += b.toString("utf8");
        if (buffer.length > 2 * 1024 * 1024)
          return this.fail(Error("GDB output limit"));
        let i;
        while ((i = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, i).replace(/\r$/, "");
          buffer = buffer.slice(i + 1);
          try {
            this.mi(line);
          } catch (e) {
            this.fail(e);
          }
        }
      });
    } else
      child.stdout.on("data", (b) => {
        try {
          this.dap(b);
        } catch (e) {
          this.fail(e);
        }
      });
    child.stderr.on("data", (b) =>
      this.onEvent({ type: "log", text: b.toString("utf8").slice(0, 4096) }),
    );
  }
  fail(e) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
    this.onEvent({ type: "closed", error: String(e) });
  }
  request(command, args = {}, timeout = 8000) {
    if (this.closed) return Promise.reject(Error("Адаптер завершён"));
    if (this.pending.size >= 128)
      return Promise.reject(Error("Очередь отладчика заполнена"));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          Error(
            `${command}: истекло время ответа отладчика. Stop завершит сессию.`,
          ),
        );
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      if (this.kind === "GDB") this.child.stdin.write(`${id}${command}\n`);
      else this.write({ seq: id, type: "request", command, arguments: args });
    });
  }
  write(v) {
    const b = Buffer.from(JSON.stringify(v));
    this.child.stdin.write(`Content-Length: ${b.length}\r\n\r\n`);
    this.child.stdin.write(b);
  }
  settle(id, ok, result) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    ok ? p.resolve(result) : p.reject(Error(String(result)));
  }
  mi(line) {
    const r = parseMI(line);
    if (!r) return;
    if (r.type === "^") {
      this.settle(
        r.token,
        r.cls !== "error",
        r.cls === "error" ? r.data.msg : r.data,
      );
      return;
    }
    this.onEvent(r);
  }
  dap(b) {
    this.buffer = Buffer.concat([this.buffer, b]);
    while (this.buffer.length) {
      const i = this.buffer.indexOf("\r\n\r\n");
      if (i < 0) {
        if (this.buffer.length > 8192) throw Error("DAP header limit");
        return;
      }
      const m = /^Content-Length:\s*(\d+)\s*$/im.exec(
        this.buffer.subarray(0, i).toString("ascii"),
      );
      if (!m) throw Error("DAP missing length");
      const size = Number(m[1]);
      if (size < 2 || size > 16 * 1024 * 1024) throw Error("DAP message limit");
      if (this.buffer.length < i + 4 + size) return;
      const value = JSON.parse(
        this.buffer.subarray(i + 4, i + 4 + size).toString("utf8"),
      );
      this.buffer = this.buffer.subarray(i + 4 + size);
      if (value.type === "response")
        this.settle(
          value.request_seq,
          value.success,
          value.success ? value.body : value.message,
        );
      else this.onEvent(value);
    }
  }
}

class Session {
  constructor(spec, emit) {
    this.spec = spec;
    this.emit = emit;
    this.state = {
      id: spec.id,
      active: true,
      phase: "starting",
      stopId: 0,
      frames: [],
      threads: [],
      breakpoints: [],
      pids: [process.pid],
      stdout: "",
      stderr: "",
      reason: "Подготовка",
    };
    this.generation = 0;
    this.totalOutput = 0;
    this.finished = false;
    this.ready = false;
    this.refs = new Map();
    this.frameRefs = new Map();
    this.nextRef = 1;
    this.vars = [];
    this.nextVar = 1;
    this.log = "";
  }
  publish(patch = {}) {
    Object.assign(this.state, patch);
    this.emit({ event: "state", state: this.state });
  }
  pid(pid) {
    if (Number.isInteger(Number(pid)) && !this.state.pids.includes(Number(pid)))
      this.state.pids.push(Number(pid));
  }
  output(text, category = "stdout") {
    if (this.finished) return;
    const b = Buffer.from(text);
    this.totalOutput += b.length;
    const remaining = Math.max(
      0,
      this.spec.outputBytes -
        Buffer.byteLength(this.state.stdout) -
        Buffer.byteLength(this.state.stderr),
    );
    this.state[category] += b.subarray(0, remaining).toString("utf8");
    if (this.totalOutput > this.spec.outputBytes) {
      this.finish("Лимит вывода", "output_limit");
      return;
    }
    if (!this.outputTimer)
      this.outputTimer = setTimeout(() => {
        this.outputTimer = null;
        this.publish();
      }, 80);
  }
  finish(reason, phase = "terminated") {
    if (this.finished) return;
    this.finished = true;
    this.generation++;
    clearTimeout(this.outputTimer);
    clearInterval(this.fileTimer);
    this.publish({ phase, reason, frames: [], threads: [], active: false });
    setTimeout(() => process.exit(phase === "error" ? 1 : 0), 30);
  }
  stopped(reason) {
    this.generation++;
    this.refs.clear();
    this.cachedBytes=0;
    this.frameRefs.clear();
    this.vars = [];
    this.nextRef = 1;
    this.state.stopId++;
    this.publish({ phase: "paused", reason, frames: [], threads: [] });
    return this.generation;
  }
  checkStop(args) {
    if (this.state.phase !== "paused" || args.stopId !== this.state.stopId)
      throw Error("Остановка уже изменилась");
  }
  ref(data) {
    const id = this.nextRef++;
    if (id > 2000) throw Error("Достигнут предел раскрытых переменных");
    this.refs.set(id, data);
    return id;
  }
  frame(id) {
    const f = this.frameRefs.get(id);
    if (!f) throw Error("Кадр стека уже изменился");
    return f;
  }
  spawn(exe, args, options = {}) {
    if (
      typeof exe !== "string" ||
      exe.includes("\0") ||
      args.some((a) => typeof a !== "string" || a.includes("\0"))
    )
      throw Error("Неверный argv отладчика");
    const child = spawn(exe, args, {
      cwd: this.spec.directory,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      ...options,
    });
    this.pid(child.pid);
    return child;
  }
  async start() {
    if (this.spec.language === "cpp") await this.cpp();
    else await this.python();
  }
  async cpp() {
    if (!fs.existsSync(this.spec.executable)) {
      this.publish({ reason: "Компиляция для отладки…" });
      if (
        this.spec.tool.arguments.some(
          (a) => /^-(?:c|S|E|M.*)$/.test(a) || a.startsWith("@"),
        )
      )
        throw Error(
          "Для отладки нужны обычные аргументы компиляции, без -c/-E/-M и @файлов",
        );
      const compiler = this.spawn(this.spec.tool.executable, [
        ...this.spec.tool.arguments,
        "-O0",
        "-g3",
        "-fno-omit-frame-pointer",
        this.spec.sourcePath,
        "-o",
        this.spec.executable,
      ]);
      let message = "";
      for (const pipe of [compiler.stdout, compiler.stderr])
        pipe.on(
          "data",
          (b) => (message = (message + b.toString("utf8")).slice(-32768)),
        );
      const code = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("Компиляция для отладки: превышен лимит времени")),
          this.spec.compileMs ?? 30000,
        );
        compiler.once("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        compiler.once("exit", (c) => {
          clearTimeout(timer);
          resolve(c);
        });
      });
      if (code !== 0) throw Error("Ошибка компиляции для отладки:\n" + message);
    }
    const g = this.spawn(this.spec.debugger, [
      "--nx",
      "--nh",
      "--quiet",
      "--interpreter=mi2",
    ]);
    this.protocol = new Protocol(g, (r) => this.gdbEvent(r), "GDB");
    for (const c of [
      "-gdb-set pagination off",
      "-gdb-set auto-load off",
      "-gdb-set confirm off",
      "-gdb-set mi-async on",
      "-gdb-set print elements 100",
      "-gdb-set print repeats 5",
      "-gdb-set may-call-functions off",
      "-enable-pretty-printing",
    ])
      await this.protocol.request(c);
    let printers = false;
    try {
      const share = path.resolve(this.spec.tool.executable, "../../share");
      for (const folder of fs
        .readdirSync(share)
        .filter((n) => /^gcc-/.test(n))
        .sort()
        .reverse()) {
        const p = path.join(share, folder, "python");
        if (!fs.existsSync(path.join(p, "libstdcxx/v6/printers.py"))) continue;
        await this.protocol.request(
          "-interpreter-exec console " +
            quote(
              `python import sys; sys.path.insert(0, ${JSON.stringify(p.replaceAll("\\", "/"))}); from libstdcxx.v6 import register_libstdcxx_printers; register_libstdcxx_printers(None)`,
            ),
        );
        printers = true;
        break;
      }
    } catch (e) {
      this.log += "STL: " + e + "\n";
    }
    this.state.prettyPrinters = printers;
    await this.protocol.request(
      "-file-exec-and-symbols " + quote(this.spec.executable),
    );
    await this.setBreakpoints(this.spec.breakpoints ?? []);
    if (this.spec.stopOnEntry)
      await this.protocol.request("-break-insert -t main");
    this.ready = true;
    this.publish({ phase: "running", reason: "Выполняется" });
    this.fileOffsets = { stdout: 0, stderr: 0 };
    this.fileDecoders = {
      stdout: new StringDecoder("utf8"),
      stderr: new StringDecoder("utf8"),
    };
    this.fileTimer = setInterval(() => this.readFiles(), 70);
    await this.protocol.request(
      "-interpreter-exec console " +
        quote("run < input.txt > output.txt 2> error.txt"),
    );
  }
  readFiles() {
    for (const [category, file] of [
      ["stdout", "output.txt"],
      ["stderr", "error.txt"],
    ]) {
      const p = path.join(this.spec.directory, file);
      let handle;
      try {
        handle = fs.openSync(p, "r");
        const size = fs.fstatSync(handle).size,
          offset = this.fileOffsets[category];
        if (size > offset) {
          const b = Buffer.alloc(
            Math.min(size - offset, this.spec.outputBytes + 1),
          );
          fs.readSync(handle, b, 0, b.length, offset);
          this.fileOffsets[category] += b.length;
          this.output(this.fileDecoders[category].write(b), category);
        }
      } catch (e) {
        if (e.code !== "ENOENT") this.log += String(e).slice(0, 512);
      } finally {
        if (handle !== undefined) fs.closeSync(handle);
      }
    }
  }
  gdbEvent(r) {
    if (this.finished) return;
    if (r.type === "closed") {
      this.finish(r.error, "error");
      return;
    }
    if (r.type === "log" || r.type === "&") {
      this.log = (this.log + (r.text ?? "")).slice(-8192);
      return;
    }
    if (r.type === "=" && r.cls === "thread-group-started")
      this.pid(r.data.pid);
    if (r.type === "@") this.output(r.text);
    if (r.type === "*" && r.cls === "running") {
      this.generation++;
      this.publish({
        phase: "running",
        reason: "Выполняется",
        frames: [],
        threads: [],
      });
    }
    if (r.type === "*" && r.cls === "stopped") {
      if (r.data.reason?.startsWith("exited")) {
        this.readFiles();
        this.finish(
          r.data.reason === "exited-normally"
            ? "Программа завершена"
            : `Программа завершена: ${r.data["exit-code"] ?? r.data.reason}`,
        );
        return;
      }
      const reason =
        r.data.reason === "breakpoint-hit"
          ? "Точка останова"
          : r.data.reason === "signal-received"
            ? `Сигнал ${r.data["signal-name"]}: ${r.data["signal-meaning"] ?? ""}`
            : "Шаг";
      const generation = this.stopped(reason);
      this.thread = String(r.data["thread-id"] ?? "1");
      void this.loadGdbStack(this.thread, generation).catch((e) => {
        if (generation === this.generation) this.publish({ detail: short(e) });
      });
    }
  }
  async loadGdbStack(thread, generation) {
    const t = await this.protocol.request("-thread-info");
    const rows = await this.protocol.request(
      `-stack-list-frames --thread ${thread} 0 63`,
    );
    if (generation !== this.generation) return;
    const frames = (rows.stack ?? []).map((f) => {
      const id = this.nextRef++;
      const row = {
        id,
        name: short(f.func, 256),
        line: Number(f.line ?? 0),
        source: f.fullname ?? f.file ?? "",
        column: 1,
        threadId: thread,
        level: Number(f.level),
      };
      row.ownSource = samePath(row.source, this.spec.sourcePath);
      this.frameRefs.set(id, row);
      return row;
    });
    this.publish({
      frames,
      threadId: thread,
      threads: (t.threads ?? []).map((t) => ({
        id: String(t.id),
        name: short(t["target-id"] ?? t.name ?? t.id, 120),
      })),
    });
  }
  async setBreakpoints(points) {
    if (points.length > 256) throw Error("Не более 256 точек");
    if (this.spec.language === "cpp") {
      if (this.ready && this.state.phase !== "paused")
        throw Error("Приостановите выполнение для изменения точек");
      if (this.breakIds?.length)
        await this.protocol.request("-break-delete " + this.breakIds.join(" "));
      this.breakIds = [];
      const verified = [];
      for (const p of points) {
        if (p.enabled === false) continue;
        try {
          const c = `-break-insert ${p.condition ? "-c " + quote(p.condition) + " " : ""}${quote(this.spec.sourcePath + ":" + p.line)}`;
          const r = await this.protocol.request(c);
          const b = r.bkpt;
          this.breakIds.push(b.number);
          verified.push({
            line: p.line,
            actualLine: Number(b.line ?? p.line),
            verified: b.addr !== "<PENDING>",
            message: b.pending ?? "",
            id: b.number,
          });
        } catch (e) {
          verified.push({ line: p.line, verified: false, message: short(e) });
        }
      }
      this.publish({ breakpoints: verified });
    } else {
      const r = await this.protocol.request("setBreakpoints", {
        source: { path: this.spec.sourcePath },
        breakpoints: points
          .filter((p) => p.enabled !== false)
          .map((p) => ({
            line: p.line,
            ...(p.condition ? { condition: p.condition } : {}),
          })),
        sourceModified: false,
      });
      const enabled = points.filter((p) => p.enabled !== false);
      this.publish({
        breakpoints: (r.breakpoints ?? []).map((p, i) => ({
          line: enabled[i]?.line,
          actualLine: p.line,
          verified: !!p.verified,
          message: short(p.message),
          id: p.id,
        })),
      });
    }
    this.spec.breakpoints = points;
    return this.state.breakpoints;
  }
  async python() {
    const env = {
      PYDEVD_USE_CYTHON: "NO",
      PYDEVD_USE_FRAME_EVAL: "NO",
      PYDEVD_DISABLE_FILE_VALIDATION: "1",
      PYDEVD_LOAD_NATIVE_LIB: "NO",
    };
    const adapter = this.spawn(
      this.spec.tool.executable,
      [
        "-I",
        "-B",
        path.join(
          path.dirname(fileURLToPath(import.meta.url)),
          "debugpy/adapter",
        ),
      ],
      { env: { ...process.env, ...env } },
    );
    this.protocol = new Protocol(
      adapter,
      (r) => this.pythonEvent(r, env),
      "DAP",
    );
    await this.protocol.request("initialize", {
      clientID: "sport-ide",
      adapterID: "python",
      pathFormat: "path",
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsVariablePaging: false,
      supportsRunInTerminalRequest: true,
      supportsProgressReporting: false,
      supportsInvalidatedEvent: true,
      supportsArgsCanBeInterpretedByShell: false,
    });
    this.launch = this.protocol.request(
      "launch",
      {
        name: "Sport IDE",
        type: "python",
        request: "launch",
        program: this.spec.sourcePath,
        cwd: this.spec.directory,
        console: "integratedTerminal",
        python: [this.spec.tool.executable, ...this.spec.tool.arguments],
        pythonArgs: ["-B", "-u"],
        justMyCode: true,
        subProcess: false,
        stopOnEntry: !!this.spec.stopOnEntry,
        redirectOutput: false,
        env,
      },
      30000,
    );
    this.launch.catch(() => {});
    await this.initialized();
    await this.setBreakpoints(this.spec.breakpoints ?? []);
    await this.protocol.request("setExceptionBreakpoints", {
      filters: this.spec.breakOnException === false ? [] : ["uncaught"],
    });
    this.ready = true;
    await this.protocol.request("configurationDone");
    await this.launch;
    if (this.state.phase === "starting")
      this.publish({ phase: "running", reason: "Выполняется" });
  }
  initialized() {
    if (this.didInitialize) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.initResolve = resolve;
      setTimeout(() => {
        if (!this.didInitialize)
          reject(Error("Python adapter не инициализирован"));
      }, 20000).unref();
    });
  }
  pythonEvent(r, env) {
    if (this.finished) return;
    if (r.type === "closed") {
      this.finish(r.error, "error");
      return;
    }
    if (r.type === "log") {
      this.log = (this.log + r.text).slice(-8192);
      return;
    }
    if (r.type === "request") {
      if (r.command !== "runInTerminal") {
        this.protocol.write({
          seq: 0,
          type: "response",
          request_seq: r.seq,
          command: r.command,
          success: false,
          message: "Unsupported client request",
        });
        return;
      }
      try {
        const a = r.arguments;
        if (a.argsCanBeInterpretedByShell)
          throw Error("Shell requests are disabled");
        if (
          !samePath(a.args?.[0], this.spec.tool.executable) ||
          !samePath(a.cwd, this.spec.directory)
        )
          throw Error("Unexpected launcher scope");
        const child = this.spawn(a.args[0], a.args.slice(1), {
          env: { ...process.env, ...env, ...a.env },
        });
        this.launcher = child;
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (b) => this.output(b));
        child.stderr.on("data", (b) => this.output(b, "stderr"));
        child.stdin.on("error", () => {});
        child.stdin.end(this.spec.input ?? "");
        child.on("error", (e) => this.finish(String(e), "error"));
        this.protocol.write({
          seq: 0,
          type: "response",
          request_seq: r.seq,
          command: r.command,
          success: true,
          body: { processId: child.pid },
        });
      } catch (e) {
        this.protocol.write({
          seq: 0,
          type: "response",
          request_seq: r.seq,
          command: r.command,
          success: false,
          message: String(e),
        });
      }
      return;
    }
    if (r.event === "initialized") {
      this.didInitialize = true;
      this.initResolve?.();
    }
    if (r.event === "process") this.pid(r.body.systemProcessId);
    if (r.event === "continued") {
      this.generation++;
      this.publish({
        phase: "running",
        reason: "Выполняется",
        frames: [],
        threads: [],
      });
    }
    if (r.event === "stopped") {
      const generation = this.stopped(
        r.body.reason === "exception"
          ? `Исключение: ${r.body.description ?? r.body.text ?? ""}`
          : r.body.reason === "breakpoint"
            ? "Точка останова"
            : r.body.reason === "entry"
              ? "Начало программы"
              : "Шаг",
      );
      this.thread = r.body.threadId;
      void this.loadPythonStack(this.thread, generation).catch((e) => {
        if (generation === this.generation) this.publish({ detail: short(e) });
      });
    }
    if (r.event === "breakpoint" && r.body?.breakpoint) {
      const p = r.body.breakpoint;
      this.state.breakpoints = this.state.breakpoints.map((b) =>
        b.id === p.id
          ? {
              ...b,
              verified: p.verified,
              actualLine: p.line,
              message: short(p.message),
            }
          : b,
      );
      this.publish();
    }
    if (r.event === "output" && ["stdout", "stderr"].includes(r.body.category))
      this.output(r.body.output, r.body.category);
    if (r.event === "exited") this.state.exitCode = r.body.exitCode;
    if (r.event === "terminated")
      this.finish(
        `Программа завершена${this.state.exitCode ? ": " + this.state.exitCode : ""}`,
      );
  }
  async loadPythonStack(thread, generation) {
    const t = await this.protocol.request("threads");
    const r = await this.protocol.request("stackTrace", {
      threadId: thread,
      startFrame: 0,
      levels: 64,
    });
    if (generation !== this.generation) return;
    const frames = (r.stackFrames ?? []).map((f) => {
      const row = {
        id: f.id,
        name: short(f.name, 256),
        source: f.source?.path ?? "",
        line: f.line,
        column: f.column,
        ownSource: samePath(f.source?.path, this.spec.sourcePath),
        threadId: thread,
      };
      this.frameRefs.set(f.id, row);
      return row;
    });
    this.publish({
      frames,
      threadId: thread,
      threads: (t.threads ?? []).slice(0, 64),
    });
  }
  async scopes(args) {
    this.checkStop(args);
    const frame = this.frame(args.frameId),
      generation = this.generation;
    let result;
    if (this.spec.language === "python") {
      const r = await this.protocol.request("scopes", { frameId: frame.id });
      this.checkStop(args);
      if (generation !== this.generation)
        throw Error("Остановка уже изменилась");
      result = (r.scopes ?? [])
        .filter((s) => s.name !== "Return Values")
        .map((s) => ({
          name: s.name,
          reference: this.ref({ kind: "python", value: s.variablesReference }),
          namedVariables: s.namedVariables ?? 0,
        }));
    } else {
      const r = await this.protocol.request(
        `-stack-list-variables --thread ${frame.threadId} --frame ${frame.level} --simple-values`,
      );
      this.checkStop(args);
      if (generation !== this.generation)
        throw Error("Остановка уже изменилась");
      result = [
        {
          name: "Локальные",
          reference: this.ref({
            kind: "locals",
            frame,
            values: (r.variables ?? []).slice(0, 200),
          }),
          namedVariables: (r.variables ?? []).length,
        },
      ];
    }
    if (generation !== this.generation) throw Error("Остановка уже изменилась");
    return result;
  }
  async variables(args) {
    this.checkStop(args);
    const ref = this.refs.get(args.reference);
    if (!ref) throw Error("Переменные уже изменились");
    const generation = this.generation,
      start = Math.max(0, args.start ?? 0),
      count = Math.max(1, Math.min(100, args.count ?? 100));
    let values;
    if (ref.kind === "python") {
      // Pinned debugpy does not implement DAP start/count. Page its bounded reply ourselves.
      const r = ref.children ?? await this.protocol.request("variables", {variablesReference: ref.value});
      this.checkStop(args);
      if (generation !== this.generation)
        throw Error("Остановка уже изменилась");
      if(!ref.children){const size=Buffer.byteLength(JSON.stringify(r));this.cachedBytes??=0;if(this.cachedBytes+size<=8*1024*1024){ref.children=r;this.cachedBytes+=size;}}
      values = (r.variables ?? []).slice(start, start+count).map((v) => ({
        name: short(v.name, 256),
        value: short(v.value, 2048),
        type: short(v.type, 256),
        reference: v.variablesReference
          ? this.ref({ kind: "python", value: v.variablesReference })
          : 0,
        namedVariables: v.namedVariables ?? 0,
        indexedVariables: v.indexedVariables ?? 0,
        expression: v.evaluateName ?? "",
      }));
    } else if (ref.kind === "locals") {
      values = [];
      for (const v of ref.values.slice(start, start + count)) {
        this.checkStop(args);
        if (generation !== this.generation)
          throw Error("Остановка уже изменилась");
        try {
          if (typeof v.value === "string" && /^(?:(?:const|volatile|unsigned|signed|short|long|bool|char|int|float|double)\s*)+$/.test(v.type ?? ""))
            values.push({ name: v.name, type: v.type, value: short(v.value, 2048), reference: 0, expression: v.name });
          else
            values.push(await this.gdbExpression(args, ref.frame, v.name));
        } catch (e) {
          values.push({
            name: v.name,
            value: v.value ?? "<недоступно>",
            type: v.type ?? "",
            reference: 0,
            error: short(e),
          });
        }
      }
    } else {
      const r = await this.protocol.request(
        `-var-list-children --all-values ${quote(ref.name)} ${start} ${start + count}`,
      );
      this.checkStop(args);
      if (generation !== this.generation)
        throw Error("Остановка уже изменилась");
      values = (r.children ?? [])
        .slice(0, count)
        .map((v) => this.gdbVariable(v, v.exp ?? v.name, "", ref.frame));
    }
    if (generation !== this.generation) throw Error("Остановка уже изменилась");
    return values;
  }
  gdbVariable(v, name, expression, frame) {
    return {
      name: short(name, 256),
      value: short(v.value ?? "<недоступно>", 2048),
      type: short(v.type, 256),
      reference:
        Number(v.numchild) > 0 || v.has_more === "1"
          ? this.ref({ kind: "gdb", name: v.name, frame })
          : 0,
      namedVariables: Number(v.numchild ?? 0),
      indexedVariables: 0,
      expression,
    };
  }
  async gdbExpression(args, frame, expression) {
    const generation = this.generation, name = `ide_${this.nextVar++}`;
    const result = await this.protocol.request(
      `-var-create --thread ${frame.threadId} --frame ${frame.level} ${name} * ${quote(expression)}`,
      {}, 4000,
    );
    try {
      this.checkStop(args);
      if (generation !== this.generation) throw Error("Остановка уже изменилась");
      this.vars.push(name);
      return this.gdbVariable(result, expression, expression, frame);
    } catch (error) {
      await this.protocol.request("-var-delete " + quote(name)).catch(() => {});
      throw error;
    }
  }
  async evaluate(args) {
    this.checkStop(args);
    if (
      typeof args.expression !== "string" ||
      !args.expression.trim() ||
      args.expression.length > 1024 ||
      args.expression.includes("\0")
    )
      throw Error("Выражение должно быть до 1024 символов");
    const frame = this.frame(args.frameId),
      generation = this.generation;
    let result;
    if (this.spec.language === "python") {
      const r = await this.protocol.request(
        "evaluate",
        { expression: args.expression, frameId: frame.id, context: "watch" },
        4000,
      );
      this.checkStop(args);
      if (generation !== this.generation)
        throw Error("Остановка уже изменилась");
      result = {
        value: short(r.result, 4096),
        type: short(r.type, 256),
        reference: r.variablesReference
          ? this.ref({ kind: "python", value: r.variablesReference })
          : 0,
        namedVariables: r.namedVariables ?? 0,
        indexedVariables: r.indexedVariables ?? 0,
      };
    } else if (/^[A-Za-z_]\w*(?:(?:\.|->)[A-Za-z_]\w*)*$/.test(args.expression.trim())) {
      result = await this.gdbExpression(args, frame, args.expression.trim());
    } else {
      const r = await this.protocol.request(
        `-data-evaluate-expression --thread ${frame.threadId} --frame ${frame.level} ${quote(args.expression)}`,
        {},
        4000,
      );
      result = { value: short(r.value), reference: 0 };
    }
    if (generation !== this.generation) throw Error("Остановка уже изменилась");
    return result;
  }
  async motion(action, args) {
    this.checkStop(args);
    const previous = { ...this.state },
      generation = this.generation;
    this.publish({ phase: "moving", reason: "Шаг…" });
    try {
      if (this.spec.language === "cpp") {
        for (const name of this.vars)
          await this.protocol
            .request("-var-delete " + quote(name))
            .catch(() => {});
        this.vars = [];
        const cmd = {
          continue: "-exec-continue",
          next: "-exec-next",
          stepIn: "-exec-step",
          stepOut: "-exec-finish",
        }[action];
        if (!cmd) throw Error("Unknown motion");
        await this.protocol.request(cmd + ` --thread ${this.thread}`);
      } else
        await this.protocol.request(
          {
            continue: "continue",
            next: "next",
            stepIn: "stepIn",
            stepOut: "stepOut",
          }[action],
          { threadId: this.thread, singleThread: false },
        );
      if (generation === this.generation) {
        this.generation++;
        this.publish({
          phase: "running",
          reason: "Выполняется",
          frames: [],
          threads: [],
        });
      }
    } catch (e) {
      if (generation === this.generation) this.publish(previous);
      throw e;
    }
    return {};
  }
  async command(action, args) {
    if (this.finished) throw Error("Сессия завершена");
    if (["continue", "next", "stepIn", "stepOut"].includes(action))
      return this.motion(action, args);
    if (action === "pause") {
      if (this.state.phase !== "running")
        throw Error("Программа не выполняется");
      if (this.spec.language === "cpp")
        await this.protocol.request("-exec-interrupt --all");
      else
        await this.protocol.request("pause", {
          threadId: this.thread ?? this.state.threads[0]?.id ?? 1,
        });
      return {};
    }
    if (action === "scopes") return this.scopes(args);
    if (action === "variables") return this.variables(args);
    if (action === "evaluate") return this.evaluate(args);
    if (action === "breakpoints") {
      if (this.ready && this.state.phase !== "paused")
        throw Error("Приостановите программу для изменения точек");
      return this.setBreakpoints(args.breakpoints ?? []);
    }
    if (action === "thread") {
      this.checkStop(args);
      this.thread =
        this.spec.language === "cpp"
          ? String(args.threadId)
          : Number(args.threadId);
      const generation = ++this.generation;
      this.state.stopId++;
      this.refs.clear();
      this.frameRefs.clear();
      this.nextRef = 1;
      this.publish({ frames: [], threadId: this.thread });
      if (this.spec.language === "cpp")
        await this.loadGdbStack(String(args.threadId), generation);
      else await this.loadPythonStack(Number(args.threadId), generation);
      return {};
    }
    throw Error("Неизвестная команда отладчика");
  }
}

if (
  process.argv[1] &&
  samePath(process.argv[1], fileURLToPath(import.meta.url))
) {
  let session;
  const emit = (v) => process.stdout.write(JSON.stringify(v) + "\n");
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("line", (line) => {
    let msg;
    try {
      if (line.length > 20 * 1024 * 1024) throw Error("Command limit");
      msg = JSON.parse(line);
    } catch (e) {
      emit({ fatal: String(e) });
      process.exit(1);
    }
    if (msg.action === "start") {
      if (session) {
        emit({ reply: msg.seq, error: "Session already started" });
        return;
      }
      session = new Session(msg.spec, emit);
      void session
        .start()
        .then(() => emit({ reply: msg.seq, result: {} }))
        .catch((e) => {
          emit({ reply: msg.seq, error: String(e) });
          session.finish(String(e), "error");
        });
    } else if (!session) emit({ reply: msg.seq, error: "Session not started" });
    else
      void session
        .command(msg.action, msg.args ?? {})
        .then((result) => emit({ reply: msg.seq, result }))
        .catch((e) => emit({ reply: msg.seq, error: short(e) }));
  });
  input.on("close", () => process.exit(0));
  process.on("uncaughtException", (e) => {
    session?.finish(String(e), "error");
    setTimeout(() => process.exit(1), 50);
  });
}
