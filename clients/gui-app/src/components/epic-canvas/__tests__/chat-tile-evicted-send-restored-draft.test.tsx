import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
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
  hydrates,
  mountRestoredOnThePool,
  openStream,
  openStreamWith,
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
const ANOTHER_TEAMS: ChatSourceFixture = {
  ownerUserId: "env-team-not-listed",
  starterUserId: SAVED_CREATOR_USER_ID,
};
const STARTED_BY_A_TEAMMATE: ChatSourceFixture = {
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  starterUserId: "creator-elsewhere",
};

/** The list of teams has not answered; answers with the viewer's team. */
function holdTeams(): () => void {
  environmentListTestState.data = undefined;
  return () => {
    environmentListTestState.data = TEAM_ENVIRONMENT_LIST_RESPONSE;
    for (const listener of environmentListTestState.listeners) listener();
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
  await mountRestoredOnThePool(source);
  openCopy(source);
  const editor = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(editor.textContent).toContain(FIRST_TEXT));
  typeInto(editor, TYPED);
  expectWholeTextIn(editor);
  return editor;
}

function openCopy(source: ChatSourceFixture): void {
  const { ownerUserId } = source;
  openStream(
    streams[0],
    { ...POOL_VIEWER_ACCESS, ownerUserId },
    undefined,
    ownerUserId,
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
    FIRST_TEXT,
  );
  expect(hydrates).toEqual([]);
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("the text a restarted window holds for a chat its computer dropped", () => {
  it.each([
    { during: "", arriving: null },
    {
      during:
        ", while another person's move brings their chat of the id to that computer",
      arriving: "another-person",
    },
  ])("is sent once, from one message box$during", async ({ arriving }) => {
    if (arriving !== null) {
      beginChatLiveMove({
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        sourceHostId: "host-elsewhere",
        targetHostId: HOST_ID,
        targetLabel: null,
        ownerUserId: arriving,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      });
      onTestFinished(resetChatLiveMovesForTests);
    }
    const editor = await typeInRestartedWindow(TEAM_CREATOR_CHAT_SOURCE);

    await sendsOnceFrom(editor);
  });

  it("keeps the draft until the list of teams says the viewer may write", async () => {
    const answer = holdTeams();
    putInComposer(FIRST_TEXT);
    await mountRestoredOnThePool(TEAM_CREATOR_CHAT_SOURCE);
    openCopy(TEAM_CREATOR_CHAT_SOURCE);
    await settleLegendList();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(hydrates).toHaveLength(0);
    act(answer);
    const editor = await screen.findByTestId("composer-editor");
    await waitFor(() => expect(editor.textContent).toContain(FIRST_TEXT));
    typeInto(editor, TYPED);
    expectWholeTextIn(editor);
    await sendsOnceFrom(editor);
  });

  it("is kept as the draft, with no box, when the viewer is not in the chat's team", async () => {
    putInComposer(FIRST_TEXT);
    await mountRestoredOnThePool(ANOTHER_TEAMS);
    openCopy(ANOTHER_TEAMS);

    await expectBoxGoneAndTextKept();
  });

  it("is kept as the draft, with no box, when the chat's copy closes for good", async () => {
    putInComposer(FIRST_TEXT);
    await mountRestoredOnThePool(TEAM_CREATOR_CHAT_SOURCE);
    closeStreamForGood(streams[0], "FORBIDDEN");

    await expectBoxGoneAndTextKept();
  });

  // The copy names the refusal's reason to the chat's starter alone.
  it.each([
    { viewer: "started it", source: TEAM_CREATOR_CHAT_SOURCE, code: "agent" },
    {
      viewer: "is in its team",
      source: STARTED_BY_A_TEAMMATE,
      code: "not-owner",
    },
  ] as const)(
    "is kept as the draft, with no box, when the chat is a worker's and the viewer $viewer",
    async ({ source, code }) => {
      putInComposer(FIRST_TEXT);
      await mountRestoredOnThePool(source);
      openStreamWith(
        streams[0],
        {
          chatRole: { kind: "agent" },
          accessVerdict: { kind: "refused", code },
        },
        POOL_VIEWER_ACCESS,
        TEAM_ENVIRONMENT_OWNER_ID,
      );

      await expectBoxGoneAndTextKept();
    },
  );
});
