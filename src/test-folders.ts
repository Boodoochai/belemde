export type FolderEntry = { path: string; name: string; directory: boolean };
export type TestPair = { name: string; input: string; expected?: string };

export function pairTestFiles(entries: FolderEntry[]): { pairs: TestPair[]; unmatched: string[] } {
  const rows = new Map<string, TestPair>();
  const paths = new Set<string>();
  for (const file of entries) {
    if (file.directory) continue;
    const match = /^(.+)\.(in|out)$/i.exec(file.name);
    if (!match) continue;
    const key = match[1].toLowerCase(), side = match[2].toLowerCase();
    if (paths.has(`${key}.${side}`)) throw Error(`Повторяющееся имя теста: ${file.name}`);
    paths.add(`${key}.${side}`);
    const row = rows.get(key) ?? { name: match[1], input: "" };
    rows.set(key, row);
    if (side === "in") { row.name = match[1]; row.input = file.path; }
    else row.expected = file.path;
  }
  const sorted = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return {
    pairs: sorted.filter(row => !!row.input),
    unmatched: sorted.filter(row => !row.input).map(row => row.name),
  };
}
