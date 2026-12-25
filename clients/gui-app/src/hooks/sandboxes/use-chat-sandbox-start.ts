import { useCallback, useEffect, useState } from "react";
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
  noteAskedSleep,
  sleepWasAsked,
} from "@/stores/chats/asked-chat-sleeps";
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

/**
 * Why a chat starts its sandbox with no message to hold: Send pressed while a
 * file waits for it, or the box in use, which asks once in a sleep and leaves
 * a start that failed to Send and Resume.
 */
export type ChatSandboxStartCause = "send" | "use";

export interface ChatSandboxStart {
  /** Whether this window asked the sandbox to start and has no answer yet. */
  readonly asked: boolean;
  readonly start: (cause: ChatSandboxStartCause) => void;
}

export function useChatSandboxStart(
  chat: { readonly epicId: string; readonly chatId: string },
  state: ChatSandboxState,
  held: HeldChatMessage,
): ChatSandboxStart {
  const { epicId, chatId } = chat;
  const sandbox = state.kind === "resting" ? state.sandbox : null;
  const hostId = sandbox?.hostId ?? null;
  const operation = useSandboxOperation(sandbox?.id ?? "");
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  const [startingHostId, setStartingHostId] = useState<string | null>(null);
  const start = useCallback(
    (cause: ChatSandboxStartCause) => {
      if (sandbox === null) return;
      const sleeping = { epicId, chatId };
      if (
        cause === "use" &&
        (sandbox.frozen || sleepWasAsked(sleeping, sandbox))
      )
        return;
      noteAskedSleep(sleeping, sandbox);
      setStartingHostId(sandbox.hostId);
      void startSandboxWake(
        queryClient,
        binding,
        sandbox.hostId,
        cause === "send" ? "send" : null,
      ).finally(() =>
        setStartingHostId((current) =>
          current === sandbox.hostId ? null : current,
        ),
      );
    },
    [binding, chatId, epicId, queryClient, sandbox],
  );
  const pressed =
    operation?.kind === "pending" &&
    (operation.verb === "start" || operation.verb === "resume");
  const asked =
    hostId !== null &&
    (held === "starting" || pressed || startingHostId === hostId);
  // A message or a button asked. If that start fails, the box does not repeat it.
  useEffect(() => {
    if (asked && sandbox !== null) noteAskedSleep({ epicId, chatId }, sandbox);
  }, [asked, chatId, epicId, sandbox]);
  return { asked, start };
}
