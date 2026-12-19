// Selection behavior adapted from the Lite XL selectionexpand plugin.
export type Selection = { anchor: number | null; caret: number };
type Syntax = "shell" | "yaml" | "text";

export function syntaxForBuffer(language: string, path: string, text: string): Syntax {
  const name = path.split(/[\\/]/).pop() ?? "";
  const shellStartup = /^\.(?:profile|bashrc|bash_(?:profile|login|logout)|zshenv|zshrc|zprofile|zlogin|zlogout)$/i;
  if (/shell|bash|zsh/i.test(language) || /\.(?:sh|bash|zsh)$/i.test(name)
      || shellStartup.test(name) || /^#![^\n]*\b(?:sh|bash|zsh)\b/.test(text)) return "shell";
  if (/yaml/i.test(language) || /\.ya?ml$/i.test(name)) return "yaml";
  return "text";
}

type Line = {
  start: number;
  content: number;
  end: number;
  indent: number;
};
type Span = { start: number; close: string; quoted: boolean; escapes?: boolean };

const identifier = /[\p{L}\p{M}\p{N}_-]+/gu;
const subword = /\p{Lu}+(?=\p{Lu}\p{Ll})|\p{Lu}?\p{Ll}[\p{Ll}\p{M}]*|\p{N}+|[^_\-\p{Lu}\p{Ll}\p{N}]+|\p{Lu}+/gu;
const pairs = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const shellEnds = new Map([
  ["if", "fi"], ["case", "esac"], ["for", "done"], ["while", "done"],
  ["until", "done"], ["select", "done"],
]);

export function sameSelection(a: Selection, b: Selection): boolean {
  return a.anchor === b.anchor && a.caret === b.caret;
}

export class SelectionHistory {
  private steps: Selection[] = [];
  private latest: Selection | undefined;

  reset(): void {
    this.steps = [];
    this.latest = undefined;
  }

  previous(current: Selection): Selection | undefined {
    if (this.latest && !sameSelection(this.latest, current)) this.reset();
    return this.steps[this.steps.length - 1];
  }

  expanded(before: Selection, after: Selection): void {
    this.previous(before);
    this.steps.push(before);
    this.latest = after;
  }

  shrunk(after: Selection): void {
    this.steps.pop();
    this.latest = after;
  }
}

function linesOf(text: string, tabSize: number): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const prefix = /^[ \t]*/.exec(line)![0];
    let indent = 0;
    for (const ch of prefix) indent += ch === "\t" ? tabSize - indent % tabSize : 1;
    lines.push({ start, content: start + prefix.length, end: start + line.length, indent });
    start += raw.length + 1;
  }
  return lines;
}

function structuralRanges(text: string, shell: boolean, hashComments: boolean, add: (start: number, end: number) => void): void {
  const spans: Span[] = [];
  const blocks: { start: number; close: string }[] = [];
  const shellWord = /[\w-]+/y;
  let commandStart = true;
  let lineStart = 0;
  // Pair and quote scopes share one stack so shell interpolations can
  // contain their own strings while delimiter-like text stays literal.
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const span = spans[spans.length - 1];
    if (ch === "\n") {
      lineStart = i + 1;
      if (span?.quoted && !hashComments && span.close !== "`") spans.pop();
      if (!span?.quoted) commandStart = true;
      continue;
    }
    if (span && ch === span.close) {
      if (span.quoted && ch === "'" && hashComments && !shell && text[i + 1] === "'") {
        i++;
        continue;
      }
      spans.pop();
      add(span.start + 1, i);
      add(span.start, i + 1);
      commandStart = false;
      continue;
    }
    if (ch === "\\" && (span?.quoted ? span.escapes : shell)) {
      if (text[i + 1] === "\n") lineStart = i + 2;
      i++;
      commandStart = false;
      continue;
    }
    if (span?.quoted) {
      const open = text[i + 1];
      if (shell && span.close === '"' && ch === "$" && (open === "(" || open === "{")) {
        spans.push({ start: ++i, close: pairs.get(open)!, quoted: false });
        commandStart = open === "(";
      }
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (hashComments && ch === "#" && (commandStart || /\s/.test(text[i - 1] ?? ""))) {
      const newline = text.indexOf("\n", i);
      if (newline < 0) break;
      i = newline - 1;
      continue;
    }
    if (ch === '"' || ch === "`" || (ch === "'" && (shell || !/[\p{L}\p{N}]/u.test(text[i - 1] ?? "")))) {
      const escapes = ch !== "'" || !hashComments || (shell && text[i - 1] === "$");
      spans.push({ start: i, close: ch, quoted: true, escapes });
      commandStart = false;
      continue;
    }
    const close = pairs.get(ch);
    if (close) spans.push({ start: i, close, quoted: false });
    if (shell && commandStart && /[A-Za-z]/.test(ch)) {
      shellWord.lastIndex = i;
      const word = shellWord.exec(text)![0];
      const terminator = shellEnds.get(word);
      const block = blocks[blocks.length - 1];
      if (word === block?.close) {
        blocks.pop();
        add(block.start, i + word.length);
      } else if (terminator) {
        const start = /^[ \t]*$/.test(text.slice(lineStart, i)) ? lineStart : i;
        blocks.push({ start, close: terminator });
      }
      i += word.length - 1;
      commandStart = word === "then" || word === "do" || word === "else";
      continue;
    }
    commandStart = ch === ";" || ch === "|" || ch === "&" || ch === "(" || ch === "{";
  }
}

export function textIndex(text: string): number[] {
  const offsets = [0];
  let index = 0;
  let offset = 0;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    index += char.length;
    offset += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    offsets[index] = offset;
  }
  return offsets;
}

export function nextSelection(
  text: string, offsets: number[], current: Selection,
  syntax: Syntax, tabSize: number,
): Selection {
  const caret = offsets.indexOf(current.caret);
  const anchor = offsets.indexOf(current.anchor ?? current.caret);
  if (caret < 0 || anchor < 0) return current;
  const start = Math.min(caret, anchor);
  const end = Math.max(caret, anchor);
  let best = { start: 0, end: 0 };
  let bestSize = Infinity;

  const add = (left: number, right: number) => {
    if (left > start || right < end || (left === start && right === end)) return;
    const size = offsets[right] - offsets[left];
    if (size <= 0) return;
    if (size < bestSize || (size === bestSize && left > best.start)) {
      best = { start: left, end: right };
      bestSize = size;
    }
  };

  const lines = linesOf(text, tabSize);
  const line = lines.find(({ start: left, end: right }) => left <= start && end <= right);
  if (line) {
    const contents = text.slice(line.content, line.end);
    const contentEnd = line.content + contents.trimEnd().length;
    add(line.content, contentEnd);
    if (start < line.content || end > contentEnd) add(line.start, line.end);
    for (const token of contents.matchAll(identifier)) {
      const left = line.content + token.index;
      const right = left + token[0].length;
      if (left > start || right < end) continue;
      add(left, right);
      for (const piece of token[0].matchAll(subword)) {
        const from = left + piece.index;
        add(from, from + piece[0].length);
      }
    }
  }

  structuralRanges(text, syntax === "shell", syntax !== "text", add);

  const parents: { header: Line; body: Line }[] = [];
  let previous: Line | undefined;
  const finish = (parent: { header: Line; body: Line }, last: Line) => {
    add(parent.body.start, last.end);
    add(parent.header.start, last.end);
  };
  for (const row of lines) {
    if (row.content === row.end) continue;
    while (previous && parents.length && parents[parents.length - 1].header.indent >= row.indent) {
      finish(parents.pop()!, previous);
    }
    if (previous && previous.indent < row.indent) parents.push({ header: previous, body: row });
    previous = row;
  }
  if (previous) for (const parent of parents) finish(parent, previous);
  add(0, text.length);

  if (!Number.isFinite(bestSize)) return current;
  const left = offsets[best.start];
  const right = offsets[best.end];
  return caret < anchor ? { anchor: right, caret: left } : { anchor: left, caret: right };
}
