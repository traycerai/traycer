import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { desktopSavedTabsPending } from "@/stores/tabs/desktop-landing-admission";
import { useCallback } from "react";
import { useNavigate, type UseNavigateResult } from "@tanstack/react-router";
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
    function open(content: JsonContent): boolean {
      if (hostId === null) return false;
      if (deferDraftUntilBound(() => open(content))) return true;
      const draftId = installHostLandingDraft({
        hostId,
        content,
        requirePublishedLease,
        restoreWorkspace,
      });
      return draftId !== null && openHostLandingDraft(navigate, draftId);
    },
    [hostId, navigate, requirePublishedLease, restoreWorkspace],
  );
  return start;
}

/** Writes a draft pinned to the host and returns its id; null when the host can't take one. */
export function installHostLandingDraft(input: {
  readonly hostId: string;
  readonly content: JsonContent;
  readonly requirePublishedLease: boolean;
  readonly restoreWorkspace: boolean;
}): string | null {
  // Direct sends must leave the message in the form for the person to retry.
  if (desktopSavedTabsPending()) return null;
  const { hostId, content } = input;
  const authority = useSelectionAuthorityStore.getState();
  if (
    !canStartHostDraft(
      hostId,
      authority.attached,
      authority.leases,
      input.requirePublishedLease,
    )
  )
    return null;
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
  if (input.restoreWorkspace)
    drafts.restoreDraftWorkspaceForHost(draftId, hostId);
  return draftId;
}

/** Shows a draft {@link installHostLandingDraft} wrote. */
export function openHostLandingDraft(
  navigate: UseNavigateResult<string>,
  draftId: string,
): boolean {
  useLandingDraftStore.getState().openDraft(draftId);
  return activateTabIntent(navigate, draftTabIntent(draftId), undefined);
}
