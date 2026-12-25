/**
 * Whether a task's chat list reads its unarchived rows only from a host that
 * negotiated `epic.listChatRecords@1.17` (`useEpicSyncChatRecords`).
 *
 * Off until the host answers that read complete, and until every surface that
 * needs archived chats reads them on its own (the archive browser, activity,
 * search). With it off every task reads its whole list, as before `@1.17`, and
 * title searches are matched over that list instead of asked of the host
 * (`servesChatTitleSearch`).
 */
export const UNARCHIVED_FIRST_LIST_ENABLED: boolean = false;
