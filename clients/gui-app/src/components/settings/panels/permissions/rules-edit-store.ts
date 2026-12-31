/**
 * Docs: see ../../SETTINGS.md (Permissions ▸ Rules).
 * Update that file whenever this settings surface changes.
 */
import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";
import type { PendingRuleDraft } from "@/components/settings/panels/auto-policy-document";
import type { RulesEditorState } from "@/components/settings/panels/permissions/rules-tab";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { SettingsRuleDraft } from "@/stores/tabs/system-overlay-types";

// Keep the last committed editor snapshot and unconsumed drafts across
// remounts. An empty viewer ID means the account is still unknown.
export interface RulesEdit {
  readonly viewerId: string;
  readonly snapshot: RulesEditorState | null;
  readonly nextDraftId: number;
  readonly drafts: ReadonlyArray<PendingRuleDraft>;
  readonly appliedIntentId: number | null;
}

export interface RulesEditHandle {
  readonly edit: RulesEdit;
  readonly enqueueDraft: (draft: SettingsRuleDraft) => void;
  // A remount or repeated effect can deliver the same unacknowledged
  // intent again. Queue its draft once.
  readonly enqueueIntentDraft: (
    intentId: number,
    draft: SettingsRuleDraft,
  ) => void;
  readonly onDraftsConsumed: (throughId: number) => void;
  readonly onSnapshot: (editor: RulesEditorState) => void;
}

export interface RulesEditStoreState {
  readonly edit: RulesEdit;
  // A gap between Settings surfaces during a handoff is not a close.
  readonly handoffPending: boolean;
}

const EMPTY_EDIT: RulesEdit = {
  viewerId: "",
  snapshot: null,
  nextDraftId: 1,
  drafts: [],
  appliedIntentId: null,
};

// Keep one private edit per window. Settings can outlive every editor
// mount when modality changes, the window widens or a hidden tab is
// rebuilt. Reset on a real close, discard or account switch. The store
// is in memory, so reloading closes the edit too.
const useRulesEditStore = create<RulesEditStoreState>(() => ({
  edit: EMPTY_EDIT,
  handoffPending: false,
}));

// An initial account lookup keeps the edit. During sign-out keep the
// last known ID so a different returning account cannot inherit it.
function editForViewer(edit: RulesEdit, viewerId: string): RulesEdit {
  if (viewerId === "" || edit.viewerId === viewerId) return edit;
  if (edit.viewerId === "") return { ...edit, viewerId };
  return { ...edit, viewerId, snapshot: null, drafts: [] };
}

function editWithDraft(edit: RulesEdit, draft: SettingsRuleDraft): RulesEdit {
  return {
    ...edit,
    nextDraftId: edit.nextDraftId + 1,
    drafts: [...edit.drafts, { id: edit.nextDraftId, draft }],
  };
}

function writeEdit(
  viewerId: string,
  change: (edit: RulesEdit) => RulesEdit,
): void {
  useRulesEditStore.setState((state) => {
    const next = change(editForViewer(state.edit, viewerId));
    return next === state.edit ? state : { edit: next };
  });
}

export function useRulesEdit(): RulesEditHandle {
  const viewerId = useCloudChatViewerId();
  const stored = useRulesEditStore((state) => state.edit);
  // The partition on READ, so no frame shows one account another's edit...
  const edit = useMemo(
    () => editForViewer(stored, viewerId),
    [stored, viewerId],
  );
  // ...and written back, so the drop is permanent: switching back to the
  // first account does not bring its edit back.
  useEffect(() => {
    if (edit !== stored) writeEdit(viewerId, (current) => current);
  }, [edit, stored, viewerId]);
  const enqueueDraft = useCallback(
    (draft: SettingsRuleDraft): void => {
      writeEdit(viewerId, (current) => editWithDraft(current, draft));
    },
    [viewerId],
  );
  const enqueueIntentDraft = useCallback(
    (intentId: number, draft: SettingsRuleDraft): void => {
      writeEdit(viewerId, (current) =>
        current.appliedIntentId === intentId
          ? current
          : { ...editWithDraft(current, draft), appliedIntentId: intentId },
      );
    },
    [viewerId],
  );
  const onDraftsConsumed = useCallback(
    (throughId: number): void => {
      writeEdit(viewerId, (current) =>
        current.drafts.every((entry) => entry.id > throughId)
          ? current
          : {
              ...current,
              drafts: current.drafts.filter((entry) => entry.id > throughId),
            },
      );
    },
    [viewerId],
  );
  const onSnapshot = useCallback(
    (editor: RulesEditorState): void => {
      writeEdit(viewerId, (current) =>
        current.snapshot === editor
          ? current
          : { ...current, snapshot: editor },
      );
    },
    [viewerId],
  );
  return useMemo(
    () => ({
      edit,
      enqueueDraft,
      enqueueIntentDraft,
      onDraftsConsumed,
      onSnapshot,
    }),
    [edit, enqueueDraft, enqueueIntentDraft, onDraftsConsumed, onSnapshot],
  );
}

// Call before unmounting the page on widening or replacing the modal
// with a tab. Preserve the edit across the gap.
export function beginRulesEditHandoff(): void {
  useRulesEditStore.setState({ handoffPending: true });
}

// A refused tab leaves the modal open. Keep its edit until a real close.
export function cancelRulesEditHandoff(): void {
  useRulesEditStore.setState({ handoffPending: false });
}

// If the page closed and no modal took over, discard the abandoned edit.
export function abandonRulesEditHandoff(): void {
  if (!useRulesEditStore.getState().handoffPending) return;
  useRulesEditStore.setState({ edit: EMPTY_EDIT, handoffPending: false });
}

// SystemTabModalHost tracks Settings across surfaces. Either an open
// modal or a Settings tab ends the handoff. Ignore the gap until a
// surface arrives or the handoff is abandoned.
export function useRulesEditLifetime(
  settingsOpen: boolean,
  settingsTabOpen: boolean,
): void {
  useEffect(() => {
    if (!settingsOpen && !settingsTabOpen) return;
    if (useRulesEditStore.getState().handoffPending) {
      useRulesEditStore.setState({ handoffPending: false });
    }
  }, [settingsOpen, settingsTabOpen]);
  useEffect(() => {
    if (settingsOpen) return;
    if (useRulesEditStore.getState().handoffPending) return;
    useRulesEditStore.setState({ edit: EMPTY_EDIT });
  }, [settingsOpen]);
}

/** Whether Settings is between its page and its modal, and so reads as closed. */
export function useSettingsHandingOver(): boolean {
  return useRulesEditStore((state) => state.handoffPending);
}

export function resetRulesEditForTests(): void {
  useRulesEditStore.setState({ edit: EMPTY_EDIT, handoffPending: false });
}

/** Test-only: what the store holds, unpartitioned. */
export function readRulesEditForTests(): RulesEditStoreState {
  return useRulesEditStore.getState();
}
