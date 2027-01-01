import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { CHAT_LOAD_DEADLINE_MS } from "../renderers/chat-pre-content";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { SentChatMessage } from "@/components/share-on-x/sent-messages";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ARTIFACT,
  CHAT_ADDRESS,
  EPIC_ID,
  FIRST_TEXT,
  HASH,
  POOL_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  acceptMessage,
  answerHydrate,
  chatArchivedAt,
  clickSend,
  draftOf,
  hydrates,
  mountOnThePool,
  mountOnThePoolUnanswered,
  mountTaggedOnThePool,
  observeSentMessages,
  openStream,
  openStreamInTurn,
  pendingRows,
  putInComposer,
  refuseForNow,
  resetEvictedSendFixture,
  rowsWithText,
  sendFramesOf,
  serverSays,
  sessionPeers,
  settleEvictedSendHostTier,
  snapshotMessages,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  HOSTS,
  HOST_ONLY_MESSAGE,
  HOST_ONLY_TEXT,
  runsOn,
} from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { drawQueueAsRows } from "./queue-rows-test-support";

/**
 * A message to a chat its host dropped the records of, through the real tile:
 * the pool serves the transcript (a copy that cannot act), the message is
 * parked and drawn as a pending send, the host is asked for the chat
 * (`epic.hydrateChat`), and once the host answers the session moves there and
 * sends the message by the ordinary road. Faked: the chat streams, the
 * serving witness's stream and the `epic.hydrateChat` RPC. Everything between
 * the composer and the transcript is the real code.
 */

const HOST_HAS_IT: ChatServing = {
  ownerHostId: HOST_ID,
  state: "live",
  catchingUp: null,
};

beforeAll(settleEvictedSendHostTier);

beforeEach(drawQueueAsRows);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

it.each([
  ["destination", "Moving to Destination…"],
  ["unlisted", "Moving to another computer…"],
  [HOST_ID, "Moving to Test host…"],
])(
  "shows the transfer destination from the server when it is %s",
  async (ownerHostId, label) => {
    const find = MOCK_HOST_DIRECTORY.findById;
    const entry = find(HOST_ID);
    if (!entry) throw new Error("missing test host");
    const lookup = vi
      .spyOn(MOCK_HOST_DIRECTORY, "findById")
      .mockImplementation((id) =>
        id === "destination"
          ? { ...entry, hostId: id, label: "Destination" }
          : find(id),
      );
    onTestFinished(() => lookup.mockRestore());
    const mounted = await mountOnThePool(
      POOL_VIEWER_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    serverSays(mounted, {
      ownerHostId,
      state: "catching-up",
      catchingUp: "transfer",
    });
    expect(
      (await screen.findByTestId("chat-live-move-status")).textContent,
    ).toContain(label);
  },
);

describe("an archived chat its running computer dropped", () => {
  async function openArchive() {
    chatArchivedAt.current = 1;
    const mounted = await mountTaggedOnThePool(
      POOL_VIEWER_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    expect(screen.getByText("An earlier message")).not.toBeNull();
    return mounted;
  }

  const retry = () => screen.queryByRole("button", { name: "Retry" });

  it("does not offer Retry for a readable copy, even when left open", async () => {
    await openArchive();
    expect(retry()).toBeNull();
    await advanceLegendListTime(CHAT_LOAD_DEADLINE_MS + 1);
    expect(retry()).toBeNull();
  });

  it("offers Retry when the computer goes offline", async () => {
    const mounted = await openArchive();
    act(() => {
      mounted.authority.goCold(HOST_ID);
    });
    expect(retry()).not.toBeNull();
  });

  it("offers Retry when the computer cannot open the chat", async () => {
    const mounted = await openArchive();
    serverSays(mounted, HOST_HAS_IT);
    await waitFor(() => expect(streams).toHaveLength(2));
    refuseForNow(streams[1], "CHAT_OPEN_FAILED");
    expect(retry()).not.toBeNull();
  });

  it("lets a person restart a silent return only after the load deadline", async () => {
    const mounted = await openArchive();
    serverSays(mounted, HOST_HAS_IT);
    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => {
      streams[1].callbacks.onConnectionStatus("open", null, null, null);
    });
    expect(retry()).toBeNull();
    await advanceLegendListTime(CHAT_LOAD_DEADLINE_MS + 1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(streams).toHaveLength(3));
    expect(screen.getByText("An earlier message")).not.toBeNull();
  });
});

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  it("is drawn as pending, sent once by the host after it answers, and read back as sent", async () => {
    const reported: SentChatMessage[] = [];
    observeSentMessages(reported);
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);

    clickSend();

    // Cleared like any send, pending, nothing sent, nothing toasted.
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
    });
    expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);
    expect(streams[0].sent).toEqual([]);
    expect(toast.getToasts()).toHaveLength(0);
    expect(reported).toEqual([]);
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    expect(hydrates[0]?.params).toEqual({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
    });

    // The host answers, the session moves there, and one send goes out.
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    expect(sendFramesOf(streams[0])).toEqual([]);
    const frame = sendFramesOf(streams[1])[0];
    expect(textInContent(frame.content)).toBe(FIRST_TEXT);
    expect(JSON.stringify(frame.content)).toContain(HASH);

    // The parked row was swapped for the store's own.
    expect(pendingRows()).toHaveLength(1);
    expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);

    // The host accepted it: the row is the sent message.
    acceptMessage(streams[1], frame);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    expect(toast.getToasts()).toHaveLength(0);
    expect(streams).toHaveLength(2);
    expect(sendFramesOf(streams[1])).toHaveLength(1);
    expect(reported).toEqual([
      { text: FIRST_TEXT, epicId: EPIC_ID, hostId: HOST_ID },
    ]);
  });

  it.each(HOSTS)(
    "opens on the copy at once with its box ready, though the server never answers, and asks a running $host for the chat only to send",
    async (hostCase) => {
      const { source } = hostCase;
      runsOn(hostCase);
      await mountOnThePoolUnanswered(POOL_VIEWER_ACCESS, source);

      expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
      expect(sessionPeers()).toEqual([POOL_HOST_ID]);
      expect(hydrates).toEqual([]);

      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(1);
        expect(hydrates).toHaveLength(1);
      });
      expect(sessionPeers()).toEqual([POOL_HOST_ID]);

      const editor = screen.getByTestId("composer-editor");
      putInComposer(SECOND_TEXT);
      await answerHydrate(0);
      await waitFor(() => {
        expect(streams).toHaveLength(2);
      });
      expect(sessionPeers()).toContain(HOST_ID);
      // The cloud's copy and its box stay until the host's copy is here.
      expect(screen.getByText("An earlier message")).not.toBeNull();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      openStream(
        streams[1],
        { role: "owner", ownerUserId: source.ownerUserId, canAct: true },
        undefined,
        source.ownerUserId,
      );
      await waitFor(() => {
        expect(sendFramesOf(streams[1])).toHaveLength(1);
      });
      await settleLegendList();
      expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(
        FIRST_TEXT,
      );
      expect(sendFramesOf(streams[1])).toHaveLength(1);
      expect(sendFramesOf(streams[0])).toEqual([]);
      expect(hydrates).toHaveLength(1);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(SECOND_TEXT));
    },
  );

  it("keeps the copy and its box on screen after the host answers, and has one box with the host's copy", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });

    expect(screen.getByText("An earlier message")).not.toBeNull();
    expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);

    snapshotMessages.push(HOST_ONLY_MESSAGE);
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    expect(await screen.findByText(HOST_ONLY_TEXT)).not.toBeNull();
    expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
  });

  it("moves to the host with no message sent once the server says the host has the chat", async () => {
    const mounted = await mountOnThePool(
      POOL_VIEWER_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );

    serverSays(mounted, HOST_HAS_IT);

    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    expect(sessionPeers()).toContain(HOST_ID);
    expect(hydrates).toEqual([]);
  });

  it("stays on the copy while the host is away, whatever the server says of the chat, and moves once the host is back", async () => {
    // The task is served by the chat's host here, so losing it replaces the
    // task's list: only the tile's own node still names the chat's owner.
    const mounted = await mountTaggedOnThePool(
      POOL_VIEWER_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    act(() => {
      mounted.authority.goCold(HOST_ID);
    });
    serverSays(mounted, HOST_HAS_IT);
    await settleLegendList();

    expect(sessionPeers()).toEqual([POOL_HOST_ID]);
    expect(screen.getByText("An earlier message")).not.toBeNull();

    act(() => {
      mounted.authority.connectComputer(HOST_ID);
    });

    await waitFor(() => {
      expect(sessionPeers()).toContain(HOST_ID);
    });
  });

  it("holds a second message behind the first and sends both once, in order", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    putInComposer(SECOND_TEXT);

    clickSend();

    await waitFor(() => {
      expect(pendingRows()).toHaveLength(2);
    });
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    expect(streams[0].sent).toEqual([]);
    expect(hydrates).toHaveLength(1);

    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(2);
    });
    await settleLegendList();
    const texts = sendFramesOf(streams[1]).map((frame) =>
      textInContent(frame.content),
    );
    expect(texts).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(hydrates).toHaveLength(1);
    // In jsdom the queue panel measures a whole viewport tall, which scrolls
    // the transcript's rows out of what the list draws.
    const transcript = screen.getByTestId("chat-messages-scroll");
    transcript.scrollTop = 0;
    fireEvent.scroll(transcript);
    await settleLegendList();
    // The first send started the turn, so the second is the host's queued
    // message: each text is on screen once, the second in the queue.
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
      expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);
      expect(rowsWithText(SECOND_TEXT)).toHaveLength(1);
      expect(
        within(screen.getByTestId("queued-message-rows")).getByText(
          SECOND_TEXT,
        ),
      ).not.toBeNull();
    });
    expect(toast.getToasts()).toHaveLength(0);
  });

  it("hands the parked message to the host's session while the tile is hidden and its turn streams", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    setEvictedTilePaneVisible(false);

    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStreamInTurn(streams[1], ADMITTED_SAVED_CREATOR_ACCESS, {
      managedCommands: undefined,
      ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
      turn: "streaming",
    });

    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(FIRST_TEXT);
  });
});
