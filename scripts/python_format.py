"""Private stdin formatter. It never imports or runs the user's source."""
import ast
import difflib
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))
import autopep8


def format_source(source):
    source = source.replace("\r\n", "\n").replace("\r", "\n")
    tree = ast.dump(ast.parse(source), include_attributes=False)
    formatted = autopep8.fix_code(source, options={"ignore_local_config": True, "max_line_length": 88, "aggressive": 0, "experimental": False, "ignore": ["E401"]})
    formatted = formatted.replace("\r\n", "\n").replace("\r", "\n")
    if ast.dump(ast.parse(formatted), include_attributes=False) != tree:
        raise ValueError("Форматирование изменило структуру программы")
    # Compare lines first to avoid a quadratic diff over a whole source file.
    a, b = source.splitlines(keepends=True), formatted.splitlines(keepends=True)
    offsets = [0]
    for line in a:
        offsets.append(offsets[-1] + len(line))
    edits = []
    for op, i, j, k, l in difflib.SequenceMatcher(None, a, b).get_opcodes():
        if op == "equal":
            continue
        old, new = "".join(a[i:j]), "".join(b[k:l])
        base = offsets[i]
        if len(old) + len(new) <= 4000:
            for tag, x, y, p, q in difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes():
                if tag != "equal":
                    edits.append((base + x, base + y, new[p:q]))
        else:
            edits.append((base, offsets[j], new))
    # UTF-16 is the editor/LSP coordinate system, including astral Unicode.
    needed = sorted({pos for x, y, _ in edits for pos in (x, y)})
    positions, previous, units = {}, 0, 0
    for pos in needed:
        units += len(source[previous:pos].encode("utf-16-le")) // 2
        positions[pos], previous = units, pos
    return {"text": formatted, "edits": [{"from": positions[x], "to": positions[y], "insert": text} for x, y, text in edits]}


if __name__ == "__main__":
    try:
        data = sys.stdin.buffer.read(1048577)
        if len(data) > 1048576:
            raise ValueError("Исходник превышает 1 МиБ")
        result = format_source(data.decode("utf-8"))
        sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
    except Exception as error:
        sys.stderr.buffer.write(str(error).encode("utf-8", errors="replace"))
        sys.exit(2)
