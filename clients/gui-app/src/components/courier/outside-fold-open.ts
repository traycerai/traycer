import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { StoreApi } from "zustand/vanilla";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";

const PREFIX = "outside-activity:";

export function activityId(day:number,after:string):string {
  return PREFIX + JSON.stringify([day,after]);
}

export function conversationId(line:string,conversation:string):string {
  return line + ":" + conversation;
}

export function useOpenActivity(store: StoreApi<ActivityGroupOpenState>):readonly string[] {
  return useStore(store,useShallow(state=>[...state.openIds].filter(id=>id.startsWith(PREFIX))));
}
