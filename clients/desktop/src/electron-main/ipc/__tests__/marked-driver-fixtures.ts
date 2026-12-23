import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

/** A confirmed marked send, its handoff stage and the claim the renderer builds for it. */
export const id = "send-1";
export const accountId = "user-1";
export const source = {
  draftId: "draft-1",
  windowId: "window-1",
  ownershipEpoch: null,
  clearRevision: 4,
};
export const pending = pendingSend({
  id,
  userId: accountId,
  epicId: "epic-1",
  dispatch: null,
  landingSource: source,
});
export const stage = {
  userId: accountId,
  sendTaken: true,
  ownerId: null,
  phase: "handoff",
  clientRequestId: "create-1",
  createdHostId: "host-1",
  createdSandboxId: "sandbox-1",
  failure: null,
  target: {
    kind: "existing",
    hostId: "host-1",
    sandboxId: "sandbox-1",
    name: "sandbox",
    configuration: { kind: "personal" },
    verb: "resume",
  },
};
// Fixed wire IDs for send-1 keep the fixture independent of the producer.
const chatId = "d703fcad-9320-5a70-8a4f-948b44843d3e";
export const dispatch = {
  status: "sending",
  input: {
    epicId: "epic-1",
    hostId: "host-1",
    parentId: null,
    title: "",
    chatId,
    workspaceMode: "folderless",
    worktreeIntent: null,
    settings: PICKED_SETTINGS,
    initialMessage: {
      messageId: "6f7fd8c5-1c76-578c-951b-b19a42f64c5a",
      clientActionId: "1ae08176-149a-5b60-be9e-84c69c450db9",
      content: MESSAGE_CONTENT,
      sender: { type: "user", userId: accountId },
      settings: PICKED_SETTINGS,
      accountContext: { type: "PERSONAL" },
      sentFromHostId: null,
    },
  },
  delivery: {
    chatId,
    hostId: "host-1",
    sandboxId: "sandbox-1",
    readySeconds: 1,
  },
};
