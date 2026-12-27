import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  CHOICES_METHOD,
  followChatChoices,
} from "@/lib/chat-choices/choose-chats";
import { watchConnection } from "@/lib/chat-role-change/supported-changes";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";

/**
 * Keeps what the task's computer says of the choices, while it is mounted: once
 * for each session of the task and each connection, and every few seconds when
 * it is asked `often`. Asks nothing of a computer that keeps no choices.
 */
export function useFollowChatChoices(often: boolean): void {
  const queryClient = useQueryClient();
  const personId = useCloudChatViewerId();
  const epicId = useEpicStore((state) => state.epicId);
  const session = useEpicStore((state) => state.ingestFenceIdentity);
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  const keepsChoices = useHostSupportsMethod(hostId, CHOICES_METHOD);
  const binding = useHostStreamClientBindingFor(
    useHostDirectoryEntry(hostId),
    useStreamAuthRevalidator(),
  );
  useEffect(
    () =>
      hostId === null || binding === null
        ? undefined
        : watchConnection(hostId, binding, queryClient),
    [binding, hostId, queryClient],
  );
  useEffect(() => {
    // Without a connection to watch nothing would tell it of the next one.
    if (client === null || hostId === null || binding === null) return;
    if (personId === "" || !keepsChoices) return;
    return followChatChoices({ epicId, hostId, client }, often);
  }, [binding, client, epicId, hostId, keepsChoices, often, personId, session]);
}
