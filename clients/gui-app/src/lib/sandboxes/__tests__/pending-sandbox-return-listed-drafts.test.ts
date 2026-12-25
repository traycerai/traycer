import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import {
  computerDrafts,
  EMPTY_DOCUMENT,
  mirrorComputer,
  putNewChatDraft,
} from "@/lib/drafts/__tests__/listing-draft-host";
import * as mirror from "@/lib/drafts/draft-mirror-coordinator";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  resumePendingSandboxMessageReturn,
  returnPendingSandboxSend,
} from "@/lib/sandboxes/pending-sandbox-send";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  MESSAGE_CONTENT,
  pendingSend,
  PICKED_SETTINGS,
} from "./pending-send-fixtures";

const HOST_ID = "host-a";

beforeEach(() => {
  localStorage.clear();
  useNewConversationModalStore.getState().resetForTests();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
});

afterEach(() => {
  useNewConversationModalStore.getState().resetForTests();
  usePendingSandboxSendStore.setState({ sends: {} });
  useAuthStore.getState().setSignedOut();
});

it("in a browser, keeps the message beside an empty draft listed last, and deletes the pick's draft", async () => {
  const locks = installFakeWebLocks();
  onTestFinished(() => locks.restore());
  const computer = computerDrafts(HOST_ID, "user-1");
  const first = mirrorComputer(mirror, computer);
  await first.listed;
  mirror.bindNewChatDraftHost("epic-1", HOST_ID);
  usePendingSandboxSendStore.getState().add(pendingSend({ id: "send-1" }));
  const owner = holdPendingSandboxSendOwnership("send-1");
  onTestFinished(owner.release);
  expect(await owner.ready).toBe(true);
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  useNewConversationModalStore.getState().setSettings("epic-1", picked);
  await first.session.flush(null);
  const box = () =>
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
  const pickId = box()?.draftId;
  expect([...computer.rows.keys()]).toEqual([pickId]);

  returnPendingSandboxSend("send-1");
  await resumePendingSandboxMessageReturn("send-1");
  await first.session.flush(null);

  const messageId = box()?.draftId;
  expect(messageId).not.toBe(pickId);
  expect(computer.deletes).toEqual([pickId]);
  expect([...computer.rows.keys()]).toEqual([messageId]);

  first.release();
  putNewChatDraft(computer, {
    draftId: "empty-other",
    epicId: "epic-1",
    content: EMPTY_DOCUMENT,
    revision: 1,
  });
  await mirrorComputer(mirror, computer).listed;

  expect(box()).toMatchObject({
    draftId: messageId,
    content: MESSAGE_CONTENT,
    settings: picked,
  });
});

const OTHER_TEXT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "from elsewhere" }] },
  ],
};

it.each([
  {
    listed: "an empty document of its own draft empties it",
    sameDraft: true,
    content: EMPTY_DOCUMENT,
  },
  {
    listed: "another draft with text fills it",
    sameDraft: false,
    content: OTHER_TEXT,
  },
])("in a clean box, $listed", async ({ sameDraft, content }) => {
  const computer = computerDrafts(HOST_ID, "user-1");
  const first = mirrorComputer(mirror, computer);
  await first.listed;
  mirror.bindNewChatDraftHost("epic-1", HOST_ID);
  useNewConversationModalStore.getState().setContent("epic-1", MESSAGE_CONTENT);
  await first.session.flush(null);
  const box = () =>
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
  const own = box()?.draftId;
  if (own === null || own === undefined) throw new Error("expected a draft");
  first.release();
  const draftId = sameDraft ? own : "other-draft";
  if (!sameDraft) computer.rows.delete(own);
  putNewChatDraft(computer, {
    draftId,
    epicId: "epic-1",
    content,
    revision: 2,
  });

  await mirrorComputer(mirror, computer).listed;

  expect(box()?.draftId).toBe(draftId);
  expect(box()?.content).toEqual(content);
});
