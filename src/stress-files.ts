import type { Language } from "./model";

export const stressRoles = ["generator", "reference", "comparator"] as const;
export type StressRole = (typeof stressRoles)[number];

export const stressRoleNames: Record<StressRole, string> = {
  generator: "Генератор",
  reference: "Эталон",
  comparator: "Компаратор",
};

export function stressFilename(role: StressRole, language: Language) {
  const stem = { generator: "gen_test", reference: "brute", comparator: "compare" }[role];
  return `${stem}.${language === "python" ? "py" : "cpp"}`;
}

export function namedStressRole(name: string): StressRole | undefined {
  switch (name.toLowerCase()) {
    case "gen_test.cpp":
    case "gen_test.py":
      return "generator";
    case "compare.cpp":
    case "compare.py":
      return "comparator";
  }
}
