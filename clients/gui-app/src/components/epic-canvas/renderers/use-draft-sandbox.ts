import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  boxSandboxOf,
  resolveChatSandbox,
  sandboxSendRefusal,
  type ChatSandboxLine,
  type ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";

export interface DraftSandbox {
  /** The line under the message box, as the chat it becomes says it. */
  readonly line: ChatSandboxLine | null;
  /** Why Send waits for the sandbox, or `null` when it does not. */
  readonly sendHint: string | null;
  /** Asleep with its credits in order, and nothing is waking it. */
  readonly canWake: boolean;
  /** A plain move, which the box's computer picker names as well. */
  readonly pickerSays: boolean;
}

const NO_WAIT: DraftSandbox = {
  line: null,
  sendHint: null,
  canWake: false,
  pickerSays: false,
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
 * The box stays, and Send waits until the sandbox is awake. An awake sandbox
 * this device can't reach is the host notice's to say.
 */
export function useDraftSandbox(epicId: string, hostId: string): DraftSandbox {
  const state = useChatSandboxState(epicId, hostId, true);
  const operation = useSandboxOperation(
    state.kind === "resting" ? state.sandbox.id : "",
  );
  const openWakes =
    useIsMutatingOf({ mutationKey: sandboxMutationKeys.wake(hostId) }) > 0;
  if (!isNotAwake(state)) return NO_WAIT;
  const pressed =
    operation?.kind === "pending" &&
    (operation.verb === "start" || operation.verb === "resume");
  const view = resolveChatSandbox(state, {
    reachable: true,
    ownedByViewer: true,
    environmentOwned: false,
    startAsked: openWakes || pressed ? "recent" : false,
  });
  const pickerSays =
    state.kind === "moving" && sandboxCapacityWait(state.sandbox) === null;
  const box = boxSandboxOf(view);
  if (box === undefined)
    return {
      line: view.line,
      sendHint: view.line?.text ?? null,
      canWake: false,
      pickerSays,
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
    canWake: box.kind === "resting" && !box.sandbox.frozen,
    pickerSays,
  };
}
