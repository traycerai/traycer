import { useMemo, type ReactNode } from "react";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicStore } from "@/hooks/use-epic-store";

/** Asks for the menus of the person's own bots what their computers can do. */
export function AskWhatBotsCanChange(props: {
  readonly epicId: string;
}): ReactNode {
  const { epicId } = props;
  const chats = useEpicStore((state) => state.chats);
  const isAssistants = useIsAssistantTask(epicId);
  const hostIds = useMemo(() => {
    const ofBots = chats.allIds.flatMap((id) => {
      const { chatKind, ownedByViewer, archivedAt, hostId } = chats.byId[id];
      const isOwnBot =
        chatKind === "bot" && ownedByViewer && archivedAt === null;
      return isOwnBot && hostId !== null ? [hostId] : [];
    });
    return [...new Set(ofBots)];
  }, [chats]);
  // The assistant's own bot stays one.
  return isAssistants ? null : (
    <AskWhatCanChange epicId={epicId} hostIds={hostIds} />
  );
}
