import { afterEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  clearNewTaskBots,
  noteNewTaskBot,
} from "@/lib/bots-in-tasks/new-task-bot";
import { transcriptIndexToOpen } from "@/lib/chats/transcript-index-to-open";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-index-to-open";
const HOST = "host-a";

afterEach(() => {
  clearNewTaskBots();
  coolAllEpics();
});

/** The index `chatId` opens in, in a task holding `chats`. */
function indexFor(
  chatId: string,
  chats: ReadonlyArray<ChatProjection>,
): string {
  warmEpic(EPIC_ID, chats);
  return transcriptIndexToOpen({ epicId: EPIC_ID, chatId, hostId: HOST });
}

function bot(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { chatKind: "bot", ...overrides });
}

describe("transcriptIndexToOpen", () => {
  it("opens a bot's chat Focused", () => {
    expect(indexFor("a-bot", [bot("a-bot", {})])).toBe("focused");
  });

  it("opens a thread Focused", () => {
    expect(
      indexFor("a-thread", [
        bot("its-bot", {}),
        chatProjection("a-thread", {
          parentId: "its-bot",
          threadOf: "its-bot",
        }),
      ]),
    ).toBe("focused");
  });

  it("opens a worker's chat Detailed", () => {
    expect(
      indexFor("a-worker", [
        bot("its-bot", {}),
        chatProjection("a-worker", { chatKind: "agent", parentId: "its-bot" }),
      ]),
    ).toBe("detailed");
  });

  it("opens a bot the person keeps in Detailed view Detailed", () => {
    setCourierDetailedView("kept-detailed", true);

    expect(indexFor("kept-detailed", [bot("kept-detailed", {})])).toBe(
      "detailed",
    );
  });

  it("opens a bot with unavailable history Focused, whatever view was chosen", () => {
    setCourierDetailedView("unavailable", true);

    expect(
      indexFor("unavailable", [
        bot("unavailable", {
          oldHistory: {
            version: 1,
            state: "unavailable",
            reason: "no-evidence",
          },
        }),
      ]),
    ).toBe("focused");
  });

  it("opens a new task's first bot Focused before the task lists it", () => {
    noteNewTaskBot(HOST, EPIC_ID, "first-bot");

    expect(indexFor("first-bot", [])).toBe("focused");
  });
});
