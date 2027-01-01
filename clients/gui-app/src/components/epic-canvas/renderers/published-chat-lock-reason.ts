import { unreachedMessage } from "@/lib/host/lease-unavailability";
// Keep string builders separate so published-chat-tile.tsx exports only
// its component for Fast Refresh.
import type { CopyOwnerRead } from "@/lib/registries/chat-session-registry";
import { formatAbsoluteDateTime } from "@/lib/relative-time";
import { collaboratorReference } from "@/lib/chats/collaborator-reference";
import {
  OPEN_TASK_THERE_SENTENCE,
  teammateUnlabelledNotice,
} from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

export const CHAT_COMPUTER_RETURN =
  "Reconnecting to your computer. Sending is paused.";

/**
 * Keep the rendered transcript visible while reading a newer publication.
 * Show progress or failure in the footer. Idle also covers a ready copy
 * awaiting application and an unauthorized read withheld before dispatch.
 */
export type PublishedCopyRefresh =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "refused"; readonly title: string };

/**
 * Explain the lock and identify the copy on screen. Date the rendered
 * transcript even while a newer head triggers a refresh. Append fidelity
 * details here to avoid shifting the transcript with another banner.
 */
export function publishedChatLockReason(input: {
  /** Whether something answers to the owning host id at all. */
  readonly ownerIsReachable: boolean;
  readonly ownerUnreached?: boolean;
  /** Check HOST_OLDER_THAN_DATA after reachability to prefer offline advice. */
  readonly ownerRefusesStore: boolean;
  /** Whether the chat's owner host is also serving this copy. */
  readonly ownerIsThisHost: boolean;
  readonly ownerRead?: CopyOwnerRead;
  /**
   * Default to true for unknown owners. A known collaborator takes
   * precedence over reachability because we cannot observe their computer
   * from this account or promise the viewer a composer when it returns.
   */
  readonly ownedByViewer: boolean;
  /**
   * Team ownership takes precedence over collaborator copy. Reachable
   * team hosts still report history and update requirements.
   */
  readonly environmentOwned: boolean;
  /**
   * The collaborator who owns the chat, by name, or `null` until the task's
   * collaborator list names them. Only the collaborator arm reads it.
   */
  readonly ownerName: string | null;
  readonly ownerLabel: string;
  /** A listed chat with neither a kind nor a thread parent. */
  readonly unlabelled: boolean;
  /**
   * Whether the host directory says the owning computer runs a current
   * Traycer, which labels the task's chats once the task opens there.
   */
  readonly ownerReportsCurrent: boolean;
  readonly unreadableCount: number;
  readonly fidelityNotice: string | null;
  /** When the copy on screen was published. `null` when the row omits it. */
  readonly publishedAt: number | null;
  /** What is happening about a newer publication, if anything. */
  readonly refresh: PublishedCopyRefresh;
  /** The chat's kind, which the sentences name it by ("this bot"). */
  readonly chatKind: ChatTitleKind;
}): string {
  const parts = [publishedCopySentence(input)];
  if (input.publishedAt !== null) {
    parts.push(`Published ${formatAbsoluteDateTime(input.publishedAt)}.`);
  }
  const refresh = refreshSentence(input.refresh, input.chatKind);
  if (refresh !== null) parts.push(refresh);
  // Unreadable items take priority over other fidelity notices.
  if (input.unreadableCount > 0) {
    parts.push(unreadableItemsSentence(input.unreadableCount));
  } else if (input.fidelityNotice !== null) {
    parts.push(input.fidelityNotice);
  }
  return parts.join(" ");
}

/**
 * Reads follow the record head without polling. Retry a failed read on the
 * next publication or reopen. Use the same refusal title as the full notice.
 */
function refreshSentence(
  refresh: PublishedCopyRefresh,
  chatKind: ChatTitleKind,
): string | null {
  switch (refresh.kind) {
    case "idle":
      return null;
    case "loading":
      return "A newer copy is being fetched.";
    case "failed":
      return `A newer copy could not be fetched; it will be retried on the next publication or when this ${chatNoun(chatKind)} is reopened.`;
    case "refused":
      return `A newer copy could not be read: ${refusalClause(refresh.title)}`;
  }
}

/** A refusal title as a clause: lower-cased lead, one terminal period. */
function refusalClause(title: string): string {
  const trimmed = title.trim().replace(/[.!]+$/u, "");
  if (trimmed.length === 0) return "the copy was refused.";
  return `${trimmed.charAt(0).toLowerCase()}${trimmed.slice(1)}.`;
}

/**
 * Use live reachability. A settled `unpublished` read can outlast an outage
 * because legacy chats may lack a row and the server may withhold a row.
 */
export function replicaChatLockReason(input: {
  readonly ownerIsReachable: boolean;
  readonly ownerUnreached?: boolean;
  /** Same fact, same reason, as `publishedChatLockReason`'s. */
  readonly ownerRefusesStore: boolean;
  /** Same fact, same reason, as `publishedChatLockReason`'s. */
  readonly ownerIsThisHost: boolean;
  readonly ownerRead?: CopyOwnerRead;
  /** Same fact, same reason, as `publishedChatLockReason`'s. */
  readonly ownedByViewer: boolean;
  /** Same fact, same reason, as `publishedChatLockReason`'s. */
  readonly environmentOwned: boolean;
  /** Same fact, same reason, as `publishedChatLockReason`'s. */
  readonly ownerName: string | null;
  readonly ownerLabel: string;
  /** Same fact, same reason, as `publishedChatLockReason`'s. */
  readonly unlabelled: boolean;
  /** Same fact, same reason, as `publishedChatLockReason`'s. */
  readonly ownerReportsCurrent: boolean;
  readonly unreadableCount: number;
  /** The chat's kind, which the sentences name it by ("this bot"). */
  readonly chatKind: ChatTitleKind;
}): string {
  const base = replicaCopySentence(input);
  if (input.unreadableCount > 0) {
    return `${base} ${unreadableItemsSentence(input.unreadableCount)}`;
  }
  return base;
}

/**
 * The locked composer's reason over the copy of a chat whose host runs and
 * says that it cannot open the chat now.
 */
export function hostCannotOpenReason(input: {
  readonly hostIsThisHost: boolean;
  readonly hostLabel: string;
  readonly chatKind: ChatTitleKind;
}): string {
  const host = input.hostIsThisHost ? "This device" : input.hostLabel;
  return `${host} can't open this ${chatNoun(input.chatKind)} right now — showing the last published copy. Traycer keeps trying.`;
}

function sameHostCopySentence(
  copy: string,
  read: CopyOwnerRead | undefined,
): string {
  if (read === "pending") return CHAT_COMPUTER_RETURN;
  return read === "missing"
    ? `${copy} Its live history is no longer on this host.`
    : copy;
}

/**
 * Reachability can change while the copy stays open. Check it before
 * suggesting a host update. A same-host read can still be pending after
 * reconnection. CHAT_NOT_VISIBLE means the host cannot show the history,
 * without distinguishing absence from a refusal.
 */
function publishedCopySentence(input: {
  readonly ownerIsReachable: boolean;
  readonly ownerUnreached?: boolean;
  readonly ownerRefusesStore: boolean;
  readonly ownerIsThisHost: boolean;
  readonly ownerRead?: CopyOwnerRead;
  readonly ownedByViewer: boolean;
  readonly environmentOwned: boolean;
  readonly ownerName: string | null;
  readonly ownerLabel: string;
  readonly unlabelled: boolean;
  readonly ownerReportsCurrent: boolean;
  readonly chatKind: ChatTitleKind;
}): string {
  const noun = chatNoun(input.chatKind);
  // Team ownership does not identify the host's kind. Reachable hosts keep
  // their history or update facts below instead of an unavailability claim.
  if (input.environmentOwned && !input.ownerIsReachable) {
    return `This ${noun}'s host isn't available — showing the last published copy.`;
  }
  // Match the banner and avoid claims about a collaborator's host.
  if (!input.environmentOwned && !input.ownedByViewer) {
    if (input.unlabelled) return teammateUnlabelledNotice(input.ownerName);
    return `This ${noun} belongs to ${collaboratorReference(input.ownerName)} — showing the last published copy.`;
  }
  if (!input.ownerIsReachable) {
    return withOpenTaskStep(
      input.ownerUnreached
        ? `${unreachedMessage(input.ownerLabel, "full")} Showing the last published copy. Sending is paused.`
        : `This ${noun} lives on ${input.ownerLabel}, which is offline — showing the last published copy. Sending resumes when that host is back.`,
      input,
    );
  }
  // A newer store needs a host update. Its history may still be present.
  if (input.ownerRefusesStore) {
    return input.ownerIsThisHost
      ? `Showing the last published copy of this ${noun}. This host needs an update to read its live history.`
      : `Showing the last published copy of this ${noun}, which lives on ${input.ownerLabel}. That host needs an update to read its live history.`;
  }
  if (input.ownerIsThisHost) {
    return sameHostCopySentence(
      `Showing the last published copy of this ${noun}.`,
      input.ownerRead,
    );
  }
  return `Showing the last published copy of this ${noun}, which lives on ${input.ownerLabel}.`;
}

/**
 * An offline computer's sentence, with the step its unlabelled chat needs
 * when that computer is known to run a current Traycer: the task opened there.
 * On an older Traycer, or with its version not known, that step may not be
 * the one it needs, so none is said.
 */
function withOpenTaskStep(
  sentence: string,
  input: {
    readonly unlabelled: boolean;
    readonly ownerReportsCurrent: boolean;
  },
): string {
  return input.unlabelled && input.ownerReportsCurrent
    ? `${sentence} ${OPEN_TASK_THERE_SENTENCE}`
    : sentence;
}

/** The doc-replica branch's counterpart, splitting the same three ways. */
function replicaCopySentence(input: {
  readonly ownerIsReachable: boolean;
  readonly ownerUnreached?: boolean;
  readonly ownerRefusesStore: boolean;
  readonly ownerIsThisHost: boolean;
  readonly ownerRead?: CopyOwnerRead;
  readonly ownedByViewer: boolean;
  readonly environmentOwned: boolean;
  readonly ownerName: string | null;
  readonly ownerLabel: string;
  readonly unlabelled: boolean;
  readonly ownerReportsCurrent: boolean;
  readonly chatKind: ChatTitleKind;
}): string {
  const noun = chatNoun(input.chatKind);
  // Same precedence, same reason, as `publishedCopySentence`'s environment
  // and foreign arms.
  if (input.environmentOwned && !input.ownerIsReachable) {
    return `This ${noun}'s host isn't available — showing this device's synced copy.`;
  }
  if (!input.environmentOwned && !input.ownedByViewer) {
    if (input.unlabelled) return teammateUnlabelledNotice(input.ownerName);
    return `This ${noun} belongs to ${collaboratorReference(input.ownerName)} — showing this device's synced copy.`;
  }
  if (!input.ownerIsReachable) {
    return withOpenTaskStep(
      input.ownerUnreached
        ? `${unreachedMessage(input.ownerLabel, "full")} Showing this device's synced copy. Sending is paused.`
        : `This ${noun} lives on ${input.ownerLabel}, which is offline — showing this device's synced copy. Sending resumes when that host is back.`,
      input,
    );
  }
  // Same arm, same reason, as `publishedCopySentence`'s store-refusal one.
  if (input.ownerRefusesStore) {
    return input.ownerIsThisHost
      ? `Showing this device's synced copy of this ${noun}. This host needs an update to read its live history.`
      : `Showing this device's synced copy of this ${noun}, which lives on ${input.ownerLabel}. That host needs an update to read its live history.`;
  }
  if (input.ownerIsThisHost) {
    return sameHostCopySentence(
      `Showing this device's synced copy of this ${noun}.`,
      input.ownerRead,
    );
  }
  return `Showing this device's synced copy of this ${noun}, which lives on ${input.ownerLabel}.`;
}

/** Match both noun and verb to the count for either copy. */
function unreadableItemsSentence(count: number): string {
  return count === 1
    ? "1 item needs a newer version of Traycer to render."
    : `${count} items need a newer version of Traycer to render.`;
}
