/**
 * Find in a bot's focused view over a windowed transcript, through the real
 * list: a hit the host names on an unloaded row is read, and kept only where
 * the view draws the text.
 */
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { assistantRecord } from "@/components/epic-canvas/__tests__/chat-tile-courier-reactions-fixtures";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  skeletonEntry,
  span,
  windowOf,
  type SpanFixture,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mountWithFind,
  proseRow,
  rowOf,
  scene,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { setLegendListScrollContainerScrollHeightOverride } from "./legend-list-test-environment";

const host = vi.hoisted((): { client: HostClient<HostRpcRegistry> | null } => ({
  client: null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => host.client,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: mockLocalHostEntry.hostId,
    requestContextUserId: "user-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
  }),
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const HIT_ID = "message-old";
/** The id `bubbleRow` gives the newest row of the tail. */
const NEWEST_ROW = bubbleRow(23, "", 0, false).id;
const TURN_ROW = `assistant:turn-${HIT_ID}`;
const STEER_ROW = "message-steer";
const TAIL_ROW = `${TURN_ROW}:part:1`;
/** The ordinal the old record's first row sits at. */
const HIT_ORDINAL = 1;
const MAY_MATCH = /older message may match/;

function hostAnswering(): HostClient<HostRpcRegistry> {
  let requests = 0;
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: () => mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requests += 1;
        return `req-${String(requests)}`;
      },
      handlers: {
        "chat.find": () => ({
          hits: [{ messageId: HIT_ID, createdAt: 200 }],
          nextCursor: null,
        }),
        "chat.locateRow": () => ({
          found: true,
          ordinal: HIT_ORDINAL,
          epoch: 1,
        }),
      },
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return client.createRequester(mockLocalHostEntry);
}

/** A row of the old record, as the full transcript renders it. */
function ofRecord(row: ChatMessage, id: string): ChatMessage {
  return { ...row, id, persistentMessageId: HIT_ID };
}

/**
 * The chat with `old` rows of one record not loaded, between the person's first
 * message and a long loaded tail whose last bubble holds the word too.
 */
function chat(old: readonly ChatMessage[]): {
  readonly unread: readonly ChatMessage[];
  readonly read: readonly ChatMessage[];
  readonly windowFor: (loaded: boolean) => TranscriptWindow;
} {
  const first = { ...userRow(0, "Any news?", 100), id: "message-first" };
  const tail = Array.from({ length: 14 }, (_unused, index) =>
    bubbleRow(
      10 + index,
      index === 13 ? "A recent needle" : `Update ${String(index)}`,
      1_000 + index,
      false,
    ),
  );
  const ids = [first, ...old, ...tail].map((row) => row.id);
  const tailFrom = 1 + old.length;
  const record: Message = assistantRecord(HIT_ID, 200, []);
  return {
    unread: [first, ...tail],
    read: [first, ...old, ...tail],
    windowFor: (loaded) => {
      const spans: SpanFixture[] = [
        span(0, ids.slice(0, 1)),
        span(
          tailFrom,
          tail.map((row) => row.id),
        ),
      ];
      if (loaded) {
        spans.push({
          fromOrdinal: HIT_ORDINAL,
          rowIds: old.map((row) => row.id),
          messages: [record],
        });
      }
      return windowOf({
        rowCount: ids.length,
        spans: spans.toSorted((a, b) => a.fromOrdinal - b.fromOrdinal),
        skeleton: ids.map((id) => ({
          ...skeletonEntry(id),
          role:
            id === "message-first" || id === STEER_ROW ? "user" : "assistant",
        })),
        skeletonComplete: true,
        invalidated: false,
      });
    },
  };
}

/** Where the newest row is drawn on the screen. */
function screenTopOfNewest(): number {
  const row = rowOf(NEWEST_ROW);
  if (row === null) throw new Error("expected the newest row");
  return row.getBoundingClientRect().top;
}

/** Searches, steps back onto the host's hit, and hydrates its row when asked. */
async function stepOntoOldHit(old: readonly ChatMessage[]) {
  host.client = hostAnswering();
  const transcript = chat(old);
  const asked: number[] = [];
  const view = mountWithFind({
    ...scene(null, transcript.unread),
    transcriptWindow: transcript.windowFor(false),
    windowedHostId: mockLocalHostEntry.hostId,
    onFindReadOrdinalChange: (ordinal) => {
      if (ordinal !== null) asked.push(ordinal);
    },
  });
  setLegendListScrollContainerScrollHeightOverride(3_000);
  await settle();
  const adapter = view.adapter();
  act(() => {
    void adapter.search({ requestId: 1, query: "needle", matchCase: false });
  });
  await waitFor(() => {
    expect(adapter.getSnapshot().coverageMessage).toMatch(MAY_MATCH);
  });
  await settle();
  expect(adapter.getSnapshot()).toMatchObject({ current: 1, total: 1 });
  const newestTop = screenTopOfNewest();

  act(() => {
    void adapter.previous();
  });
  await waitFor(() => {
    expect(asked).toContain(HIT_ORDINAL);
  });
  view.update({
    messages: transcript.read,
    transcriptWindow: transcript.windowFor(true),
  });
  await settle();
  return { adapter, newestTop };
}

/** The row the active match is painted in. */
function activeRowId(adapterActiveUnitId: string | null): string | null {
  const unit = Array.from(
    document.querySelectorAll<HTMLElement>("[data-chat-find-unit]"),
  ).find((element) => element.dataset.chatFindUnit === adapterActiveUnitId);
  return (
    unit?.closest<HTMLElement>("[data-row-key]")?.dataset.messageId ?? null
  );
}

const steer = { ...userRow(1, "Also the dates", 210), id: STEER_ROW };

describe("an index hit in a bot's focused view", () => {
  it.each([
    [
      "a turn the view hides",
      [ofRecord(proseRow(2, "A private needle", 200, false), TURN_ROW)],
    ],
    [
      "a turn only whose hidden last row holds the word",
      [
        ofRecord(bubbleRow(2, "The notes are done", 200, false), TURN_ROW),
        steer,
        ofRecord(proseRow(3, "A private needle", 220, false), TAIL_ROW),
      ],
    ],
  ])("is dropped on %s, without moving the view", async (_what, old) => {
    const { adapter, newestTop } = await stepOntoOldHit(old);

    expect(adapter.getSnapshot()).toMatchObject({ current: 1, total: 1 });
    expect(adapter.getSnapshot().coverageMessage ?? "").not.toMatch(MAY_MATCH);
    // The rows on screen stay put: the unread row's line above them goes.
    expect(screenTopOfNewest()).toBe(newestTop);
  });

  it("is kept and landed on the listed row when a hidden row follows it", async () => {
    const { adapter } = await stepOntoOldHit([
      ofRecord(bubbleRow(2, "An old needle", 200, false), TURN_ROW),
      steer,
      ofRecord(proseRow(3, "Private notes", 220, false), TAIL_ROW),
    ]);

    expect(adapter.getSnapshot()).toMatchObject({ current: 1, total: 2 });
    expect(rowOf(TURN_ROW)).not.toBeNull();
    expect(activeRowId(adapter.getSnapshot().activeUnitId)).toBe(TURN_ROW);
  });
});
