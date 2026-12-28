/**
 * Docs: see ../../SETTINGS.md (Permissions ▸ Rules).
 * Update that file whenever this settings surface changes.
 */
import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";
import {
  joinAutoPolicySections,
  type PendingRuleDraft,
} from "@/components/settings/panels/auto-policy-document";
import type { RulesEditorState } from "@/components/settings/panels/permissions/rules-tab";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { SettingsRuleDraft } from "@/stores/tabs/system-overlay-types";

/**
 * The Rules edit as Settings holds it across remounts of the editor: the
 * editor's last committed state, and the drafts handed to Rules that it has
 * not taken yet. `viewerId` is the account it belongs to; `""` until one is
 * known. `appliedIntentId` is the last open intent whose draft was queued, so
 * the same card's draft is never queued twice.
 */
export interface RulesEdit {
  readonly viewerId: string;
  readonly snapshot: RulesEditorState | null;
  readonly nextDraftId: number;
  readonly drafts: ReadonlyArray<PendingRuleDraft>;
  readonly appliedIntentId: number | null;
}

/**
 * The Rules edit, and the ways it changes: a draft handed to Rules (by the
 * page, or by an open intent), the editor taking drafts, and the editor
 * committing a state.
 */
export interface RulesEditHandle {
  readonly edit: RulesEdit;
  readonly enqueueDraft: (draft: SettingsRuleDraft) => void;
  /**
   * Queues an open intent's draft, once per intent id: a page that remounts,
   * or an effect that runs twice, before the intent is acknowledged hands the
   * same one again.
   */
  readonly enqueueIntentDraft: (
    intentId: number,
    draft: SettingsRuleDraft,
  ) => void;
  readonly onDraftsConsumed: (throughId: number) => void;
  readonly onSnapshot: (editor: RulesEditorState) => void;
}

export interface RulesEditStoreState {
  readonly edit: RulesEdit;
  /**
   * The phone's Settings page is becoming the modal on a widened window
   * (`useSystemPageBecomesModal`). While set, Settings reading as closed is
   * the gap between the page going and the modal arriving, not a close.
   */
  readonly handoffPending: boolean;
}

export function editorIsDirty(editor: RulesEditorState): boolean {
  return (
    joinAutoPolicySections(editor.sections) !==
    joinAutoPolicySections(editor.baseline)
  );
}

export function useUnsavedRules(): boolean {
  return useRulesEditStore(
    ({ edit: { snapshot } }) => snapshot !== null && editorIsDirty(snapshot),
  );
}

const EMPTY_EDIT: RulesEdit = {
  viewerId: "",
  snapshot: null,
  nextDraftId: 1,
  drafts: [],
  appliedIntentId: null,
};

/**
 * The Rules edit of THIS window's Settings, whichever way Settings is shown.
 *
 * Settings is one instance per window - the modal on a wide window, the
 * phone's Settings page on a narrow one, never both. No component lives as
 * long as that instance does. The modal's content remounts when its modality
 * changes (the theme editor releases it), widening the window replaces the
 * page with the modal, and a hidden Settings page is unmounted by the strip's
 * MRU window and rebuilt from the tabs store (`durableState: reconstruct`). So the edit lives here, and only an actual close resets it
 * (`useRulesEditLifetime`), with Discard and a switch of account.
 *
 * Module-private: Settings reads it through `useRulesEdit`, and nothing
 * outside Settings reads it at all. Not persisted - a reload is a close.
 */
const useRulesEditStore = create<RulesEditStoreState>(() => ({
  edit: EMPTY_EDIT,
  handoffPending: false,
}));

/**
 * Another account's edit is not this one's to keep. An id arriving where none
 * was known is the same viewer resolving, and keeps the edit; an id going away
 * (signing out) records nothing, so the next account is compared against the
 * last one known.
 */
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

/** Every write goes through the viewer partition first. */
function writeEdit(
  viewerId: string,
  change: (edit: RulesEdit) => RulesEdit,
): void {
  useRulesEditStore.setState((state) => {
    const next = change(editForViewer(state.edit, viewerId));
    return next === state.edit ? state : { edit: next };
  });
}

/** The Rules edit of this window's Settings, for the Permissions page. */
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

/**
 * Marks a hand-over: the phone's Settings page is about to go so the modal can
 * open on a widened window with the same edit, or the modal is about to go so
 * the tab the person asked for ("Open as a tab") can open with it. Called
 * while the surface that is leaving is still mounted.
 */
export function beginRulesEditHandoff(): void {
  useRulesEditStore.setState({ handoffPending: true });
}

/**
 * Ends a hand-over whose tab was refused: the modal stays open with the edit,
 * so its later close is a close again.
 */
export function cancelRulesEditHandoff(): void {
  useRulesEditStore.setState({ handoffPending: false });
}

/**
 * Ends a hand-over whose modal never opened (the window narrowed, the gate
 * closed or the app unmounted while the page was stepping back): the page is
 * gone, so its edit goes too, as a close would.
 */
export function abandonRulesEditHandoff(): void {
  if (!useRulesEditStore.getState().handoffPending) return;
  useRulesEditStore.setState({ edit: EMPTY_EDIT, handoffPending: false });
}

/**
 * Ties the edit to the life of this window's Settings: reset on the
 * transition from open to closed, and never while the page is handing over
 * to the modal. Mounted once, in `SystemTabModalHost`, which WRITES the store
 * and reads nothing from it.
 *
 * `settingsOpen` is "the modal shows Settings, or the Settings page exists";
 * `settingsTabOpen` is the second half alone. The handoff ends when Settings
 * next reads as open, which is when the modal arrives.
 */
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
    // A hand-over in flight: the page has gone and the modal has not arrived.
    if (useRulesEditStore.getState().handoffPending) return;
    useRulesEditStore.setState({ edit: EMPTY_EDIT });
  }, [settingsOpen]);
}

/** Whether Settings is between its page and its modal, and so reads as closed. */
export function useSettingsHandingOver(): boolean {
  return useRulesEditStore((state) => state.handoffPending);
}

/** Test-only: an empty edit, no handoff. */
export function resetRulesEditForTests(): void {
  useRulesEditStore.setState({ edit: EMPTY_EDIT, handoffPending: false });
}

/** Test-only: what the store holds, unpartitioned. */
export function readRulesEditForTests(): RulesEditStoreState {
  return useRulesEditStore.getState();
}
