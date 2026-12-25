import type {
  SegmentEndState,
  ToolSegment,
} from "@/stores/composer/chat-store";
import type { State } from "./parts";

export function endedState(endState: SegmentEndState, stopped: boolean): State {
  if (endState === "superseded") return "superseded";
  return stopped || endState !== null ? "stopped" : null;
}

/** Why a call did not finish. A stopped call reports it as an error. */
export function toolState(
  segment: Pick<ToolSegment, "error" | "stopped" | "isStreaming" | "endState">,
): State {
  const { error, stopped, isStreaming, endState } = segment;
  const halted = stopped || error?.toLowerCase().startsWith("stopped:");
  if (error !== null && error.length > 0 && !halted) return "failed";
  if (isStreaming) return "running";
  return endedState(endState, halted === true);
}
