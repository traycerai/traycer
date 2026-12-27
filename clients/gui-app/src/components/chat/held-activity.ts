import { heldLineRows } from "@/components/courier/courier-outside-folds";
import {
  activityLine,
  deliveries,
  recordDelivery,
  type ActivityLine,
} from "@/components/courier/outside-activity";
import { activityPartKey } from "@/components/courier/outside-fold-open";
import type { DrawnScreen } from "@/stores/chats/drawn-screen";
import { liveBackingLookup, type TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { EAGER_TAIL_ROW_COUNT, type TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

type Saved = DrawnScreen["rows"][number];

// A new interval key can mean the boundary before the last line has not
// arrived yet. Only the parts past the saved end are evidence of growth.
function extendLine(saved: ActivityLine, incoming: ActivityLine, after: number) {
  const added = incoming.conversations.flatMap(group =>
    group.parts.filter(part => part.at > after),
  );
  if (!added.length) return saved;
  const parts = saved.conversations.flatMap(group => group.parts);
  const prior = parts.length;
  const known = new Set(parts.map(activityPartKey));
  for (const part of added) {
    const key = activityPartKey(part);
    if (known.has(key)) continue;
    known.add(key);
    parts.push(part);
  }
  if (prior === parts.length) return saved;
  parts.sort((a, b) => a.at - b.at);
  const index = deliveries();
  for (const part of parts) {
    if (part.arrival) index.arrivals.set(part.arrival.messageId, part);
    if (part.post) recordDelivery(index, part.post);
  }
  return activityLine({ ...saved, parts }, index);
}

function extendLast(picture: Saved[], incoming: ActivityLine, after: number) {
  const last = picture.at(-1)?.activity?.line;
  if (!last || last.day !== incoming.day) return false;
  const line = extendLine(last, incoming, after);
  if (last !== line) {
    for (let i = picture.length - 1; i >= 0; i--) {
      const row = picture[i];
      if (row.activity?.line !== last) break;
      picture[i] = { ...row, activity: { ...row.activity, line } };
    }
  }
  return true;
}

function updateReply(picture: Saved[], row: Saved) {
  const at = picture.findIndex(saved => saved.key === row.key);
  if (at < 0) return;
  const held = picture[at];
  if (held.activity || (held.model.runState === null && held.model.persistentMessageId !== null))
    return;
  picture[at] = { ...held, model: row.model, part: row.part };
}

// Provisional intervals can reuse a complete line's key and empty message
// content, or split it into several keys. Preserve the picture as a unit.
// The only moving boundary is the live end, never an interior placeholder.
export function drawActivity(
  screen: DrawnScreen,
  window: TranscriptWindow,
  rows: readonly TranscriptListRow[],
  rendered: readonly ChatMessage[],
): readonly TranscriptListRow[] {
  const unavailable = new Set(window.unavailableRowIds);
  const picture = screen.rows.filter(row => !unavailable.has(row.model.id));
  if (!screen.atEnd) return picture;
  const limit = picture.length + EAGER_TAIL_ROW_COUNT;
  const live = liveBackingLookup(window, rendered);
  for (const row of rows) {
    if (row.kind !== "hydrated") continue;
    const { model, activity } = row;
    if (unavailable.has(model.id) || screen.retiredIds.has(model.id)) continue;
    if (activity) {
      if (activity.content.kind !== "head") continue;
      if (extendLast(picture, activity.line, screen.tailTime)) continue;
    }
    if (screen.ids.has(model.id)) {
      updateReply(picture, row);
      continue;
    }
    if (model.createdAt <= screen.tailTime && !live(model)) continue;
    if (picture.length === limit) picture.splice(limit - EAGER_TAIL_ROW_COUNT, 1);
    picture.push({ ...row, ordinal: null });
  }
  return picture;
}

// Use the saved membership for presses too. A preview can acquire a body
// from its replacement, but a missing body cannot displace a loaded one.
function fillBodies(saved: ActivityLine, incoming: ActivityLine | undefined) {
  if (!incoming || saved === incoming) return saved;
  const loaded = new Map(incoming.conversations.flatMap(group =>
    group.parts.map(part => [activityPartKey(part), part.row] satisfies [string, typeof part.row]),
  ));
  return {
    ...saved,
    conversations: saved.conversations.map(group => ({
      ...group,
      parts: group.parts.map(part => {
        if (part.row.kind === "hydrated") return part;
        const row = loaded.get(activityPartKey(part));
        return row?.kind === "hydrated" ? { ...part, row } : part;
      }),
    })),
  };
}

export function readHeldActivity(
  rows: readonly TranscriptListRow[],
  opened: readonly string[],
  lines: ReadonlyMap<string, ActivityLine>,
): readonly TranscriptListRow[] {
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
    const filled = fillBodies(line, lines.get(line.id));
    for (const part of heldLineRows(filled, choices)) {
      if (part.kind !== "hydrated") continue;
      if (part.key === row.key && row.heldStart)
        result.push({ ...part, heldStart: row.heldStart });
      else result.push(part.ordinal === null ? part : { ...part, ordinal: null });
    }
  }
  return result;
}
