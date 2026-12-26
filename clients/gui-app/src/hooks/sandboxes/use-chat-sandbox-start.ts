import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useSandboxOperation,
  type SandboxRowOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useHostBinding } from "@/lib/host";
import type {
  AskedSandboxStart,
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
  readonly asked: AskedSandboxStart;
  readonly start: (cause: ChatSandboxStartCause) => void;
}

/** How long the list may take to say that a sandbox asked to start is on its way. */
const RECENT_START_MS = 15_000;

/** One ask, timed from when this value of it first showed; `null` is none. */
function useTimedAsk(ask: object | string | number | null): AskedSandboxStart {
  const [timed, setTimed] = useState({ ask, lapsed: false });
  if (timed.ask !== ask) setTimed({ ask, lapsed: false });
  useEffect(() => {
    if (ask === null) return;
    const timer = setTimeout(
      () => setTimed({ ask, lapsed: true }),
      RECENT_START_MS,
    );
    return () => clearTimeout(timer);
  }, [ask]);
  if (ask === null) return false;
  return timed.ask === ask && timed.lapsed ? "overdue" : "recent";
}

/** When the Start or Resume that still waits for its answer was pressed. */
function pressedStartAt(operation: SandboxRowOperation | null): number | null {
  return operation?.kind === "pending" &&
    (operation.verb === "start" || operation.verb === "resume")
    ? operation.submittedAt
    : null;
}

/**
 * The chat's start by whichever way asked last. Each way has its own time, so
 * a refused press shows at once beside a start by typing left unanswered.
 */
function useAskedStart(
  used: object | null,
  operation: SandboxRowOperation | null,
  held: HeldChatMessage,
): AskedSandboxStart {
  const asks = [
    useTimedAsk(used),
    useTimedAsk(pressedStartAt(operation)),
    useTimedAsk(held === "starting" ? held : null),
  ];
  if (asks.includes("recent")) return "recent";
  return asks.includes("overdue") && "overdue";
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
  const [starting, setStarting] = useState<{ readonly hostId: string } | null>(
    null,
  );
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
      const ask = { hostId: sandbox.hostId };
      setStarting(ask);
      void startSandboxWake(
        queryClient,
        binding,
        sandbox.hostId,
        cause === "send" ? "send" : null,
      ).finally(() =>
        setStarting((current) => (current === ask ? null : current)),
      );
    },
    [binding, chatId, epicId, queryClient, sandbox],
  );
  const used = starting?.hostId === hostId ? starting : null;
  const askedStart = useAskedStart(used, operation, held);
  const asked = hostId !== null && askedStart;
  // A message or a button asked. If that start fails, the box does not repeat it.
  useEffect(() => {
    if (asked !== false && sandbox !== null)
      noteAskedSleep({ epicId, chatId }, sandbox);
  }, [asked, chatId, epicId, sandbox]);
  return { asked, start };
}
