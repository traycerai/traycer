import { toast } from "sonner";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import type { QueryClient } from "@tanstack/react-query";
import type { ModelCatalogViewer } from "@/lib/query/model-catalog-evidence";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { carryComposerDraft } from "@/lib/drafts/carry-composer-draft";
import { classifyRecoverableForkFailure } from "@/lib/chats/recoverable-fork-refusal";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import {
  openCreatedChatWhenProjected,
  openCreatedChatWhenProjectedWithNavigation,
  openNewChatInActiveTile,
  type CancelFn,
  type CreateChatCommandCallbacks,
} from "@/lib/commands/actions/new-chat";
import {
  resolveClonedChatSettings,
  resolveListedCloneSettings,
  startCloneTargetReads,
  type ClonedChatPermissionModeUnsupported,
  type ClonedChatSettingsResolution,
  type CloneRetryTuple,
  type CloneTargetReads,
} from "@/lib/commands/actions/resolve-cloned-chat-settings";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { knownHarnessId } from "@/lib/chat/sender-display";
import {
  ACCOUNT_OF_CHAT_UNKNOWN,
  OLDER_COMPUTER_ACCOUNT_HINT,
} from "@/lib/traycer-accounts/traycer-account-hint";
import { readNamesTraycerAccounts } from "@/lib/traycer-accounts/traycer-accounts";
import { readHostOwnLastProfile } from "@/stores/composer/composer-harness-memory-store";
import type {
  CloneReadDeadline,
  ReadCloneHostSettings,
} from "@/lib/commands/actions/clone-settings-read";

export interface ClonePublishedFields {
  readonly title: boolean;
  readonly settings: boolean;
  readonly isCurrent: () => boolean;
}

// `classifyRecoverableForkFailure` - which of the two client-visible ways a
// latest-checkpoint fork request can fail this flow recovers from, if any -
// lives in `lib/chats/recoverable-fork-refusal.ts` rather than here, so the
// shared `epic.createChat` error toast can stay silent on exactly the failures
// this flow retries on. Two seams, one classifier, deliberately: see that
// module for why duplicating it fails silently.

/**
 * Clone-not-migrate flow for switching a chat tab's bound host: chat tabs
 * are host-bound for life (see CLAUDE.md), so we swap the bound host and
 * spin up a sibling chat on it, leaving the original tab untouched. Returns
 * the same caller-owned cancel as `openNewChatInActiveTile`.
 *
 * ## History carries over
 *
 * The sibling is a latest-checkpoint FORK of the source chat
 * (`forkSource: {boundary: "latest"}`), not an empty chat: the host resolves
 * the boundary itself via `buildLatestCheckpointForkSeed` against the
 * source's best-available transcript (store first, doc second), which is
 * exactly what lets this flow carry history for a source whose owner has
 * gone unreachable - the client cannot read the source to name a precise
 * `assistantMessageId` the way the manual fork dialog does, only the chat.
 *
 * A source with no assistant turn yet has no checkpoint to fork through; the
 * host answers that as a typed `E_FORK_CHECKPOINT_UNAVAILABLE` refusal
 * rather than failing the whole create. There is a SECOND, client-side-only
 * way the same request cannot be served: `epic.createChat@1.1`'s
 * `boundary: "latest"` variant has no `assistantMessageId` at all, so a
 * target host still on `@1.0` (every released host at the time) can
 * never receive it - the transport's same-major minor-downgrade re-parses
 * the canonical request against the host's older schema before a frame is
 * even sent, that re-parse has nothing to put in the required
 * `assistantMessageId` field, and the request fails client-side as
 * `DOWNGRADE_UNSUPPORTED` (see `classifyHostRequestFailure`). Both cases
 * mean the SAME thing to this flow - "this attempt cannot carry history" -
 * and get the SAME recovery: retry EXACTLY once, without `forkSource`, so
 * the clone still lands - settings-only, same as before - with
 * a toast explaining why history did not come along. The retry is
 * structurally single-shot: a request with no `forkSource` cannot produce
 * either failure, so the retry's own error handler has nothing left to
 * retry on (see `openWithForkSource` below).
 *
 * ## Run settings
 *
 * The fork attempt names NO settings. The target copies the tuple from the
 * same copy of the chat it builds the history from, and maps its account onto
 * one of its own - the only party that holds a current tuple for a chat whose
 * computer may be gone. Naming settings here would override that copy with
 * whatever this window holds, which can be older.
 *
 * The settings-only retry has no copy for the target to read, so it carries
 * {@link CloneChatOnHostSwitchArgs.readRetryTuple} instead, resolved against
 * the target by {@link resolveClonedChatSettings}. Once a tuple is known, a
 * read that cannot answer only narrows what is known; the one thing that
 * drops it is a target catalog that answers without its harness, since a
 * tuple the target cannot run is not sent. With no tuple the retry can use
 * the listed harness and a model already known on the target.
 *
 * Who pays for a Traycer chat is never left to a default: a retry that cannot
 * read it, or that the target cannot charge to it, creates nothing.
 */
export interface CloneChatOnHostSwitchArgs {
  readonly epicId: string;
  readonly tabId: string;
  /** The chat being cloned - the fork source on the target host. */
  readonly sourceChatId: string;
  /**
   * The owner this surface was SHOWING for that chat, or `null` when it
   * genuinely does not know.
   *
   * Only ever what was actually rendered - the published ref's `ownerUserId`,
   * or the owner the dead-tile fallback already derived from the live
   * artifact. Never inferred, never defaulted to the current user: the host
   * uses this as the expectation its anti-squatting check runs against when
   * it holds no registry facts, so a fabricated value would be trusted.
   */
  readonly sourceOwnerUserId: string | null;
  readonly sourceHostId: string;
  /** The source chat's RAW stored title from the local projection - `""` for
   *  a still-untitled source, never the rendered "Untitled agent" fallback.
   *  Decorated into the clone's stamped title by {@link cloneChatTitle};
   *  passed client-side (not left to the host's fork-seed gap-fill) so the
   *  title survives the settings-only retry, where no fork seed exists at
   *  all. */
  readonly sourceTitle: string;
  readonly sourceTitleFromPublished?: boolean;
  /** Stays withdrawn for this click once its cloud verdict ends. */
  readonly publishedListingCurrent?: (() => boolean) | undefined;
  readonly targetHostId: string;
  readonly directory: IHostDirectoryService;
  readonly createChat: (
    request: CreateChatMutationInput,
    callbacks: CreateChatCommandCallbacks,
    publishedFields: ClonePublishedFields | null,
  ) => void;
  /**
   * The source chat's run settings for the settings-only retry, or `null` when
   * nothing answers. Called only when the retry fires; whatever it waits on
   * must already be bounded by {@link sourceReadDeadline}.
   */
  readonly readRetryTuple: () => Promise<CloneRetryTuple | null>;
  /** A listing for the source owner and host, used only when no tuple answers. */
  readonly listedFallback?:
    | {
        readonly harnessSummary: string;
        readonly published?: boolean;
        readonly queryClient: QueryClient;
        readonly viewer: ModelCatalogViewer;
        readonly onDefaults: () => void;
      }
    | undefined;
  /** The clone's one deadline for reads from the source computer, started at
   *  the click. */
  readonly sourceReadDeadline: CloneReadDeadline;
  readonly readCloneHostSettings: ReadCloneHostSettings;
  /** Whether the person who pressed Clone is still the one signed in. A tuple
   *  read for one person is never sent for another: the retry is abandoned. */
  readonly signInUnchanged: () => boolean;
  /** App-wide client used to mint throwaway clients against the source and
   *  target hosts for the retry's catalog and account reads (never bound as
   *  the active host - see `buildDialableHostClient`). */
  readonly globalClient: HostClient<HostRpcRegistry>;
  /** The settings-only retry was created on the target's Terminal sign-in
   *  because the target does not hold the source's account. Fired only once
   *  that create has succeeded. */
  readonly onProfileFallbackToAmbient: () => void;
  /** A clone was created, by either attempt. */
  readonly onCloneCreated: () => void;
  /** The target harness runs neither the retry tuple's permission mode nor
   *  any mode below it, so nothing was created. The caller reports it and
   *  stops. */
  readonly onPermissionModeUnsupported: (
    resolution: ClonedChatPermissionModeUnsupported,
  ) => void;
  /** Fired right before the settings-only retry fires - the clone still
   *  proceeds, just without history. Two distinct causes, since the right
   *  copy differs: `"no-checkpoint"` names the SOURCE (it has not replied
   *  yet); `"host-too-old"` names the TARGET (it predates
   *  `epic.createChat@1.1` and cannot receive a checkpoint-less fork
   *  request at all - every released host today). */
  readonly onHistoryUnavailable: (
    reason: "no-checkpoint" | "host-too-old",
  ) => void;
  /** Fired when the create call fails for a reason this flow does NOT
   *  recover from - including the settings-only retry itself failing - so
   *  the caller can clear any in-flight ("cloning…") UI state. Never fired
   *  for a recoverable failure, since those retry instead of ending the
   *  flow. */
  readonly onCloneFailed: () => void;
  readonly navigateNestedFocus: NavigateNestedFocus | null;
}

/**
 * The title stamped on the clone: the manual fork dialog's `Fork - ` prefix
 * (a clone IS a fork, and the sidebar should say so) plus the target host's
 * label, which is the one fact that tells two clones of the same chat onto
 * different machines apart. A still-untitled source stays `""` so the clone
 * remains eligible for AI titling on its first send, exactly like a fresh
 * chat; a target that has vanished from the directory (the flow proceeds
 * anyway, into ambient fallback) just drops the label.
 */
export function cloneChatTitle(
  sourceTitle: string,
  targetHostLabel: string | null,
): string {
  if (sourceTitle.trim() === "") return "";
  return targetHostLabel === null
    ? `Fork - ${sourceTitle}`
    : `Fork - ${sourceTitle} (${targetHostLabel})`;
}

/** See the title computation in {@link cloneChatOnHostSwitch} for why this
 *  swallows instead of propagating. */
function lookupHostLabelOrNull(
  directory: IHostDirectoryService,
  hostId: string,
): string | null {
  try {
    return directory.findById(hostId)?.label ?? null;
  } catch {
    return null;
  }
}

export function cloneChatOnHostSwitch(
  args: CloneChatOnHostSwitchArgs,
): CancelFn {
  // Fixed once for both attempts: the fork attempt and the settings-only
  // retry must land under the same name. The label lookup is best-effort -
  // a directory seam that throws must not end this flow as a synchronous
  // throw out of this call; the title just drops the label.
  const title = cloneChatTitle(
    args.sourceTitle,
    lookupHostLabelOrNull(args.directory, args.targetHostId),
  );

  let cancelled = false;
  let innerCancel: CancelFn | null = null;
  // Ends the retry's reads when the clone is cancelled while they are out.
  const abort = new AbortController();

  const openWithForkSource = (
    settings: ChatRunSettings | null,
    forkSource: CreateChatMutationInput["forkSource"] | null,
    onCreated: (() => void) | undefined,
    settingsFromPublished: boolean,
  ): void => {
    if (cancelled) return;
    const titleFromPublished = args.sourceTitleFromPublished === true;
    const publishedFields =
      (titleFromPublished || settingsFromPublished) &&
      args.publishedListingCurrent !== undefined
        ? {
            title: titleFromPublished,
            settings: settingsFromPublished,
            isCurrent: args.publishedListingCurrent,
          }
        : null;
    // No app-wide-selection guard any more (redesign P1.2): the clone
    // does not move the app, and `createChat` is the TARGET host's mutation,
    // which validates the client it is about to send on against the
    // `hostId` this request names. A failover mid-resolution can no longer
    // land the clone on the wrong machine, because nothing about where it
    // lands is read from the app-wide selection.
    innerCancel = openNewChatInActiveTile({
      epicId: args.epicId,
      tabId: args.tabId,
      hostId: args.targetHostId,
      parentId: null,
      worktreeIntent: null,
      title,
      settings,
      forkSource,
      source: "direct_ui",
      provenance: "user",
      createChat: (request, callbacks) => {
        args.createChat(
          request,
          {
            onSuccess: (response) => {
              if (
                !cancelled &&
                args.signInUnchanged() &&
                !("refusal" in response)
              ) {
                carryComposerDraft(
                  { epicId: args.epicId, chatId: args.sourceChatId },
                  { epicId: args.epicId, chatId: response.chatId },
                );
              }
              callbacks.onSuccess(response);
              if (cancelled) return;
              args.onCloneCreated();
              onCreated?.();
            },
            onError: callbacks.onError,
          },
          publishedFields,
        );
      },
      onCreateError:
        forkSource === null
          ? // No `forkSource` on this attempt ⇒ no checkpoint to be
            // unavailable and no minor to be downgrade-unsupported on ⇒
            // nothing left for this handler to retry on. Structurally
            // single-shot, not merely by convention - whatever failed here
            // is terminal.
            () => {
              if (cancelled) return;
              args.onCloneFailed();
            }
          : (error: HostRpcError) => {
              // Checked BEFORE the toast, not just before the retry: a
              // cancel that lands while this attempt's error is still in
              // flight must produce neither, not just skip the (harmless)
              // retry - the caller already told this flow to stop.
              if (cancelled) return;
              const recoverable = classifyRecoverableForkFailure(error);
              if (recoverable === null) {
                args.onCloneFailed();
                return;
              }
              retryWithoutHistory(recoverable);
            },
      openWhenProjected: (intent) => {
        Analytics.getInstance().track(AnalyticsEvent.ChatForked, {
          source: "direct_ui",
          include_history: forkSource !== null,
        });
        return args.navigateNestedFocus === null
          ? openCreatedChatWhenProjected(intent)
          : openCreatedChatWhenProjectedWithNavigation({
              intent,
              navigateNestedFocus: args.navigateNestedFocus,
              mobileTarget: null,
            });
      },
    });
  };

  const retryWithoutHistory = (reason: "no-checkpoint" | "host-too-old") => {
    // Asked of the target now, beside whatever is still being asked of the
    // source, so the retry waits on one budget in all.
    const targetClient = dialableClientOrNull(
      args.directory,
      args.globalClient,
      args.targetHostId,
    );
    const targetReads = startCloneTargetReads({
      client: targetClient,
      hostId: args.targetHostId,
      readCloneHostSettings: args.readCloneHostSettings,
      cancel: abort.signal,
    });
    void args
      .readRetryTuple()
      .catch((): CloneRetryTuple | null => null)
      .then(async (tuple) => {
        const retry =
          tuple === null
            ? await resolveRetryListing(args, targetClient, targetReads)
            : retryOfTuple(
                args,
                await resolveRetryTuple(args, tuple, targetReads, abort.signal),
              );
        if (cancelled) return;
        if (!args.signInUnchanged()) {
          args.onCloneFailed();
          return;
        }
        if (retry.status !== "ready") {
          refuseRetry(args, retry);
          return;
        }
        args.onHistoryUnavailable(reason);
        openWithForkSource(
          retry.settings,
          null,
          retry.onCreated,
          retry.settingsFromPublished,
        );
      });
  };

  openWithForkSource(
    null,
    {
      boundary: "latest",
      sourceChatId: args.sourceChatId,
      // Whatever owner this surface was ACTUALLY rendering, so the
      // host's cloud tier has an expectation to check when it holds no local
      // registry facts of its own (a post-restart swept chat, a fresh
      // identity) - without it the clone silently degrades to settings-only
      // and loses the history. Passed straight through from the caller and
      // `null` when that caller genuinely does not know: a fabricated guess
      // is worse than none, because the host would trust it.
      sourceOwnerUserId: args.sourceOwnerUserId,
    },
    undefined,
    false,
  );

  return () => {
    if (cancelled) return;
    cancelled = true;
    abort.abort();
    if (innerCancel !== null) {
      innerCancel();
      innerCancel = null;
    }
  };
}

/** What the settings-only retry creates with. */
interface ReadyCloneRetry {
  readonly status: "ready";
  /** `null` takes the target's defaults. */
  readonly settings: ChatRunSettings | null;
  readonly onCreated: (() => void) | undefined;
  readonly settingsFromPublished: boolean;
}

type CloneRetryRefusal =
  | Exclude<ClonedChatSettingsResolution, { readonly status: "ready" }>
  /** A Traycer chat whose settings nothing could read: it may name who pays. */
  | { readonly status: "account-unknown" };

function refuseRetry(
  args: CloneChatOnHostSwitchArgs,
  refusal: CloneRetryRefusal,
): void {
  if (refusal.status === "permission-mode-unsupported") {
    args.onPermissionModeUnsupported(refusal);
    return;
  }
  toast.error(
    refusal.status === "account-unknown"
      ? ACCOUNT_OF_CHAT_UNKNOWN
      : OLDER_COMPUTER_ACCOUNT_HINT,
  );
  args.onCloneFailed();
}

function retryOfTuple(
  args: CloneChatOnHostSwitchArgs,
  resolution: ClonedChatSettingsResolution,
): ReadyCloneRetry | CloneRetryRefusal {
  return resolution.status === "ready"
    ? {
        status: "ready",
        settings: resolution.settings,
        onCreated: resolution.fallenBackToAmbient
          ? args.onProfileFallbackToAmbient
          : undefined,
        settingsFromPublished: false,
      }
    : resolution;
}

const DEFAULTS_RETRY: ReadyCloneRetry = {
  status: "ready",
  settings: null,
  onCreated: undefined,
  settingsFromPublished: false,
};

async function resolveRetryListing(
  args: CloneChatOnHostSwitchArgs,
  targetClient: HostClient<HostRpcRegistry> | null,
  targetReads: CloneTargetReads,
): Promise<ReadyCloneRetry | CloneRetryRefusal> {
  const listing = args.listedFallback;
  if (listing === undefined) return DEFAULTS_RETRY;
  const isAllowed = () =>
    listing.published !== true || args.publishedListingCurrent?.() === true;
  if (!isAllowed()) return DEFAULTS_RETRY;
  // Who pays for another person's chat is theirs, never this clone's.
  const { sourceOwnerUserId } = args;
  if (
    knownHarnessId(listing.harnessSummary) === "traycer" &&
    (sourceOwnerUserId === null ||
      sourceOwnerUserId === listing.viewer.userId) &&
    readNamesTraycerAccounts(args.sourceHostId) !== false
  )
    return { status: "account-unknown" };
  const settings = await resolveListedCloneSettings({
    harnessSummary: listing.harnessSummary,
    queryClient: listing.queryClient,
    viewer: listing.viewer,
    targetHostId: args.targetHostId,
    targetClient,
    targetReads,
  });
  if (!isAllowed()) return DEFAULTS_RETRY;
  return {
    status: "ready",
    settings,
    onCreated: settings === null ? listing.onDefaults : undefined,
    settingsFromPublished: settings !== null && listing.published === true,
  };
}

/**
 * The retry's `tuple` as the target can run it. A directory that cannot
 * address the source leaves only what is known without it; the tuple itself
 * is never dropped.
 */
function resolveRetryTuple(
  args: CloneChatOnHostSwitchArgs,
  tuple: CloneRetryTuple,
  targetReads: CloneTargetReads,
  cancel: AbortSignal,
): Promise<ClonedChatSettingsResolution> {
  const resolve = (
    sourceClient: HostClient<HostRpcRegistry> | null,
    reads: CloneTargetReads,
  ): Promise<ClonedChatSettingsResolution> =>
    resolveClonedChatSettings({
      tuple,
      sourceHostId: args.sourceHostId,
      sourceClient,
      sourceReadDeadline: args.sourceReadDeadline,
      readCloneHostSettings: args.readCloneHostSettings,
      targetHostId: args.targetHostId,
      targetReads: reads,
      targetRememberedProfile: readHostOwnLastProfile(
        args.targetHostId,
        tuple.settings.harnessId,
      ),
      cancel,
    });
  return resolve(
    dialableClientOrNull(args.directory, args.globalClient, args.sourceHostId),
    targetReads,
  ).catch(() =>
    resolve(
      null,
      startCloneTargetReads({
        client: null,
        hostId: args.targetHostId,
        readCloneHostSettings: args.readCloneHostSettings,
        cancel,
      }),
    ),
  );
}

/** A throwaway client for `hostId`, or `null` when the directory cannot
 *  address it. */
export function dialableClientOrNull(
  directory: IHostDirectoryService,
  globalClient: HostClient<HostRpcRegistry>,
  hostId: string,
): HostClient<HostRpcRegistry> | null {
  try {
    const entry = directory.findById(hostId);
    return entry === null ? null : buildDialableHostClient(globalClient, entry);
  } catch {
    return null;
  }
}
