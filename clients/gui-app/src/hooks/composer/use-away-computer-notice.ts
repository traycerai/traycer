import { useShallow } from "zustand/react/shallow";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { ComposerPlacement } from "@/hooks/host/use-composer-placement";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import { useOlderTraycerHostIds } from "@/lib/bots-in-tasks/older-computer";
import {
  awayComputerNotice,
  noComputerAnswersNotice,
} from "@/lib/composer/away-computer-notice";
import { isWebApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useNoHostAnswersLeftToPage } from "@/stores/host/no-host-answers-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

interface ComposerNoticeSlot {
  readonly shown: ComposerHostNoticeState | null;
  readonly dismiss: (() => void) | null;
}

/**
 * The start page's notice slot: what a Send raised, else on the website alone
 * {@link awayComputerNotice}, else {@link noComputerAnswersNotice} while the
 * window leaves that to the page. Neither has a dismiss.
 */
export function useAwayComputerNotice(
  raised: {
    readonly shown: ComposerHostNoticeState | null | undefined;
    readonly dismiss: (() => void) | null;
    /** The page already reports something outside the slot. */
    readonly anotherSpeaks: boolean;
  },
  { pin, target }: ComposerPlacement,
  draft: { readonly id: string | null; readonly namedHostId: string | null },
  hosts: readonly HostScopeOption[],
): ComposerNoticeSlot {
  const accountId = useAuthStore(
    (state) => state.profile?.userId ?? state.contextMetadata?.userId ?? null,
  );
  const connectComputer = useOpenConnectComputer();
  const authority = useSelectionAuthorityStore(
    useShallow((store) => {
      // Unread off the website, so there it must not redraw the box.
      const state = isWebApp()
        ? store
        : useSelectionAuthorityStore.getInitialState();
      return {
        attached: state.attached,
        fleetMembership: state.fleetMembership,
        leases: state.leases,
        noPeerPresentation: state.noPeerPresentation,
        returnWatchHostIds: state.returnWatchHostIds,
      };
    }),
  );
  const noHostAnswers = useNoHostAnswersLeftToPage();
  const spoken = raised.shown ?? null;
  const showAway = spoken === null && !raised.anotherSpeaks && isWebApp();
  const olderHostIds = useOlderTraycerHostIds(
    showAway ? hosts.map((host) => host.hostId) : [],
  );
  if (!showAway) return { shown: spoken, dismiss: raised.dismiss };
  const letGoOfPick = (): void => {
    pin.setSelection(null);
    if (draft.id !== null)
      useLandingDraftStore.getState().setHeldComputer(draft.id, null);
  };
  const input = {
    authority,
    accountId,
    hosts,
    olderHostIds,
    isPinned: target.isPinned,
    pickedHostId: draft.namedHostId ?? pin.honoredSelection,
    letGoOfPick: draft.namedHostId === null ? letGoOfPick : null,
    connectComputer,
  };
  const shown =
    awayComputerNotice(input) ??
    (noHostAnswers ? noComputerAnswersNotice(input) : null);
  return { shown, dismiss: null };
}
