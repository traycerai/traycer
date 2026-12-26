import {
  ROWS,
  NEWEST,
  SAVED,
  rowId,
  botChat,
  streams,
  requestResnapshot,
  openOnNewestRow,
  loadingState,
  listRows,
  rowsOnScreen,
  placeholdersOnScreen,
  answerWhileLoading,
  answerAll,
  sendIndex,
  ordinalsOf,
} from "./chat-tile-first-screen-harness";
import { describe, expect, it } from "vitest";
import { act, screen } from "@testing-library/react";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  answerRange,
  emitPaged,
  personMessage,
  skeletonOf,
  type PagedChat,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";

describe("a restored chat whose index resets", () => {
  const original = botChat(false);
  const messages = [
    ...original.messages.slice(0, NEWEST - 1),
    personMessage("changed-key", 100 + NEWEST - 1),
    personMessage("provider-key", 100 + NEWEST),
  ];
  const replacement: PagedChat = {
    ...original,
    epoch: original.epoch + 1,
    messages,
    skeleton: skeletonOf(messages),
  };

  function resetIndex(stream: PagedStream) {
    act(() => {
      stream.callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        epoch: replacement.epoch,
        rowCount: ROWS,
        indexRevision: ROWS,
        changes: [{ type: "reindexed" }],
      });
    });
  }

  function expectLoading() {
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);
  }

  function expectRevealed() {
    expect(loadingState()).toBeNull();
    expect(screen.queryByTestId("chat-tile-preparing")).toBeNull();
    expect(screen.queryByText("Loading conversation…")).toBeNull();
  }

  it("waits through a reset for the new first screen, then reveals it without placeholders", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    const stream = await openOnNewestRow(original);
    expectLoading();
    const oldRequest = stream.rangeRequests.shift();
    if (!oldRequest) throw new Error("no first screen request");

    resetIndex(stream);
    expect(requestResnapshot).toHaveBeenCalledTimes(1);
    expectLoading();
    emitPaged(stream, replacement, NEWEST, []);
    expectLoading();
    answerRange(stream, original, oldRequest);
    await advanceLegendListTime(2_100);
    expectLoading();
    expect(stream.rangeRequests[0]?.epoch).toBe(replacement.epoch);

    expect(answerWhileLoading(stream, replacement)).toContain(NEWEST - 1);
    expect(placeholdersOnScreen()).toBe(0);
    await settleLegendList();
    expectRevealed();
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining(["changed-key", "provider-key"]),
    );
    expect(placeholdersOnScreen()).toBe(0);
  });

  it("does not bring loading back on a reset just after the first reveal", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    const stream = await openOnNewestRow(original);
    expectLoading();
    answerWhileLoading(stream, original);
    await settleLegendList();
    expectRevealed();
    expect(rowsOnScreen()).toContain(rowId(NEWEST));

    resetIndex(stream);
    expect(requestResnapshot).toHaveBeenCalledTimes(1);
    expectRevealed();
    emitPaged(stream, replacement, NEWEST, []);
    expectRevealed();
    await answerAll(stream, replacement);
    expectRevealed();
    expect(rowsOnScreen()).toContain("provider-key");
  });
});

describe("a switch to Detailed whose stream does not answer", () => {
  it("shows the loading state after two seconds, until the screen it opens on is loaded", async () => {
    const focused = botChat(true);
    const stream = await openOnNewestRow(focused);
    answerWhileLoading(stream, focused);
    await settleLegendList();

    act(() => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
    });
    expect(streams).toHaveLength(2);
    await advanceLegendListTime(1_999);
    expect(loadingState()).toBeNull();
    expect(listRows()).toBeGreaterThan(0);

    await advanceLegendListTime(1);
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);

    const detailed = botChat(false);
    const beside = streams[1];
    act(() => {
      beside.callbacks.onConnectionStatus("open", null, null, null);
    });
    emitPaged(beside, detailed, NEWEST, []);
    expect(loadingState()).not.toBeNull();
    const answered = answerWhileLoading(beside, detailed);
    await settleLegendList();

    expect(answered).toContain(NEWEST - 1);
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining([rowId(NEWEST - 1), rowId(NEWEST)]),
    );
  });
});

describe("a view loaded behind the one on screen", () => {
  it("holds the newest rows for a reader at the end, though it was left further up itself", async () => {
    saveChatTabState({
      identity: {
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        hostId: CHAT_ARTIFACT.hostId,
      },
      mode: "free-scrolling",
      anchorMessageId: rowId(SAVED),
      anchorRowKey: rowId(SAVED),
      anchorIndex: SAVED,
      offset: 0,
    });
    const focused = botChat(true);
    const stream = await openOnNewestRow(focused);
    await answerAll(stream, focused);
    // The chat has been quiet for long enough, and its older rows are read.
    for (let waited = 0; streams.length < 2 && waited < 10; waited += 1) {
      await advanceLegendListTime(1_000);
      await answerAll(stream, focused);
    }
    const behind = streams[1];
    const detailed = botChat(false);
    sendIndex(behind, detailed);
    expect(behind.rangeRequests.map(ordinalsOf)).toEqual([
      [NEWEST - 9, NEWEST - 1],
    ]);
    await answerAll(behind, detailed);

    act(() => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
    });

    expect(loadingState()).toBeNull();
    await settleLegendList();
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(placeholdersOnScreen()).toBe(0);
    expect(behind.rangeRequests).toEqual([]);
  });
});
