import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { githubFailedAttemptTone } from "@traycer/protocol/environment/github-account-view";
import { isWebApp } from "@/lib/mobile-app";
import type { ConnectorTone } from "./connector-list-row";
import {
  BROWSER_NEEDS_CLICK,
  canCancelReturn,
  type ReturnView,
} from "./connector-return-broker";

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

/**
 * Whether Cancel works on an attempt now or has to wait. Null where there is
 * nothing to cancel, or where the attempt has a button that cancels again.
 */
export function attemptCancel(view: ReturnView): "ready" | "waits" | null {
  switch (attemptPhase(view)) {
    case "failed":
    case "connecting":
    case "choosing":
    case "cancel-failed":
      return null;
    case "cancelling":
      return "waits";
    case "checking":
      if (view.state.kind === "rereading") return null;
      return canCancelReturn(view) ? "ready" : "waits";
    case "opening":
    case "codes-spent":
    case "browser-failed":
    case "waiting":
      return "ready";
  }
}

/** How an open attempt stands, in one line. */
export function attemptStatus(
  view: ReturnView,
  phase: Exclude<AttemptPhase, "failed">,
  name: string,
  pending: string,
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
      return {
        tone: "failed",
        line:
          view.line === BROWSER_NEEDS_CLICK ? view.line : COPY.browserFailed,
      };
    case "cancelling":
    case "choosing":
      return { tone: "busy", line: pending };
    case "waiting":
      return { tone: "waiting", line: waitingLine(view, pending) };
  }
}

function waitingLine(view: ReturnView, pending: string): string {
  // On the website the caller can ask for a code from the other tab.
  const instruction = isWebApp()
    ? pending
    : "Finish connecting in your browser";
  const line =
    view.second && view.catalogueId !== "linear"
      ? `${instruction} · ${COPY.oneMoreApproval(view.approvedPlace ?? view.workspace)}`
      : instruction;
  const copied = view.state.kind === "waiting" && view.state.copied;
  return copied ? `${line} · ${COPY.linkCopied}` : line;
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
