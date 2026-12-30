import {
  useOfferedPlaces,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useChatChange } from "@/lib/chat-role-change/role-change-store";
import type { OfferedPlace } from "@/lib/chat-role-change/supported-changes";
import { useEpicAwaitsConversion } from "@/lib/epic-selectors";

/**
 * Where the chat can be dropped, `null` while it cannot be pulled. Only a worker
 * can. It is the one rule for that: of the grip and the line that tells of it,
 * of what takes the chat, and of the end of a pull that is no longer possible.
 */
export function useDropPlaces(
  row: ChatOnComputer,
): readonly OfferedPlace[] | null {
  const offered = useOfferedPlaces(row);
  const change = useChatChange(row.epicId, row.chat);
  const migrates = useEpicAwaitsConversion();
  const isPhone = useIsMobileViewport();
  if (
    row.chat.chatKind !== "agent" ||
    offered === null ||
    change?.kind === "on-its-way" ||
    migrates ||
    isPhone
  )
    return null;
  // Its computer is off and never said what it can do. The drop says that.
  if (offered.length === 0) return ["bot"];
  // There is no strip for a thread.
  return offered.includes("bot") ? ["bot"] : null;
}
