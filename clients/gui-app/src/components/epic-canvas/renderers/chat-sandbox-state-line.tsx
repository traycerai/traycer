import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import type { ReactNode } from "react";
import { SandboxFailedChatActions } from "@/components/hosts/sandbox-failed-row-actions";
import type { ChatSandboxLine } from "@/lib/sandboxes/chat-sandbox-state";
import type { ChatStateLine } from "./chat-state-line";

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
