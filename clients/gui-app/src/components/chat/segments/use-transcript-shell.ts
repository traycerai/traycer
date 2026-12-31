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

const UNKNOWN_PRESENCE: ManagedCommandPresence = { kind: "unknown" };

// A session entry with no host uses the session host. In a foreign copy,
// the same ID can name another chat's shell. Keep the stamped host on a
// mismatch and treat absence as unknown, since it cannot prove deletion.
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
          ? UNKNOWN_PRESENCE
          : presence,
      shellHostId: stampedHostId,
    };
  }
  const liveHostId = presence.command.hostId ?? owner?.hostId ?? null;
  if (
    servedElsewhere &&
    stampedHostId !== null &&
    stampedHostId !== liveHostId
  ) {
    return { presence: UNKNOWN_PRESENCE, shellHostId: stampedHostId };
  }
  return { presence, shellHostId: liveHostId };
}
