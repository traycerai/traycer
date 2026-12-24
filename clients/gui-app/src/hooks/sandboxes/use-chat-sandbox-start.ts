import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useHostBinding } from "@/lib/host";
import type {
  ChatSandboxState,
  HeldChatMessage,
} from "@/lib/sandboxes/chat-sandbox-state";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  heldMessageForChat,
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/** What the message held for this chat does with its sandbox right now. */
export function useHeldChatMessage(
  epicId: string,
  chatId: string,
): HeldChatMessage {
  const userId = useAuthStore((s) => s.profile?.userId ?? null);
  const send = usePendingSandboxSendStore((s) =>
    heldMessageForChat(s.sends, { userId, epicId, chatId }),
  );
  const starting = useStagedSandboxStore((s) => {
    if (
      send === null ||
      send.returnRequested !== undefined ||
      send.ended === true ||
      send.stopRequested === true ||
      (send.dispatch?.blocker ?? "none") !== "none"
    )
      return false;
    const key = pendingSendSurfaceKey(send.id);
    const stage = Object.hasOwn(s.bySurface, key)
      ? s.bySurface[key]
      : send.stopStage;
    return (
      stage !== undefined && stage.phase !== "handoff" && stage.failure === null
    );
  });
  if (send === null) return "none";
  return starting ? "starting" : "waiting";
}

export interface ChatSandboxStart {
  /** Whether this window asked the sandbox to start and has no answer yet. */
  readonly asked: boolean;
  /** Starts the sandbox with no message to hold. */
  readonly start: () => void;
}

export function useChatSandboxStart(
  state: ChatSandboxState,
  held: HeldChatMessage,
): ChatSandboxStart {
  const sandbox = state.kind === "resting" ? state.sandbox : null;
  const hostId = sandbox?.hostId ?? null;
  const operation = useSandboxOperation(sandbox?.id ?? "");
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  const [startingHostId, setStartingHostId] = useState<string | null>(null);
  const start = useCallback(() => {
    if (hostId === null) return;
    setStartingHostId(hostId);
    void startSandboxWake(queryClient, binding, hostId, "send").finally(() =>
      setStartingHostId((current) => (current === hostId ? null : current)),
    );
  }, [binding, hostId, queryClient]);
  const pressed =
    operation?.kind === "pending" &&
    (operation.verb === "start" || operation.verb === "resume");
  return {
    asked:
      hostId !== null &&
      (held === "starting" || pressed || startingHostId === hostId),
    start,
  };
}
