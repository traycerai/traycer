import "./chat-tile-queue-edit-stubs";
import { resetEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { create } from "zustand";
import {
  advanceLegendListFrames,
  setLegendListScrollContainerScrollHeightOverride,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { parseRecordFixture } from "@/stores/chats/__tests__/parse-record-fixture";
import { CHAT_ARTIFACT } from "./chat-tile-queue-edit-harness";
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
  useChatLiveTransferTargetHostId: () =>
    useCatchingUp() ? CHAT_ARTIFACT.hostId : null,
}));
export function transfer(active: boolean): void {
  act(() => useCatchingUp.setState(active, true));
}

export const firstHost = CHAT_ARTIFACT.hostId;
export const streams: (PagedStream & { hostId: string })[] = [];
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
  resetEvictedTilePaneVisible();
  useCatchingUp.setState(false, true);
  streams.length = 0;
  CHAT_ARTIFACT.hostId = firstHost;
});

const messages = [personMessage("first", 1), ...sends(0, 1)];
export function answer(
  stream: PagedStream,
  focused: boolean,
  tagged: boolean,
): void {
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

export async function destination(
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

export async function expectShown(): Promise<void> {
  await advanceLegendListFrames(36);
  expect(listRows()).toBe(2);
  expect(loadingState()?.getAttribute("data-testid")).toBeUndefined();
  expect(
    document.querySelector("[data-row-key]")?.closest(".invisible"),
  ).toBeNull();
}

// Inspect each frame, including the first frame after the witness changes.
export async function checkFrames(alreadyVisible: boolean): Promise<void> {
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
