/**
 * When the text a host sends ahead of a chat's first snapshot is not drawn, and
 * when a service that starts to keep its bot out changes one that is.
 */
import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, screen } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  setBotServiceNeeds,
  type BotServiceNeed,
} from "@/stores/task-bots/bot-service-needs-store";
import {
  highlighted,
  jumpTo,
  mountedRow,
} from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  cleanUpPagedTileTest,
  emitTextAhead,
  leaveAt,
  listRows,
  loadingState,
  NEWEST,
  resetPagedTileTest,
  rowId,
  rowsOnScreen,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import {
  VIEWS,
  box,
  open,
  sayYes,
  sendText,
} from "./chat-tile-opening-text-scene";

const SLACK_KEEPS_IT_OUT: BotServiceNeed = {
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
  provider: "slack",
  reason: "permissions",
};

/** What the line of a service offers, or `null` where there is none. */
const serviceLine = (): string | null =>
  screen.queryByText(/Request new permissions|Kept out/)?.textContent ?? null;

beforeEach(resetPagedTileTest);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanUpPagedTileTest();
});

describe("the first screen boundary", () => {
  it.each([
    { shown: VIEWS[0], rows: 8 },
    { shown: VIEWS[2], rows: 4 },
  ])(
    "needs the last row of the first $shown.view screen ($rows rows)",
    async ({ shown, rows }) => {
      // 44 px per Focused row, 80 px per Detailed row.
      vi.stubGlobal("innerHeight", 320);
      const { stream, chat } = await open(shown, Promise.resolve());
      emitTextAhead(stream, chat, NEWEST - rows + 2, []);
      await settleLegendList();
      expect(loadingState()).not.toBeNull();
      expect(screen.queryByTestId("composer-editor")).toBeNull();

      emitTextAhead(stream, chat, NEWEST - rows + 1, []);
      await settleLegendList();
      expect(loadingState()).toBeNull();
      expect(rowsOnScreen()).toContain(rowId(NEWEST));
      expect(box()).not.toBeNull();
    },
  );

  it("opens from its first snapshot when no early text arrives", async () => {
    const { stream, chat } = await open(VIEWS[0], Promise.resolve());
    sayYes(stream, chat);

    await answerAll(stream, chat);

    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(screen.queryByTestId("composer-editor")).not.toBeNull();
  });
});

describe.each(VIEWS)(
  "a chat's text ahead of its first snapshot, $view on $on",
  (shown) => {
    it("is not drawn for a reader who left the chat above it", async () => {
      const left = 5;
      leaveAt(shown.view, left);
      const { stream, chat } = await open(shown, Promise.resolve());

      sendText(stream, chat);
      await settleLegendList();
      expect(loadingState()).not.toBeNull();
      expect(listRows()).toBe(0);

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(mountedRow(rowId(left))?.getBoundingClientRect().top).toBe(0);
    });

    it("is not drawn while a service keeps its bot out, whose line offers what the reader's role allows", async () => {
      onTestFinished(() => {
        setBotServiceNeeds(EPIC_ID, []);
      });
      setBotServiceNeeds(EPIC_ID, [SLACK_KEEPS_IT_OUT]);
      const { stream, chat } = await open(shown, Promise.resolve());
      sendText(stream, chat);
      await settleLegendList();
      expect(loadingState()).not.toBeNull();

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(loadingState()).toBeNull();
    });

    it("stays as it is when a service starts to keep its bot out, until the host says yes", async () => {
      onTestFinished(() => {
        setBotServiceNeeds(EPIC_ID, []);
      });
      const { stream, chat } = await open(shown, Promise.resolve());
      sendText(stream, chat);
      await settleLegendList();
      const drawn = rowsOnScreen();

      act(() => setBotServiceNeeds(EPIC_ID, [SLACK_KEEPS_IT_OUT]));
      await settleLegendList();
      expect(loadingState()).toBeNull();
      expect(rowsOnScreen()).toEqual(drawn);
      expect(serviceLine()).toBeNull();

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(serviceLine()).toBe("Request new permissions");
    });

    it("is not drawn while a message in it is to be jumped to", async () => {
      const { stream, chat } = await open(shown, Promise.resolve());
      jumpTo({ kind: "message", messageId: rowId(NEWEST - 16) });

      sendText(stream, chat);
      await settleLegendList();
      expect(loadingState()).not.toBeNull();

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(rowsOnScreen()).toContain(rowId(NEWEST - 16));
      expect(highlighted()).toBe(1);
    });
  },
);
