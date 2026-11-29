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
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import {
  deleteComposerDraftRow,
  deleteLandingDraftRow,
  deleteNewChatDraftRow,
  openChatDraftRow,
  openNewChatDraftRow,
  type DraftRowDeleteOutcome,
} from "@/lib/drafts/draft-inventory-actions";
import { cloudDraftServingHostId } from "@/lib/drafts/draft-mirror-coordinator";
import { deleteWholeLandingDraft } from "@/lib/drafts/whole-landing-draft-mirror";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

/** How long the Undo action stays on screen. */
const UNDO_TOAST_MS = 6000;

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

/** Resolves the named peer of a row at the moment its action is taken. */
export function useDraftInventoryActions(
  hostId: string | null,
  surface: AnalyticsDraftSurface,
): DraftInventoryActions {
  const navigate = useNavigate();
  const binding = useHostBinding();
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
      recordDraftOpened(row, input, surface, usedSearch);
      if (row.kind === "landing") {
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
      const landing =
        row.kind === "landing"
          ? useLandingDraftStore
              .getState()
              .drafts.find((draft) => draft.id === row.id)
          : undefined;
      if (landing?.wholeDraftAnnotations !== undefined) {
        void deleteWholeLandingDraft(row.id).then((deleted) => {
          if (!deleted) return;
          Analytics.getInstance().track(AnalyticsEvent.DraftDeleted, {
            surface,
            draft_kind: "start_page",
            input,
            undo_offered: false,
            draft_age: draftAge(row.lastTouchedAt),
          });
          toast("Deleted");
        });
        return;
      }
      const ownerHostId = landing?.ownerHostId ?? row.ownerHostId;
      const servingHostId =
        (row.foreign ? cloudDraftServingHostId(row.id, ownerHostId) : null) ??
        ownerHostId ??
        hostId;
      const client =
        servingHostId === null
          ? null
          : resolveNamedHostClient(binding, servingHostId);
      const outcome = deleteDraftRow(row, servingHostId, client);
      if (!outcome.deleted) return;
      const undo = outcome.undo;
      const draft_kind = draftKind(row);
      Analytics.getInstance().track(AnalyticsEvent.DraftDeleted, {
        surface,
        draft_kind,
        input,
        undo_offered: undo !== null,
        draft_age: draftAge(row.lastTouchedAt),
      });
      if (undo === null) {
        toast("Deleted");
        return;
      }
      toast("Deleted", {
        duration: UNDO_TOAST_MS,
        action: {
          label: "Undo",
          onClick: () => {
            if (!undo()) {
              toast("Undo skipped. You typed something new here.");
              return;
            }
            Analytics.getInstance().track(AnalyticsEvent.DraftDeleteUndone, {
              surface,
              draft_kind,
            });
          },
        },
      });
    },
    [binding, hostId, surface],
  );

  return useMemo(
    () => ({ openRow, copyRow, deleteRow }),
    [openRow, copyRow, deleteRow],
  );
}

export function recordDraftOpened(
  row: DraftInventoryRow,
  input: AnalyticsDraftInput,
  surface: AnalyticsDraftSurface,
  usedSearch: boolean,
): void {
  Analytics.getInstance().track(AnalyticsEvent.DraftOpened, {
    surface,
    draft_kind: draftKind(row),
    input,
    already_open: row.open,
    draft_age: draftAge(row.lastTouchedAt),
    used_search: usedSearch,
  });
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
  servingHostId: string | null,
  client: HostClient<HostRpcRegistry> | null,
): DraftRowDeleteOutcome {
  if (row.kind === "landing") {
    // Re-read the row: the list is a memoised projection, and the routing
    // below turns on ownership fields that must be the store's current ones.
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === row.id);
    if (draft === undefined) return { deleted: false };
    return deleteLandingDraftRow(draft, servingHostId, client);
  }
  if (row.kind === "chat") {
    return deleteComposerDraftRow(
      {
        chatId: row.chatId,
        draftId: row.id,
        ownerHostId: row.ownerHostId,
        foreign: row.foreign,
        servingHostId,
      },
      client,
    );
  }
  return deleteNewChatDraftRow(
    { epicId: row.epicId, draftId: row.id, ownerHostId: row.ownerHostId },
    client,
  );
}
