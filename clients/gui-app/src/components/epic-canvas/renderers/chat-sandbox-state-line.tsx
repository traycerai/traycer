import { CANNOT_CONFIRM_YET } from "@/lib/sandboxes/sandbox-strings";
import { SandboxRowOutcome } from "@/components/hosts/sandbox-operation-outcome";
import type { ReactNode } from "react";
import { SandboxFailedChatActions } from "@/components/hosts/sandbox-failed-row-actions";
import type { ChatSandboxLine } from "@/lib/sandboxes/chat-sandbox-state";
import type { ChatStateLine } from "./chat-state-line";

/**
 * The resolver's slot line with its actions, for the composer's place and the
 * body before the transcript; `null` for a footer line or none. `endActions`
 * rides with a destroyed sandbox's line; a failed one uses its row's actions.
 */
export function chatSandboxStateLine(
  line: ChatSandboxLine | null,
  endActions: ReactNode,
): ChatStateLine | null {
  if (line?.place !== "slot") return null;
  const { state } = line;
  const description = {
    allowsPoolActions: line.allowsPoolActions,
    line: line.text,
  };
  if ("sandbox" in state && line.evidence !== null) {
    return {
      ...description,
      line:
        line.evidence.result === "unproved" ? CANNOT_CONFIRM_YET : line.text,
      actions:
        state.kind === "failed" ? (
          <SandboxFailedChatActions summary={state.sandbox} />
        ) : (
          <SandboxRowOutcome placement="slot" summary={state.sandbox} />
        ),
    };
  }
  switch (state.kind) {
    case "destroyed":
      return { ...description, actions: endActions };
    case "failed":
      return {
        ...description,
        actions: <SandboxFailedChatActions summary={state.sandbox} />,
      };
    default:
      return { ...description, actions: null };
  }
}
