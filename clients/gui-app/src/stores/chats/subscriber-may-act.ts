import type {
  ChatAccessRefusalCode,
  ChatAccessVerdict,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";

/**
 * The host's decision that this subscriber may act, or `null` when this
 * verdict does not decide it. `pending` and `unavailable` are not decisions:
 * a reconnect has not been answered yet, and an unavailable read has not
 * refused the right. Ownership refusals are the host saying no. Every other
 * refusal is a chat the host already decided this person may act on, with
 * the message box closed for another reason.
 */
function decidedSubscriberMayAct(verdict: ChatAccessVerdict): boolean | null {
  switch (verdict.kind) {
    case "allowed":
      return true;
    case "inapplicable":
      return false;
    case "pending":
    case "unavailable":
      return null;
    case "refused":
      return refusalGrantsOwnerControls(verdict.code);
  }
}

function refusalGrantsOwnerControls(code: ChatAccessRefusalCode): boolean {
  switch (code) {
    case "agent":
    case "updating":
    case "unchecked-no-evidence":
    case "unchecked-unreachable":
    case "unchecked-team":
    case "set-aside":
    case "conflict":
      return true;
    case "not-owner":
    case "task-denied":
    case "read-only-pool":
    case "not-live-owner":
      return false;
  }
}

/**
 * The host's answer that owner controls follow: a deciding verdict, else the
 * last answer it gave for this subscriber (`retained`). `null` while no answer
 * has ever arrived, which is `access` still being null before the first
 * snapshot: Stop and approvals stay closed, and nothing marks the person a
 * viewer yet.
 */
export function ownerControlAnswer(
  verdict: ChatAccessVerdict,
  retained: boolean | null,
): boolean | null {
  const decided = decidedSubscriberMayAct(verdict);
  return decided === null ? retained : decided;
}

/**
 * The retained answer after a snapshot. A snapshot pairs the verdict with
 * this subscriber's `access.canAct`, so an `unavailable` verdict takes that
 * paired answer. A deciding verdict replaces the retained answer outright.
 */
export function subscriberMayActAfterSnapshot(
  verdict: ChatAccessVerdict,
  accessCanAct: boolean,
  retained: boolean | null,
): boolean | null {
  const decided = decidedSubscriberMayAct(verdict);
  if (decided !== null) return decided;
  if (verdict.kind === "unavailable") return accessCanAct;
  return retained;
}
