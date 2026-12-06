import { create } from "zustand";

/**
 * How long a request waits for the chat's message box to take it. Past this
 * the box drops it, so a box that mounts late (its host was unreachable)
 * never opens a folder picker nobody just asked for.
 */
const REQUEST_LIFETIME_MS = 10_000;

/**
 * Chats asked from outside their message box to run its Add folder, by chat
 * id, with when they were asked. The box runs the request itself, so a folder
 * added this way is bound and defaulted exactly as one added from the box.
 */
interface AddFolderRequestState {
  readonly askedAtByChatId: Readonly<Record<string, number>>;
}

const useAddFolderRequestStore = create<AddFolderRequestState>()(() => ({
  askedAtByChatId: {},
}));

export function requestAddFolder(chatId: string, now: number): void {
  useAddFolderRequestStore.setState((state) => ({
    askedAtByChatId: { ...state.askedAtByChatId, [chatId]: now },
  }));
}

export function useAddFolderRequested(chatId: string): boolean {
  return useAddFolderRequestStore((state) =>
    Object.hasOwn(state.askedAtByChatId, chatId),
  );
}

/**
 * Clears the chat's request, and answers whether it was asked recently
 * enough to run now.
 */
export function takeAddFolderRequest(chatId: string, now: number): boolean {
  const { askedAtByChatId } = useAddFolderRequestStore.getState();
  if (!Object.hasOwn(askedAtByChatId, chatId)) return false;
  const askedAt = askedAtByChatId[chatId];
  const next = { ...askedAtByChatId };
  delete next[chatId];
  useAddFolderRequestStore.setState({ askedAtByChatId: next });
  return now - askedAt <= REQUEST_LIFETIME_MS;
}
