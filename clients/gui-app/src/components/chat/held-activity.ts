import { heldLineRows } from "@/components/courier/courier-outside-folds";
import type { DrawnScreen } from "@/stores/chats/drawn-screen";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

type Saved = DrawnScreen["rows"][number];

interface SavedRows {
  heads: Map<string, Saved>;
  bodies: Map<string, Saved>;
  sources: Map<string, Saved>;
}

// A closed line may cover thousands of messages. Index a saved picture once,
// only when it is needed, and let the index expire with the picture.
const lookups = new WeakMap<DrawnScreen, SavedRows>();

function savedRows(screen: DrawnScreen): SavedRows {
  const existing = lookups.get(screen);
  if (existing) return existing;
  const heads = new Map<string, Saved>();
  const bodies = new Map<string, Saved>();
  const sources = new Map<string, Saved>();
  for (const row of screen.rows) {
    if (!row.activity) bodies.set(row.key, row);
    if (row.activity?.content.kind !== "head") continue;
    heads.set(row.key, row);
    for (const group of row.activity.line.conversations)
      for (const part of group.parts) sources.set(part.row.key, row);
  }
  const lookup = { heads, bodies, sources };
  lookups.set(screen, lookup);
  return lookup;
}

// Match the line itself first. An incomplete index can also present some
// of its source rows as a separate fragment or as unclassified messages.
function matchLine(row: TranscriptListRow, {heads, sources}: SavedRows) {
  if (row.kind === "placeholder") return sources.get(row.key);
  if (row.kind !== "hydrated") return;
  const line = row.activity?.line;
  if (!line) return row.model.externalMessage ? sources.get(row.key) : undefined;
  const direct = heads.get(line.id);
  if (direct) return direct;
  for (const group of line.conversations) {
    for (const part of group.parts) {
      const head = sources.get(part.row.key);
      if (head) return head;
    }
  }
  return undefined;
}

// A previously separate tail can be seated inside an existing line. Check
// source membership only if the fast match left a saved line unaccounted for.
function coversRemaining(
  rows: readonly TranscriptListRow[],
  saved: SavedRows,
  missing: Set<string>,
) {
  for (const row of rows) {
    if (row.kind !== "hydrated" || row.activity?.content.kind !== "head") continue;
    for (const group of row.activity.line.conversations) {
      for (const part of group.parts) {
        const head = saved.sources.get(part.row.key);
        if (head) missing.delete(head.key);
      }
    }
    if (!missing.size) return true;
  }
  return false;
}

// The live list owns every position. Gaps still request their bodies, but
// cannot split a saved line. A loaded approval or a day change can.
export function drawActivity(
  screen: DrawnScreen,
  rows: readonly TranscriptListRow[],
): readonly TranscriptListRow[] {
  if (!rows.some(row => row.kind === "hydrated")) return screen.rows;
  const saved = savedRows(screen);
  const result: TranscriptListRow[] = [];
  const missing = new Set(saved.heads.keys());
  for (const row of rows) {
    const head = matchLine(row, saved);
    if (head && !missing.delete(head.key)) continue;
    if (head) result.push(head);
    else if (row.kind === "placeholder" && !row.unavailable) {
      const previous = saved.bodies.get(row.key);
      if (previous) result.push(previous);
      else if (row.entry?.outside?.kind !== "mixed") result.push(row);
    } else result.push(row);
  }
  if (missing.size && !coversRemaining(rows, saved, missing)) return [];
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
