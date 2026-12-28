import { useChatContainerId } from "@/components/chat/chat-container-context";
import {
  useChatServedElsewhere,
  useMaybeChatTranscript,
} from "@/components/chat/chat-transcript-context";
import {
  useManagedCommandPresence,
  type ManagedCommandPresence,
} from "@/stores/managed-commands/managed-commands-for-chat";

interface TranscriptShell {
  readonly presence: ManagedCommandPresence;
  /** The host the shell runs on, or `null` while nothing says. */
  readonly shellHostId: string | null;
}

/**
 * The shell a transcript card names, as the serving host's live sessions know
 * it. A live entry settles its host: one that names none runs on the host whose
 * session holds it.
 *
 * A copy served by another host than its chat's own keeps the host its card was
 * stamped with, and reads no deletion from that host: the session there is
 * another chat's, even under the same id.
 */
export function useTranscriptShell(stamp: {
  readonly commandId: string;
  readonly hostId?: string | null;
}): TranscriptShell {
  const owner = useMaybeChatTranscript();
  const servedElsewhere = useChatServedElsewhere();
  const presence = useManagedCommandPresence({
    epicId: useChatContainerId(),
    commandId: stamp.commandId,
    owner,
  });
  const stampedHostId = stamp.hostId ?? null;
  if (presence.kind !== "present" && presence.kind !== "stale") {
    return {
      presence:
        servedElsewhere && presence.kind === "absent"
          ? { kind: "unknown" }
          : presence,
      shellHostId: stampedHostId,
    };
  }
  return {
    presence,
    shellHostId:
      servedElsewhere && stampedHostId !== null
        ? stampedHostId
        : (presence.command.hostId ?? owner?.hostId ?? null),
  };
}
