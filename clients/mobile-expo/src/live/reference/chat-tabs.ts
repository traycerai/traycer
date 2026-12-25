/** The phone has no canvas tabs: opening a chat asks its computer directly. */
const nobody = (): null => null;
const nothing = (): undefined => undefined;

export const resolveCurrentChatOwnerHostId = nobody;
export const resolveMovedChatOwnerHostId = nobody;
export const findCachedCloudChatRowForHost = nobody;
export const unseenTransferDeltaRefetchKey = nobody;
export const setMovedChatSessionHooks = nothing;
export const evictMovedChatNotVisibleSessions = nothing;
export const replaceMovedChatTabsInEpic = nothing;
export const dedupeStaleMovedChatBeforeOpen = nothing;
export const patchCachedCloudChatOwnerHost = nothing;
export const relocateMovedChatsInCanvas = nothing;
export const readCachedCloudChatsForTask = (): readonly never[] => [];
export const matchesCloudChatTaskQueryKey = (): boolean => false;
export const isConcreteChatHostId = (hostId: string | null): boolean =>
  hostId !== null && hostId !== "";
