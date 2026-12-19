import {
  LSPClient,
  LSPPlugin,
  signatureHelp,
  jumpToDefinition,
} from "@codemirror/lsp-client";
import { hoverTooltip, keymap, ViewPlugin } from "@codemirror/view";
import type { EditorView, Tooltip } from "@codemirror/view";
import { setDiagnostics } from "@codemirror/lint";
import type { Diagnostic } from "@codemirror/lint";
import type { Bridge } from "./bridge";
import type { DocumentModel, Settings, Language } from "./model";
import type { CodeEditor } from "./editor";

type Connection = {
  id: string;
  token: symbol;
  language: Language;
  client: LSPClient;
  dead: boolean;
  handlers: Set<(text: string) => void>;
  pending: Set<number | string>;
  uris: Map<string, string>;
  parsed: Set<string>;
  receive?: (text: string) => void;
};
type ClientSlot = {
  token: symbol;
  signature: string;
  promise: Promise<Connection>;
};
export type AnalysisStatus = {
  phase: "basic" | "starting" | "ready" | "error";
  text: string;
  detail: string;
};
export function uriKey(uri: string): string {
  try {
    const u = new URL(uri);
    return u.protocol === "file:"
      ? decodeURIComponent(u.host + u.pathname).toLowerCase()
      : uri;
  } catch {
    return uri;
  }
}

/** Inert parse, allow-listed formatting, no links/images/style/events from docstrings. */
export function sanitizeDocumentation(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html.slice(0, 100000);
  const allowed = new Set([
    "P",
    "BR",
    "PRE",
    "CODE",
    "EM",
    "STRONG",
    "UL",
    "OL",
    "LI",
    "BLOCKQUOTE",
    "SPAN",
    "HR",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
    "TD",
    "TH",
  ]);
  function visit(parent: ParentNode) {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType !== 1) {
        if (child.nodeType !== 3) child.parentNode?.removeChild(child);
        continue;
      }
      const element = child as HTMLElement;
      if (
        [
          "SCRIPT",
          "STYLE",
          "IFRAME",
          "OBJECT",
          "EMBED",
          "SVG",
          "MATH",
          "IMG",
          "LINK",
          "META",
        ].includes(element.tagName)
      ) {
        element.remove();
        continue;
      }
      visit(element);
      if (!allowed.has(element.tagName)) {
        element.replaceWith(...Array.from(element.childNodes));
        continue;
      }
      for (const attribute of Array.from(element.attributes))
        element.removeAttribute(attribute.name);
    }
  }
  visit(template.content);
  return template.innerHTML;
}

/** Keep the server's declaration and docs; never infer a description from code. */
export function hoverCard(
  plugin: LSPPlugin,
  contents: unknown,
): HTMLElement | null {
  const body = document.createElement("div");
  body.className = "cm-hover-description cm-lsp-documentation";
  for (const item of (Array.isArray(contents) ? contents : [contents]).slice(
    0,
    32,
  )) {
    let html = "";
    if (typeof item === "string")
      html = plugin.docToHTML(item.slice(0, 32000), "markdown");
    else if (item && typeof item.value === "string") {
      if (typeof item.language === "string") {
        const pre = document.createElement("pre"),
          code = document.createElement("code");
        code.textContent = item.value.slice(0, 32000);
        pre.append(code);
        html = pre.outerHTML;
      } else if (item.kind === "markdown" || item.kind === "plaintext")
        html = plugin.docToHTML({
          kind: item.kind,
          value: item.value.slice(0, 32000),
        });
    }
    const part = document.createElement("div");
    part.innerHTML = sanitizeDocumentation(html);
    if (!part.textContent?.trim()) continue;
    if (body.hasChildNodes()) body.append(document.createElement("hr"));
    body.append(...Array.from(part.childNodes));
  }
  if (!body.textContent?.trim()) return null;
  const card = document.createElement("div");
  card.className = "cm-lsp-hover-tooltip cm-code-hover";
  card.setAttribute("role", "tooltip");
  // Both bundled servers place the declaration in their first fenced code block.
  const declaration = body.querySelector("pre");
  if (declaration) {
    declaration.className = "cm-hover-declaration";
    card.append(declaration);
  }
  if (body.textContent?.trim()) card.append(body);
  return card;
}

/** The same source is exercised by integration tests without pointer automation. */
export async function codeHover(
  view: EditorView,
  pos: number,
  side: -1 | 1 = 1,
): Promise<Tooltip | null> {
  const plugin = LSPPlugin.get(view),
    doc = view.state.doc;
  if (
    !plugin ||
    pos < 0 ||
    pos > doc.length ||
    plugin.client.serverCapabilities?.hoverProvider === false
  )
    return null;
  try {
    plugin.client.sync();
    const result = await plugin.client.request<
      unknown,
      {
        contents: unknown;
        range?: {
          start: { line: number; character: number };
          end: { line: number; character: number };
        };
      } | null
    >("textDocument/hover", {
      textDocument: { uri: plugin.uri },
      position: plugin.toPosition(pos),
    });
    if (!result || view.state.doc !== doc || LSPPlugin.get(view) !== plugin)
      return null;
    const word = view.state.wordAt(pos);
    const from = result.range
      ? plugin.fromPosition(result.range.start)
      : (word?.from ?? pos);
    const end = result.range
      ? plugin.fromPosition(result.range.end)
      : (word?.to ?? pos);
    if (
      from < 0 ||
      end > doc.length ||
      from > pos ||
      end < pos ||
      (from === pos && side < 0) ||
      (end === pos && side > 0)
    )
      return null;
    const card = hoverCard(plugin, result.contents);
    return card
      ? { pos: from, end, above: true, create: () => ({ dom: card }) }
      : null;
  } catch {
    // Missing docs, cancellation and a stopped server do not interrupt editing.
    return null;
  }
}

const syncChanges = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    destroyed = false;
    constructor(readonly view: EditorView) {}
    update(update: { docChanged: boolean }) {
      if (!update.docChanged) return;
      clearTimeout(this.timer);
      queueMicrotask(() => {
        if (!this.destroyed && LSPPlugin.get(this.view))
          this.view.dispatch(setDiagnostics(this.view.state, []));
      });
      this.timer = setTimeout(() => {
        if (!this.destroyed) LSPPlugin.get(this.view)?.client.sync();
      }, 180);
    }
    destroy() {
      this.destroyed = true;
      clearTimeout(this.timer);
    }
  },
);

export class Intelligence {
  private clients = new Map<Language, ClientSlot>();
  private connections = new Map<string, Connection>();
  private available: Promise<boolean> | undefined;
  private listening: Promise<void>;
  private unlisten: (() => void) | undefined;
  private generation = 0;
  private disposed = false;
  private attached: CodeEditor | undefined;
  private attachedKey = "";
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private latest:
    | {
        doc: DocumentModel;
        editor: CodeEditor;
        settings: Settings;
        folder: string | null;
      }
    | undefined;
  private retries = 0;
  constructor(
    private bridge: Bridge,
    private status: (status: AnalysisStatus) => void,
    private displayFile: (
      uri: string,
      server: string,
    ) => Promise<EditorView | null>,
  ) {
    this.listening = bridge
      .on("lsp-event", (event) => this.event(event))
      .then((unlisten) => {
        if (this.disposed) unlisten();
        else this.unlisten = unlisten;
      });
    // A disabled/unavailable server may never await this subscription.
    void this.listening.catch(() => {});
  }
  private failure(connection: Connection, error: unknown) {
    if (connection.dead) return;
    connection.dead = true;
    for (const id of connection.pending) {
      const text = JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32097, message: String(error) },
      });
      for (const handler of connection.handlers) handler(text);
    }
    connection.pending.clear();
    connection.client.disconnect();
    this.connections.delete(connection.id);
    const current =
      this.clients.get(connection.language)?.token === connection.token;
    if (current) this.clients.delete(connection.language);
    void this.bridge
      .invoke("lsp_stop", { server: connection.id })
      .catch(() => {});
    const latest = this.latest;
    if (
      current &&
      latest?.doc.language === connection.language &&
      !this.disposed
    ) {
      this.attached?.setIntelligence([]);
      this.attached = undefined;
      this.attachedKey = "";
      this.status({
        phase: "error",
        text: "Подсказки: базовые",
        detail: `${String(error)}. Повторный запуск доступен в палитре команд.`,
      });
      if (this.retries++ < 1) {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
          if (this.latest && !this.disposed)
            void this.activate(
              this.latest.doc,
              this.latest.editor,
              this.latest.settings,
              this.latest.folder,
              true,
            );
        }, 1000);
      }
    }
  }
  private event(event: { event: string; server: string; data: any }) {
    const connection = this.connections.get(event.server);
    if (!connection || connection.dead) return;
    if (event.event === "message") {
      try {
        const message = JSON.parse(event.data);
        if (message.id != null) connection.pending.delete(message.id);
        if (
          message.method === "textDocument/publishDiagnostics" &&
          typeof message.params?.uri === "string"
        )
          message.params.uri =
            connection.uris.get(uriKey(message.params.uri)) ??
            message.params.uri;
        const text = JSON.stringify(message);
        for (const handler of connection.handlers) handler(text);
      } catch (error) {
        this.failure(connection, error);
      }
    } else if (event.event === "closed" || event.event === "error")
      this.failure(
        connection,
        event.data?.stderr || event.data || "Сервер завершился",
      );
  }
  private async connect(
    language: Language,
    settings: Settings,
    doc: DocumentModel,
    folder: string | null,
    token: symbol,
  ): Promise<Connection> {
    await this.listening;
    const obsolete = () =>
      this.disposed ||
      this.clients.get(language)?.token !== token ||
      this.latest?.settings.intelligence === false;
    if (obsolete()) throw new Error("Analysis stopped");
    const started = await this.bridge.invoke<{
      server: string;
      rootUri: string;
    }>("lsp_start", { language, tool: settings.tools[language] });
    if (obsolete()) {
      await this.bridge.invoke("lsp_stop", { server: started.server });
      throw new Error("Analysis stopped");
    }
    try {
      await this.bridge.invoke<string>("lsp_document", {
        server: started.server,
        documentId: doc.id,
        path: doc.path,
        folder,
      });
    } catch (error) {
      await this.bridge
        .invoke("lsp_stop", { server: started.server })
        .catch(() => {});
      throw error;
    }
    if (obsolete()) {
      await this.bridge
        .invoke("lsp_stop", { server: started.server })
        .catch(() => {});
      throw new Error("Analysis stopped");
    }
    let chain = Promise.resolve();
    let connection: Connection;
    const client = new LSPClient({
      rootUri: started.rootUri,
      timeout: 15000,
      sanitizeHTML: sanitizeDocumentation,
      initializationOptions:
        language === "cpp"
          ? { fallbackFlags: settings.tools.cpp.arguments }
          : undefined,
      extensions: [
        hoverTooltip(codeHover, { hoverTime: 400, hideOnChange: true }),
        signatureHelp(),
        keymap.of([{ key: "F12", run: jumpToDefinition }]),
        syncChanges,
        {
          clientCapabilities: {
            general: { positionEncodings: ["utf-16"] },
            workspace: { configuration: true },
            textDocument: {
              publishDiagnostics: { versionSupport: true },
            },
          },
        },
      ],
      notificationHandlers: {
        "textDocument/publishDiagnostics": (client, params) => {
          const file = client.workspace.getFile(params.uri),
            view = file?.getView(),
            plugin = view && LSPPlugin.get(view);
          if (
            !file ||
            !view ||
            !plugin ||
            !plugin.unsyncedChanges.empty ||
            (params.version != null && params.version !== file.version)
          )
            return true;
          const first = !connection.parsed.has(params.uri);
          connection.parsed.add(params.uri);
          if (this.attached?.view === view) {
            this.status({
              phase: "ready",
              text:
                language === "cpp"
                  ? "C++ · умные подсказки"
                  : "Python · умные подсказки",
              detail:
                language === "cpp"
                  ? "clangd 23.1.0 · Ctrl+Space · F12 · Ctrl+Shift+Space"
                  : "pyright 1.1.414 · Ctrl+Space · F12 · Ctrl+Shift+Space",
            });
            if (first) this.attached.refreshCompletion();
          }
          if (this.latest?.settings.live_diagnostics === false) return true;
          const diagnostics: Diagnostic[] = [];
          for (const item of (Array.isArray(params.diagnostics)
            ? params.diagnostics
            : []
          ).slice(0, 300)) {
            if (!item?.range || typeof item.message !== "string") continue;
            try {
              const from = plugin.fromPosition(item.range.start),
                to = plugin.fromPosition(item.range.end);
              if (from < 0 || to < from || to > view.state.doc.length) continue;
              diagnostics.push({
                from,
                to,
                severity:
                  item.severity === 2
                    ? "warning"
                    : item.severity === 3 || item.severity === 4
                      ? "info"
                      : "error",
                message: item.message.slice(0, 8192),
                source: language === "cpp" ? "clangd" : "pyright",
              });
            } catch {
              /* Out-of-date or invalid positions never reach the editor. */
            }
          }
          view.dispatch(setDiagnostics(view.state, diagnostics));
          return true;
        },
        "window/showMessage": () => true,
        "window/logMessage": () => true,
      },
    });
    connection = {
      id: started.server,
      token,
      language,
      client,
      dead: false,
      handlers: new Set(),
      pending: new Set(),
      uris: new Map(),
      parsed: new Set(),
    };
    this.connections.set(connection.id, connection);
    client.workspace.displayFile = (uri) =>
      this.displayFile(uri, connection.id);
    client.connect({
      send: (text) => {
        const message = JSON.parse(text);
        if (message.method === "initialize") {
          // lsp-client 6.3.0 merges array overrides into numeric-key objects.
          // Set the wire array after its merge; clangd otherwise falls back to
          // default client capabilities, including plaintext-only hover.
          message.params.capabilities.textDocument.completion.completionItemKind.valueSet =
            Array.from({ length: 25 }, (_, i) => i + 1);
          text = JSON.stringify(message);
        }
        if (connection.dead) {
          if (message.id != null && message.method)
            connection.receive?.(
              JSON.stringify({
                jsonrpc: "2.0",
                id: message.id,
                error: { code: -32800, message: "Analysis stopped" },
              }),
            );
          return;
        }
        if (message.id != null && message.method)
          connection.pending.add(message.id);
        chain = chain
          .then(async () => {
            if (connection.dead) return;
            await this.bridge.invoke("lsp_send", {
              server: connection.id,
              message: text,
            });
          })
          .catch((error) => this.failure(connection, error));
      },
      subscribe: (handler) => {
        connection.receive = handler;
        connection.handlers.add(handler);
      },
      unsubscribe: (handler) => connection.handlers.delete(handler),
    });
    try {
      await client.initializing;
      if (this.disposed) {
        this.failure(connection, "IDE закрыта");
        throw new Error("IDE закрыта");
      }
      return connection;
    } catch (error) {
      this.failure(connection, error);
      throw error;
    }
  }
  async activate(
    doc: DocumentModel,
    editor: CodeEditor,
    settings: Settings,
    folder: string | null,
    retrying = false,
  ): Promise<void> {
    if (this.disposed) return;
    const key = JSON.stringify([
      doc.id,
      doc.path,
      doc.language,
      settings.tools[doc.language],
      settings.intelligence,
      settings.live_diagnostics,
      folder,
      doc.text.length > 2 * 1024 * 1024,
    ]);
    this.latest = { doc, editor, settings, folder };
    if (key === this.attachedKey && this.attached === editor) return;
    const generation = ++this.generation;
    this.attached?.setIntelligence([]);
    this.attached = undefined;
    this.attachedKey = "";
    if (!retrying) {
      clearTimeout(this.retryTimer);
      this.retries = 0;
    }
    if (
      settings.intelligence === false ||
      !settings.tools[doc.language].executable ||
      doc.text.length > 2 * 1024 * 1024
    ) {
      if (settings.intelligence === false) {
        this.disconnectAll();
        void this.bridge.invoke("lsp_shutdown").catch(() => {});
      }
      this.status({
        phase: "basic",
        text: "Подсказки: базовые",
        detail:
          settings.intelligence === false
            ? "Умные подсказки выключены в настройках"
            : doc.text.length > 2 * 1024 * 1024
              ? "Для больших файлов доступны базовые подсказки (предел анализа — 2 млн символов)"
              : "Для умных подсказок выберите компилятор или Python",
      });
      return;
    }
    try {
      this.available ??= this.bridge.invoke<boolean>("lsp_available");
      if (!(await this.available)) {
        if (generation === this.generation)
          this.status({
            phase: "basic",
            text: "Подсказки: базовые",
            detail: "Пакет языковых инструментов отсутствует",
          });
        return;
      }
      if (this.disposed || generation !== this.generation) return;
      this.status({
        phase: "starting",
        text: "Анализ кода…",
        detail:
          doc.language === "cpp" ? "Запускается clangd" : "Запускается pyright",
      });
      const signature = JSON.stringify(settings.tools[doc.language]);
      let slot = this.clients.get(doc.language);
      if (slot && slot.signature !== signature) {
        this.clients.delete(doc.language);
        void slot.promise
          .then((old) => this.failure(old, "Изменились настройки инструмента"))
          .catch(() => {});
        slot = undefined;
      }
      if (!slot) {
        const token = Symbol(doc.language);
        slot = {
          token,
          signature,
          promise: this.connect(doc.language, settings, doc, folder, token),
        };
        this.clients.set(doc.language, slot);
      }
      const connection = await slot.promise;
      if (this.disposed || generation !== this.generation) return;
      const uri = await this.bridge.invoke<string>("lsp_document", {
        server: connection.id,
        documentId: doc.id,
        path: doc.path,
        folder,
      });
      if (this.disposed || generation !== this.generation || connection.dead)
        return;
      connection.uris.set(uriKey(uri), uri);
      connection.parsed.delete(uri);
      editor.setIntelligence(connection.client.plugin(uri, doc.language));
      this.attached = editor;
      this.attachedKey = key;
      this.status({
        phase: "starting",
        text: "Анализ кода…",
        detail:
          doc.language === "cpp"
            ? "clangd разбирает файл и заголовки"
            : "pyright разбирает файл",
      });
    } catch (error) {
      if (generation === this.generation && !this.disposed) {
        this.clients.delete(doc.language);
        this.status({
          phase: "error",
          text: "Подсказки: базовые",
          detail: String(error),
        });
      }
    }
  }
  async restart() {
    const latest = this.latest;
    if (!latest) return;
    clearTimeout(this.retryTimer);
    ++this.generation;
    this.attached?.setIntelligence([]);
    this.attached = undefined;
    this.attachedKey = "";
    this.disconnectAll();
    await this.bridge.invoke("lsp_shutdown");
    this.available = undefined;
    if (!this.disposed)
      await this.activate(
        latest.doc,
        latest.editor,
        latest.settings,
        latest.folder,
      );
  }
  dispose() {
    this.disposed = true;
    ++this.generation;
    clearTimeout(this.retryTimer);
    this.unlisten?.();
    this.disconnectAll();
    void this.bridge.invoke("lsp_shutdown").catch(() => {});
  }
  private disconnectAll() {
    for (const c of this.connections.values()) {
      c.dead = true;
      for (const id of c.pending) {
        const text = JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32800, message: "Analysis stopped" },
        });
        for (const handler of c.handlers) handler(text);
      }
      c.pending.clear();
      c.client.disconnect();
    }
    this.connections.clear();
    this.clients.clear();
  }
}
