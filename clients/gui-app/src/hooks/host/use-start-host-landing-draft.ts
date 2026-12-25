import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import { activateTabIntent, draftTabIntent } from "@/lib/tab-navigation";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { isSurfacePinDeposed } from "@/stores/host/surface-host-selection-store";

/** Whether the host is eligible for a pinned draft under the caller's lease policy. */
export function canStartHostDraft(
  hostId: string,
  attached: boolean,
  leases: readonly HostLeaseSnapshot[],
  requirePublishedLease: boolean,
): boolean {
  if (requirePublishedLease && (!attached || leases.length === 0)) return false;
  return !isSurfacePinDeposed(hostId, { authorityAttached: attached, leases });
}

export interface StartHostLandingDraftOptions {
  /** Whether to restore the host's last workspace folder into the new draft. Defaults to `true`. */
  readonly restoreWorkspace: boolean;
}

/** Create a fresh unsent draft pinned to a host, checking its lease again at the gesture. */
export function useStartHostLandingDraft(
  hostId: string | null,
  requirePublishedLease: boolean,
  options: StartHostLandingDraftOptions | undefined,
): (content: JsonContent) => boolean {
  const restoreWorkspace = options?.restoreWorkspace ?? true;
  const navigate = useNavigate();
  const start = useCallback(
    (content: JsonContent): boolean => {
      if (hostId === null) return false;
      const authority = useSelectionAuthorityStore.getState();
      if (
        !canStartHostDraft(
          hostId,
          authority.attached,
          authority.leases,
          requirePublishedLease,
        )
      )
        return false;
      const draftId = allocateLandingDraftId();
      const drafts = useLandingDraftStore.getState();
      try {
        drafts.installLandingDraft({
          id: draftId,
          content,
          selection: null,
          lastTouchedAt: Date.now(),
          settings: useComposerRunSettingsStore
            .getState()
            .getGlobalRunSettings(hostId),
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          closed: false,
          returnedSandbox: null,
          namedHostId: hostId,
          durability: "in-memory",
        });
      } catch {
        // Storage refused the row; it stays readable until the window closes.
      }
      if (restoreWorkspace) {
        drafts.restoreDraftWorkspaceForHost(draftId, hostId);
      }
      drafts.openDraft(draftId);
      return activateTabIntent(navigate, draftTabIntent(draftId), undefined);
    },
    [hostId, navigate, requirePublishedLease, restoreWorkspace],
  );
  return start;
}
