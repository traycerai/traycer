/**
 * What `task-drag-mention.tsx` exposes on the page for the specs that drive it
 * (`task-drag-mention` and `task-drag-mention-restored`).
 */
export interface ChipSummary {
  readonly contextType: string;
  readonly key: string;
  readonly label: string;
}

export type OtherBotPatch = Partial<{
  readonly ownedByViewer: boolean;
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly title: string;
  readonly chatKind: "bot" | "thread" | "agent" | null;
}>;

export interface TaskDragProbe {
  readonly ready: true;
  /** The chat ids mentioned in any draft. */
  readonly mentions: () => ReadonlyArray<string>;
  /** Every chip in every draft. */
  readonly chips: () => ReadonlyArray<ChipSummary>;
  /** The chips in one chat's own draft. */
  readonly chipsOf: (chatId: string) => ReadonlyArray<ChipSummary>;
  readonly storedDraft: (chatId: string) => Promise<string | null>;
  /** The text of the editor a tab's record holds, live or restored. */
  readonly editorText: (tileInstanceId: string) => string;
  /** How many images and files a chat's saved draft holds. */
  readonly attachmentsOf: (chatId: string) => number;
  /** Closes Build runner's tab and opens it again: its editor mounts afresh. */
  readonly remountRunner: () => Promise<void>;
  /** Lets Build runner's pending restore settle as writable (the split page). */
  readonly confirmRestore: () => void;
  /** The tile the keyboard focus is in. */
  readonly focusedTile: () => string | null;
  /** Brings a chat's tab to the front of the pane that holds both. */
  readonly select: (chatId: string) => void;
  /** The canvas's panes, left to right, as the names of their tabs. */
  readonly panes: () => ReadonlyArray<ReadonlyArray<string>>;
  /** Patches Build runner's chat record in the task store; `reset` restores it. */
  readonly patchOtherBot: (patch: OtherBotPatch) => void;
  /** Marks the thread set aside and shows All threads; `reset` restores it. */
  readonly setThreadSetAside: (setAside: boolean) => void;
  /** The open report-issue dialog's context code, or `null` if closed. */
  readonly reportIssueCode: () => string | null;
  readonly dragging: () => boolean;
  readonly courierSkin: () => boolean;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __taskDragProbe?: TaskDragProbe;
  }
}
