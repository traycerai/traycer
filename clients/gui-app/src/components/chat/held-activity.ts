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
