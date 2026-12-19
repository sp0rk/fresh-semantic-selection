import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { nextSelection, SelectionHistory, syntaxForBuffer, textIndex } from "../lib/selection.ts";

const compose = readFileSync(new URL("./compose.yaml", import.meta.url), "utf8");
const shell = [
  "#!/bin/zsh",
  'if [[ -n "$myValue" ]]; then',
  "  for item in one two; do",
  String.raw`    echo "$(printf '%s' "héllo\"World")"`,
  "  done",
  "fi",
  "echo ok",
  "",
].join("\n");
const json = String.raw`{
  "data": [{"name": "😀 caféRoute\"x", "list": [1, [2,3]]}]
}
`;
const bytes = (text, index) => Buffer.byteLength(text.slice(0, index));

function roundTrip(text, marker, syntax, fromRight = false) {
  const offset = bytes(text, text.indexOf(marker));
  const initial = { anchor: fromRight ? offset + 1 : null, caret: offset };
  const index = textIndex(text);
  const history = new SelectionHistory();
  let current = initial;
  const visited = [initial];
  const result = [];
  for (let i = 0; i < 32; i++) {
    const next = nextSelection(text, index, current, syntax, 4);
    if (next === current) break;
    history.expanded(current, next);
    const start = Math.min(next.anchor, next.caret);
    const end = Math.max(next.anchor, next.caret);
    const oldStart = Math.min(current.anchor ?? current.caret, current.caret);
    const oldEnd = Math.max(current.anchor ?? current.caret, current.caret);
    assert.ok(start <= oldStart && end >= oldEnd && end - start > oldEnd - oldStart);
    assert.equal(next.caret < next.anchor, fromRight);
    result.push(Buffer.from(text).subarray(start, end).toString());
    visited.push(next);
    current = next;
  }
  assert.equal(result.at(-1), text);
  for (let i = visited.length - 2; i >= 0; i--) {
    const previous = history.previous(current);
    assert.deepEqual(previous, visited[i]);
    history.shrunk(previous);
    current = previous;
  }
  assert.deepEqual(current, initial);
  assert.equal(history.previous(current), undefined);
  return result;
}

test("Compose subword, identifier, string, bracket interior, brackets, indentation, document", () => {
  const result = roundTrip(compose, "te:blue", "yaml");
  assert.deepEqual(result.slice(0, 7), [
    "Route", "myRoute", "myRoute:blue", '"myRoute:blue"', '"café", "myRoute:blue"',
    '["café", "myRoute:blue"]', 'labels: ["café", "myRoute:blue"]',
  ]);
  assert.ok(result.includes('  web:\n    image: nginx\n    labels: ["café", "myRoute:blue"]'));
});

test("shell escaped quote, nested command substitution and keyword blocks", () => {
  const result = roundTrip(shell, "llo", "shell");
  assert.deepEqual(result.slice(0, 6), [
    "héllo", String.raw`héllo\"World`, String.raw`"héllo\"World"`,
    String.raw`printf '%s' "héllo\"World"`, String.raw`(printf '%s' "héllo\"World")`,
    String.raw`$(printf '%s' "héllo\"World")`,
  ]);
  assert.ok(result.some(range => range.startsWith("  for item") && range.endsWith("  done")));
  assert.ok(result.some(range => range.startsWith("if [[") && range.endsWith("fi")));
});

test("JSON UTF-8 byte offsets, escapes and original backward selection", () => {
  const result = roundTrip(json, "oute", "text", true);
  assert.deepEqual(result.slice(0, 4), [
    "Route", "caféRoute", String.raw`😀 caféRoute\"x`, String.raw`"😀 caféRoute\"x"`,
  ]);
  const offsets = textIndex(json);
  const emoji = json.indexOf("😀");
  assert.equal(offsets[emoji], bytes(json, emoji));
  assert.equal(offsets[emoji + 1], undefined);
  assert.equal(offsets[emoji + 2], offsets[emoji] + 4);
});

test("JSON nested delimiter contents before each enclosing pair", () => {
  assert.deepEqual(roundTrip(json, "2,3", "text").slice(0, 5), ["2", "2,3", "[2,3]", "1, [2,3]", "[1, [2,3]]"]);
});

test("plain text and CRLF, including caret at EOF", () => {
  const text = "plain language\r\n  text with café\r\n";
  const result = roundTrip(text, "afé", "text");
  assert.equal(result[0], "café");
  assert.equal(result[1], "text with café");
  assert.deepEqual(nextSelection("", [0], { anchor: null, caret: 0 }, "text", 4), { anchor: null, caret: 0 });
  assert.deepEqual(nextSelection(text, textIndex(text), { anchor: null, caret: bytes(text, text.length) }, "text", 4),
    { anchor: 0, caret: bytes(text, text.length) });
});

test("selection changes and explicit edit invalidation discard stale history", () => {
  const first = { anchor: null, caret: 3 };
  const second = { anchor: 2, caret: 5 };
  const history = new SelectionHistory();
  history.expanded(first, second);
  assert.equal(history.previous({ anchor: 5, caret: 2 }), undefined);
  assert.equal(history.previous(second), undefined);
  history.expanded(first, second);
  history.reset();
  assert.equal(history.previous(second), undefined);
});

test("recognizes shell startup files even when Fresh reports plain text", () => {
  for (const name of [".zprofile", ".zlogin", ".zshrc", ".bash_profile", ".bash_logout", ".profile"]) {
    assert.equal(syntaxForBuffer("text", name, ""), "shell");
  }
  assert.equal(syntaxForBuffer("text", "/tmp/script", "#!/usr/bin/env bash\n"), "shell");
  assert.equal(syntaxForBuffer("text", "/tmp/compose.yaml", ""), "yaml");
  assert.equal(syntaxForBuffer("text", "/tmp/zprofile.txt", ""), "text");
});
