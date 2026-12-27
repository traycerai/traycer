import { withChatLock } from "./chat-operation-lock";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useChatTargetAttachment } from "@/hooks/epic/use-chat-target-attachment";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useHostBinding } from "@/lib/host";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  readPoolComputerUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
import {
  isUnsentClonePublicationWithdrawal,
  useEpicCreateChatForHostClient,
  type CreateChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import {
  readCloudChatViewerId,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  cloneChatOnHostSwitch,
  dialableClientOrNull,
  type ClonePublishedFields,
} from "@/lib/commands/actions/clone-chat-on-host-switch";
import type {
  CreateChatCommand,
  CreateChatCommandCallbacks,
} from "@/lib/commands/actions/new-chat";
import {
  cloneReadDeadline,
  createCloneSettingsReader,
} from "@/lib/commands/actions/clone-settings-read";
import {
  cachedRunSettings,
  sessionRunSettings,
  type CloneSourceChat,
} from "@/components/epic-canvas/renderers/clone-retry-settings";
import { findPermissionLabel } from "@/components/home/data/landing-options";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
  resolvedHostLabel,
  UNNAMED_HOST_LABEL,
  useHostReachability,
} from "@/hooks/agent/use-host-reachability";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useCloneSourceListing } from "@/hooks/chats/use-clone-source-listing";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Lifted out of `chat-tile.tsx` so the host it targets is
 * reachable by a test. The defect this module exists to keep fixed is a
 * TIMING one - the clone resolves settings asynchronously before it creates -
 * and it is only observable by driving the hook across that window, which is
 * impossible while it is a private function inside a 2,800-line tile.
 */
export interface UseChatCloneOnHostSwitchArgs {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  /** The source chat's RAW stored title, or `""` when this banner has no
   *  record to read one from - a dead tile whose record was retracted is
   *  exactly that case. Empty leaves the clone's name to the host's
   *  fork-seed gap-fill, which reads the title off the copy the history
   *  came from. */
  readonly sourceTitle: string;
  readonly sourceTitleFromPublished?: boolean;
  readonly sourceChatKind?: ChatTitleKind;
  /** The owner this banner was showing, or `null` when it does not know. */
  readonly sourceOwnerUserId: string | null;
  /** The saved or opened owner, independent of the row being considered. */
  readonly listedSourceOwnerUserId?: string | null;
  readonly publishedSourceListing?: CloudChatSummary | null;
}

/**
 * Wires the chat dead-tile banner's Clone action to
 * `cloneChatOnHostSwitch`. Targets the directory's currently selected
 * host (the user's active default). Tracks the returned cancel in a
 * ref and disposes it on unmount so an aborted clone doesn't leak the
 * projection-wait subscription.
 */
export interface ChatCloneOnHostSwitch {
  readonly clone: () => void;
  readonly cloning: boolean;
  readonly hasOtherComputer: boolean;
  readonly unavailableOnPool: boolean;
  readonly readUnavailableOnPool: () => boolean;
}

let publicationAuthorizationGeneration = 0;
let trackingPublicationAuthorization = false;

// Count transitions synchronously, even when React batches a loss and recovery.
function currentPublicationAuthorizationGeneration(): number {
  if (!trackingPublicationAuthorization) {
    trackingPublicationAuthorization = true;
    useAuthStore.subscribe((next, previous) => {
      if (
        authorizesCloudCapability(next.status) !==
        authorizesCloudCapability(previous.status)
      ) {
        publicationAuthorizationGeneration += 1;
      }
    });
  }
  return publicationAuthorizationGeneration;
}

function sendCloneCreate(input: {
  readonly send: CreateChatCommand;
  readonly request: CreateChatMutationInput;
  readonly callbacks: CreateChatCommandCallbacks;
  readonly published: ClonePublishedFields | null;
  readonly cloneStillCurrent: () => boolean;
}): void {
  const { send, request, callbacks, published, cloneStillCurrent } = input;
  const guardedRequest = {
    ...request,
    cloneDispatchGuard: { isCurrent: cloneStillCurrent },
  };
  if (published === null) {
    send(guardedRequest, callbacks);
    return;
  }
  const withoutPublication = () =>
    send(
      {
        ...guardedRequest,
        title: published.title ? "" : request.title,
        settings: published.settings ? null : request.settings,
      },
      callbacks,
    );
  if (!published.isCurrent()) {
    withoutPublication();
    return;
  }
  let withdrew = false;
  const guard = {
    isCurrent: () => {
      if (!cloneStillCurrent()) return false;
      withdrew ||= !published.isCurrent();
      return !withdrew;
    },
    publicationWithdrew: () => withdrew,
  };
  send(
    { ...request, cloneDispatchGuard: guard },
    {
      onSuccess: callbacks.onSuccess,
      onError: (error) => {
        if (
          isUnsentClonePublicationWithdrawal(error, guard) &&
          cloneStillCurrent()
        ) {
          withoutPublication();
        } else {
          callbacks.onError(error);
        }
      },
    },
  );
}

export function useChatCloneOnHostSwitch(
  args: UseChatCloneOnHostSwitchArgs,
): ChatCloneOnHostSwitch {
  const binding = useHostBinding();
  const noun = chatNoun(args.sourceChatKind ?? "chat");
  // `cloneChatOnHostSwitch` can create twice - the fork attempt, then, after
  // reading settings, the settings-only retry - and the app-wide selection can
  // move inside that window. The host a running clone was pressed for is held
  // until that clone ends, and the mutation stays bound to it, so the retry
  // lands where the button was pressed for, or refuses - it is never
  // re-pointed mid-flight, and a move does not void it.
  // (`useEpicCreateChatForHostClient` is what lets the target be held here.)
  const effectiveHostId = useEffectiveHostId();
  const [pressedTargetHostId, setPressedTargetHostId] = useState<string | null>(
    null,
  );
  const cloneTargetHostId = pressedTargetHostId ?? effectiveHostId;
  const cloneTargetClient = useHostClientForHostId(cloneTargetHostId);
  const unavailableOnPool = usePoolComputerUnavailable(cloneTargetHostId);
  const createChat = useEpicCreateChatForHostClient(cloneTargetClient);
  const attachTarget = useChatTargetAttachment(
    args.epicId,
    cloneTargetHostId,
    "fork",
  );
  const navigateNestedFocus = useEpicNestedFocusNavigation();
  const queryClient = useQueryClient();
  const viewerUserId = useCloudChatViewerId();
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const publicationGeneration = useSyncExternalStore(
    useAuthStore.subscribe,
    currentPublicationAuthorizationGeneration,
  );
  const listing = useCloneSourceListing({
    epicId: args.epicId,
    chatId: args.chatId,
    sourceHostId: args.sourceHostId,
    sourceOwnerUserId: args.listedSourceOwnerUserId ?? null,
    published: args.publishedSourceListing ?? null,
  });
  const listedHarness = listing?.harnessSummary;
  const listingFromPublished = listing?.published === true;
  const cancelRef = useRef<(() => void) | null>(null);
  const [cloning, setCloning] = useState(false);

  useEffect(() => {
    const cancelHandle = cancelRef;
    return () => {
      if (cancelHandle.current !== null) {
        cancelHandle.current();
        cancelHandle.current = null;
      }
    };
  }, []);

  const startClone = useCallback(() => {
    if (binding === null) {
      toast(`Can't clone this ${noun} - no host connection.`);
      return;
    }
    if (cloneTargetHostId === null) {
      toast(`Connect a computer before cloning this ${noun}.`);
      return;
    }
    if (cloneTargetHostId === args.sourceHostId) {
      toast(`This ${noun} already runs on the connected computer.`);
      return;
    }
    if (cloneTargetClient === null) {
      // Named, but not addressable (no endpoint, or no live credential
      // context). Refuse rather than start a clone whose create can only fail
      // after the projection-wait subscription has already been armed. Checked
      // AFTER the same-host case so an unreachable own-host still gets the
      // message that actually explains the button.
      toast("That host can't be reached right now - try again in a moment.");
      return;
    }
    const targetHostId = cloneTargetHostId;
    const readTargetLabel = () => {
      try {
        return hostNameFromLabel(
          binding.directory.findById(targetHostId)?.label ?? null,
          targetHostId,
        );
      } catch {
        // "the host" when a directory implementation cannot serve its name: the
        // id is true, but it names nothing a person can act on.
        return UNNAMED_HOST_LABEL;
      }
    };
    const targetHostLabel = readTargetLabel();
    if (cancelRef.current !== null) return;
    setCloning(true);
    setPressedTargetHostId(targetHostId);
    const source: CloneSourceChat = {
      epicId: args.epicId,
      chatId: args.chatId,
      sourceHostId: args.sourceHostId,
    };
    // One deadline from the click for everything asked of the source, so the
    // retry never waits on it longer than the budget whatever it asks.
    const cancel = new AbortController();
    const stopped = Promise.withResolvers<void>();
    const stop = () => {
      cancel.abort();
      stopped.resolve();
    };
    const publishedListingCurrent =
      listingFromPublished || args.sourceTitleFromPublished === true
        ? () =>
            publicationGeneration ===
              currentPublicationAuthorizationGeneration() &&
            authorizesCloudCapability(useAuthStore.getState().status)
        : undefined;
    const signInUnchanged = () =>
      readCloudChatViewerId() === viewerUserId &&
      currentViewerGeneration() === viewerGeneration;
    const settle = (): void => {
      if (cancel.signal.aborted) return;
      cancelRef.current = null;
      stop();
      setCloning(false);
      setPressedTargetHostId(null);
    };
    cancelRef.current = stop;
    const key = JSON.stringify([
      viewerUserId,
      source.epicId,
      source.chatId,
      source.sourceHostId,
      targetHostId,
    ]);
    const current = () => !cancel.signal.aborted && signInUnchanged();
    const run = async (held: boolean) => {
      if (!held || !current()) return;
      if (attachTarget !== null && !(await attachTarget(current))) return;
      if (!current()) return;
      // Closing the dialog cancels projection and further attempts. A create
      // already sent can still land, so its promise owns the lock until answered.
      let dispatched: Promise<void> | undefined;
      const send: CreateChatCommand = (request, callbacks) => {
        dispatched = createChat.mutateAsync(request).then(
          (answer) => {
            if (!cancel.signal.aborted) callbacks.onSuccess(answer);
          },
          (error: unknown) => {
            if (!cancel.signal.aborted)
              callbacks.onError(toHostRpcError(error, "epic.createChat"));
          },
        );
      };
      const readCloneHostSettings = createCloneSettingsReader(
        queryClient,
        viewerUserId,
        cancel.signal,
      );
      const sourceReadDeadline = cloneReadDeadline(cancel.signal);
      // Asked NOW, beside the fork attempt rather than after it, so a retry
      // finds the answer already in or at most the rest of the budget away.
      // Asked whatever else this window holds: nothing else is live.
      const sourceClient =
        readHostMethodSupport(args.sourceHostId, "epic.getChatRunSettings") ===
        true
          ? dialableClientOrNull(
              binding.directory,
              binding.hostClient,
              args.sourceHostId,
            )
          : null;
      const sourceAnswer = readCloneHostSettings({
        client: sourceClient,
        hostId: source.sourceHostId,
        method: "epic.getChatRunSettings",
        params: { epicId: source.epicId, chatId: source.chatId },
        deadline: sourceReadDeadline,
      }).then((answer) => answer?.settings ?? null);
      const cancelClone = cloneChatOnHostSwitch({
        epicId: args.epicId,
        tabId: args.tabId,
        sourceChatId: args.chatId,
        sourceOwnerUserId: args.sourceOwnerUserId,
        sourceHostId: args.sourceHostId,
        sourceTitle: args.sourceTitle,
        sourceTitleFromPublished: args.sourceTitleFromPublished === true,
        publishedListingCurrent,
        targetHostId,
        directory: binding.directory,
        // The source's answer to this clone's own read is the one live tuple.
        // Then the stale tiers: a session's snapshot, this window's newest
        // cached answer.
        readRetryTuple: async () => {
          const answered = await sourceAnswer;
          if (answered !== null) return { settings: answered, live: true };
          const stale =
            sessionRunSettings(source) ??
            cachedRunSettings(queryClient, source, viewerUserId);
          return stale === null ? null : { settings: stale, live: false };
        },
        listedFallback: !listedHarness
          ? undefined
          : {
              harnessSummary: listedHarness,
              published: listingFromPublished,
              queryClient,
              viewer: { userId: viewerUserId, generation: viewerGeneration },
              onDefaults: () => {
                if (listingFromPublished && !publishedListingCurrent?.())
                  return;
                toast(
                  "The clone uses the destination computer’s default settings.",
                );
              },
            },
        sourceReadDeadline,
        readCloneHostSettings,
        signInUnchanged,
        globalClient: binding.hostClient,
        onProfileFallbackToAmbient: () => {
          toast(
            "Continuing with the local sign-in. Your profile isn't available on this computer.",
          );
        },
        onPermissionModeUnsupported: (resolution) => {
          settle();
          // Named modes, not a generic failure: the honest message says which
          // host and what was tried rather than leaving them to guess.
          //
          // Named in the PICKER's words, though: the raw enum is a token the
          // user has never been shown. `harnessLabel` does the same for the
          // vendor, and falls back to the id for a harness this surface cannot
          // spell.
          const attempted = resolution.attemptedModes.map(findPermissionLabel);
          toast(
            `${hostLabelAtSentenceStart(targetHostLabel)} can't run this ${noun}'s permission mode - ${attempted.join(" or ")} ${attempted.length === 1 ? "isn't" : "aren't"} available for ${harnessLabel(resolution.harnessId)} there.`,
          );
        },
        onHistoryUnavailable: (reason) => {
          toast(
            reason === "no-checkpoint"
              ? `This ${noun} hasn't replied yet, so its history can't be carried - continuing with settings only.`
              : `This device can't send this ${noun}'s history to that host version - continuing with settings only.`,
          );
        },
        onCloneFailed: settle,
        onCloneCreated: settle,
        navigateNestedFocus,
        createChat: (request, callbacks, published) =>
          sendCloneCreate({
            send,
            request: { ...request, expectedViewerUserId: viewerUserId },
            callbacks,
            published,
            cloneStillCurrent: () =>
              !cancel.signal.aborted &&
              signInUnchanged() &&
              cloneTargetClient.getRequestContextUserId() === viewerUserId,
          }),
      });
      if (!cancel.signal.aborted) {
        cancelRef.current = () => {
          stop();
          cancelClone();
        };
      }
      await stopped.promise;
      await dispatched;
    };
    void withChatLock(`traycer:clone:${key}`, { ifAvailable: true }, run).then(
      settle,
      settle,
    );
  }, [
    binding,
    noun,
    cloneTargetClient,
    cloneTargetHostId,
    attachTarget,
    createChat,
    navigateNestedFocus,
    queryClient,
    viewerUserId,
    viewerGeneration,
    publicationGeneration,
    listedHarness,
    listingFromPublished,
    args.epicId,
    args.tabId,
    args.chatId,
    // The cloud list can resolve AFTER this banner first renders, so the
    // callback must be rebuilt when the owner lands - otherwise a click still
    // sends the `null` this closed over on the first pass.
    args.sourceOwnerUserId,
    args.sourceHostId,
    args.sourceTitle,
    args.sourceTitleFromPublished,
  ]);

  return {
    clone: startClone,
    hasOtherComputer:
      cloneTargetHostId !== null && cloneTargetHostId !== args.sourceHostId,
    cloning,
    unavailableOnPool,
    readUnavailableOnPool: () => readPoolComputerUnavailable(cloneTargetHostId),
  };
}

/**
 * The host {@link useChatCloneOnHostSwitch} clones onto, by name, for copy
 * that promises the clone before it is pressed. `null` when there is no
 * connected computer or it has no name.
 */
export function useChatCloneTargetLabel(): string | null {
  const targetHostId = useEffectiveHostId();
  const reachability = useHostReachability(
    targetHostId ?? UNKNOWN_HOST_PLACEHOLDER,
  );
  return targetHostId === null ? null : resolvedHostLabel(reachability);
}
