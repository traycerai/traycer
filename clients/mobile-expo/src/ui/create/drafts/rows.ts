import { useMemo, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  draftInventoryOwnerHostIds,
  listDraftInventory,
  type DraftInventoryInput,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
import {
  canDeleteLandingDraft,
  deleteComposerDraftRow,
  deleteLandingDraftRow,
  deleteNewChatDraftRow,
  type DraftRowDeleteOutcome,
} from "@/lib/drafts/draft-inventory-actions";
import {
  hasDraftMirrorSession,
  readSessionEpoch,
  subscribeDraftMirrorSessions,
} from "@/lib/drafts/draft-mirror-coordinator";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { landingDraftPresentation } from "@/lib/drafts/landing-draft-retirement";
import { useLandingDraftRetirements } from "@/lib/persist/landing-sends-port";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  landingDraftShownNow,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { ComputerClient } from "../../../client";
import { useStage } from "../../shell/navigator";
import { useCloudDrafts } from "./cloud";
import { takePress } from "./press";

/** `start`: other drafts of new tasks. `all`: those and every chat's draft. */
export type DraftList = "start" | "all";

const NO_CHATS: DraftInventoryInput["composer"] = {};
const NO_NEW_CHATS: DraftInventoryInput["newChat"] = {};
const NO_OPEN_CHATS: ReadonlySet<string> = new Set();

/** The drafts, newest first. It redraws with every edit, so keep it on a list. */
export function useDrafts(list: DraftList): readonly DraftInventoryRow[] {
  const landing = useLandingDraftStore((state) => state.drafts);
  const openId = useLandingDraftStore((state) => state.resumeDraftId);
  const landingRetirementView = useLandingDraftRetirements();
  const composer = useComposerDraftStore((state) =>
    list === "all" ? state.drafts : NO_CHATS,
  );
  const newChat = useNewConversationModalStore((state) =>
    list === "all" ? state.draftPatchesByEpicId : NO_NEW_CHATS,
  );
  const epoch = useSyncExternalStore(
    subscribeDraftMirrorSessions,
    readSessionEpoch,
  );
  const { computer } = useStage();
  const poolServes = computer.remote?.hostId === POOL_HOST_ID;
  const pool = useCloudDrafts(computer, list === "all" || poolServes);
  return useMemo(() => {
    // The epoch says when a computer's drafts started or stopped being kept
    // in step. Only one that is in step can speak for its chats.
    void epoch;
    return listDraftInventory({
      scope: { surface: "landing", activeDraftId: openId },
      filter: list === "all" ? "all" : "current",
      landing,
      landingRetirementView,
      composer,
      newChat,
      poolDrafts: pool?.drafts,
      poolServes,
      poolScopeId: pool?.scopeId,
      openChatDraftKeys: NO_OPEN_CHATS,
      liveSessionHostIds: new Set(
        [
          ...draftInventoryOwnerHostIds(composer, newChat),
          ...(pool?.drafts.map((draft) => draft.ownerHostId) ?? []),
        ].filter(hasDraftMirrorSession),
      ),
    });
  }, [
    list,
    landing,
    openId,
    landingRetirementView,
    composer,
    newChat,
    epoch,
    pool,
    poolServes,
  ]);
}

/**
 * How many rows `useDrafts("start")` lists, by the tests of
 * `listDraftInventory` without its rows: it counts again with every edit.
 */
export function useDraftCount(): number {
  const view = useLandingDraftRetirements();
  return useLandingDraftStore(
    (state) =>
      state.drafts.filter(
        (draft) =>
          draft.id !== state.resumeDraftId &&
          landingDraftPresentation(draft.id, view) === "allowed" &&
          !isEmptyLandingDraftContent(draft.content) &&
          landingDraftShownNow(draft),
      ).length,
  );
}

/** The computer a new task's draft is deleted through. The cloud is none. */
function deletesThrough({ remote }: ComputerClient): string | null {
  return remote === null || remote.hostId === POOL_HOST_ID
    ? null
    : remote.hostId;
}

/** A draft with a copy on a computer needs one connected to delete it. */
export function canDeleteDraft(
  row: DraftInventoryRow,
  computer: ComputerClient,
): boolean {
  return (
    row.kind !== "landing" ||
    canDeleteLandingDraft(
      row.ownerHostId !== null || row.foreign,
      deletesThrough(computer),
    )
  );
}

/** Deletes a listed draft as it is stored now, which can be newer than the row. */
export async function deleteDraft(
  row: DraftInventoryRow,
  computer: ComputerClient,
): Promise<DraftRowDeleteOutcome> {
  if (row.kind === "landing") {
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((item) => item.id === row.id);
    return draft === undefined
      ? { deleted: false }
      : deleteLandingDraftRow(draft, deletesThrough(computer), null);
  }
  if (row.kind === "new-chat")
    return deleteNewChatDraftRow(
      { epicId: row.epicId, draftId: row.id, ownerHostId: row.ownerHostId },
      null,
      takePress(),
    );
  const now = readComposerDraftSnapshot(row);
  if (now.content !== row.content || now.lastTouchedAt !== row.lastTouchedAt)
    return { deleted: false };
  return deleteComposerDraftRow(
    {
      epicId: row.epicId,
      chatId: row.chatId,
      draftId: row.id,
      ownerHostId: row.ownerHostId,
      foreign: row.foreign,
      deleteWitness: row.deleteWitness ?? null,
    },
    null,
  );
}
