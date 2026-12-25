import { openTarget } from "../../../shell/targets";

/** Leaves Settings for a chat a page names, in place of a tab beside it. */
export function openChatSearchResult(
  _navigate: unknown,
  target: { readonly epicId: string; readonly chatId: string },
): void {
  openTarget({
    kind: "chat",
    taskId: target.epicId,
    title: null,
    chatId: target.chatId,
    focus: null,
  });
}
