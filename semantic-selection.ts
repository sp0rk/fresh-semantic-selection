import {
  nextSelection, sameSelection, SelectionHistory, syntaxForBuffer, textIndex,
  type Selection,
} from "./lib/selection.ts";

const editor = getEditor();
const history = new SelectionHistory();
type Snapshot = { buffer: number; split: number; text: string; offsets: number[] };
let session: Snapshot | undefined;
let generation = 0;
let applying = false;
let commands = Promise.resolve();

function reset(): void {
  history.reset();
  session = undefined;
  generation++;
}

function readSelection(): Selection | undefined {
  const cursors = editor.getAllCursors();
  if (cursors.length !== 1) return;
  const { position: caret, selection } = cursors[0];
  const anchor = selection ? (caret === selection.start ? selection.end : selection.start) : null;
  return { caret, anchor };
}

function active(buffer: number, split: number): boolean {
  return editor.getActiveBufferId() === buffer && editor.getActiveSplitId() === split;
}

// Fresh 0.5.13 exposes absolute caret placement and native selection motions.
// Jump across whole lines in one batch, then finish at the target column.
function motionPlan(text: string, from: number, to: number) {
  const actions: ActionSpec[] = [];
  if (to === 0 || to === text.length) {
    actions.push({ action: to === 0 ? "select_document_start" : "select_document_end", count: 1 });
    return { actions, count: 0, motion: "" };
  }
  const motion = to > from ? "select_right" : "select_left";
  if (to > from) {
    for (let newline = text.indexOf("\n", from); newline >= 0 && newline < to; newline = text.indexOf("\n", from)) {
      actions.push({ action: "select_line_end", count: 1 }, { action: motion, count: 1 });
      from = newline + 1;
    }
  } else {
    for (let newline = text.lastIndexOf("\n", from - 1); newline >= to; newline = text.lastIndexOf("\n", from - 1)) {
      actions.push({ action: "select_line_start", count: 1 }, { action: motion, count: 1 });
      from = newline - (text[newline - 1] === "\r" ? 1 : 0);
    }
  }
  const span = text.slice(Math.min(from, to), Math.max(from, to));
  return { actions, count: Array.from(span).length, motion };
}

async function apply(
  current: Snapshot, selection: Selection, revision: number,
): Promise<boolean> {
  const { buffer, split, text, offsets } = current;
  const { caret, anchor } = selection;
  const plan = anchor === null ? undefined : motionPlan(text, offsets.indexOf(anchor), offsets.indexOf(caret));

  async function attempt(count: number): Promise<Selection | undefined> {
    if (generation !== revision || !active(buffer, split) || !readSelection()) return;
    if (!editor.setBufferCursor(buffer, anchor ?? caret)) return;
    const actions = plan ? [...plan.actions] : [];
    if (count && plan) actions.push({ action: plan.motion, count });
    if (actions.length && !editor.executeActions(actions)) return;
    await editor.flush();
    if (generation === revision && active(buffer, split)) return readSelection();
  }

  let observed = await attempt(plan?.count ?? 0);
  if (observed && sameSelection(observed, selection)) return true;
  if (!observed || !plan?.count) return false;

  // Horizontal motions walk grapheme clusters. If code-point counting
  // overshoots, ask Fresh for the exact number of native steps.
  const forward = plan.motion === "select_right";
  if (forward ? observed.caret <= caret : observed.caret >= caret) return false;
  let low = 0;
  let high = plan.count - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    observed = await attempt(mid);
    if (!observed) return false;
    if (sameSelection(observed, selection)) return true;
    if (forward ? observed.caret < caret : observed.caret > caret) low = mid + 1;
    else high = mid - 1;
  }
  return false;
}

async function step(expand: boolean, buffer: number, split: number): Promise<void> {
  const info = editor.getBufferInfo(buffer);
  const before = readSelection();
  if (!info || info.is_virtual || info.view_mode !== "source") return;
  if (!before || info.splits.some(id => id !== split)) {
    reset();
    editor.setStatus("Semantic selection requires one cursor and one view of the buffer");
    return;
  }
  if (session && (session.buffer !== buffer || session.split !== split)) reset();
  const previous = history.previous(before);
  if (!expand && !previous) return;

  const revision = generation;
  if (!session) {
    const text = await editor.getBufferText(buffer);
    const observed = readSelection();
    if (generation !== revision || !active(buffer, split) || !observed || !sameSelection(before, observed)) return;
    const offsets = textIndex(text);
    if (offsets[text.length] !== editor.getBufferInfo(buffer)?.length) return;
    session = { buffer, split, text, offsets };
  }

  const target = expand
    ? nextSelection(
      session.text, session.offsets, before,
      syntaxForBuffer(info.language, info.path, session.text), Math.max(info.tab_size, 1),
    )
    : previous!;
  if (sameSelection(before, target)) return;

  applying = true;
  try {
    const current = session;
    if (await apply(current, target, revision)) {
      if (expand) history.expanded(before, target);
      else history.shrunk(target);
    } else {
      await apply(current, before, revision);
      reset();
      editor.setStatus("Fresh could not apply the semantic selection");
    }
  } finally {
    applying = false;
  }
}

function enqueue(expand: boolean): Promise<void> {
  const buffer = editor.getActiveBufferId();
  const split = editor.getActiveSplitId();
  const revision = generation;
  commands = commands.then(() => {
    // Drop queued keystrokes that belonged to a different editing state.
    if (generation === revision && active(buffer, split)) return step(expand, buffer, split);
  }).catch((error: unknown) => {
    reset();
    editor.warn("Semantic selection: " + String(error));
  });
  return commands;
}

registerHandler("semantic_selection_expand", () => enqueue(true));
registerHandler("semantic_selection_shrink", () => enqueue(false));
editor.registerCommand("Semantic Expand Selection", "Select the smallest enclosing range", "semantic_selection_expand");
editor.registerCommand("Semantic Shrink Selection", "Restore the previous selection", "semantic_selection_shrink");

registerHandler("semantic_selection_modified", ({ buffer_id }: { buffer_id: number }) => {
  if (!session || session.buffer === buffer_id) reset();
});
registerHandler("semantic_selection_moved", ({ buffer_id }: { buffer_id: number }) => {
  if (!applying && (!session || session.buffer === buffer_id)) reset();
});
registerHandler("semantic_selection_activated", () => reset());
editor.on("buffer_modified", "semantic_selection_modified");
editor.on("cursor_moved", "semantic_selection_moved");
editor.on("active_buffer_changed", "semantic_selection_activated");
