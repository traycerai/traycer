import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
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
import {
  openLandingDraft,
  restoreLandingDraftForOpen,
} from "@/lib/drafts/open-landing-draft";
import {
  deletePoolDraft,
  invalidatePoolDraft,
  readPoolDraft,
  samePoolDraftIdentity,
  type PoolDraftOpen,
} from "@/lib/drafts/pool-drafts";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  draftInventoryAccount,
  type DraftInventory,
} from "./use-draft-inventory";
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
  ) => Promise<boolean> | undefined;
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
      const servingHostId = landing?.ownerHostId ?? row.ownerHostId ?? hostId;
      const client =
        servingHostId === null
          ? null
          : resolveNamedHostClient(binding, servingHostId);
      const outcome = deleteDraftRow(row, servingHostId, client);
      if (!outcome.deleted) return undefined;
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
        return outcome.computerAcknowledged;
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
      return outcome.computerAcknowledged;
    },
    [binding, hostId, surface],
  );

  return useMemo(
    () => ({ openRow, copyRow, deleteRow }),
    [openRow, copyRow, deleteRow],
  );
}

type OrdinaryDraftOpen = Extract<PoolDraftOpen, { kind: "ordinary" }>;

interface DraftOpenCallbacks {
  readonly beforeNavigate: () => void;
  readonly showDetail: ((opened: OrdinaryDraftOpen) => void) | null;
}

export function useDraftSurfaceActions(
  hostId: string | null,
  surface: AnalyticsDraftSurface,
  shown: boolean,
  inventory: DraftInventory,
) {
  const account = useAuthStore(draftInventoryAccount);
  const actions = useDraftInventoryActions(hostId, surface);
  const { readCurrentRow, refresh } = inventory;
  const opening = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => opening.current?.abort(), [account, shown]);

  const openRow = useCallback(
    (
      seen: DraftInventoryRow,
      input: AnalyticsDraftInput,
      usedSearch: boolean,
      { beforeNavigate, showDetail }: DraftOpenCallbacks,
    ) => {
      opening.current?.abort();
      const current = readCurrentRow(seen);
      if (current === null) return;
      const { row, pool } = current;
      if (pool === null) {
        void refresh();
        beforeNavigate();
        actions.openRow(row, input, usedSearch);
        return;
      }

      const request = new AbortController();
      opening.current = request;
      const stillCurrent = () => {
        if (request.signal.aborted) return false;
        const latest = readCurrentRow(row)?.pool;
        return (
          latest !== null &&
          latest !== undefined &&
          samePoolDraftIdentity(latest.identity, pool.identity)
        );
      };
      void (async () => {
        const opened = await readPoolDraft(pool.identity, request.signal);
        if (!stillCurrent()) return;
        if (opened === null) {
          toast.error("Could not open draft");
          return;
        }
        if (!samePoolDraftIdentity(opened.row.identity, pool.identity)) return;
        if (opened.kind === "whole") {
          if (!restoreLandingDraftForOpen(opened)) {
            toast.error("Could not open draft");
            return;
          }
          void refresh();
          beforeNavigate();
          actions.openRow(row, input, usedSearch);
        } else if (showDetail !== null && opened.row.row.kind === "chat") {
          recordDraftOpened(row, input, surface, usedSearch);
          showDetail(opened);
          void refresh();
        }
      })()
        .catch(() => {
          if (stillCurrent()) toast.error("Could not open draft");
        })
        .finally(() => {
          if (opening.current === request) opening.current = null;
        });
    },
    [actions, readCurrentRow, refresh, surface],
  );

  const copyRow = useCallback(
    (seen: DraftInventoryRow, input: AnalyticsDraftInput) => {
      const current = readCurrentRow(seen);
      if (current === null) return;
      actions.copyRow(current.row, input);
      void refresh();
    },
    [actions, readCurrentRow, refresh],
  );

  const deleteRow = useCallback(
    (seen: DraftInventoryRow, input: AnalyticsDraftInput) => {
      const current = readCurrentRow(seen);
      if (current === null) return;
      opening.current?.abort();
      const { row, pool, poolDuplicate } = current;
      if (pool === null) {
        const context = useAuthStore.getState().contextMetadata;
        const acknowledgement = actions.deleteRow(row, input);
        if (acknowledgement === undefined) {
          void refresh();
          return;
        }
        void acknowledgement.then((acknowledged) => {
          if (
            !acknowledged ||
            useAuthStore.getState().contextMetadata !== context ||
            draftInventoryAccount(useAuthStore.getState()) !== account
          )
            return;
          if (poolDuplicate !== undefined)
            invalidatePoolDraft(poolDuplicate.identity);
          void refresh();
        });
        return;
      }
      void deletePoolDraft(pool).then((deleted) => {
        if (
          !deleted ||
          draftInventoryAccount(useAuthStore.getState()) !== account
        )
          return;
        Analytics.getInstance().track(AnalyticsEvent.DraftDeleted, {
          surface,
          draft_kind: draftKind(row),
          input,
          undo_offered: false,
          draft_age: draftAge(row.lastTouchedAt),
        });
        toast("Deleted");
      });
    },
    [account, actions, readCurrentRow, refresh, surface],
  );

  return { openRow, copyRow, deleteRow, copyContent: actions.copyRow };
}

function recordDraftOpened(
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
