import type { ReactNode } from "react";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { olderComputerNotice } from "@/lib/bots-in-tasks/older-computer";
import { useChatTileHostLabel } from "./use-chat-tile-host-label";

/** Only the open notice or tooltip needs to look up the computer's name. */
export function OlderComputerNotice(props: {
  readonly hostId: string;
  readonly chatKind: ChatTitleKind;
}): ReactNode {
  const reachability = useHostReachability(props.hostId);
  return olderComputerNotice(
    useChatTileHostLabel(reachability, props.hostId),
    props.chatKind,
  );
}
