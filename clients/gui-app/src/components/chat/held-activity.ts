import { isTranscriptListRowUnchanged } from "./chat-stable-rows";
import { heldLineRows } from "@/components/courier/courier-outside-folds";
import type { DrawnScreen } from "@/stores/chats/drawn-screen";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

type Saved = DrawnScreen["rows"][number];

function boundary(screen: DrawnScreen, rows: readonly TranscriptListRow[]) {
  const end = rows.findIndex(row => row.key === screen.tailId);
  if (end >= 0) return end;
  return rows.findLastIndex(row => screen.runIds.has(row.key));
}

function prefix(
  screen: DrawnScreen,
  rows: readonly TranscriptListRow[],
  end: number,
  window: TranscriptWindow,
): Saved[] {
  const bodies = new Map<string, Saved>();
  for (let i = 0; i <= end; i++) {
    const row = rows[i];
    if (row.kind === "hydrated" && !row.activity) bodies.set(row.key, row);
  }
  const picture: Saved[] = [];
  for (const saved of screen.rows) {
    if (window.unavailableRowIds.includes(saved.model.id)) continue;
    const body = saved.activity ? undefined : bodies.get(saved.key);
    if (body) {
      const next = { ...body, ordinal: null };
      picture.push(isTranscriptListRowUnchanged(saved, next) ? saved : next);
    } else {
      // Acknowledgement can replace an optimistic send under another key.
      // A reply can lose a part. Let the projection own ambiguous edits.
      if (!saved.activity &&
          (saved.model.runState !== null || saved.model.persistentMessageId === null))
        return [];
      picture.push(saved);
    }
  }
  return picture;
}

// The live suffix is already in display order. A split turn can keep its
// model id and gain new list keys. Never deduplicate or truncate these rows.
export function drawActivity(
  screen: DrawnScreen,
  window: TranscriptWindow,
  rows: readonly TranscriptListRow[],
): readonly TranscriptListRow[] {
  const end = boundary(screen, rows);
  const result = prefix(screen, rows, end, window);
  if (!result.length) return result;
  let folded = Boolean(result.at(-1)?.activity);
  for (let i = end + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind !== "hydrated") continue;
    // Unknown boundaries can split a single saved line into many fragments.
    if (row.activity && (folded || row.activity.content.kind !== "head")) continue;
    if (screen.retiredIds.has(row.model.id)) continue;
    folded = Boolean(row.activity);
    result.push({ ...row, ordinal: null });
  }
  return result;
}

export function readHeldActivity(
  rows: readonly TranscriptListRow[],
  opened: readonly string[],
): readonly TranscriptListRow[] {
  if (!rows.some(row => row.kind === "hydrated" && row.activity)) return rows;
  const choices = new Set(opened);
  const result: TranscriptListRow[] = [];
  let heading: string | undefined;
  for (const row of rows) {
    if (row.kind !== "hydrated" || !row.activity) {
      result.push(row);
      continue;
    }
    const { line, content, open } = row.activity;
    if (content.kind !== "head") {
      // The three-row margin may begin inside an already open thread.
      if (heading !== line.id && choices.has(line.id)) result.push(row);
      continue;
    }
    heading = line.id;
    if (!open && !choices.has(line.id)) {
      result.push(row);
      continue;
    }
    for (const part of heldLineRows(line, choices)) {
      if (part.kind !== "hydrated") continue;
      if (part.key === row.key && row.heldStart)
        result.push({ ...part, heldStart: row.heldStart });
      else result.push(part.ordinal === null ? part : { ...part, ordinal: null });
    }
  }
  return result;
}
