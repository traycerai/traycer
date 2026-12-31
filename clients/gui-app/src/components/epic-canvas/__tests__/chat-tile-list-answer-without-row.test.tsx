/**
 * A list answer that lacks a chat does not say the chat is gone, and a chat
 * with no record left is still drawn as what it was last said to be.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { createOpenChatRows } from "@/providers/open-chat-rows-context";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { listChatRecords } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { makeThreadFamilyWireRecord } from "@/stores/epics/open-epic/test-support/thread-family-records";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { laneHostId, publishBot } from "./chat-tile-old-history-harness";

// The chat is published, so its tile keeps its session while the task's list
// lacks it.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => ({
    data: {
      chats: [
        {
          identity: {
            taskId: "epic-queue-edit-steer",
            chatId: "chat-1",
            ownerUserId: "owner-1",
          },
          ownerHostId: "host-test",
          publishedAt: 1,
          metadataUpdatedAt: 1,
        },
      ],
    },
    isEnabled: true,
    fetchStatus: "idle",
    refetch: () => Promise.resolve(),
  }),
}));

const EYE = "courier-detailed-view-toggle";

function epicStore() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle.store;
}

async function mount(): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  await settleLegendList();
}

/** The task's chat list answers with no chats. */
async function answerWithoutTheChat(): Promise<void> {
  act(() => {
    epicStore().getState().applyChatRecords([], null);
    epicStore().getState().markChatRecordListAuthoritative();
  });
  await waitFor(() => {
    expect(epicStore().getState().chats.byId[CHAT_ARTIFACT.id]).toBeUndefined();
  });
  await settleLegendList();
}

function list(): HTMLElement {
  return screen.getByTestId("chat-messages-scroll");
}

function focusedRows(): number {
  return screen.queryAllByTestId("courier-bubble-line").length;
}

/** A bot's chat, loaded and shown Focused. */
async function mountBot(): Promise<HTMLElement> {
  await mount();
  publishBot({ version: 1, state: "new" }, 2);
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  await settleLegendList();
  expect(screen.getByTestId(EYE)).toBeTruthy();
  expect(focusedRows()).toBeGreaterThan(0);
  return list();
}

beforeEach(() => {
  resetQueueEditTileTest();
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
  resetNegotiatedManifests();
});

describe("a chat list answer without the open chat", () => {
  it("keeps the eye and the Focused list", async () => {
    const focused = await mountBot();

    await answerWithoutTheChat();

    expect(screen.queryByTestId(EYE)).not.toBeNull();
    expect(list()).toBe(focused);
    expect(focusedRows()).toBeGreaterThan(0);

    publishBot({ version: 1, state: "new" }, 3);
    await settleLegendList();

    expect(screen.queryByTestId(EYE)).not.toBeNull();
    expect(list()).toBe(focused);
    expect(focusedRows()).toBeGreaterThan(0);
  });

  it.each([
    [
      "its row is removed",
      () => {
        act(() => {
          epicStore()
            .getState()
            .applyChatRecordDeltas([
              {
                kind: "remove",
                epicId: EPIC_ID,
                chatId: CHAT_ARTIFACT.id,
                ownerUserId: "owner-1",
                originHostId: laneHostId(),
                ownerEpoch: 0,
                reason: "deleted",
              },
            ]);
        });
        return Promise.resolve();
      },
    ],
    [
      "its session closed",
      async () => {
        await answerWithoutTheChat();
        act(() => {
          chatHarness.callbacks().onConnectionStatus(
            "closed",
            {
              kind: "fatalError",
              signInVerdict: null,
              details: {
                code: "CHAT_NOT_VISIBLE",
                reason: "Chat is not visible",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            },
            null,
            null,
          );
        });
      },
    ],
  ])("keeps the eye once %s", async (_name, lose) => {
    await mountBot();

    await lose();
    await settleLegendList();

    expect(epicStore().getState().chats.byId[CHAT_ARTIFACT.id]).toBeUndefined();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Detailed view", pressed: false }),
    );
    await settleLegendList();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Leave detailed view",
        pressed: true,
      }),
    );
    await settleLegendList();
    expect(
      screen.getByRole("button", { name: "Detailed view", pressed: false }),
    ).toBe(screen.getByTestId(EYE));
  });

  it.each(["deleted", "revoked"] as const)(
    "drops Try again when the cloud still lists a chat marked %s on its host",
    async (reason) => {
      await mount();
      const host = laneHostId();
      const remove = (ownerUserId: string, originHostId: string) =>
        act(() => {
          epicStore()
            .getState()
            .applyChatRecordDeltas([
              {
                kind: "remove",
                epicId: EPIC_ID,
                chatId: CHAT_ARTIFACT.id,
                ownerUserId,
                originHostId,
                ownerEpoch: 0,
                reason,
              },
            ]);
        });
      act(() => {
        recordNegotiatedHostMethods(host, ["epic.retryChatMigration"]);
        chatHarness.callbacks().onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: {
            kind: "historical",
            historical: { state: "unchecked", reason: "no-evidence" },
          },
          accessVerdict: { kind: "refused", code: "unchecked-no-evidence" },
          publication: { kind: "published" },
        });
      });
      await answerWithoutTheChat();
      expect(screen.getByTestId("chat-migration-retry")).not.toBeNull();
      remove("other-owner", host);
      remove("owner-1", "other-host");
      expect(screen.getByTestId("chat-migration-retry")).not.toBeNull();
      remove("owner-1", host);
      expect(screen.getByText("Host chat content")).toBeTruthy();
      expect(screen.queryByTestId("chat-migration-retry")).toBeNull();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    },
  );

  it("shows no eye for a chat the list never held", async () => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    await mount();
    cleanup();
    await answerWithoutTheChat();

    await mount();

    expect(list()).toBeTruthy();
    expect(screen.queryByTestId(EYE)).toBeNull();
  });
});

/** The task's chat list answers with exactly `rows`. */
function answer(rows: Parameters<typeof listChatRecords>[1]): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  act(() => {
    listChatRecords(handle, rows);
  });
}

describe("the chat rows an open chat's tile reads", () => {
  it("are the current answer's, plus the open chat as last listed", async () => {
    await mount();
    const rows = createOpenChatRows("open");
    const read = () => rows.read(epicStore().getState()).chats;
    answer([
      chatListRow("open", "Open chat", 1),
      chatListRow("renamed", "Old title", 1),
      chatListRow("left-out", "Left out", 1),
    ]);
    expect(Object.keys(read().byId)).toEqual(
      expect.arrayContaining(["open", "renamed", "left-out"]),
    );

    answer([
      chatListRow("renamed", "New title", 2),
      chatListRow("added", "Added", 1),
    ]);
    const after = read();

    expect.soft(after.byId).toMatchObject({
      open: { title: "Open chat" },
      added: { title: "Added" },
      renamed: { title: "New title" },
    });
    expect.soft(Object.hasOwn(after.byId, "left-out")).toBe(false);
    expect
      .soft([...after.allIds].sort())
      .toEqual(Object.keys(after.byId).sort());

    const state = epicStore().getState();
    act(() => {
      state.setChatRecordListFailed(true);
    });
    expect(epicStore().getState()).not.toBe(state);
    expect(read()).toBe(after);
  });

  it("keep an open thread's bot while the answer lacks it", async () => {
    await mount();
    const rows = createOpenChatRows("thread");
    const read = () => rows.read(epicStore().getState()).chats;
    const bot = makeThreadFamilyWireRecord("bot", null, undefined, "bot");
    const thread = makeThreadFamilyWireRecord("thread", "bot", "bot", "thread");
    answer([bot, thread, chatListRow("left-out", "Left out", 1)]);
    expect(Object.keys(read().byId)).toEqual(
      expect.arrayContaining(["bot", "thread", "left-out"]),
    );

    answer([chatListRow("added", "Added", 1)]);
    const without = read();

    expect.soft(without.byId).toMatchObject({
      thread: { title: "thread" },
      bot: { title: "bot" },
      added: { title: "Added" },
    });
    expect.soft(Object.hasOwn(without.byId, "left-out")).toBe(false);

    answer([{ ...bot, title: "Renamed bot", revision: 2 }]);
    const withBot = read();

    expect.soft(withBot.byId).toMatchObject({
      thread: { title: "thread" },
      bot: { title: "Renamed bot" },
    });
    expect.soft(Object.hasOwn(withBot.byId, "added")).toBe(false);
  });
});
