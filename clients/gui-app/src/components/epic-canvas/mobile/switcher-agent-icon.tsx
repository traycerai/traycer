import { ChatProgressIcon } from "@/components/chat/chat-progress-icon";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { useEpicChatHarnessId, useEpicNodeHostId } from "@/lib/epic-selectors";

/**
 * Agent-row icon for the mobile switcher. Status resolution is the DESKTOP
 * mapping, not a mobile one: chats go through `ChatProgressIcon`, exactly as
 * the sidebar chat tree's rows do. So a switcher row answers the full
 * vocabulary - failure, fork, interview and approval tones first, then the turn
 * spinner, the muted background-activity glyph, unread-done, and the read-only
 * lock - and updates live while the sheet is open.
 *
 * What stays mobile is only the IDLE glyph: the harness brand mark. The desktop
 * tree deliberately does not wear it, to avoid a column of provider marks, but
 * the switcher is the phone's only agent list and has no hover card or header
 * to surface the harness in.
 */
export function SwitcherAgentIcon(props: {
  readonly epicId: string;
  readonly nodeId: string;
}) {
  const harnessId = useEpicChatHarnessId(props.nodeId);
  // Read the owner directly from the projection so legacy chats remain null
  // instead of inheriting the session-host fallback used by openable tree
  // records. `null` is a value `ChatProgressIcon` handles: no session to read,
  // and the indicator falls back to the surface aggregate.
  const ownerHostId = useEpicNodeHostId(props.nodeId);
  return (
    <ChatProgressIcon
      epicId={props.epicId}
      chatId={props.nodeId}
      hostId={ownerHostId}
      className="size-4"
      mutedClassName="text-muted-foreground"
      testId="switcher-agent"
      // `undefined` lets `ChatProgressIcon` fall back to the plain chat glyph
      // for a record whose harness cannot be resolved, matching the desktop
      // row's idle slot.
      defaultIcon={
        harnessId === null ? undefined : (
          <HarnessIcon harnessId={harnessId} className="size-4" />
        )
      }
    />
  );
}
