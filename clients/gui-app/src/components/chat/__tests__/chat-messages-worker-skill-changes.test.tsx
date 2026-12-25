import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assistantRowId,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  rowOf,
  scene,
  sendTool,
  settle,
  userRow,
  type Mounted,
  type SceneProps,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  WORKER_NAME,
  workerChange,
} from "@/components/chat/__tests__/worker-skill-change-fixture";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

/** A bot's chat in the Focused view, with the skill changes of its workers. */

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const MORNING = new Date(2026, 11, 21, 7, 0).getTime();

/** Which rows the list draws as still loading, by their place in the chat. */
function loadingRows(): (string | undefined)[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-testid="chat-transcript-placeholder-row"]',
    ),
    (row) => row.dataset.ordinal,
  );
}

/** What the chat's skills line says, or null while it draws none. */
function skillsLine(): string | null {
  const line = document.querySelector<HTMLElement>("[data-courier-skill-line]");
  return line === null ? null : saidBy(line);
}

/** The list's rows and window while only the rows `isLoaded` names are loaded. */
function partOf(
  rows: readonly ChatMessage[],
  isLoaded: (ordinal: number) => boolean,
): Pick<SceneProps, "messages" | "transcriptWindow"> {
  return {
    messages: rows.filter((_row, ordinal) => isLoaded(ordinal)),
    transcriptWindow: windowOf({
      rowCount: rows.length,
      spans: rows.flatMap((row, ordinal) =>
        isLoaded(ordinal) ? [span(ordinal, [row.id])] : [],
      ),
      skeleton: rows.map((row) => ({
        ...skeletonEntry(row.id),
        role: row.role,
        createdAt: row.createdAt,
      })),
      skeletonComplete: true,
      invalidated: false,
    }),
  };
}

/**
 * Plays what loads a chat's rows: it loads each row the list draws as loading,
 * then lets go of every row that drew nothing. Answers what it loaded, round by
 * round, and gives up after five.
 */
async function loadUntilStill(
  mounted: Mounted,
  rows: readonly ChatMessage[],
  workerSkillChanges: readonly WorkerSkillChange[],
): Promise<(string | undefined)[][]> {
  const load = async (isLoaded: (ordinal: number) => boolean) => {
    act(() => {
      mounted.update({ workerSkillChanges, ...partOf(rows, isLoaded) });
    });
    await settle();
  };
  const rounds: (string | undefined)[][] = [];
  while (rounds.length < 5) {
    const drawn = new Set(
      rows.flatMap((row, ordinal) => (rowOf(row.id) === null ? [] : [ordinal])),
    );
    await load((ordinal) => drawn.has(ordinal));
    const asked = loadingRows();
    if (asked.length === 0) break;
    rounds.push(asked);
    await load(
      (ordinal) => drawn.has(ordinal) || asked.includes(String(ordinal)),
    );
  }
  return rounds;
}

describe("the skill changes of a bot's workers in its chat", () => {
  it("loads the silent pieces of a cut turn once for each new change in it, and never again", async () => {
    const silentPiece = (index: number, piece: number): ChatMessage => ({
      ...proseRow(index, "Internal pass", MORNING + 30_000, false),
      id: assistantSliceRowId("turn-cut", piece, true),
    });
    const rows = [
      userRow(0, "When will it land?", MORNING + 10_000),
      bubbleRow(1, "All eight checks passed.", MORNING + 20_000, false),
      silentPiece(2, 0),
      {
        ...userRow(3, "And the docs?", MORNING + 30_000),
        sentAt: MORNING + 35_000,
      },
      silentPiece(4, 1),
      userRow(5, "Thanks", MORNING + 60_000),
      bubbleRow(6, "You are welcome.", MORNING + 70_000, false),
    ];
    const mounted = mount({
      ...scene(null, rows),
      ...partOf(rows, () => true),
    });
    await settle();
    expect(await loadUntilStill(mounted, rows, [])).toEqual([]);
    expect(skillsLine()).toBeNull();

    const notes = workerChange("notes", MORNING + 40_000);
    expect(await loadUntilStill(mounted, rows, [notes])).toEqual([["2", "4"]]);
    expect(skillsLine()).toBe("Updated notes");
    // The next read's answer holds the same change.
    expect(await loadUntilStill(mounted, rows, [notes])).toEqual([]);

    const drafts = workerChange("drafts", MORNING + 41_000);
    expect(await loadUntilStill(mounted, rows, [notes, drafts])).toEqual([
      ["2"],
    ]);
    expect(skillsLine()).toBe("Updated 2 skills");
  });

  it("stands between two messages in Focused, whose index names no silent turn", async () => {
    const rows = [
      userRow(0, "When will it land?", MORNING + 10_000),
      bubbleRow(1, "All eight checks passed.", MORNING + 20_000, false),
      userRow(2, "Tidy the skills", MORNING + 30_000),
      userRow(3, "Thanks", MORNING + 60_000),
      bubbleRow(4, "You are welcome.", MORNING + 70_000, false),
    ];
    const part = partOf(rows, () => true);
    if (part.transcriptWindow === null) throw new Error("expected a window");
    const mounted = mount({
      ...scene(null, rows),
      ...part,
      transcriptWindow: {
        ...part.transcriptWindow,
        focused: { ruleVersion: 1 },
      },
    });
    await settle();
    expect(skillsLine()).toBeNull();

    act(() => {
      mounted.update({
        workerSkillChanges: [
          workerChange("notes", MORNING + 40_000),
          workerChange("drafts", MORNING + 41_000),
        ],
      });
    });
    await settle();

    expect(skillsLine()).toBe("Updated 2 skills");
    expect(loadingRows()).toEqual([]);
    // The list draws a row by its place, wherever its element stands.
    const drawn = Array.from(
      document.querySelectorAll<HTMLElement>("[data-row-key]"),
      (row) => ({
        top: row.getBoundingClientRect().top,
        shows:
          row.querySelector("[data-courier-skill-line]") === null
            ? row.dataset.messageId
            : "the skills line",
      }),
    ).sort((left, right) => left.top - right.top);
    expect(drawn.map(({ shows }) => shows)).toEqual([
      ...rows.slice(0, 3).map(({ id }) => id),
      "the skills line",
      ...rows.slice(3).map(({ id }) => id),
    ]);
    expect(new Set(drawn.map(({ top }) => top)).size).toBe(drawn.length);
  });

  it("is one sentence with the bot's own changes beside it, and names no worker", async () => {
    const own: ToolSegment = {
      ...sendTool("own-change", ""),
      agentMessageSend: null,
      startedAt: MORNING + 21_000,
      skillChange: {
        ...workerChange("guide", MORNING + 21_000).change,
        operation: "create",
      },
    };
    const reply = bubbleRow(1, "All done.", MORNING + 20_000, false);
    mount({
      ...scene(null, [
        userRow(0, "Tidy the skills", MORNING + 10_000),
        {
          ...reply,
          id: assistantRowId("turn-1"),
          segments: [...reply.segments, own],
        },
      ]),
      workerSkillChanges: [workerChange("notes", MORNING + 22_000)],
    });
    await settle();

    expect(skillsLine()).toBe("Created 1 skill, updated 1");
    expect(document.body.textContent).not.toContain(WORKER_NAME);
  });
});
