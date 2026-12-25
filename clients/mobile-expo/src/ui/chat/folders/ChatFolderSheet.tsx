import { useEffect } from "react";
import type { Navigator } from "../../shell/navigator";
import { useNavigator } from "../../shell/navigator";
import { FolderSheet } from "../../create/workspace/FolderSheet";
import { useLendFolders } from "../../create/workspace/folders";
import { useChatState } from "../segments/cards/session";
import { useBoundFolders } from "./bound";
import { type FolderPlace, useFolderState } from "./state";

/** Opens the chat's folders, where each one runs, and on which branch. */
export function openChatFolders(
  navigator: Navigator,
  place: FolderPlace,
  computerName: string,
) {
  navigator.present({
    title: "Folder and branch",
    detents: "half",
    render: () => <ChatFolderSheet place={place} computerName={computerName} />,
  });
}

function ChatFolderSheet({
  place,
  computerName,
}: {
  place: FolderPlace;
  computerName: string;
}) {
  const navigator = useNavigator();
  const state = useFolderState(place);
  useLendFolders(useBoundFolders(place, state, computerName, navigator));
  const { session, edit } = place;
  // A queued message that has started, or a chat that closed, takes no pick.
  const ended = useChatState(
    session,
    (s) =>
      edit !== null &&
      !s.queue.items.some((item) => item.queueItemId === edit.queueItemId),
    false,
  );
  const over = state.closed || ended;
  useEffect(() => {
    if (over) navigator.dismissAll();
  }, [over, navigator]);
  return <FolderSheet />;
}
