import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import type { ListCloudChatsResponseV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  HOST_ID,
  MOCK_HOST_CLIENT,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
  cloudChatListTestState,
  environmentListTestState,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  EPIC_ID,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  TEAM_ENVIRONMENT_LIST_RESPONSE,
  answerHydrate,
  clickSend,
  closeStreamForGood,
  cloudChatSummary,
  hydrates,
  mountRestoredOnThePool,
  openStream,
  openStreamWith,
  publishTeamChatArm,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  type ChatSourceFixture,
} from "./chat-tile-evicted-send-support";

const TYPED = " and the tests";
const WHOLE_TEXT = `${FIRST_TEXT}${TYPED}`;
const NO_STARTER_KNOWN: ChatSourceFixture = {
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  starterUserId: null,
};
const SOMEBODY_ELSES: ChatSourceFixture = {
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  starterUserId: "creator-elsewhere",
};

function cloudChatsStartedBy(creatorUserId: string): ListCloudChatsResponseV13 {
  return {
    chats: [
      cloudChatSummary({
        taskId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
        ownerHostId: HOST_ID,
        creatorUserId,
      }),
    ],
  };
}

/** The list of teams has not answered; answers with the viewer's team. */
function holdTeams(): () => void {
  cloudChatListTestState.data = { chats: [] };
  environmentListTestState.data = undefined;
  return () => {
    environmentListTestState.data = TEAM_ENVIRONMENT_LIST_RESPONSE;
    for (const listener of environmentListTestState.listeners) listener();
  };
}

/** The list of cloud chats has not answered; answers that the viewer started this one. */
function holdCloudChats(): () => void {
  const held = Promise.withResolvers<ListCloudChatsResponseV13>();
  const answer = MOCK_HOST_CLIENT.requestWithSignal;
  const request = vi
    .spyOn(MOCK_HOST_CLIENT, "requestWithSignal")
    .mockImplementation((method) =>
      method === "epic.listCloudChats" ? held.promise : answer(method),
    );
  onTestFinished(() => {
    request.mockRestore();
  });
  return () => held.resolve(cloudChatsStartedBy(SAVED_CREATOR_USER_ID));
}

/**
 * The team's own chats have not answered; they answer that the viewer started
 * this one, which the list of cloud chats leaves out.
 */
function holdTeamChats(): () => void {
  cloudChatListTestState.data = { chats: [] };
  const arm = publishTeamChatArm();
  return () => {
    arm.armSessions[0].emit(
      {
        kind: "snapshot",
        hasBinaryPayload: false,
        generation: 1,
        ...cloudChatsStartedBy(SAVED_CREATOR_USER_ID),
      },
      null,
    );
  };
}

/** The saved text, its image and what was typed after it. */
function expectWholeTextIn(editor: HTMLElement): void {
  expect(editor.textContent).toBe(`${FIRST_TEXT}Image#1${TYPED}`);
}

/** A window started again with the saved text, which the person goes on typing. */
async function typeInRestartedWindow(
  source: ChatSourceFixture,
): Promise<HTMLElement> {
  putInComposer(FIRST_TEXT);
  const editor = await mountRestoredOnThePool(source);
  await waitFor(() => expect(editor.textContent).toContain(FIRST_TEXT));
  typeInto(editor, TYPED);
  expectWholeTextIn(editor);
  return editor;
}

function openCopy(): void {
  openStream(
    streams[0],
    POOL_VIEWER_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
}

function sendIsOff(): boolean {
  return screen
    .queryAllByRole("button", { name: "Send" })
    .every(
      (button) =>
        button.hasAttribute("disabled") ||
        button.getAttribute("aria-disabled") === "true",
    );
}

async function sendsOnceFrom(editor: HTMLElement): Promise<void> {
  await waitFor(() => expect(sendIsOff()).toBe(false));
  clickSend();
  await waitFor(() => expect(hydrates).toHaveLength(1));
  expect(screen.getByTestId("composer-editor")).toBe(editor);

  await answerHydrate(0);
  await waitFor(() => expect(streams).toHaveLength(2));
  openStream(
    streams[1],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await waitFor(() => expect(sendFramesOf(streams[1])).toHaveLength(1));
  await settleLegendList();

  expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(WHOLE_TEXT);
  expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
  expect(hydrates).toHaveLength(1);
}

async function expectBoxGoneAndTextKept(): Promise<void> {
  await settleLegendList();
  await waitFor(() =>
    expect(screen.queryAllByTestId("composer-editor")).toHaveLength(0),
  );
  const draft =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
  expect(draft === undefined ? null : textInContent(draft.content)).toBe(
    WHOLE_TEXT,
  );
  expect(hydrates).toEqual([]);
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("the text a restarted window holds for a chat its computer dropped", () => {
  it("is sent once, from one message box", async () => {
    const editor = await typeInRestartedWindow(TEAM_CREATOR_CHAT_SOURCE);
    openCopy();

    await sendsOnceFrom(editor);
  });

  it.each([
    { read: "teams", hold: holdTeams, source: TEAM_CREATOR_CHAT_SOURCE },
    {
      read: "cloud chats",
      hold: holdCloudChats,
      source: NO_STARTER_KNOWN,
    },
    {
      read: "the team's own chats",
      hold: holdTeamChats,
      source: NO_STARTER_KNOWN,
    },
  ])(
    "stays in its box with Send off until the list of $read says the viewer may write",
    async ({ hold, source }) => {
      const answer = hold();
      const editor = await typeInRestartedWindow(source);
      openCopy();
      await settleLegendList();

      expect(screen.queryAllByTestId("composer-editor")).toEqual([editor]);
      expectWholeTextIn(editor);
      expect(sendIsOff()).toBe(true);
      expect(screen.queryByText("Read-only viewer.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();

      act(answer);
      await sendsOnceFrom(editor);
    },
  );

  it("is kept as the draft, with no box, when somebody else started the chat", async () => {
    cloudChatListTestState.data = cloudChatsStartedBy("creator-elsewhere");
    await typeInRestartedWindow(SOMEBODY_ELSES);
    openCopy();

    await expectBoxGoneAndTextKept();
  });

  it("is kept as the draft, with no box, when the chat's copy closes for good", async () => {
    await typeInRestartedWindow(TEAM_CREATOR_CHAT_SOURCE);
    closeStreamForGood(streams[0], "FORBIDDEN");

    await expectBoxGoneAndTextKept();
  });

  it("is kept as the draft, with no box, when the chat is a worker's", async () => {
    await typeInRestartedWindow(TEAM_CREATOR_CHAT_SOURCE);
    openStreamWith(
      streams[0],
      {
        chatRole: { kind: "agent" },
        accessVerdict: { kind: "refused", code: "agent" },
      },
      POOL_VIEWER_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    await expectBoxGoneAndTextKept();
  });
});
