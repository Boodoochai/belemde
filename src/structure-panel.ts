import { families, structureOptions, structurePlans } from "./structure-catalog";
import type { StructureFamily } from "./structure-catalog";
import { graphProfiles } from "./structure-graph";
import type { GraphProfile } from "./structure-graph";
import type { DocumentModel } from "./model";
import { element } from "./rendering";

type Target = Pick<DocumentModel, "id" | "language" | "name">;
type Host = {
  insert: (target: Target, code: string) => void;
  copy: (code: string) => Promise<void>;
  message: (message: string, error?: boolean) => void;
};
function button(label: string, className = "quiet-button") {
  const node = element("button", label, className) as HTMLButtonElement;
  node.type = "button";
  return node;
}
export class StructurePanel {
  readonly element = element("section", "", "structure-panel");
  private families = element("div", "", "structure-families");
  private profiles = element("div", "", "structure-profiles");
  private groups = element("div", "", "structure-groups");
  private notes = element("p", "", "field-help");
  private plans = element("div", "", "structure-plans");
  private preview = element("section", "", "structure-preview");
  private targetLabel = element("span", "", "field-help");
  private target?: Target;
  private family: StructureFamily = "array";
  private profile: GraphProfile = "online";
  private operations = new Map<StructureFamily | GraphProfile, Set<string>>();
  private selected?: string;
  private previewMode: "example" | "code" = "example";

  constructor(private host: Host) {
    this.element.setAttribute("aria-label", "Подбор структуры данных");
    this.families.setAttribute("aria-label", "Вид данных");
    this.families.setAttribute("role", "group");
    this.profiles.setAttribute("aria-label", "Вид графа");
    this.profiles.setAttribute("role", "group");
    this.plans.setAttribute("role", "group");
    this.plans.setAttribute("aria-label", "Реализации");
    const heading = element("div", "", "structure-header");
    const clear = button("Очистить выбор", "text-button");
    clear.onclick = () => {
      this.selection().clear();
      this.selected = undefined;
      this.renderControls();
      this.renderResult();
    };
    heading.append(this.targetLabel, clear);
    const body = element("div", "", "structure-body");
    const options = element("section", ""), result = element("section", "");
    options.append(this.profiles, this.notes, this.groups);
    result.append(this.plans, this.preview);
    body.append(options, result);
    this.element.append(heading, this.families, body);
    this.renderControls();
  }

  sync(doc: Target) {
    const previous = this.target, changed = doc.id !== previous?.id || doc.language !== previous?.language;
    this.target = { id: doc.id, name: doc.name, language: doc.language };
    const language = doc.language === "cpp" ? "C++20" : "Python 3";
    this.targetLabel.textContent = language + " · " + doc.name;
    if (changed) this.renderResult();
  }

  private selection() {
    const key = this.family === "graph" ? this.profile : this.family;
    let selected = this.operations.get(key);
    if (!selected) {
      selected = new Set(structureOptions(this.family, this.profile).preset);
      this.operations.set(key, selected);
    }
    return selected;
  }

  private renderControls(focus?: "family" | "profile") {
    this.families.replaceChildren();
    for (const [id, family] of Object.entries(families)) {
      const node = button(family.label);
      node.dataset.family = id;
      node.setAttribute("aria-pressed", String(id === this.family));
      node.onclick = () => {
        if (id === this.family) return;
        this.family = id as StructureFamily;
        this.selected = undefined;
        this.renderControls("family");
        this.renderResult();
      };
      this.families.append(node);
    }
    const family = families[this.family], selection = this.selection(), graph = this.family === "graph";
    this.profiles.hidden = !graph;
    this.profiles.replaceChildren();
    this.notes.textContent = family.contract;
    if (graph) {
      for (const profile of graphProfiles) {
        const node = button(profile.label);
        node.dataset.graphProfile = profile.id;
        node.setAttribute("aria-pressed", String(profile.id === this.profile));
        node.onclick = () => {
          if (profile.id === this.profile) return;
          this.profile = profile.id;
          this.selected = undefined;
          this.renderControls("profile");
          this.renderResult();
        };
        this.profiles.append(node);
        if (profile.id === this.profile) this.notes.textContent = "Вершины с 0. " + profile.contract;
      }
    }
    if (focus) (focus === "family" ? this.families : this.profiles).querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    this.groups.replaceChildren(...structureOptions(this.family, this.profile).groups.map(group => {
      const section = element("fieldset", "", "structure-group");
      section.append(element("legend", group.title));
      const row = element("div", "", "structure-options");
      for (const op of group.operations) {
        const node = button(op.label);
        node.dataset.operation = op.id;
        node.setAttribute("aria-pressed", String(selection.has(op.id)));
        node.onclick = () => {
          if (selection.has(op.id)) selection.delete(op.id);
          else selection.add(op.id);
          node.setAttribute("aria-pressed", String(selection.has(op.id)));
          this.selected = undefined;
          this.renderResult();
        };
        row.append(node);
      }
      section.append(row);
      return section;
    }));
  }

  private renderResult(focusPlan = false) {
    const target = this.target;
    if (!target) return;
    const plans = structurePlans(this.family, target.language, this.selection(), this.profile);
    this.plans.replaceChildren();
    this.preview.replaceChildren();
    if (!plans.length) {
      this.preview.append(element("p", "Выберите операции, чтобы увидеть реализацию и её сложность.", "field-help"));
      return;
    }
    const current = plans.find(p => p.id === this.selected) ?? plans[0];
    if (plans.length > 1) {
      for (const plan of plans) {
        const node = button(plan === plans[0] ? plan.title + " · Рекомендуется" : plan.title);
        node.dataset.plan = plan.id;
        node.setAttribute("aria-pressed", String(plan === current));
        node.onclick = () => { this.selected = plan.id; this.renderResult(true); };
        this.plans.append(node);
      }
      if (focusPlan) this.plans.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    }
    const header = element("header", "", "structure-summary");
    const title = element("h3", current.title);
    title.setAttribute("role", "status");
    const actions = element("div", "", "structure-actions");
    const insert = button("Вставить в файл", "primary-button"), copy = button("Копировать");
    insert.dataset.structureInsert = "";
    let code: string | undefined;
    const implementationCode = () => code ?? (code = current.code());
    insert.onclick = () => {
      try { this.host.insert(target, implementationCode()); }
      catch (error) { this.host.message(error instanceof Error ? error.message : String(error), true); }
    };
    copy.onclick = () => {
      const example = this.previewMode === "example";
      void this.host.copy(example ? current.example : implementationCode()).then(
        () => this.host.message(example ? "Пример скопирован." : "Реализация скопирована."),
        () => this.host.message("Не удалось скопировать код.", true),
      );
    };
    actions.append(insert);
    header.append(title, element("p", "Построение " + current.build + " · Память " + current.memory, "field-help"), actions);
    const table = element("dl", "", "structure-cost");
    for (const row of current.rows) {
      const name = element("dt", ""), signature = element("code", row.signature), value = element("dd", row.cost);
      name.append(element("span", row.label), signature);
      table.append(name, value);
    }
    const view = element("pre", "", "raw-log structure-code");
    view.tabIndex = 0;
    const switcher = element("div", "", "structure-view");
    const example = button("Пример"), implementation = button("Реализация");
    example.dataset.structureView = "example";
    implementation.dataset.structureView = "code";
    switcher.setAttribute("role", "group");
    switcher.setAttribute("aria-label", "Просмотр кода");
    const updateView = () => {
      const active = this.previewMode === "example";
      example.setAttribute("aria-pressed", String(active));
      implementation.setAttribute("aria-pressed", String(!active));
      copy.textContent = active ? "Копировать пример" : "Копировать реализацию";
      view.textContent = active ? current.example : implementationCode();
      view.setAttribute("aria-label", active ? "Пример использования" : "Готовый код");
    };
    example.onclick = () => { this.previewMode = "example"; updateView(); };
    implementation.onclick = () => { this.previewMode = "code"; updateView(); };
    switcher.append(example, implementation, copy);
    updateView();
    this.preview.append(header, element("h4", "Почему этот вариант"), element("p", current.why, "field-help"), table);
    if (current.note) this.preview.append(element("p", current.note, "field-help"));
    if (target.language === "cpp" && this.family !== "trie" && this.family !== "graph") {
      this.preview.append(element("p", "Промежуточные вычисления должны помещаться в long long.", "field-help"));
    }
    this.preview.append(switcher, view);
  }
}
