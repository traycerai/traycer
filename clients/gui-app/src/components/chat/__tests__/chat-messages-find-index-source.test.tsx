import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  scene,
  settle,
  TRANSCRIPT,
  UNFOLDED,
} from "./chat-messages-old-history-helpers";

/**
 * What the list asks find's index for, by the view it draws. The sources
 * themselves reach a host these tests do not provide.
 */

const asked = vi.hoisted(() => ({
  last: null as { corpus: string; drawsNames: boolean } | null,
}));

vi.mock("@/components/chat/chat-find-index-source", () => ({
  ChatFindIndexSource: (
    props: Pick<ChatFindIndexFeedArgs, "corpus" | "drawsNames">,
  ) => {
    asked.last = { corpus: props.corpus, drawsNames: props.drawsNames };
    return null;
  },
}));

vi.mock("@/components/chat/chat-find-index-read-source", () => ({
  ChatFindIndexReadSource: () => null,
}));

beforeEach(() => {
  installOldHistoryEnvironment();
  asked.last = null;
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

describe("the index find asks for", () => {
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

      expect(asked.last).toEqual({ corpus, drawsNames });
    },
  );
});
