import { useStore } from "zustand";
import { useRegisterSetupTerminalTabsFromBinding } from "@/hooks/worktree/use-register-setup-terminal-tabs-from-binding";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

/** Register setup terminals once per view and session from chat.subscribe. */
export function useSetupTerminalTabRegisterDriver(options: {
  handle: ChatSessionStoreHandle;
  viewTabId: string;
  owningTileInstanceId: string;
}): void {
  const { handle, viewTabId, owningTileInstanceId } = options;
  const binding = useStore(handle.store, (state) => state.worktreeBinding);
  useRegisterSetupTerminalTabsFromBinding({
    binding,
    viewTabId,
    owningTileInstanceId,
  });
}
