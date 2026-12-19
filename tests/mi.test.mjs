import test from "node:test";
import assert from "node:assert/strict";
import { parseMI } from "../scripts/debug_broker.mjs";
test("MI preserves request tokens, nested lists and stack frame values", () => {
  const r = parseMI(
    '27^done,stack=[frame={level="0",func="main",line="7"},frame={level="1",func="caller"}]',
  );
  assert.equal(r.token, 27);
  assert.equal(r.data.stack[1].func, "caller");
});
test("MI decodes octal UTF-8 paths, escapes and empty records", () => {
  assert.equal(
    parseMI(
      '~"\\320\\234\\320\\260\\321\\202\\320\\262\\320\\265\\320\\271\\n"',
    ).text,
    "Матвей\n",
  );
  assert.equal(parseMI('^done,value="a\\\\b\\\"c\\t"').data.value, 'a\\b"c\t');
  assert.equal(parseMI("(gdb) "), null);
  assert.equal(parseMI('=thread-exited,id="2"').data.id, "2");
});
test("MI rejects truncation, invalid escapes and oversized adapter records", () => {
  for (const r of [
    '^done,x="truncated',
    '^done,x={v="a"',
    '~"bad\\q"',
    '^done,a=["b"',
  ])
    assert.throws(() => parseMI(r));
  assert.throws(() => parseMI('~"' + "a".repeat(2 * 1024 * 1024) + '"'));
});
test("MI rejects excessive nesting without recursive exhaustion", () => {
  const s = "^done,x=" + "[".repeat(100) + '"a"' + "]".repeat(100);
  assert.throws(() => parseMI(s), /nesting/);
});
