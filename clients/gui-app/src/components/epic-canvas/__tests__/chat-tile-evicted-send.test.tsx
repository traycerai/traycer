import "./chat-tile-evicted-send-stubs";
import { isValidElement } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { SYSTEM_ACTOR_ID } from "@/lib/identity/person-identity";
import type { SentChatMessage } from "@/components/share-on-x/sent-messages";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  findFilesTestState,
  HOST_ID,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
  environmentListTestState,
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
  TEAM_ENVIRONMENT_LIST_RESPONSE,
  acceptMessage,
  answerHydrate,
  armReconnectBetweenGrantingRenderAndEffects,
  clickSend,
  draftOf,
  failHydrate,
  hydrates,
  mountOnThePool,
  mountOnThePoolBoundTo,
  observeSentMessages,
  openStream,
  openStreamInTurn,
  pendingRows,
  putInComposer,
  reconnectBetweenRenderAndEffectsHappened,
  resetEvictedSendFixture,
  retainedToasts,
  rowsWithText,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import type { Mounted } from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";

/**
 * A message to a chat its host dropped the records of, through the real tile:
 * the pool serves the transcript (a copy that cannot act), the message is
 * parked and drawn as a pending send, the host is asked for the chat
 * (`epic.hydrateChat`), and once the host answers the session moves there and
 * sends the message by the ordinary road. Faked: the chat streams, the
 * serving witness's stream and the `epic.hydrateChat` RPC. Everything between
 * the composer and the transcript is the real code.
 */

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  it.each([
    {
      cause: "no saved starter",
      source: {
        ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
        starterUserId: null,
      },
      environmentList: TEAM_ENVIRONMENT_LIST_RESPONSE,
    },
    {
      cause: "a system starter",
      source: {
        ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
        starterUserId: SYSTEM_ACTOR_ID,
      },
      environmentList: TEAM_ENVIRONMENT_LIST_RESPONSE,
    },
    {
      cause: "a different saved starter",
      source: {
        ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
        starterUserId: "creator-elsewhere",
      },
      environmentList: TEAM_ENVIRONMENT_LIST_RESPONSE,
    },
    {
      cause: "an owner outside the answered team list",
      source: {
        ownerUserId: "env-team-not-listed",
        starterUserId: SAVED_CREATOR_USER_ID,
      },
      environmentList: TEAM_ENVIRONMENT_LIST_RESPONSE,
    },
    {
      cause: "an unanswered team list",
      source: TEAM_CREATOR_CHAT_SOURCE,
      environmentList: undefined,
    },
  ] as const)(
    "does not park a message for $cause",
    async ({ source, environmentList }) => {
      environmentListTestState.data = environmentList;
      await mountOnThePool(POOL_VIEWER_ACCESS, source);

      expect(screen.getByText("Read-only viewer.")).not.toBeNull();
      expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      putInComposer(FIRST_TEXT);
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(hydrates).toEqual([]);
    },
  );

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

  it("sends nothing when a reconnect lands between the render that saw access and its effect, and sends both once the new snapshot grants it", async () => {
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
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });

    armReconnectBetweenGrantingRenderAndEffects();
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await settleLegendList();

    expect(reconnectBetweenRenderAndEffectsHappened()).toBe(true);
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(pendingRows()).toHaveLength(2);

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
    expect(
      sendFramesOf(streams[1]).map((frame) => textInContent(frame.content)),
    ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(sendFramesOf(streams[0])).toEqual([]);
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

  async function parkQueuedSendBeforeHydration(): Promise<void> {
    await mountOnThePoolBoundTo(
      HOST_ID,
      { ownerHostId: HOST_ID, state: "live", catchingUp: null },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(sendFramesOf(streams[0])).toHaveLength(1);
    });
    const failedFrame = sendFramesOf(streams[0])[0];
    act(() => {
      streams[0].callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: failedFrame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Chat was evicted",
        code: "CHAT_EVICTED_UNREACHABLE",
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    putInComposer(SECOND_TEXT);
    clickSend();
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
      expect(hydrates).toHaveLength(1);
    });

    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
      streams[0].callbacks.onConnectionStatus("open", null, null, null);
    });
  }

  async function parkOnReconnectedLiveHost(): Promise<void> {
    await parkQueuedSendBeforeHydration();
    await answerHydrate(0);
    await settleLegendList();

    expect(pendingRows()).toHaveLength(1);
    expect(rowsWithText(SECOND_TEXT)).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  }

  it("holds a parked send across a reconnect until a snapshot confirms access, and hands it back immediately on a pre-snapshot refusal", async () => {
    await parkOnReconnectedLiveHost();

    act(() => {
      streams[0].callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
    });

    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(SECOND_TEXT));
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  });

  it("dispatches a parked send held across a reconnect once the new connection's allowed snapshot arrives", async () => {
    await parkOnReconnectedLiveHost();

    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    await waitFor(() => {
      expect(sendFramesOf(streams[0])).toHaveLength(2);
    });
    const dispatched = sendFramesOf(streams[0])[1];
    expect(textInContent(dispatched.content)).toBe(SECOND_TEXT);

    acceptMessage(streams[0], dispatched);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
  });
  it("restores a send queued before hydration once, and never replays it, when a reconnect's refusal and allowed snapshot land in one commit", async () => {
    await parkQueuedSendBeforeHydration();

    act(() => {
      streams[0].callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(SECOND_TEXT));
      openStream(
        streams[0],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
    });
    await answerHydrate(0);
    await settleLegendList();

    expect(sendFramesOf(streams[0])).toHaveLength(1);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(SECOND_TEXT));
    expect(retainedToasts()).toHaveLength(0);
  });

  describe("a hydration that finishes after its batch was handed back", () => {
    let mounted: Mounted;

    async function parkNewerBatchBehindStaleHydration(): Promise<void> {
      mounted = await mountOnThePool(
        POOL_VIEWER_ACCESS,
        TEAM_CREATOR_CHAT_SOURCE,
      );
      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      // The page going away hands the first batch back to the draft.
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(0);
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      putInComposer(SECOND_TEXT);
      clickSend();
      // The host client sends the newer request once the older one is done, so
      // its mutation, not its RPC, is what is pending now.
      await waitFor(() => {
        expect(mutationsWithStatus("pending")).toBe(2);
      });
      expect(pendingRows()).toHaveLength(1);
    }

    function mutationsWithStatus(
      status: "pending" | "success" | "error",
    ): number {
      return mounted.queryClient
        .getMutationCache()
        .getAll()
        .filter((mutation) => mutation.state.status === status).length;
    }

    async function newerHydrationCompletes(): Promise<void> {
      await answerHydrate(1);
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
      expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(
        SECOND_TEXT,
      );
      expect(sendFramesOf(streams[0])).toEqual([]);
    }

    it("does not release the newer batch when the old hydration succeeds, and the newer one still must complete", async () => {
      await parkNewerBatchBehindStaleHydration();

      await answerHydrate(0);
      await waitFor(() => {
        expect(mutationsWithStatus("success")).toBe(1);
      });
      await settleLegendList();

      expect(streams).toHaveLength(1);
      expect(pendingRows()).toHaveLength(1);
      expect(sendFramesOf(streams[0])).toEqual([]);

      await newerHydrationCompletes();
    });

    it("neither hands back the newer batch nor adds a warning when the old hydration fails, and the newer one still must complete", async () => {
      await parkNewerBatchBehindStaleHydration();
      const toastsBefore = toast.getToasts().length;

      await failHydrate(0);
      await waitFor(() => {
        expect(mutationsWithStatus("error")).toBe(1);
      });
      await settleLegendList();

      expect(pendingRows()).toHaveLength(1);
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(toast.getToasts()).toHaveLength(toastsBefore);
      expect(streams).toHaveLength(1);

      await newerHydrationCompletes();
    });
  });

  describe("when a parked message's file cannot be supplied", () => {
    const FILE_HASH = "b".repeat(64);

    function draftWithFile(text: string): JsonContent {
      const base = textOnlyDraftOf(text);
      return {
        ...base,
        content: [
          ...(base.content ?? []),
          {
            type: "paragraph",
            content: [
              {
                type: "fileAttachment",
                attrs: {
                  id: "file-1",
                  hash: FILE_HASH,
                  fileName: "report.pdf",
                  mediaType: "application/pdf",
                  size: 4,
                  uploadState: null,
                },
              },
            ],
          },
        ],
      };
    }

    function retainedNoticeTexts(): string[] {
      return retainedToasts().map((entry) => {
        const title: unknown = "title" in entry ? entry.title : null;
        if (
          isValidElement<{ children: unknown }>(title) &&
          typeof title.props.children === "string"
        ) {
          return title.props.children;
        }
        throw new Error("expected retained draft notice content");
      });
    }

    function nonRetainedToastTitles(): unknown[] {
      const retained = new Set(retainedToasts());
      return toast
        .getToasts()
        .filter((entry) => !retained.has(entry))
        .map((entry) => ("title" in entry ? entry.title : null));
    }

    async function parkFirstWithFileAndSecond(): Promise<JsonContent> {
      const firstDraft = draftWithFile(FIRST_TEXT);
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, firstDraft, null);
      });
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(SECOND_TEXT), null);
      });
      clickSend();
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(2);
      });
      return firstDraft;
    }

    async function finishOnReturnedHost(): Promise<void> {
      findFilesTestState.answer = () =>
        Promise.reject(new Error("find files failed"));
      onTestFinished(() => {
        findFilesTestState.answer = null;
      });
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
        expect(toast.getToasts().length).toBeGreaterThan(0);
        expect(pendingRows().length).toBeLessThan(2);
      });
      await settleLegendList();
    }

    it("returns both parked messages with one file toast when the first cannot supply its file", async () => {
      const firstDraft = await parkFirstWithFileAndSecond();

      await finishOnReturnedHost();

      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(pendingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(firstDraft);
      expect(nonRetainedToastTitles()).toEqual([
        "Couldn't send the attached files.",
      ]);
      const notices = retainedNoticeTexts();
      expect(notices).toHaveLength(1);
      expect(notices.at(0)).toContain(SECOND_TEXT);
    });

    it("puts the file reason on the first message's notice when a newer draft holds the box", async () => {
      await parkFirstWithFileAndSecond();
      const newer = textOnlyDraftOf("a newer draft");
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, newer, null);
      });

      await finishOnReturnedHost();

      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(pendingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(newer);
      expect(nonRetainedToastTitles()).toEqual([]);
      const notices = retainedNoticeTexts();
      expect(notices).toHaveLength(2);
      expect(notices.at(0)).toContain(FIRST_TEXT);
      expect(notices.at(0)).toContain("Couldn't send the attached files.");
      expect(notices.at(1)).toContain(SECOND_TEXT);
    });
  });
});
