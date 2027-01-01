import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import { useChatSandboxStart } from "@/hooks/sandboxes/use-chat-sandbox-start";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  boxSandboxOf,
  resolveChatSandbox,
  sandboxSendRefusal,
  type ChatSandboxLine,
  type ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";
import { sleepWasAsked } from "@/stores/chats/asked-chat-sleeps";

export interface DraftSandbox {
  /** The line under the message box, as the chat it becomes says it. */
  readonly line: ChatSandboxLine | null;
  /** Why Send waits for the sandbox, or `null` when it does not. */
  readonly sendHint: string | null;
  /**
   * Typing wakes it: asleep with its credits in order, and nothing asked to
   * end this sleep yet. After a start that failed, Resume does.
   */
  readonly canWake: boolean;
  /** A plain move, which the box's computer picker names as well. */
  readonly pickerSays: boolean;
  /** The person typed in the box. Asks once in a sleep. */
  readonly startOnUse: () => void;
}

const NO_WAIT: DraftSandbox = {
  line: null,
  sendHint: null,
  canWake: false,
  pickerSays: false,
  startOnUse: () => undefined,
};

/** Asleep, on its way there, or waking: a first message would find no host. */
function isNotAwake(state: ChatSandboxState): boolean {
  if (state.kind === "resting") return true;
  if (state.kind !== "moving") return false;
  switch (state.state) {
    case "resuming":
    case "starting":
    case "suspending":
    case "stopping":
      return true;
    case "creating":
    case "destroying":
    case "destroyed":
      return false;
  }
}

/**
 * What the sandbox a New bot or New thread tab is on does to its message box.
 * The box stays, typing in it wakes a sleeping sandbox as in a chat, and Send
 * waits until the sandbox is awake. An awake sandbox this device can't reach is
 * the host notice's to say.
 */
export function useDraftSandbox(
  chat: { readonly epicId: string; readonly chatId: string },
  hostId: string,
): DraftSandbox {
  const state = useChatSandboxState(chat.epicId, hostId, true);
  const start = useChatSandboxStart(chat, state, "none");
  const openWakes =
    useIsMutatingOf({ mutationKey: sandboxMutationKeys.wake(hostId) }) > 0;
  if (!isNotAwake(state)) return NO_WAIT;
  const view = resolveChatSandbox(state, {
    reachable: true,
    ownedByViewer: true,
    environmentOwned: false,
    startAsked: openWakes ? "recent" : start.asked,
  });
  const pickerSays =
    state.kind === "moving" && sandboxCapacityWait(state.sandbox) === null;
  const startOnUse = () => start.start("use");
  const box = boxSandboxOf(view);
  if (box === undefined)
    return {
      line: view.line,
      sendHint: view.line?.text ?? null,
      canWake: false,
      pickerSays,
      startOnUse,
    };
  return {
    line: view.line,
    sendHint: sandboxSendRefusal(
      box.kind === "waiting"
        ? box
        : {
            kind: "waiting",
            sandbox: box.sandbox,
            configuration: box.configuration,
            until: "awake",
          },
      "none",
    ),
    canWake:
      box.kind === "resting" &&
      !box.sandbox.frozen &&
      !sleepWasAsked(chat, box.sandbox),
    pickerSays,
    startOnUse,
  };
}
