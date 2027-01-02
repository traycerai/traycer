import { useScopedTaskLoss } from "@/stores/epics/scoped-task-loss";
import { useLandingDraftRetirements } from "@/lib/persist/landing-sends-port";
import { useMemo, useSyncExternalStore } from "react";
import { usePoolDrafts } from "./use-pool-drafts";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useServingPeerHostId } from "@/lib/host/serving-decision";

import {
  draftInventoryOwnerHostIds,
  listDraftInventory,
  type DraftInventoryFilter,
  type DraftInventoryInput,
  type DraftInventoryRow,
  type DraftInventoryScope,
} from "@/lib/drafts/draft-inventory";
import {
  readCloudDraftCopies,
  subscribeCloudDraftCopies,
} from "@/lib/drafts/cloud-draft-copies";
import { isWebApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  hasDraftMirrorSession,
  readSessionEpoch,
  subscribeDraftMirrorSessions,
} from "@/lib/drafts/draft-mirror-coordinator";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useOpenChatDraftKeys } from "@/stores/epics/canvas/canvas-selectors";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const NO_COMPOSER_DRAFTS: DraftInventoryInput["composer"] = {};
const NO_NEW_CHAT_DRAFTS: DraftInventoryInput["newChat"] = {};

/**
 * `epoch` is deliberately unread: the answer comes from the coordinator's
 * live registry, and the epoch is only what ties the caller's memo to it.
 */
function hostIdsWithSession(
  candidates: ReadonlyArray<string>,
  _epoch: number,
): ReadonlySet<string> {
  return new Set(candidates.filter((hostId) => hasDraftMirrorSession(hostId)));
}

/**
 * The drafts for the start-page picker or avatar dialog, newest first. Keep the
 * consumer SMALL - the picker or dialog, not the whole page: the landing slice
 * is replaced on every start-page keystroke and, under `all`, the chat and
 * new-agent slices on every chat keystroke, so anything that reads this hook
 * re-renders with them.
 */
export function useDraftInventory(
  scope: DraftInventoryScope,
  filter: DraftInventoryFilter,
): ReadonlyArray<DraftInventoryRow> {
  const blocked = useScopedTaskLoss((state) => state.entries);
  const landing = useLandingDraftStore((state) => state.drafts);
  const retirementView = useLandingDraftRetirements();
  // A `current` list is the start page's own drafts and reads neither of these
  // (`listDraftInventory`), so it does not re-list on a chat keystroke.
  const crossSurface = filter === "all";
  const poolServes = useServingPeerHostId() === POOL_HOST_ID;
  const pool = usePoolDrafts(crossSurface).data;
  const poolDrafts = crossSurface || poolServes ? pool?.drafts : undefined;
  const poolScopeId = pool?.scopeId;
  const composer = useComposerDraftStore((state) =>
    crossSurface ? state.drafts : NO_COMPOSER_DRAFTS,
  );
  const newChat = useNewConversationModalStore((state) =>
    crossSurface ? state.draftPatchesByEpicId : NO_NEW_CHAT_DRAFTS,
  );
  const viewer = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const cloudCopies = useSyncExternalStore(subscribeCloudDraftCopies, () =>
    crossSurface && isWebApp() && viewer !== null
      ? readCloudDraftCopies(viewer)
          .map(({ draftId }) => draftId)
          .sort()
          .join(" ")
      : "",
  );
  const openChatDraftKeys = useOpenChatDraftKeys();
  const epoch = useSyncExternalStore(
    subscribeDraftMirrorSessions,
    readSessionEpoch,
    readSessionEpoch,
  );
  const liveSessionHostIds = useMemo(() => {
    const candidates = draftInventoryOwnerHostIds(composer, newChat);
    // This device may never have held a local buffer for a published row.
    const owners = poolDrafts?.map((draft) => draft.ownerHostId) ?? [];
    return hostIdsWithSession([...candidates, ...owners], epoch);
  }, [composer, newChat, poolDrafts, epoch]);
  // Keyed on the scope's FIELDS, not its identity: every call site builds the
  // scope inline, and an object that is new each render makes the memo a no-op.
  const activeDraftId = scope.activeDraftId;
  return useMemo(
    () =>
      listDraftInventory({
        scope: { surface: "landing", activeDraftId },
        filter,
        landing,
        landingRetirementView: retirementView,
        composer,
        newChat,
        poolDrafts,
        poolServes,
        poolScopeId,
        openChatDraftKeys,
        liveSessionHostIds,
        cloudCopyDraftIds: new Set(cloudCopies.split(" ")),
      }).filter((row) => row.kind === "landing" || !blocked.has(row.epicId)),
    [
      blocked,
      activeDraftId,
      filter,
      landing,
      retirementView,
      composer,
      newChat,
      poolDrafts,
      poolServes,
      poolScopeId,
      openChatDraftKeys,
      liveSessionHostIds,
      cloudCopies,
    ],
  );
}
