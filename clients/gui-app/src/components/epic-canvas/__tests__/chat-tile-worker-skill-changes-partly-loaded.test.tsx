/** What the bot's workers changed, in a bot's chat of which its host sends only parts. */
import "./chat-tile-queue-edit-stubs";
import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import {
  answerRange,
  emitIndexPiece,
  emitReindexed,
  emitTail,
  emitWindowedSnapshot,
  FIRST_EPOCH,
  loadingRows,
  rowNaming,
} from "./chat-tile-windowed-test-support";

/** What the tile's calls to the skill store reach. */
const store = vi.hoisted(
  (): { shell: { readonly request: unknown } | null } => ({ shell: null }),
);

vi.mock("@/hooks/skill-store/use-skill-store-reads", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/skill-store/use-skill-store-reads")
  >()),
  useSkillStoreViewer: () => ({
    auth: { skillsRequest: store.shell?.request },
    userId: "owner-1",
  }),
}));

let shell: SkillStoreShell;

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  shell = new SkillStoreShell();
  store.shell = shell;
});

afterEach(() => {
  cleanUpQueueEditTileTest();
});

/** Work of the bot's that the Focused view does not draw. */
function read(blockId: string, timestamp: number): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp,
    toolName: "Read",
    error: null,
  };
}

/** What each skills line of the chat says, from the top. */
function skillsLines(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-courier-skill-line]"),
    saidBy,
  );
}

describe("the skill changes of a bot's workers in a partly loaded chat", () => {
  it("does not draw a change of a turn that is not loaded in the turn before it", async () => {
    const first = [opening(), botSend()];
    const later = [
      assistantRecord("away", 200, [read("read-1", 200)]),
      assistantRecord("newest", 300, [read("read-2", 300)]),
    ];
    shell.workerChanges = [
      workerChange("notes", 250),
      workerChange("drafts", 350),
    ];
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitTail(first, 0);
    await settleLegendList();
    // The chat went on while this window was away from its host.
    emitTail([...first, ...later], 3);
    await settleLegendList();

    await waitFor(() => {
      expect(rowNaming("drafts")).toBe("assistant:turn-newest");
    });
    expect(screen.queryByText("notes")).toBeNull();
  });

  it("loads a silent turn again once a change in it is read, and draws the change", async () => {
    // A list no taller than the screen, so its first row is on it.
    setLegendListScrollContainerScrollHeightOverride(700);
    const answer = shell.hold("worker-changes");
    shell.workerChanges = [workerChange("notes", 20)];
    const silent = assistantRecord("silent", 10, [
      {
        type: "text",
        blockId: "text-1",
        status: "completed",
        timestamp: 10,
        // More than a chat keeps loaded.
        text: "x".repeat(TRANSCRIPT_WINDOW_MAX_BYTES + 1024),
      },
    ]);
    const chat = [silent, opening(), botSend()];
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitTail(chat, 1);
    await settleLegendList();
    expect(loadingRows()).toEqual(["0"]);

    // It draws nothing, so the chat lets it go with the next snapshot.
    answerRange(silent);
    await settleLegendList();
    emitTail(chat, 1);
    await settleLegendList();
    expect(loadingRows()).toEqual([]);

    answer();
    await waitFor(() => {
      expect(loadingRows()).toEqual(["0"]);
    });
    answerRange(silent);
    await waitFor(() => {
      expect(rowNaming("notes")).toBe("assistant:turn-silent");
    });
  });

  it("keeps the one line over several turns while the bot is woken and its host numbers the rows anew", async () => {
    const chat = [
      opening(),
      botSend(),
      ...[200, 300, 400].map((time) =>
        assistantRecord(`silent-${String(time)}`, time, [
          read(`read-${String(time)}`, time),
        ]),
      ),
    ];
    shell.workerChanges = [250, 350, 450].map((time) =>
      workerChange(`skill-${String(time)}`, time),
    );
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitTail(chat, 0);
    await settleLegendList();
    await waitFor(() => {
      expect(skillsLines()).toEqual(["Updated 3 skills"]);
    });

    const woken = [
      ...chat,
      { ...opening(), messageId: "message-woken", timestamp: 500 },
    ];
    const epoch = FIRST_EPOCH + 1;
    const seen: string[][] = [];
    for (const send of [
      () => emitReindexed(woken.length, epoch),
      () => emitWindowedSnapshot(woken, chat.length, epoch),
      // The first piece ends inside the line.
      () => emitIndexPiece(woken, 0, 3, epoch),
      () => emitIndexPiece(woken, 3, woken.length, epoch),
    ]) {
      send();
      await settleLegendList();
      seen.push(skillsLines());
    }
    expect(seen).toEqual(Array(4).fill(["Updated 3 skills"]));
  });
});
