import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { StoreApi } from "zustand/vanilla";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";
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

export function conversationId(line:string,conversation:string):string {
  return line + ":" + conversation;
}

export function useOpenActivity(store: StoreApi<ActivityGroupOpenState>):readonly string[] {
  return useStore(store,useShallow(state=>[...state.openIds].filter(id=>id.startsWith(PREFIX))));
}
