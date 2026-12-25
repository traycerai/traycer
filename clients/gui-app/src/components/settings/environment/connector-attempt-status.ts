import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { githubFailedAttemptTone } from "@traycer/protocol/environment/github-account-view";
import type { ConnectorTone } from "./connector-list-row";
import { canCancelReturn, type ReturnView } from "./connector-return-broker";

export type AttemptPhase =
  | "failed"
  | "opening"
  | "connecting"
  | "checking"
  | "cancelling"
  | "cancel-failed"
  | "choosing"
  | "codes-spent"
  | "browser-failed"
  | "waiting";

export function attemptPhase(view: ReturnView): AttemptPhase {
  const { kind } = view.state;
  if (kind === "failed") return "failed";
  if (view.doing === "cancelling") return "cancelling";
  if (kind === "sites") return "choosing";
  if (kind === "starting" || view.doing === "opening") return "opening";
  if (view.doing === "connecting" || kind === "github-switch")
    return "connecting";
  if (kind === "cancel-retry") return "cancel-failed";
  if (kind !== "waiting") return "checking";
  if (view.exhausted) return "codes-spent";
  return view.browserFailed ? "browser-failed" : "waiting";
}

/** How an open attempt stands, in one line. `waiting` asks for the browser. */
export function attemptStatus(
  view: ReturnView,
  phase: Exclude<AttemptPhase, "failed">,
  name: string,
  waiting: string,
): { readonly tone: ConnectorTone; readonly line: string } {
  switch (phase) {
    case "opening":
      return { tone: "busy", line: COPY.opening(name) };
    case "connecting":
      return { tone: "busy", line: COPY.connecting(name) };
    case "checking":
      return { tone: "busy", line: COPY.checking(name) };
    case "cancel-failed":
      return { tone: "failed", line: COPY.cancelFailed };
    case "codes-spent":
      return { tone: "failed", line: COPY.tooManyCodes };
    case "browser-failed":
      return { tone: "failed", line: COPY.browserFailed };
    case "cancelling":
    case "choosing":
      return { tone: "busy", line: waiting };
    case "waiting": {
      const line = view.second
        ? COPY.oneMoreApproval(view.approvedPlace ?? view.workspace)
        : waiting;
      const copied = view.state.kind === "waiting" && view.state.copied;
      return {
        tone: "busy",
        line: copied ? `${line} · ${COPY.linkCopied}` : line,
      };
    }
  }
}

/** Whether an attempt can be cancelled now. Null where Cancel isn't offered. */
export function attemptCancel(
  view: ReturnView,
): { readonly enabled: boolean } | null {
  const phase = attemptPhase(view);
  if (
    phase === "failed" ||
    phase === "connecting" ||
    phase === "choosing" ||
    phase === "cancel-failed" ||
    (phase === "checking" && view.state.kind === "rereading")
  )
    return null;
  return {
    enabled:
      phase !== "cancelling" && (phase !== "checking" || canCancelReturn(view)),
  };
}

export function failedAttemptTone(
  { github, failure }: Pick<ReturnView, "github" | "failure">,
  waitsForSomeone: boolean,
): ConnectorTone {
  if (waitsForSomeone) return "waiting";
  return github && failure !== null
    ? githubFailedAttemptTone(failure.code)
    : "failed";
}
