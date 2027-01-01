import { create } from "zustand";

export interface ChatUsageDialogTarget {
  readonly hostId: string;
  readonly chatId: string;
  readonly chatTitle: string;
  /** Task holding the chat, so the dialog can resolve its mark and noun outside `EpicSessionContext`. */
  readonly epicId?: string | null;
  /** Published-copy owner when opened from a teammate's read-only tab; `null` for live chats. */
  readonly ownerUserId?: string | null;
  /** Workers counted in the figure that opened the dialog, which it leaves out. */
  readonly workersLeftOut?: number;
}

interface ChatUsageDialogState {
  /** Null while closed. */
  readonly target: ChatUsageDialogTarget | null;
  readonly open: (target: ChatUsageDialogTarget) => void;
  readonly close: () => void;
}

/**
 * The tab strip and dialog live in separate subtrees. Share the target
 * globally and name its host explicitly because the menu is outside the
 * tab's provider and the chat can belong to an inactive host.
 */
export const useChatUsageDialogStore = create<ChatUsageDialogState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));
