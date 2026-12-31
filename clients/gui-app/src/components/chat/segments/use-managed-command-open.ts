import { chatFindBackgroundCommandUnitId } from "@/components/chat/chat-find";
import {
  useCardFind,
  useOpenedByFind,
} from "@/stores/chats/chat-find-force-store-context";
import {
  scopedChatOpenId,
  useChatOpenStoreScope,
} from "@/stores/chats/open-store-scope";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";

/** Whether a background command's card is open; a match in its command opens it. */
export function useManagedCommandOpen(
  id: string,
): readonly [boolean, (open: boolean) => void] {
  const scope = useChatOpenStoreScope();
  const chosenOpen = useToolOpenStore((state) =>
    state.openIds.has(scopedChatOpenId(scope, id)),
  );
  const setToolOpen = useToolOpenStore((state) => state.setOpen);
  return useOpenedByFind(useCardFind(chatFindBackgroundCommandUnitId(id)), [
    chosenOpen,
    (next) => setToolOpen(scope, id, next),
  ]);
}
