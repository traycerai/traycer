import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outsideArrival } from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type { ChatFindIndexRead } from "@/components/chat/chat-find-index";
import {
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import type { ChatFindCorpus } from "@traycer/protocol/host/chat-find/schemas";
import type { ChatFindIndexFeedArgs } from "@/hooks/chats/use-chat-find-index-feed";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  FOLDED,
  installOldHistoryEnvironment,
  mount,
  mountWithFind,
  rowOf,
  scene,
  sceneIdentity,
  settle,
  TRANSCRIPT,
  UNFOLDED,
  userRow,
} from "./chat-messages-old-history-helpers";

/**
 * What the list asks find's index for, by the view it draws. The sources
 * themselves reach a host these tests do not provide.
 */

type Feed = Pick<ChatFindIndexFeedArgs, "corpus" | "drawsNames" | "onAnswer">;
const asked = vi.hoisted<{
  last: Feed | null;
  read: ChatFindIndexRead | null;
}>(() => ({ last: null, read: null }));

vi.mock("@/components/chat/chat-find-index-source", () => ({
  ChatFindIndexSource: (props: Feed) => {
    asked.last = props;
    return null;
  },
}));

vi.mock("@/components/chat/chat-find-index-read-source", () => ({
  ChatFindIndexReadSource: (props: {
    readonly read: ChatFindIndexRead | null;
  }) => {
    asked.read = props.read;
    return null;
  },
}));

beforeEach(() => {
  installOldHistoryEnvironment();
  asked.last = null;
  asked.read = null;
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
  vi.restoreAllMocks();
});

describe("the index find asks for", () => {
  it("reads a missing note before opening its activity line and scrolling to the sentence", async () => {
    const row = userRow(0, "", 100);
    const record = outsideRow({
      ...priya(row.id, row.createdAt),
      note: { kind: "deleted" },
    });
    if (record.message.kind !== "external") throw new Error("Expected a note");
    const outside = outsideArrival(record.message, row.id, "ended");
    if (!outside) throw new Error("Expected a foldable note");
    const note = { ...row, externalMessage: record.message };
    const recent = userRow(1, "Recent message", 200);
    const windowFor = (loaded: boolean) =>
      windowOf({
        rowCount: 2,
        spans: loaded
          ? [{ ...span(0, [row.id, recent.id]), messages: [record] }]
          : [span(1, [recent.id])],
        skeleton: [
          { ...skeletonEntry(row.id), role: row.role, createdAt: 100, outside },
          { ...skeletonEntry(recent.id), role: recent.role, createdAt: 200 },
        ],
        skeletonComplete: true,
        invalidated: false,
      });
    const { adapter, update } = mountWithFind({
      ...scene(null, [recent]),
      boundWhenWindowed: true,
      transcriptWindow: windowFor(false),
    });
    await settle();
    const feed = asked.last;
    if (!feed) throw new Error("Expected the Find index");
    const hit = { messageId: row.id, createdAt: row.createdAt };
    const search = { query: "deleted", matchCase: false };
    act(() => {
      void adapter().search({ requestId: 1, ...search });
      feed.onAnswer({
        kind: "ready",
        search,
        hits: [hit],
        pages: 1,
        more: false,
        loadingMore: false,
      });
    });
    await settle();
    expect(asked.read).toEqual({ messageId: row.id, target: row.id });
    expect(rowOf(row.id)).toBeNull();
    expect(adapter().getSnapshot().total).toBe(0);
    expect(
      screen
        .getByTestId("outside-fold")
        .querySelector("button")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");

    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    update({ messages: [note, recent], transcriptWindow: windowFor(true) });
    await settle();

    const { activeUnitId, total } = adapter().getSnapshot();
    expect(total).toBe(1);
    const unit = rowOf(row.id)?.querySelector("[data-chat-find-unit]");
    expect(unit?.getAttribute("data-chat-find-unit")).toBe(activeUnitId);
    expect(unit?.textContent).toContain("Priya Shah deleted a message");
    expect(scroll.mock.instances).toContain(unit);
  });

  it.each<{
    readonly view: string;
    readonly courierSkin: boolean;
    readonly oldHistory: ChatOldHistory | null;
    readonly corpus: ChatFindCorpus;
    readonly drawsNames: boolean;
  }>([
    {
      view: "Focused",
      courierSkin: true,
      oldHistory: null,
      corpus: "conversation",
      drawsNames: true,
    },
    {
      view: "Focused over a folded old chat",
      courierSkin: true,
      oldHistory: FOLDED,
      corpus: "transcript",
      drawsNames: true,
    },
    {
      view: "a whole old chat",
      courierSkin: true,
      oldHistory: UNFOLDED,
      corpus: "transcript",
      drawsNames: false,
    },
    {
      view: "Detailed",
      courierSkin: false,
      oldHistory: null,
      corpus: "transcript",
      drawsNames: false,
    },
  ])(
    "asks as $view draws",
    async ({ courierSkin, oldHistory, corpus, drawsNames }) => {
      const rowIds = TRANSCRIPT.map((message) => message.id);
      mount({
        ...scene(oldHistory, TRANSCRIPT),
        courierSkin,
        boundWhenWindowed: true,
        transcriptWindow: windowOf({
          rowCount: rowIds.length,
          spans: [span(0, rowIds)],
          skeleton: rowIds.map((rowId) => skeletonEntry(rowId)),
          skeletonComplete: true,
          invalidated: false,
        }),
      });
      await settle();

      expect(asked.last).toMatchObject({ corpus, drawsNames });
    },
  );
});
