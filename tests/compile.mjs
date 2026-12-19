import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import ts from "typescript";

let compiled;
async function compile() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const temporary = path.join(root, ".tmp");
  await mkdir(temporary, { recursive: true });
  const output = await mkdtemp(path.join(temporary, `test-modules-${process.pid}-`));
  // Each process owns a unique directory, even if Windows reuses a PID.
  // The exit hook also runs when a test fails; SIGKILL leftovers can be pruned later.
  process.once("exit", () => {
    try {
      rmSync(output, { recursive: true, force: true });
    } catch (error) {
      console.error(`Could not remove test modules at ${output}: ${error.message}`);
      process.exitCode = 1;
    }
  });
  for (const file of await readdir(path.join(root, "src"))) {
    if (!file.endsWith(".ts")) continue;
    const name = file.slice(0, -3);
    const source = await readFile(path.join(root, `src/${file}`), "utf8");
    const js = ts
      .transpileModule(source, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
        },
      })
      .outputText.replace(/from "(\.\/[^".]+)"/g, 'from "$1.mjs"');
    await writeFile(path.join(output, `${name}.mjs`), js);
  }
  return output;
}
export async function frontend(entry) {
  const output = await (compiled ??= compile());
  return import(pathToFileURL(path.join(output, `${entry}.mjs`)).href);
}
