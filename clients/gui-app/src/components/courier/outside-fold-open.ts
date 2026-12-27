import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { StoreApi } from "zustand/vanilla";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { OutsidePart } from "./outside-activity";

const PREFIX = "outside-activity:";

export type ActivityAnchor =
  | string
  | readonly ["day", string]
  | readonly ["day", string, string]
  | readonly ["part", string, string];

export function activityId(day: number, after: ActivityAnchor): string {
  return PREFIX + JSON.stringify([day, after]);
}

/** A single indexed row can carry posts to different conversations. */
export function activityPartKey(part: OutsidePart): string {
  return (
    part.post?.blockId ??
    part.send?.blockId ??
    part.arrival?.messageId ??
    part.row.key
  );
}

export function activityTargetKey(rowId: string, part: string): string {
  return rowId === part ? rowId : JSON.stringify([rowId, part]);
}

export function activityTargetOrdinal(
  ordinals: ReadonlyMap<string, number>,
  key: string,
): number | undefined {
  const direct = ordinals.get(key);
  if (direct !== undefined || !key.startsWith("[")) return direct;
  try {
    const pair: unknown = JSON.parse(key);
    if (
      Array.isArray(pair) &&
      pair.length === 2 &&
      typeof pair[0] === "string" &&
      typeof pair[1] === "string"
    )
      return ordinals.get(pair[0]);
  } catch {
    // A raw row id may also start with a bracket.
  }
  return undefined;
}

export function activityLineForRow(
  targets: ReadonlyMap<string, { readonly line: string }>,
  rowId: string,
  part: string | undefined,
): string | undefined {
  return targets.get(
    part === undefined ? rowId : activityTargetKey(rowId, part),
  )?.line;
}

// A single indexed row can become several list rows. A post keeps the
// same identity across that split and across Focused and Detailed.
export function activitySourceId(row: TranscriptListRow): string {
  if (row.kind === "hydrated") return row.model.id;
  if (row.kind === "placeholder") return row.entry?.rowId ?? row.key;
  return row.key;
}

export function activityPartTargetKey(part: OutsidePart): string {
  return activityTargetKey(activitySourceId(part.row), activityPartKey(part));
}

export function conversationId(line: string, conversation: string): string {
  return line + ":" + conversation;
}

export function useOpenActivity(
  store: StoreApi<ActivityGroupOpenState>,
): readonly string[] {
  return useStore(
    store,
    useShallow((state) =>
      [...state.openIds].filter((id) => id.startsWith(PREFIX)),
    ),
  );
}
