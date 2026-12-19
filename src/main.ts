type Appearance = { surface: [number, number, number]; text: [number, number, number] };
const appearance = (window as Window & { __belemdeAppearance?: Appearance }).__belemdeAppearance;
if (appearance) {
  const style = document.documentElement.style;
  style.setProperty("--boot-surface", `rgb(${appearance.surface.join(" ")})`);
  style.setProperty("--boot-text", `rgb(${appearance.text.join(" ")})`);
}

const container = document.getElementById("app")!;
void import("./desktop").then(({ startWorkspace }) => startWorkspace(container)).catch(
  (error) => {
    container.replaceChildren();
    const panel = document.createElement("section");
    panel.className = "startup-error";
    const title = document.createElement("h1");
    title.textContent = "Не удалось открыть belemde";
    const text = document.createElement("p");
    text.textContent = String(error);
    const hint = document.createElement("p");
    hint.textContent =
      "Закройте приложение и попробуйте снова. Исходные файлы не изменены.";
    panel.append(title, text, hint);
    container.append(panel);
  },
).finally(() => {
  container.removeAttribute("aria-busy");
  document.getElementById("startup")!.remove();
});
