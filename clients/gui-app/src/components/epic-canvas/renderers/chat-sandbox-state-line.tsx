import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import type { ReactNode } from "react";
import { SandboxFailedChatActions } from "@/components/hosts/sandbox-failed-row-actions";
import type {
  ChatSandboxLine,
  ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";
import type { ChatStateLine } from "./chat-state-line";

/**
 * The line of a sandbox on its way, for the place of the chat's loading body
 * or of its message box; `null` for any other line.
 */
export function sandboxWaitLine(
  line: ChatSandboxLine | null,
): ChatStateLine | null {
  return line !== null && isOnItsWay(line.state)
    ? chatSandboxStateLine({ ...line, place: "slot" }, null)
    : null;
}

function isOnItsWay(state: ChatSandboxState): boolean {
  if (state.kind === "connecting") return !state.late;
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

/** The line left for the footer once the body or the box says a sandbox's wait. */
export function sandboxFooterLine(
  line: ChatSandboxLine | null,
  waitSaidAbove: boolean,
): ChatSandboxLine | null {
  return waitSaidAbove && sandboxWaitLine(line) !== null ? null : line;
}

/**
 * The resolver's slot line with its actions, for the composer's place and the
 * body before the transcript; `null` for a footer line or none. `chatActions`
 * rides with every line that no move of the sandbox's own will end, beside a
 * failed one's own actions.
 */
export function chatSandboxStateLine(
  line: ChatSandboxLine | null,
  chatActions: ReactNode,
): ChatStateLine | null {
  if (line?.place !== "slot") return null;
  const { state } = line;
  const description = {
    allowsPoolActions: line.allowsPoolActions,
    line: line.text,
  };
  switch (state.kind) {
    case "moving":
      return {
        ...description,
        actions:
          sandboxCapacityWait(state.sandbox) === null ? null : (
            <SandboxCapacityWait summary={state.sandbox} actionOnly />
          ),
      };
    case "resting":
      return {
        ...description,
        line: `${line.text}. Checking whose credits it uses before it can ${
          state.sandbox.state === "stopped" ? "start" : "resume"
        }.`,
        actions: chatActions,
      };
    case "pending":
    case "destroyed":
      return { ...description, actions: chatActions };
    case "failed":
      return {
        ...description,
        actions: (
          <>
            <SandboxFailedChatActions summary={state.sandbox} />
            {chatActions}
          </>
        ),
      };
    default:
      return { ...description, actions: null };
  }
}
