import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  readPoolComputerUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
import { useEpicCreateChatForHostClient } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { cloneChatOnHostSwitch } from "@/lib/commands/actions/clone-chat-on-host-switch";
import {
  askSourceComputerForRunSettings,
  cachedRunSettings,
  openSessionRunSettings,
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
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";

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
  /**
   * Whether to ask the chat's own computer for its run settings at the click,
   * for a settings-only retry, when no open session of the chat holds them.
   * Only for a surface offered while that computer answers; anywhere else it
   * is down or does not hold the chat, and the read only costs the budget.
   */
  readonly askSourceComputer: boolean;
  /** The source chat's RAW stored title, or `""` when this banner has no
   *  record to read one from - a dead tile whose record was retracted is
   *  exactly that case. Empty leaves the clone's name to the host's
   *  fork-seed gap-fill, which reads the title off the copy the history
   *  came from. */
  readonly sourceTitle: string;
  /** The owner this banner was showing, or `null` when it does not know. */
  readonly sourceOwnerUserId: string | null;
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
  readonly unavailableOnPool: boolean;
  readonly readUnavailableOnPool: () => boolean;
}

export function useChatCloneOnHostSwitch(
  args: UseChatCloneOnHostSwitchArgs,
): ChatCloneOnHostSwitch {
  const binding = useHostBinding();
  const noun = chatNoun(useChatTitleKind(args.chatId));
  // Resolved at RENDER, not in the click handler: `cloneChatOnHostSwitch`
  // can create twice - the fork attempt, then, after reading settings, the
  // settings-only retry - and the app-wide selection can move inside that
  // window. Reading the target here and binding the
  // mutation to THAT host up front means the clone lands where the button was
  // pressed for, or refuses - it can never be re-pointed mid-flight. (A
  // mutation pinned to the app-wide active host instead would reject the
  // whole clone on a move, which is safe but loses the user's action for no
  // reason - `useEpicCreateChatForHostClient` is what lets the target be
  // frozen here instead.)
  const cloneTargetHostId = useEffectiveHostId();
  const cloneTargetClient = useHostClientForHostId(cloneTargetHostId);
  const unavailableOnPool = usePoolComputerUnavailable(cloneTargetHostId);
  const createChat = useEpicCreateChatForHostClient(cloneTargetClient);
  const navigateNestedFocus = useEpicNestedFocusNavigation();
  const queryClient = useQueryClient();
  const viewerUserId = useCloudChatViewerId();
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

  const clone = useCallback(() => {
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
    let targetHostLabel = UNNAMED_HOST_LABEL;
    try {
      targetHostLabel = hostNameFromLabel(
        binding.directory.findById(targetHostId)?.label ?? null,
        targetHostId,
      );
    } catch {
      // "the host" when a directory implementation cannot serve its name: the
      // id is true, but it names nothing a person can act on.
    }
    if (cancelRef.current !== null) cancelRef.current();
    setCloning(true);
    const source: CloneSourceChat = {
      epicId: args.epicId,
      chatId: args.chatId,
      sourceHostId: args.sourceHostId,
    };
    // Asked NOW, beside the fork attempt rather than after it, so a retry
    // finds the answer already in or at most the rest of the budget away.
    const sourceRead = new AbortController();
    const sourceClient =
      args.askSourceComputer &&
      openSessionRunSettings(source) === null &&
      readHostMethodSupport(args.sourceHostId, "epic.getChatRunSettings") ===
        true
        ? dialableClientOrNull(
            binding.directory,
            binding.hostClient,
            args.sourceHostId,
          )
        : null;
    const sourceAnswer =
      sourceClient === null
        ? Promise.resolve(null)
        : askSourceComputerForRunSettings(
            sourceClient,
            source,
            sourceRead.signal,
          );
    const cancelClone = cloneChatOnHostSwitch({
      epicId: args.epicId,
      tabId: args.tabId,
      sourceChatId: args.chatId,
      sourceOwnerUserId: args.sourceOwnerUserId,
      sourceHostId: args.sourceHostId,
      sourceTitle: args.sourceTitle,
      targetHostId,
      directory: binding.directory,
      // The open session first: it is the tuple the chat runs on now. Then
      // the computer's own answer, then whatever this window last heard.
      readRetrySettings: async () =>
        openSessionRunSettings(source) ??
        (await sourceAnswer) ??
        cachedRunSettings(queryClient, source, viewerUserId),
      globalClient: binding.hostClient,
      onProfileFallbackToAmbient: () => {
        toast(
          "Continuing with the local sign-in. Your profile isn't available on this computer.",
        );
      },
      onPermissionModeUnsupported: (resolution) => {
        setCloning(false);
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
      onCloneFailed: () => {
        setCloning(false);
      },
      navigateNestedFocus,
      createChat: (request, callbacks) => {
        createChat.mutate(request, {
          onSuccess: callbacks.onSuccess,
          onError: callbacks.onError,
        });
      },
    });
    cancelRef.current = () => {
      sourceRead.abort();
      cancelClone();
    };
  }, [
    binding,
    noun,
    cloneTargetClient,
    cloneTargetHostId,
    createChat,
    navigateNestedFocus,
    queryClient,
    viewerUserId,
    args.epicId,
    args.tabId,
    args.chatId,
    // The cloud list can resolve AFTER this banner first renders, so the
    // callback must be rebuilt when the owner lands - otherwise a click still
    // sends the `null` this closed over on the first pass.
    args.sourceOwnerUserId,
    args.sourceHostId,
    args.askSourceComputer,
    args.sourceTitle,
  ]);

  return {
    clone,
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

/** A throwaway client for `hostId`, or `null` when the directory cannot
 *  address it. */
function dialableClientOrNull(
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
