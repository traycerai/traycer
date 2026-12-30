import "./chat-tile-queue-edit-stubs";
import {
  setEvictedTileTabSelected,
  setEvictedTilePaneVisible,
  resetEvictedTilePaneVisible,
} from "./chat-tile-evicted-send-pane-visibility-state";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { create } from "zustand";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  settleLegendList,
  setLegendListScrollContainerScrollHeightOverride,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
  clearChatLiveMove,
} from "@/lib/chats/chat-live-move-state";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import { parseRecordFixture } from "@/stores/chats/__tests__/parse-record-fixture";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  renderChatTile,
  renderChatTileOverPrewarm,
  EPIC_ID,
} from "./chat-tile-queue-edit-harness";
import { publishChat } from "./chat-tile-old-history-harness";
import {
  emitPaged,
  personMessage,
  sends,
  skeletonOf,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";
import {
  resetPagedTileTest,
  cleanUpPagedTileTest,
  loadingState,
  listRows,
  connect,
} from "./chat-tile-paged-scene";

// The serving subscription and the destination's transcript arrive independently.
const useCatchingUp = create(() => false);
vi.mock("@/lib/chats/chat-serving-witness", async (original) => ({
  ...(await original<typeof import("@/lib/chats/chat-serving-witness")>()),
  useChatLiveTransferCatchingUp: () => useCatchingUp(),
}));
function transfer(active: boolean): void {
  act(() => useCatchingUp.setState(active, true));
}

const firstHost = CHAT_ARTIFACT.hostId;
const streams: (PagedStream & { hostId: string })[] = [];
beforeEach(() => {
  resetPagedTileTest();
  setLegendListScrollContainerScrollHeightOverride(700);
  __setChatStreamClientFactoryForTests((_epic, _chat, callbacks, hostId) => {
    streams.push({ callbacks, hostId, rangeRequests: [] });
    return {
      sendAction: vi.fn(),
      accessPublicationProtocolSupported: () => true,
      focusedIndexProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      spokenSendProtocolSupported: () => true,
      requestTranscriptRange: vi.fn(),
      requestTurn: () => true,
      requestResnapshot: vi.fn(),
      heldRecordsLine: () => null,
      close: vi.fn(),
    };
  });
});
afterEach(() => {
  cleanUpPagedTileTest();
  resetChatLiveMovesForTests();
  resetEvictedTilePaneVisible();
  useCatchingUp.setState(false, true);
  streams.length = 0;
  CHAT_ARTIFACT.hostId = firstHost;
});

const messages = [personMessage("first", 1), ...sends(0, 1)];
function answer(stream: PagedStream, focused: boolean, tagged: boolean): void {
  const skeleton = skeletonOf(messages).map((r) =>
    focused ? { ...r, focusedClass: "drawn" as const } : r,
  );
  const { callbacks } = stream;
  connect(stream);
  emitPaged(
    {
      ...stream,
      callbacks: {
        ...callbacks,
        onWindowedSnapshot(frame) {
          if (!tagged) return callbacks.onWindowedSnapshot(frame);
          const turns = messages.map((m, i) => ({
            turnId:
              m.role === "assistant" ? "t/" + m.turnId : "m/" + m.messageId,
            state: "present",
            terminal: true,
            order: [{ kind: "message", id: m.messageId, tag: "v1" }],
            placement: {
              epoch: 0,
              indexRevision: 2,
              rows: [
                {
                  rowId: skeleton[i].rowId,
                  ordinal: i,
                  hidden: false,
                  context: {},
                },
              ],
            },
          }));
          const snapshot = {
            ...frame.snapshot,
            indexRevision: null,
            publication: { kind: "published" },
            chatRole: { kind: "bot" },
            accessVerdict: { kind: "allowed" },
            recordIndexRevision: 2,
            turns,
            liveTurnIds: [],
            tail: {
              ...frame.snapshot.tail,
              rowIds: skeleton.map((r) => r.rowId),
              recordTags: {
                messages: Object.fromEntries(
                  messages.map((m) => [m.messageId, "v1"]),
                ),
                events: {},
              },
            },
          };
          if (!callbacks.onRecordFrame)
            throw new Error("No tagged subscription");
          callbacks.onRecordFrame(parseRecordFixture({ ...frame, snapshot }));
        },
      },
    },
    { messages, epoch: 0, focused, skeleton },
    0,
    [],
  );
}

async function destination(
  revision: number,
): Promise<PagedStream & { hostId: string }> {
  const hostId = CHAT_ARTIFACT.hostId;
  await waitFor(() =>
    expect(streams.some((stream) => stream.hostId === hostId)).toBe(true),
  );
  publishChat(
    {
      originHostId: hostId,
      ownerEpoch: revision,
      oldHistory: { version: 1, state: "new" },
    },
    revision,
  );
  const stream = streams.findLast((s) => s.hostId === hostId);
  if (!stream) throw new Error("Missing subscription");
  return stream;
}

async function expectShown(): Promise<void> {
  await advanceLegendListFrames(36);
  expect(listRows()).toBe(2);
  expect(loadingState()?.getAttribute("data-testid")).toBeUndefined();
  expect(
    document.querySelector("[data-row-key]")?.closest(".invisible"),
  ).toBeNull();
}

for (const focused of [true, false]) {
  for (const tagged of [true, false]) {
    it.each([1000, 8000])(
      `keeps the ${focused ? "Focused" : "Detailed"} 1.${tagged ? 83 : 82} list visible when the transfer ends after %i ms`,
      async (delay) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, !focused);
        renderChatTile();
        const stream = await destination(2);
        transfer(true);
        answer(stream, focused, tagged);
        await expectShown();
        await advanceLegendListTime(delay);
        transfer(false);
        await checkFrames(true);
      },
    );
  }
}

it.each(["initiator", "early"])(
  "keeps the list visible for the %s window",
  async (kind) => {
    if (kind === "initiator")
      beginChatLiveMove({
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        sourceHostId: "host-source",
        targetHostId: firstHost,
        targetLabel: "Studio",
        carriedMessages: messages,
        carriedTranscriptWindow: null,
        retry: null,
      });
    else transfer(true);
    renderChatTile();
    answer(await destination(2), true, true);
    await expectShown();
    act(() => clearChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id));
    transfer(false);
    await expectShown();
  },
);

it("allows the new store its first layout but never covers its rows when moving back", async () => {
  const tile = renderChatTile();
  answer(await destination(2), true, true);
  await expectShown();
  for (const [index, hostId] of ["host-other", firstHost].entries()) {
    const count = streams.length;
    CHAT_ARTIFACT.hostId = hostId;
    tile.rerender();
    await settleLegendList();
    const stream = await destination(3 + index);
    if (index === 0)
      expect(streams.indexOf(stream)).toBeGreaterThanOrEqual(count);
    if (index === 1) transfer(true);
    answer(stream, true, true);
    const cover = screen.queryByTestId("chat-tile-preparing");
    if (index === 0) expect(cover).not.toBeNull();
    else expect(cover).toBeNull();
    await expectShown();
    transfer(false);
    await expectShown();
  }
});

it("waits for first layout again on a fresh mount after a move", async () => {
  const tile = renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, true, false);
  await expectShown();
  transfer(false);
  await expectShown();
  tile.unmount();
  __getChatSessionRegistryForTests().forceReleaseWhere(EPIC_ID, () => true);
  renderChatTile();
  await waitFor(() => expect(streams.length).toBeGreaterThan(1));
  const next = await destination(3);
  expect(next).not.toBe(stream);
  answer(next, true, false);

  expect(screen.queryByTestId("chat-tile-preparing")).not.toBeNull();
  await checkFrames(false);
});

it.each(["pane", "tab", "hidden tab", "hidden pane", "prewarm"])(
  "finishes a transfer measured behind another %s",
  async (kind) => {
    const show = kind.includes("tab")
      ? setEvictedTileTabSelected
      : setEvictedTilePaneVisible;
    const initiallyHidden = kind.startsWith("hidden") || kind === "prewarm";
    if (initiallyHidden) show(false);
    if (kind === "prewarm") renderChatTileOverPrewarm();
    else renderChatTile();
    const stream = await destination(2);
    if (!initiallyHidden) show(false);
    transfer(true);
    answer(stream, true, true);
    await settleLegendList();
    await settleLegendList();
    transfer(false);
    expect(screen.queryByTestId("chat-tile-preparing")).not.toBeNull();
    show(true);
    await checkFrames(false);
  },
);

// Inspect each frame, including the first frame after the witness changes.
async function checkFrames(alreadyVisible: boolean): Promise<void> {
  const frames: string[] = [];
  for (let i = 0; i < 36; i++) {
    await advanceLegendListFrames(1);
    const visible = [...document.querySelectorAll("[data-row-key]")].some(
      (row) => !row.closest(".invisible, .opacity-0"),
    );
    if (loadingState() !== null) frames.push("cover");
    else frames.push(visible ? "rows" : "blank");
  }

  expect(frames).not.toContain("blank");
  if (alreadyVisible) expect(frames).not.toContain("cover");
  expect(frames.at(-1)).toBe("rows");
}
it.each(["immediate", "during measurement", "twice", "offline"])(
  "draws every frame when the handoff is %s",
  async (mode) => {
    renderChatTile();
    const stream = await destination(2);
    if (mode !== "during measurement") transfer(true);
    answer(stream, true, true);
    if (mode === "during measurement") transfer(true);
    if (mode !== "immediate") await expectShown();
    if (mode === "offline")
      act(() =>
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
    transfer(false);
    await checkFrames(mode !== "immediate");
    if (mode === "twice") {
      transfer(true);
      await expectShown();
      transfer(false);
      await checkFrames(true);
    }
  },
);

it("ends the cover without a list on an empty destination", async () => {
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  connect(stream);
  emitPaged(
    stream,
    { messages: [], skeleton: [], epoch: 0, focused: true },
    0,
    [],
  );
  transfer(false);
  await settleLegendList();
  expect(loadingState()).toBeNull();
  expect(listRows()).toBe(0);
});

it("can switch views after returning to a hidden tab before the transfer ends", async () => {
  setEvictedTileTabSelected(false);
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, true, false);
  await settleLegendList();
  setEvictedTileTabSelected(true);
  await expectShown();
  transfer(false);
  await checkFrames(true);
  act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
  await settleLegendList();
  const detailed = streams[1];
  expect(detailed).toBeDefined();
  answer(detailed, false, false);
  await expectShown();
  act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));
  await expectShown();
});
