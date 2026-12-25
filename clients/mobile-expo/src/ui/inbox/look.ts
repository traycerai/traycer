import type { SFSymbol } from "expo-symbols";
import { HOST_NOTIFICATION_PENDING_PROMPT_KINDS } from "@traycer/protocol/host/notifications/host-notifications";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { Tone } from "../parts";

export interface NoticeLook {
  readonly symbol: SFSymbol;
  readonly tone: Tone;
}
type HostKind = NonNullable<MergedNotificationRow["hostKind"]>;

const failure: NoticeLook = {
  symbol: "exclamationmark.bubble",
  tone: "error",
};
const terminal: NoticeLook = { symbol: "terminal", tone: "error" };
const question: NoticeLook = { symbol: "questionmark.bubble", tone: "notice" };
const approval: NoticeLook = {
  symbol: "exclamationmark.bubble",
  tone: "notice",
};
const plain: NoticeLook = { symbol: "bell", tone: "muted" };

const byKind: Partial<Record<HostKind, NoticeLook>> = {
  "agent.stalled": failure,
  "workspace.operation.failed": failure,
  "setup.image.failed": failure,
  "browser.human.needed": { symbol: "globe", tone: "notice" },
  "team.role.changed": { symbol: "shield", tone: "accent" },
  "access.readonly.retired": { symbol: "shield", tone: "muted" },
  "collab.invited": { symbol: "person.badge.plus", tone: "accent" },
  "collab.role.changed": { symbol: "shield", tone: "accent" },
  "collab.revoked": { symbol: "person.badge.minus", tone: "error" },
  "collab.thread.created": { symbol: "plus.bubble", tone: "muted" },
  "collab.comment.added": { symbol: "text.bubble", tone: "muted" },
  "collab.thread.resolved": { symbol: "checkmark.circle", tone: "success" },
  "collab.thread.deleted": { symbol: "bubble.left", tone: "error" },
  "a2a.review.decided": { symbol: "shield", tone: "muted" },
  "a2a.review.pending": { symbol: "exclamationmark.shield", tone: "muted" },
  "task.move.requested": {
    symbol: "arrow.up.and.down.and.arrow.left.and.right",
    tone: "accent",
  },
  "task.move.ended": {
    symbol: "arrow.up.and.down.and.arrow.left.and.right",
    tone: "muted",
  },
  "setup.proposal.sent": { symbol: "shippingbox", tone: "accent" },
};

export function noticeLook(row: MergedNotificationRow): NoticeLook {
  if (row.appLocalKind !== null)
    return row.appLocalKind.startsWith("terminal.") ? terminal : failure;
  if (row.severity === "failure") {
    if (row.hostKind === "workspace.operation.failed")
      return { symbol: "folder.badge.questionmark", tone: "error" };
    return row.agentSurface === "tui" ? terminal : failure;
  }
  if (row.severity === "done")
    return { symbol: "checkmark.bubble", tone: "success" };
  if (row.severity === "needs_action") {
    if (
      row.hostKind === "interview.requested" ||
      row.hostKind === "request.opened"
    )
      return question;
    if (row.hostKind === "approval.requested") return approval;
  }
  return (row.hostKind && byKind[row.hostKind]) ?? plain;
}

/** The dot on a chat's face: what the notice says about that chat. */
export function noticeBadge(row: MergedNotificationRow): Tone | null {
  if (row.severity === "failure" || row.hostKind === "agent.stalled")
    return "error";
  return row.resolvedAt === null &&
    row.hostKind !== null &&
    HOST_NOTIFICATION_PENDING_PROMPT_KINDS.includes(row.hostKind)
    ? "notice"
    : null;
}
