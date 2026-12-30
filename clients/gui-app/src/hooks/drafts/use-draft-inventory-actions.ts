import { useCallback, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  Analytics,
  AnalyticsEvent,
  type AnalyticsDraftAge,
  type AnalyticsDraftInput,
  type AnalyticsDraftKind,
  type AnalyticsDraftSurface,
} from "@/lib/analytics";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useDeletePoolDraft } from "./use-pool-drafts";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { isPoolDraftRow } from "@/lib/drafts/pool-drafts";
import {
  capturePoolDraftMirrorDeletion,
  deleteComposerDraftRow,
  deleteLandingDraftRow,
  deleteNewChatDraftRow,
  openChatDraftRow,
  openNewChatDraftRow,
  type DraftRowDeleteOutcome,
} from "@/lib/drafts/draft-inventory-actions";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useReopenedLandingDraftsStore } from "@/stores/home/reopened-landing-drafts-store";
import { useAuthStore } from "@/stores/auth/auth-store";

/** How long the Undo action stays on screen. */
const UNDO_TOAST_MS = 6000;

function watchUndoExpiry(expireUndo: () => void): {
  readonly expire: () => void;
  readonly release: () => void;
} {
  let active = true;
  const unsubscribe = useAuthStore.subscribe((next, previous) => {
    if (next.contextMetadata?.userId !== previous.contextMetadata?.userId)
      expire();
  });
  const release = () => {
    if (!active) return;
    active = false;
    unsubscribe();
  };
  const expire = () => {
    if (!active) return;
    release();
    expireUndo();
  };
  return { expire, release };
}

export interface DraftInventoryActions {
  /** `usedSearch`: the list's search box held text when the row was opened. */
  readonly openRow: (
    row: DraftInventoryRow,
    input: AnalyticsDraftInput,
    usedSearch: boolean,
  ) => void;
  readonly copyRow: (
    row: DraftInventoryRow,
    input: AnalyticsDraftInput,
  ) => void;
  readonly deleteRow: (
    row: DraftInventoryRow,
    input: AnalyticsDraftInput,
  ) => void;
}

/**
 * Binds the drafts-list row actions to their React-only halves: navigation,
 * the clipboard, toasts, and - the one that matters - a client for the host
 * that OWNS each row.
 *
 * `hostId` is the SURFACE's host (the control's own), which is what a landing
 * row is deleted or retracted through, exactly as History did it. Chat and
 * new-agent rows from live mirrors use their own `ownerHostId`, resolved
 * per row from the runtime binding: `useHostClientForHostId` cannot answer for
 * a host id that only exists once a row is clicked, and `resolveNamedHostClient`
 * is the sanctioned seam for an explicitly named host (it is what that hook
 * calls underneath).
 */
export function useDraftInventoryActions(
  hostId: string | null,
  surface: AnalyticsDraftSurface,
): DraftInventoryActions {
  const navigate = useNavigate();
  const binding = useHostBinding();
  const surfaceClient = useHostClientForHostId(hostId);
  const { mutateAsync: removeFromPool } = useDeletePoolDraft();
  const takeWritePress = useWritePress();
  const { copyWith } = useClipboardCopy({
    resetMs: 1500,
    onSuccess: () => toast.success("Copied"),
    onError: () =>
      toast.error("Could not copy text", {
        description: "Try selecting and copying it manually instead.",
      }),
  });

  const openRow = useCallback(
    (
      row: DraftInventoryRow,
      input: AnalyticsDraftInput,
      usedSearch: boolean,
    ) => {
      Analytics.getInstance().track(AnalyticsEvent.DraftOpened, {
        surface,
        draft_kind: draftKind(row),
        input,
        already_open: row.open,
        draft_age: draftAge(row.lastTouchedAt),
        used_search: usedSearch,
      });
      // The dialog opens a published draft in place.
      if (isPoolDraftRow(row)) return;
      if (row.kind === "landing") {
        useReopenedLandingDraftsStore.getState().markReopened(row.id);
        openLandingDraft(navigate, row.id);
        return;
      }
      if (row.kind === "new-chat") {
        openNewChatDraftRow(navigate, row);
        return;
      }
      // No toast on `false`: that is only the unaddressable no-owner row the
      // read model never produces. A chat that has since been deleted still
      // opens, and the tile reports that itself.
      openChatDraftRow(navigate, row);
    },
    [navigate, surface],
  );

  const copyRow = useCallback(
    (row: DraftInventoryRow, input: AnalyticsDraftInput) => {
      const draft_kind = draftKind(row);
      copyWith(() =>
        navigator.clipboard
          .writeText(extractPlainTextFromComposerJSONContent(row.content))
          .then(() => {
            Analytics.getInstance().track(AnalyticsEvent.DraftCopied, {
              surface,
              draft_kind,
              input,
            });
          }),
      );
    },
    [copyWith, surface],
  );

  const deleteRow = useCallback(
    (row: DraftInventoryRow, input: AnalyticsDraftInput) => {
      // The account the delete is made as: its Undo is that account's alone.
      const press = takeWritePress();
      const draft_kind = draftKind(row);
      const recordDelete = (undoOffered: boolean) => {
        Analytics.getInstance().track(AnalyticsEvent.DraftDeleted, {
          surface,
          draft_kind,
          input,
          undo_offered: undoOffered,
          draft_age: draftAge(row.lastTouchedAt),
        });
        if (!undoOffered) toast("Deleted");
      };
      if (isPoolDraftRow(row)) {
        if (
          row.kind === "landing" &&
          useLandingDraftStore.getState().leaveCoveredDraft(row.id)
        ) {
          recordDelete(false);
          return;
        }
        void removeFromPool({
          draftId: row.id,
          ownerHostId: row.ownerHostId,
          landing: row.kind === "landing",
          press,
          clearMirror: capturePoolDraftMirrorDeletion(row),
        }).then(
          (deleted) => {
            if (deleted && !writePressEnded(press)) recordDelete(false);
          },
          () => undefined,
        );
        return;
      }
      const ownerClient =
        row.kind === "landing" || row.ownerHostId === null
          ? null
          : resolveNamedHostClient(binding, row.ownerHostId);
      const result = deleteDraftRow(row, {
        surfaceHostId: hostId,
        surfaceClient,
        press,
        ownerClient,
      });
      if (result instanceof Promise) {
        void result.then((outcome) => {
          if (!writePressEnded(press)) finishDelete(outcome);
        });
      } else finishDelete(result);

      function finishDelete(outcome: DraftRowDeleteOutcome): void {
        if (!outcome.deleted) {
          if (outcome.busy === true) {
            toast("This draft is still saving. Delete it once it's done.");
          } else if (row.kind === "chat") {
            toast("Couldn’t verify this draft. It wasn’t deleted.");
          }
          return;
        }
        const undo = outcome.undo;
        recordDelete(undo !== null);
        if (undo === null) return;
        const expiry =
          outcome.expireUndo === undefined
            ? undefined
            : watchUndoExpiry(outcome.expireUndo);
        toast("Deleted", {
          duration: UNDO_TOAST_MS,
          ...(expiry === undefined
            ? {}
            : {
                onAutoClose: expiry.expire,
                onDismiss: expiry.expire,
              }),
          action: {
            label: "Undo",
            onClick: () => {
              // A click that lands before the change has closed the toast.
              if (writePressEnded(press)) {
                expiry?.expire();
                return;
              }
              const undoPress = takeWritePress();
              const finishUndo = (restored: boolean) => {
                if (!restored) {
                  expiry?.expire();
                  toast("Undo skipped. You typed something new here.");
                  return;
                }
                expiry?.release();
                Analytics.getInstance().track(
                  AnalyticsEvent.DraftDeleteUndone,
                  {
                    surface,
                    draft_kind,
                  },
                );
              };
              const restored = undo(undoPress);
              if (restored instanceof Promise) {
                void restored.then((saved) => {
                  if (writePressEnded(undoPress)) expiry?.expire();
                  else finishUndo(saved);
                });
              } else finishUndo(restored);
            },
          },
        });
      }
    },
    [binding, hostId, surfaceClient, surface, takeWritePress, removeFromPool],
  );

  return useMemo(
    () => ({ openRow, copyRow, deleteRow }),
    [openRow, copyRow, deleteRow],
  );
}

function draftKind(row: DraftInventoryRow): AnalyticsDraftKind {
  if (row.kind === "landing") return "start_page";
  return row.kind === "chat" ? "chat" : "new_agent";
}

function draftAge(lastTouchedAt: number): AnalyticsDraftAge {
  const hours = (Date.now() - lastTouchedAt) / 3_600_000;
  if (hours < 1) return "under_1h";
  if (hours < 24) return "1h_24h";
  return hours < 168 ? "1d_7d" : "over_7d";
}

function deleteDraftRow(
  row: DraftInventoryRow,
  context: {
    readonly surfaceHostId: string | null;
    readonly surfaceClient: HostClient<HostRpcRegistry> | null;
    readonly press: WritePress;
    readonly ownerClient: HostClient<HostRpcRegistry> | null;
  },
): DraftRowDeleteOutcome | Promise<DraftRowDeleteOutcome> {
  const { surfaceHostId, surfaceClient, ownerClient } = context;
  if (row.kind === "landing") {
    // Re-read the row: the list is a memoised projection, and the routing
    // below turns on ownership fields that must be the store's current ones.
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === row.id);
    if (draft === undefined) return { deleted: false };
    return deleteLandingDraftRow(draft, surfaceHostId, surfaceClient);
  }
  if (row.kind === "chat") {
    const current = readComposerDraftSnapshot(row);
    if (
      current.content !== row.content ||
      current.lastTouchedAt !== row.lastTouchedAt
    )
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
      ownerClient,
    );
  }
  return deleteNewChatDraftRow(
    { epicId: row.epicId, draftId: row.id, ownerHostId: row.ownerHostId },
    ownerClient,
    context.press,
  );
}
