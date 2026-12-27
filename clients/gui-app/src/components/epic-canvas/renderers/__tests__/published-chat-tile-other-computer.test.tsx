/**
 * A copy tab is one computer's chat of its owner. Traycer cloud holds a chat
 * under an id that the same person's chat of another computer may also have.
 */
import {
  cloudResolverRequests,
  environments,
  installPublishedChatTileHooks,
  mockUseChatReplicaRead,
  mockUseHostReachability,
  mountPublishedChatCanvas,
  replicaAbsent,
  runtime,
} from "./published-chat-tile-test-support";
import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { canAskChatPublication } from "@/lib/chats/chat-publication";
import { commitHeaderStripDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { SIDEBAR_NODE_DND_TYPE } from "@/components/epic-canvas/dnd/dnd";
import {
  cachePublicationTargets,
  holdPublicationLookup,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { SEEDED_COPY } from "@/lib/chats/__tests__/seeded-copy-fixture";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { queryClient } from "@/lib/query-client";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";

installPublishedChatTileHooks(() => ({ seedOwnerRecord: false }));

describe("a copy the cloud answers with another computer's chat", () => {
  const canvas = mountPublishedChatCanvas();

  beforeEach(async () => {
    canvas.createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
  });

  /** Has the cloud name `ownerHostId` as the computer of the chat it serves. */
  function cloudAnswersFor(ownerHostId: string): ReadonlyArray<unknown> {
    const messenger = runtime.messenger;
    if (messenger === null) throw new Error("expected the test host");
    const request = messenger.request.bind(messenger);
    const answered: unknown[] = [];
    const spy = vi
      .spyOn(messenger, "request")
      .mockImplementation(async (method, params, options) => {
        const answer = await request(method, params, options);
        if (method !== "epic.resolveCloudChatHead" || !("chat" in answer))
          return answer;
        const chat = answer.chat;
        if (chat === null || typeof chat !== "object") return answer;
        answered.push(ownerHostId);
        return { ...answer, chat: { ...chat, ownerHostId } };
      });
    onTestFinished(() => spy.mockRestore());
    return answered;
  }

  it.each([
    {
      tab: "the tab's chat is another computer's",
      savedOwnerHost: undefined,
      answeredFor: "the-persons-other-computer",
    },
    {
      tab: "a saved tab names no computer",
      savedOwnerHost: "",
      answeredFor: "host-1",
    },
  ])(
    "shows what a chat with no copy shows when $tab",
    async ({ savedOwnerHost, answeredFor }) => {
      const answered = cloudAnswersFor(answeredFor);
      const published = canvas.publishedCanvasChat("host-1");
      const node =
        savedOwnerHost === undefined
          ? published
          : { ...published, ownerHostId: savedOwnerHost };
      canvas.openCanvasChat(node);
      canvas.renderCanvas();
      await advanceLegendListTime(0);
      await advanceLegendListTime(1_000);

      expect(screen.queryByText("here is the change")).toBeNull();
      expect(screen.getByTestId("published-chat-notice").textContent).toContain(
        "Not published yet",
      );
      expect(answered.length).toBeGreaterThan(0);
    },
  );

  async function expectNoCopyOfTheOtherComputersChat(): Promise<void> {
    await advanceLegendListTime(0);
    await advanceLegendListTime(1_000);

    expect(screen.queryByText("here is the change")).toBeNull();
    expect(screen.getByTestId("published-chat-notice").textContent).toContain(
      "Not published yet",
    );
  }

  it("shows none of it in the tab a drop on the header strip opened", async () => {
    const answered = cloudAnswersFor("the-persons-other-computer");
    act(() => {
      // Served by a computer the harness's directory can read through.
      __getOpenEpicRegistryForTests().acquire("task-1", () => ({
        ...canvas.session,
        hostId: "host-1",
      }));
    });
    onTestFinished(() => {
      __getOpenEpicRegistryForTests().disposeAll();
      resetHostOlderThanDataRefusalsForTests();
    });
    canvas.seedOwnerRecord("u-1", "host-origin");
    const lookup = holdPublicationLookup("task-1", "host-origin");
    recordHostOlderThanDataRefusal({
      hostId: "host-origin",
      epicId: "task-1",
      hostVersion: null,
      now: 1,
    });
    const viewTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("task-1", "Task");

    const dropped = commitHeaderStripDrop(
      {
        kind: SIDEBAR_NODE_DND_TYPE,
        epicId: "task-1",
        viewTabId,
        hostId: "host-origin",
        nodeId: "chat-1",
        ownerUserId: "u-1",
        chatRow: true,
        rowKind: null,
        title: null,
        mentionOnly: false,
      },
      1,
    );

    if (dropped === null) throw new Error("the drop opened no header tab");
    const opened = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[dropped.tabId]
        ?.tilesByInstanceId ?? {},
    );
    expect(opened).toEqual([
      expect.objectContaining({
        type: "published-chat",
        chatId: "chat-1",
        ownerHostId: "host-origin",
      }),
    ]);
    expect(
      canAskChatPublication({
        taskId: "task-1",
        ownerUserId: "u-1",
        hostId: "host-origin",
        chatId: "chat-1",
      }),
    ).toBe(true);
    expect(lookup.asked()).toBe(0);
    const tile = opened.at(0);
    if (tile === undefined) throw new Error("the new tab holds nothing");
    canvas.openCanvasChat(tile);
    canvas.renderCanvas();
    await expectNoCopyOfTheOtherComputersChat();
    expect(answered.length).toBeGreaterThan(0);
  });

  it("shows none of it in the tab a task's first tabs were seeded with", async () => {
    const answered = cloudAnswersFor("the-persons-other-computer");
    canvas.openCanvasChat(
      makePublishedChatTileRef({
        ...SEEDED_COPY,
        name: "Published pool chat",
        hostId: "host-1",
      }),
    );
    canvas.renderCanvas();
    await expectNoCopyOfTheOtherComputersChat();
    expect(answered.length).toBeGreaterThan(0);
  });

  it("reads the second id in the copy a live tab shows once its computer is away", async () => {
    onTestFinished(() => queryClient.clear());
    cachePublicationTargets({
      hostId: "host-origin",
      epicId: "task-1",
      chatIds: ["chat-1"],
      viewerUserId: "u-1",
      redirected: [
        { chatId: "chat-1", publicationChatId: "chat-1-carried-on" },
      ],
    });
    mockUseHostReachability.mockImplementation((hostId) =>
      hostId === "host-origin"
        ? {
            status: "unreachable",
            hostLabel: "Owner's computer",
            unavailability: "offline",
            hostKind: "remote",
          }
        : { status: "reachable", hostLabel: "Pool" },
    );
    // No computer of the person's serves the chat in its place.
    environments.pool = false;
    canvas.seedOwnerRecord("u-1", "host-origin");
    canvas.openCanvasChat({
      id: "chat-1",
      instanceId: "live-tab",
      type: "chat",
      name: "Pool served chat",
      hostId: "host-origin",
      ownerUserId: "u-1",
    });

    canvas.renderCanvas();
    await advanceLegendListTime(0);
    await advanceLegendListTime(1_000);

    expect(cloudResolverRequests.map((read) => read.chatId)).toContain(
      "chat-1-carried-on",
    );
    expect(cloudResolverRequests.map((read) => read.chatId)).not.toContain(
      "chat-1",
    );
  });
});

describe("a copy during a live move of its chat's id", () => {
  const canvas = mountPublishedChatCanvas();

  beforeEach(async () => {
    canvas.createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
  });

  // The copy is `u-1`'s, of the computer `SOURCE` names, and is read on the
  // computer each move goes to.
  const READER = "host-1";

  it.each([
    {
      move: "another person's move of their chat off its computer",
      moverUserId: "u-2",
      fromItsComputer: true,
      locked: false,
    },
    {
      move: "its owner's move of the chat of a third computer",
      moverUserId: "u-1",
      fromItsComputer: false,
      locked: false,
    },
    {
      move: "its owner's move of its own chat",
      moverUserId: "u-1",
      fromItsComputer: true,
      locked: true,
    },
  ])(
    "says it is moving only for its own move: $move",
    async ({ moverUserId, fromItsComputer, locked }) => {
      onTestFinished(resetChatLiveMovesForTests);
      const node = canvas.publishedCanvasChat(READER);
      canvas.openCanvasChat(node);
      canvas.renderCanvas();
      await advanceLegendListTime(0);
      await advanceLegendListTime(1_000);
      expect(screen.getByText("here is the change")).toBeTruthy();

      act(() => {
        beginChatLiveMove({
          epicId: node.taskId,
          chatId: node.chatId,
          ownerUserId: moverUserId,
          sourceHostId: fromItsComputer ? node.ownerHostId : "host-third",
          targetHostId: READER,
          targetLabel: "Studio",
          carriedMessages: null,
          carriedTranscriptWindow: null,
          retry: null,
        });
      });

      expect(screen.queryByTestId("chat-live-move-status") !== null).toBe(
        locked,
      );
    },
  );
});
