import type { NegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import {
  chatPublicationDefinitiveReason,
  definitiveInvalidatesPublishedHead,
  type ChatPublicationDefinitiveReason,
} from "@/lib/chats/chat-publication-definitive";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/**
 * Without local registry facts, a remote host needs `sourceOwnerUserId`
 * to verify the published owner. The precise-boundary arm gained this
 * hint in `epic.createChat` v1.1. Downgrading to v1.0 strips it silently.
 * Without the source chat locally, v1.0 fails its `buildForkSeed` check
 * with `E_FORK_CHECKPOINT_UNAVAILABLE`. Explain that refusal on the row.
 */
export type ChatForkTargetSupport =
  | { readonly kind: "supported" }
  /**
   * Until a handshake establishes the method version, this check has no
   * basis for refusing selection. An RPC can establish support.
   */
  | { readonly kind: "unknown" }
  | {
      readonly kind: "refused";
      /** The one word the host row shows. */
      readonly word: string;
      /** The sentence the dialog shows for the SELECTED host. */
      readonly detail: string;
    };

/** The `epic.createChat` minor that carries the cross-host owner hint. */
const CHAT_FORK_REQUIRED_MINOR = 1;
const CHAT_FORK_MAJOR = 1;

export const CHAT_FORK_NEEDS_UPDATE_WORD = "needs update";

/**
 * Minor versions are additive. Accept later minors but refuse an unknown
 * major as incompatible, since the host could be ahead of this app.
 */
export function chatForkTargetSupport(
  version: NegotiatedMethodVersion,
): ChatForkTargetSupport {
  if (version === null) return { kind: "unknown" };
  if (version === false) {
    return {
      kind: "refused",
      word: CHAT_FORK_NEEDS_UPDATE_WORD,
      detail: "This host can't create agents yet - update it to fork here.",
    };
  }
  if (version.major !== CHAT_FORK_MAJOR) {
    return {
      kind: "refused",
      word: "incompatible",
      detail:
        "This host speaks a different version of the agent-create contract, so this app can't fork onto it.",
    };
  }
  if (version.minor < CHAT_FORK_REQUIRED_MINOR) {
    return {
      kind: "refused",
      word: CHAT_FORK_NEEDS_UPDATE_WORD,
      detail:
        "This host's build can't receive a fork from another computer. Update it and try again.",
    };
  }
  return { kind: "supported" };
}

/**
 * Same-host forks need no owner hint, so the source skips the version
 * check. The separate older-Traycer refusal still applies to the source
 * because a chat started there cannot take messages from this app.
 */
export function chatForkHostRefusals(input: {
  readonly versionByHostId: ReadonlyMap<string, NegotiatedMethodVersion>;
  readonly sourceHostId: string | null;
  readonly olderHostIds: ReadonlySet<string>;
}): ReadonlyMap<string, string> {
  const refusals = new Map<string, string>();
  for (const [hostId, version] of input.versionByHostId) {
    if (input.olderHostIds.has(hostId)) {
      refusals.set(hostId, CHAT_FORK_NEEDS_UPDATE_WORD);
      continue;
    }
    if (hostId === input.sourceHostId) continue;
    const support = chatForkTargetSupport(version);
    if (support.kind !== "refused") continue;
    refusals.set(hostId, support.word);
  }
  return refusals;
}

/**
 * The host a fork dialog opens on: the host-switch gesture's own pick, else
 * the source chat's. When the source's runs an older Traycer, or is not one of
 * the person's (another person's computer is never listed), this window's
 * computer instead, if the picker lists and allows it and it does not run an
 * older Traycer.
 */
export function chatForkInitialHostId(input: {
  readonly initialHostId: string | null;
  readonly sourceHostId: string;
  readonly windowHostId: string | null;
  readonly listedHostIds: ReadonlyArray<string>;
  readonly onlyHostIds: ReadonlySet<string> | null;
  readonly olderHostIds: ReadonlySet<string>;
}): string {
  if (input.initialHostId !== null) return input.initialHostId;
  const { sourceHostId, windowHostId, listedHostIds } = input;
  const { onlyHostIds, olderHostIds } = input;
  const sourceTakesFork =
    listedHostIds.includes(sourceHostId) && !olderHostIds.has(sourceHostId);
  if (
    sourceTakesFork ||
    windowHostId === null ||
    olderHostIds.has(windowHostId) ||
    !listedHostIds.includes(windowHostId) ||
    (onlyHostIds !== null && !onlyHostIds.has(windowHostId))
  ) {
    return sourceHostId;
  }
  return windowHostId;
}

/** The folder section's explanation for the empty, unseeded state on another computer. */
const CROSS_HOST_FOLDER_NOTICE =
  "Folder paths don't travel between computers - pick this host's folder for the fork.";

/** A new sandbox has no folder to pick, so the file fact is stated on its own. */
const CROSS_HOST_EMPTY_SANDBOX_NOTICE =
  "This fork starts in an empty sandbox, with no files.";

/**
 * The fork also loses the provider's on-disk session cross-host (the target has
 * no session file to fork), so the first turn replays context instead of
 * resuming it. Stated where the user chooses, not discovered afterwards.
 */
const CROSS_HOST_SHALLOW_FORK_NOTICE =
  "The fork copies the transcript; the provider session stays on the source computer.";

export const CHAT_FORK_SECOND_CHAT_NOTICE =
  "Creates a second bot there. This one stays where it is.";

type ChatForkExplanation = {
  readonly id: string;
  readonly text: string;
};

/** Visible when the fork is taken from the latest point, not from one turn. */
export function chatForkLatestDescription(input: {
  readonly crossHost: boolean;
  /** The source chat's kind, which the sentence names it by. */
  readonly chatKind: ChatTitleKind;
}): string {
  const snapshot = input.crossHost
    ? "The fork uses the latest usable cloud backup available when you click Fork. Work still in progress may not be included."
    : "The fork uses the latest saved checkpoint available when you click Fork.";
  return `${snapshot} The original ${chatNoun(input.chatKind)} continues working.`;
}

/**
 * The cross-host paragraphs, in the order they sit under the chooser.
 *
 * A new sandbox and a folder pick state different file facts, so only one of
 * those sentences is returned. The transcript and provider-session sentence
 * applies to both.
 */
export function chatForkCrossHostExplanations(input: {
  readonly isCrossHost: boolean;
  readonly emptySandbox: boolean;
}): readonly ChatForkExplanation[] {
  if (!input.isCrossHost) return [];
  const lines: ChatForkExplanation[] = [];
  if (input.emptySandbox) {
    lines.push({
      id: "chat-fork-empty-sandbox",
      text: CROSS_HOST_EMPTY_SANDBOX_NOTICE,
    });
  } else {
    lines.push({
      id: "chat-fork-folder-notice",
      text: CROSS_HOST_FOLDER_NOTICE,
    });
  }
  lines.push({
    id: "chat-fork-provider-session",
    text: CROSS_HOST_SHALLOW_FORK_NOTICE,
  });
  return lines;
}

/**
 * Publication belongs to the source chat. Changing remote hosts cannot
 * help, so show a single dialog notice instead of a refusal on each row.
 */
export type ChatForkPublicationState =
  /**
   * A pending read, an unreachable host or `E_HOST_UNSUPPORTED` leaves
   * publication unknown. Allow submission and let the host decide. Never
   * treat missing evidence as proof the chat is unpublished.
   */
  | { readonly kind: "unknown" }
  /** Never published — no remote host can pull this transcript at all. */
  | { readonly kind: "unpublished" }
  /**
   * Published, but the head does not yet cover the chosen boundary. Transient
   * by construction: it clears within a publish sweep.
   */
  | { readonly kind: "boundaryUncovered" }
  /**
   * The host froze the answer. Waiting or asking again cannot help,
   * even if part of the chat was published. A covered head remains
   * usable unless the reason invalidates it.
   */
  | {
      readonly kind: "definitivelyUnavailable";
      readonly reason: ChatPublicationDefinitiveReason;
    }
  /** Published, and the boundary is inside the published head. */
  | { readonly kind: "covered" };

/**
 * Within this check, definitive and unpublished answers outrank a method
 * version refusal, which outranks transient sync. Two unknowns pass.
 * The dialog applies the older-Traycer refusal before this check.
 */
export type ChatForkTargetVerdict =
  | { readonly kind: "allowed" }
  /**
   * A fact about THIS host's build. Per-row: B can be old while C is current,
   * so it renders as the row's own word and picking another host can fix it.
   */
  | {
      readonly kind: "hostRefused";
      readonly word: string;
      readonly detail: string;
    }
  /**
   * No remote host can read the chat. Disable remote selection.
   */
  | { readonly kind: "chatUnpublished"; readonly notice: string }
  /**
   * Use the host's definitive reason. Promising automatic backup or
   * asking the user to retry would be misleading.
   */
  | { readonly kind: "chatUnavailable"; readonly notice: string }
  /**
   * Block submission until the published head covers the turn. Presence
   * alone can mean a partial mid-stream copy, which could truncate the
   * fork on a host that checks only the message ID. Avoid a round trip
   * even to hosts that reject partial turns.
   *
   * Keep rows selectable so the user can configure the fork meanwhile.
   * `CHAT_PUBLICATION_WAIT_POLL_LANE` rechecks transient answers, so the
   * button can unlock automatically when the publish sweep lands.
   */
  | { readonly kind: "boundarySyncing"; readonly notice: string };

export function chatNotBackedUpNotice(chatKind: ChatTitleKind): string {
  return `This ${chatNoun(chatKind)} hasn't been backed up yet, so another computer can't read its history. It backs up automatically — try again shortly.`;
}

/**
 * Explain the wait. A retry prompt would point to a disabled button.
 */
export const BOUNDARY_SYNCING_NOTICE =
  "Still syncing this turn to the cloud — forking to another computer unlocks as soon as it lands.";

/**
 * A definitive reason cannot clear on this connection. Give the specific
 * remedy if known and never suggest waiting or retrying here.
 */
function chatDeletedNotice(noun: string): string {
  return `This ${noun} was deleted on its host, so its history can't be forked to another computer.`;
}

function chatLineageSupersededNotice(noun: string): string {
  return `Another copy of this ${noun} took over its cloud backup, so this one's history can't be forked to another computer. Fork from that copy instead.`;
}

/**
 * The publisher won't retry in this process, but restarting may help.
 */
function chatBackupHaltedNotice(noun: string): string {
  return `This ${noun}'s cloud backup has stopped, so this turn can't be forked to another computer. Waiting won't restart it — restarting the host might.`;
}

/**
 * A newer host may name an unfamiliar reason. Don't guess the cause.
 */
function chatBackupUnavailableNotice(noun: string): string {
  return `This ${noun}'s cloud backup can't finish, so this turn can't be forked to another computer. Waiting won't change that.`;
}

export function chatPublicationDefinitiveNotice(
  reason: ChatPublicationDefinitiveReason,
  chatKind: ChatTitleKind,
): string {
  const noun = chatNoun(chatKind);
  if (reason === "chat-deleted") return chatDeletedNotice(noun);
  if (reason === "lineage-superseded") return chatLineageSupersededNotice(noun);
  if (reason === "backup-halted") return chatBackupHaltedNotice(noun);
  return chatBackupUnavailableNotice(noun);
}

/**
 * Apply publication to every remote option from first paint. Waiting for
 * a cross-host selection would make that click appear to disable the rows.
 */
export type ChatForkRemoteClassState =
  | { readonly kind: "open" }
  | { readonly kind: "unpublished"; readonly notice: string }
  /** A host-named `definitive` reason freezes the answer and stops polling. */
  | { readonly kind: "unavailable"; readonly notice: string }
  | { readonly kind: "syncing"; readonly notice: string };

export function chatForkRemoteClassState(
  publication: ChatForkPublicationState,
  chatKind: ChatTitleKind,
): ChatForkRemoteClassState {
  if (publication.kind === "definitivelyUnavailable") {
    return {
      kind: "unavailable",
      notice: chatPublicationDefinitiveNotice(publication.reason, chatKind),
    };
  }
  if (publication.kind === "unpublished") {
    return { kind: "unpublished", notice: chatNotBackedUpNotice(chatKind) };
  }
  if (publication.kind === "boundaryUncovered") {
    return { kind: "syncing", notice: BOUNDARY_SYNCING_NOTICE };
  }
  return { kind: "open" };
}

/**
 * Disable selection until publication or on a definitive refusal. While
 * only the boundary is syncing, block submission but let the user keep
 * configuring the fork as the publication query polls.
 */
export function remoteClassIsUnreachable(
  state: ChatForkRemoteClassState,
): boolean {
  return state.kind === "unpublished" || state.kind === "unavailable";
}

/** The dialog-level sentence for the class, or `null` when it has none. */
export function remoteClassNotice(
  state: ChatForkRemoteClassState,
): string | null {
  return state.kind === "open" ? null : state.notice;
}

/**
 * Same-host forks read the local store and need neither publication
 * nor the cross-host owner hint.
 */
export function chatForkTargetVerdict(input: {
  readonly isCrossHost: boolean;
  readonly version: NegotiatedMethodVersion;
  readonly publication: ChatForkPublicationState;
  /** The source chat's kind, which the notices name it by. */
  readonly chatKind: ChatTitleKind;
}): ChatForkTargetVerdict {
  if (!input.isCrossHost) return { kind: "allowed" };
  // A frozen answer takes priority because waiting cannot help.
  if (input.publication.kind === "definitivelyUnavailable") {
    return {
      kind: "chatUnavailable",
      notice: chatPublicationDefinitiveNotice(
        input.publication.reason,
        input.chatKind,
      ),
    };
  }
  // Known and universal next: no choice of target can make an unpublished
  // chat readable, so it outranks a per-host build fact even a known one.
  if (input.publication.kind === "unpublished") {
    return {
      kind: "chatUnpublished",
      notice: chatNotBackedUpNotice(input.chatKind),
    };
  }
  const support = chatForkTargetSupport(input.version);
  if (support.kind === "refused") {
    return {
      kind: "hostRefused",
      word: support.word,
      detail: support.detail,
    };
  }
  // A build refusal takes priority over the transient wait.
  if (input.publication.kind === "boundaryUncovered") {
    return { kind: "boundarySyncing", notice: BOUNDARY_SYNCING_NOTICE };
  }
  return { kind: "allowed" };
}

export function verdictAllowsSubmit(verdict: ChatForkTargetVerdict): boolean {
  return verdict.kind === "allowed";
}

/**
 * The dialog-level sentence, or `null` when the verdict has nothing to say at
 * that level. A `hostRefused` verdict deliberately returns `null` here: its
 * explanation belongs on the row it is about.
 */
export function verdictNotice(verdict: ChatForkTargetVerdict): string | null {
  if (verdict.kind === "chatUnpublished") return verdict.notice;
  if (verdict.kind === "chatUnavailable") return verdict.notice;
  if (verdict.kind === "boundarySyncing") return verdict.notice;
  return null;
}

/**
 * Read `published` first. Null coverage means there was no published head
 * to check, or, for a published chat, no boundary was requested. Only in
 * the latter case can null count as covered. `publishedThroughTs` is
 * display metadata and must not be used for clock comparisons.
 */
function ordinaryPublicationState(response: {
  readonly published: boolean;
  readonly boundaryCovered: boolean | null;
}): ChatForkPublicationState {
  if (!response.published) return { kind: "unpublished" };
  if (response.boundaryCovered === false) return { kind: "boundaryUncovered" };
  return { kind: "covered" };
}

/**
 * Read coverage before applying `definitive`. A frozen covered head is
 * still pullable unless `definitiveInvalidatesPublishedHead` says the
 * chat was deleted or its lineage superseded.
 *
 * Older hosts can omit the field because same-version replies skip parsing.
 * Absence leaves the ordinary answer intact. Accept strings so a new
 * reason can stop polling even when this client cannot explain it.
 */
export function publicationStateFromResponse(response: {
  readonly published: boolean;
  readonly boundaryCovered: boolean | null;
  readonly definitive?: string | null;
}): ChatForkPublicationState {
  const ordinary = ordinaryPublicationState(response);
  const reason = chatPublicationDefinitiveReason(response.definitive);
  if (reason === null) return ordinary;
  if (
    ordinary.kind === "covered" &&
    !definitiveInvalidatesPublishedHead(reason)
  )
    return ordinary;
  return { kind: "definitivelyUnavailable", reason };
}
