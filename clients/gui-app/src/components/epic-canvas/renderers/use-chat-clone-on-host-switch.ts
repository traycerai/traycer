import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useHostBinding } from "@/lib/host";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  readPoolComputerUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
import { useEpicCreateChatForHostClient } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { cloneChatOnHostSwitch } from "@/lib/commands/actions/clone-chat-on-host-switch";
import type { ClonedChatProfileRecoveryRequired } from "@/lib/commands/actions/resolve-cloned-chat-settings";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { PERMISSION_OPTIONS } from "@/components/home/data/landing-options";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
  resolvedHostLabel,
  UNNAMED_HOST_LABEL,
  useHostReachability,
} from "@/hooks/agent/use-host-reachability";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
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
  readonly sourceSettings: ChatRunSettings | null;
  /** The source chat's RAW stored title, or `""` when this banner has no
   *  record to read one from - a dead tile whose record was retracted is
   *  exactly that case. Empty leaves the clone's name to the host's
   *  fork-seed gap-fill, which reads the title off the copy the history
   *  came from. */
  readonly sourceTitle: string;
  /** The owner this banner was showing, or `null` when it does not know. */
  readonly sourceOwnerUserId: string | null;
}

interface CloneProfileRecoveryOffer {
  readonly resolution: ClonedChatProfileRecoveryRequired;
  readonly client: HostClient<HostRpcRegistry>;
  readonly targetHostLabel: string;
  readonly chooseProfile: (profileId: string | null) => void;
  readonly retry: () => void;
  readonly cancel: () => void;
  readonly openProviderSettings: () => void;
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
  readonly profileRecovery: CloneProfileRecoveryOffer | null;
}

export function useChatCloneOnHostSwitch(
  args: UseChatCloneOnHostSwitchArgs,
): ChatCloneOnHostSwitch {
  const binding = useHostBinding();
  const noun = chatNoun(useChatTitleKind(args.chatId));
  // Resolved at RENDER, not in the click handler: `cloneChatOnHostSwitch`
  // awaits settings resolution before it creates, and the app-wide selection
  // can move inside that window. Reading the target here and binding the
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
  const { openSettings } = useSystemTabModalActions();
  const cancelRef = useRef<(() => void) | null>(null);
  const [cloning, setCloning] = useState(false);
  const [profileRecovery, setProfileRecovery] =
    useState<CloneProfileRecoveryOffer | null>(null);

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
      toast(`Pick an active host before cloning this ${noun}.`);
      return;
    }
    if (cloneTargetHostId === args.sourceHostId) {
      // The refusal this finding is about: the active host IS the agent's
      // own bound host, so there is nowhere to clone to - silently doing
      // nothing here used to read as a broken button.
      toast(
        `The active host is this ${noun}'s own bound host - switch to a different host before cloning.`,
      );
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
    const targetClient = cloneTargetClient;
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
    const runAttempt = (
      explicitTargetProfileId: {
        readonly profileId: string | null;
      } | null,
    ): void => {
      if (cancelRef.current !== null) cancelRef.current();
      setProfileRecovery(null);
      setCloning(true);
      cancelRef.current = cloneChatOnHostSwitch({
        epicId: args.epicId,
        tabId: args.tabId,
        sourceChatId: args.chatId,
        sourceOwnerUserId: args.sourceOwnerUserId,
        sourceHostId: args.sourceHostId,
        sourceTitle: args.sourceTitle,
        targetHostId,
        directory: binding.directory,
        sourceSettings: args.sourceSettings,
        globalClient: binding.hostClient,
        explicitTargetProfileId,
        onProfileFallbackToAmbient: () => {
          toast(
            "Continuing on the Terminal account - your profile isn't available on this host.",
          );
        },
        onPermissionModeUnsupported: (resolution) => {
          setCloning(false);
          // Named modes, not a generic failure: the user picked Auto and the
          // target cannot run it OR its fallback, so the honest message says
          // which host and what was tried rather than leaving them to guess.
          //
          // Named in the PICKER's words, though. This sentence is read right
          // after the user chose "Auto" from the Permissions picker, and the
          // raw enum spells that `auto_accept_edits` - a token they have never
          // been shown. `harnessLabel` does the same for the vendor, and falls
          // back to the id for a harness this surface cannot spell.
          const attempted = resolution.attemptedModes.map(
            (mode) =>
              PERMISSION_OPTIONS.find((option) => option.id === mode)?.label ??
              mode,
          );
          toast(
            `${hostLabelAtSentenceStart(targetHostLabel)} can't run this ${noun}'s permission mode - ${attempted.join(" or ")} ${attempted.length === 1 ? "isn't" : "aren't"} available for ${harnessLabel(resolution.harnessId)} there.`,
          );
        },
        onProfileSelectionRequired: (resolution) => {
          setCloning(false);
          setProfileRecovery({
            resolution,
            client: targetClient,
            targetHostLabel,
            chooseProfile: (profileId) => runAttempt({ profileId }),
            retry: () => {
              redialHostForRetry(targetHostId);
              runAttempt(null);
            },
            cancel: () => {
              cancelRef.current?.();
              cancelRef.current = null;
              setProfileRecovery(null);
              setCloning(false);
            },
            openProviderSettings: () => {
              carryViewedHostIntoSettingsScope(targetHostId);
              openSettings({
                section: "providers",
                resetToGeneral: false,
                tab: null,
                draft: null,
                hostId: null,
              });
            },
          });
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
    };
    runAttempt(null);
  }, [
    binding,
    noun,
    cloneTargetClient,
    cloneTargetHostId,
    createChat,
    navigateNestedFocus,
    openSettings,
    args.epicId,
    args.tabId,
    args.chatId,
    // The cloud list can resolve AFTER this banner first renders, so the
    // callback must be rebuilt when the owner lands - otherwise a click still
    // sends the `null` this closed over on the first pass.
    args.sourceOwnerUserId,
    args.sourceHostId,
    args.sourceSettings,
    args.sourceTitle,
  ]);

  return {
    clone,
    cloning,
    unavailableOnPool,
    readUnavailableOnPool: () => readPoolComputerUnavailable(cloneTargetHostId),
    profileRecovery,
  };
}

/**
 * The host {@link useChatCloneOnHostSwitch} clones onto, by name, for copy
 * that promises the clone before it is pressed. `null` when there is no
 * active host or it has no name, which the copy reads as "the active host".
 */
export function useChatCloneTargetLabel(): string | null {
  const targetHostId = useEffectiveHostId();
  const reachability = useHostReachability(
    targetHostId ?? UNKNOWN_HOST_PLACEHOLDER,
  );
  return targetHostId === null ? null : resolvedHostLabel(reachability);
}
