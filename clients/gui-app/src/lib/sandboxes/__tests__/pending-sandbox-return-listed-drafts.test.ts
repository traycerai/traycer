import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { sandboxHostEntryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { pickNewBotHost } from "@/lib/composer/new-bot-pick";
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
  returnPendingSandboxSendToSandbox,
} from "@/lib/sandboxes/pending-sandbox-send";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import type { ReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { emptyLandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import {
  surfaceHostKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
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
  useSurfaceHostSelectionStore.getState().resetForTests();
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

const HELD_SANDBOX = "sbx-held";
const HOLD_MARK = surfaceHostKey("in-use", "draft:epic-1");
const DESTINATION: ReturnedSandbox = {
  target: {
    kind: "existing",
    hostId: "sbx-sent",
    sandboxId: "sbx-sent-id",
    name: "box",
    configuration: { kind: "personal" },
    verb: "resume",
  },
  clientRequestId: null,
};
const HELD = { hostId: HELD_SANDBOX, chosenBy: "hold" } as const;

const boxNow = () =>
  useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];

function hold(): void {
  const drafts = useNewConversationModalStore.getState();
  drafts.setSettings("epic-1", PICKED_SETTINGS);
  drafts.setPlacedHost("epic-1", HELD);
}

function setFoldersAside(): void {
  const drafts = useNewConversationModalStore.getState();
  drafts.addResolvedFolders("epic-1", emptyLandingDraftWorkspaceSnapshot(), [
    {
      path: "/set/aside",
      name: "aside",
      repoIdentifier: null,
      hostId: HOST_ID,
    },
  ]);
  drafts.keepWorkspaceAside("epic-1");
}

it.each([
  {
    since: "a computer picked since",
    arrange: () => {
      useNewConversationModalStore
        .getState()
        .setSettings("epic-1", PICKED_SETTINGS);
      pickNewBotHost("epic-1", HOST_ID);
    },
    destination: null,
    placedHost: { hostId: HOST_ID, chosenBy: "person" },
    returnedSandbox: undefined,
    folders: undefined,
    mark: undefined,
  },
  {
    since: "a computer picked elsewhere, and not the message's sandbox",
    arrange: () => {
      const drafts = useNewConversationModalStore.getState();
      drafts.setSettings("epic-1", PICKED_SETTINGS);
      drafts.setPlacedHost("epic-1", { hostId: HOST_ID, chosenBy: "person" });
    },
    destination: DESTINATION,
    placedHost: { hostId: HOST_ID, chosenBy: "person" },
    returnedSandbox: undefined,
    folders: undefined,
    mark: undefined,
  },
  {
    since: "folders set aside since",
    arrange: setFoldersAside,
    destination: null,
    placedHost: undefined,
    returnedSandbox: undefined,
    folders: ["/set/aside"],
    mark: undefined,
  },
  {
    since: "a host held since, for a message with no sandbox to go to",
    arrange: hold,
    destination: null,
    placedHost: HELD,
    returnedSandbox: undefined,
    folders: undefined,
    mark: HELD_SANDBOX,
  },
  {
    since: "its own sandbox, and not a host held since",
    arrange: hold,
    destination: DESTINATION,
    placedHost: undefined,
    returnedSandbox: { ...DESTINATION, userId: "user-1" },
    folders: undefined,
    mark: undefined,
  },
])(
  "in a browser, a returned message keeps $since",
  async ({
    arrange,
    destination,
    placedHost,
    returnedSandbox,
    folders,
    mark,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(() => locks.restore());
    // Only a sandbox the directory lists is marked as in use.
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) =>
          hostId === HELD_SANDBOX
            ? sandboxHostEntryFixture(HELD_SANDBOX, "awake", false)
            : null,
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    onTestFinished(resetHostConnectionRegistryForTest);
    usePendingSandboxSendStore.getState().add(pendingSend({ id: "send-1" }));
    const owner = holdPendingSandboxSendOwnership("send-1");
    onTestFinished(owner.release);
    expect(await owner.ready).toBe(true);
    arrange();
    const marks = () =>
      useSurfaceHostSelectionStore.getState().selections[HOLD_MARK];
    if (arrange === hold) expect(marks()).toBe(HELD_SANDBOX);

    if (destination === null) returnPendingSandboxSend("send-1");
    else
      returnPendingSandboxSendToSandbox("send-1", {
        kind: "stage",
        ...destination,
      });
    await resumePendingSandboxMessageReturn("send-1");

    const box = boxNow();
    expect(box?.content).toEqual(MESSAGE_CONTENT);
    expect(box?.placedHost).toEqual(placedHost);
    expect(box?.returnedSandbox).toEqual(returnedSandbox);
    expect(box?.workspace).toBeNull();
    expect(box?.keptWorkspace?.folders).toEqual(folders);
    expect(marks()).toBe(mark);
  },
);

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
