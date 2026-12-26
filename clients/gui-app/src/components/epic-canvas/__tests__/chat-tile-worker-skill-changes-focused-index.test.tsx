/**
 * What a bot's workers changed in turns that draw nothing by themselves, in the
 * Focused view. An index the host makes anew lists none of those turns, while
 * the app still holds the ones it saw end.
 */
import "./chat-tile-queue-edit-stubs";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatIndexChange } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import {
  setLegendListScrollContainerScrollHeightOverride,
  advanceLegendListFrames,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
  saveEdit,
} from "./chat-tile-queue-edit-harness";
import { rowNaming } from "./chat-tile-windowed-test-support";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import { openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import {
  emitPaged,
  personMessage,
  readBlock,
  steeredTurn,
  sends,
  skeletonOf,
} from "./chat-tile-focused-jump-scene";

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

const CHAT = {
  hasBinaryPayload: false,
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
} as const;

/** The index the bot's chat is opened with. */
const FIRST = { messages: [opening(), botSend()], epoch: 7 };

/** The host sends a Focused index that lists `messages`, and all of them. */
async function publish(
  messages: readonly Message[],
  epoch: number,
): Promise<void> {
  emitPaged(
    { callbacks: chatHarness.callbacks(), rangeRequests: [] },
    {
      messages,
      skeleton: skeletonOf(messages).map((entry) => ({
        ...entry,
        focusedClass: "drawn" as const,
      })),
      epoch,
      focused: true,
    },
    0,
    [],
  );
  await settleLegendList();
}

/**
 * The bot works from `at` on and draws nothing by it. The index lists the
 * turn at `ordinal` while it runs, and says once it has ended that it left.
 */
function startSilentTurn(at: number, ordinal: number, revision: number) {
  const callbacks = chatHarness.callbacks();
  const turnId = `turn-silent-${String(at)}`;
  const [row] = skeletonOf([assistantRecord(`silent-${String(at)}`, at, [])]);
  const activeTurn: ChatActiveTurn = {
    agentMode: "regular",
    sameTurnSteeringSupported: true,
    turnId,
    status: "running",
    harnessId: "claude",
    model: "claude-sonnet-4-5",
    profileId: null,
    userMessageId: `message-worker-${String(at)}`,
    startedAt: at,
    updatedAt: at,
    reasoningEffort: null,
    serviceTier: null,
  };
  const indexChanged = (
    indexRevision: number,
    change: ChatIndexChange,
  ): void => {
    callbacks.onIndexChanged({
      ...CHAT,
      kind: "indexChanged",
      epoch: FIRST.epoch,
      rowCount: ordinal + 1,
      indexRevision,
      changes: [change],
    });
  };
  act(() => {
    callbacks.onTurnStateChanged({
      ...CHAT,
      kind: "turnStateChanged",
      runStatus: "running",
      activeTurn,
      turnInProgress: true,
    });
    callbacks.onBlockDelta({
      ...CHAT,
      kind: "blockDelta",
      event: {
        type: "tool_call.started",
        blockId: `read-${String(at)}`,
        timestamp: at,
        toolName: "Read",
        agentMessageSend: null,
      },
    });
  });
  return {
    activeTurn,
    list: () => {
      indexChanged(revision + 1, {
        type: "appended",
        entries: [{ ...row, focusedClass: "pending" }],
      });
    },
    end: () => {
      callbacks.onTurnStateChanged({
        ...CHAT,
        kind: "turnStateChanged",
        runStatus: "idle",
        activeTurn: null,
        turnInProgress: false,
      });
    },
    hide: () => {
      indexChanged(revision + 2, {
        type: "updated",
        entries: [{ ordinal, entry: { ...row, focusedClass: "none" } }],
      });
    },
  };
}

async function silentTurnRuns(at: number, ordinal: number): Promise<void> {
  const turn = startSilentTurn(
    at,
    ordinal,
    FIRST.messages.length + 2 * (ordinal - FIRST.messages.length),
  );
  act(() => {
    turn.list();
    turn.end();
    turn.hide();
  });
  await settleLegendList();
}

/** The stream drops, and its host makes a new index, which lists `messages`. */
async function reconnect(messages: readonly Message[]): Promise<void> {
  act(() => {
    const callbacks = chatHarness.callbacks();
    callbacks.onConnectionStatus("reconnecting", null, null, null);
    callbacks.onConnectionStatus("open", null, null, null);
  });
  await publish(messages, FIRST.epoch + 1);
}

/** Each skills line of the chat, and the row it is drawn in. */
function lines(): readonly { readonly says: string; readonly row: string }[] {
  const drawn = document.querySelectorAll<HTMLElement>(
    "[data-courier-skill-line]",
  );
  return Array.from(drawn, (line) => ({
    says: saidBy(line),
    row:
      line.closest<HTMLElement>("[data-message-id]")?.dataset.messageId ?? "",
  }));
}

/** The one line, under the bot's message its changes were made after. */
const UNDER_THE_REPLY = [
  { says: "Updated 2 skills", row: "assistant:turn-message-send" },
];

/** The chat with two silent turns after the bot's reply, in each of which a worker changed a skill. */
async function openAfterSilentTurns(): Promise<{
  /** The app learns what the workers changed. */
  readonly changesRead: () => Promise<void>;
}> {
  const answer = shell.hold("worker-changes");
  shell.workerChanges = [
    workerChange("notes", 210),
    workerChange("drafts", 310),
  ];
  await openTile({ version: 1, state: "new" }, PLAIN);
  await publish(FIRST.messages, FIRST.epoch);
  await silentTurnRuns(200, 2);
  await silentTurnRuns(300, 3);
  return {
    changesRead: async () => {
      answer();
      await waitFor(() => {
        expect(lines()).not.toEqual([]);
      });
      await settleLegendList();
    },
  };
}

describe("the skill changes of a bot's workers in turns the Focused index no longer names", () => {
  /** What the new index lists: the bot has sent the person more since. */
  const grown = [...FIRST.messages, ...sends(300, 1)];

  it("stand where they were made, and stay there as the person's message is sent and accepted", async () => {
    const { changesRead } = await openAfterSilentTurns();
    await reconnect(grown);
    expect(lines()).toEqual([]);

    await changesRead();
    expect(lines()).toEqual(UNDER_THE_REPLY);

    void saveEdit(submitCapture.onSubmitMessage);
    await settleLegendList();
    expect(lines()).toEqual(UNDER_THE_REPLY);

    const sent = chatHarness.sent.findLast((frame) => frame.kind === "send");
    if (sent === undefined) throw new Error("nothing was sent");
    const message = personMessage(sent.messageId, 500);
    act(() => {
      chatHarness
        .callbacks()
        .onMessageAccepted({ ...CHAT, kind: "messageAccepted", message });
    });
    await publish([...grown, message], FIRST.epoch + 1);
    expect(lines()).toEqual(UNDER_THE_REPLY);
  });

  it.each([
    { since: "the bot sent the person more", messages: grown },
    { since: "the bot sent nothing more", messages: FIRST.messages },
  ])(
    "stay one line in their place when a reconnect replaces the index, and $since",
    async ({ messages }) => {
      const { changesRead } = await openAfterSilentTurns();
      await changesRead();
      expect(lines()).toEqual(UNDER_THE_REPLY);

      await reconnect(messages);
      expect(lines()).toEqual(UNDER_THE_REPLY);
    },
  );
});

/** Hold the index after its first entry. The inline tail can include a preview. */
function beginIndex(
  messages: readonly Message[],
  epoch: number,
  fromOrdinal: number,
  preview:
    | boolean
    | {
        activeTurn: ChatActiveTurn;
        entries: readonly RowSkeletonEntry[];
        revision: number;
      },
) {
  const running = typeof preview === "boolean" ? null : preview;
  const callbacks = chatHarness.callbacks();
  const entries =
    running?.entries ??
    skeletonOf(messages).map((entry) => ({
      ...entry,
      focusedClass: "drawn" as const,
    }));
  const tail = entries.slice(fromOrdinal);
  const suffix = preview
    ? {
        indexSuffix: {
          base: null,
          indexRevision: running?.revision ?? 0,
          fromOrdinal,
          entries: tail,
        },
      }
    : {};
  emitPaged(
    {
      callbacks: {
        ...callbacks,
        onWindowedSnapshot(frame) {
          const { snapshot } = frame;
          callbacks.onWindowedSnapshot({
            ...frame,
            snapshot: {
              ...snapshot,
              indexRevision: null,
              ...suffix,
              ...(running
                ? {
                    runStatus: "running" as const,
                    activeTurn: running.activeTurn,
                    turnInProgress: true,
                  }
                : {}),
              tail: {
                ...snapshot.tail,
                rowIds: tail.map((entry) => entry.rowId),
              },
            },
          });
        },
        onSkeletonChunk(frame) {
          callbacks.onSkeletonChunk({
            ...frame,
            chunk: {
              ...frame.chunk,
              entries: entries.slice(0, 1),
              isFinal: false,
            },
          });
        },
      },
      rangeRequests: [],
    },
    { messages, epoch, focused: true, skeleton: entries },
    fromOrdinal,
    [],
  );
  return () =>
    callbacks.onSkeletonChunk({
      ...CHAT,
      kind: "skeletonChunk",
      chunk: {
        epoch,
        fromOrdinal: 1,
        entries: entries.slice(1),
        isFinal: true,
      },
    });
}

it.each([true, false])(
  "keeps changes in the missing middle off the tail reply (index preview %s)",
  async (preview) => {
    const messages = [
      ...FIRST.messages,
      personMessage("person", 400),
      ...sends(900, 1),
    ];
    const answer = shell.hold("worker-changes");
    shell.workerChanges = [
      workerChange("notes", 210),
      workerChange("drafts", 310),
      workerChange("latest", 1100),
    ];
    await openTile({ version: 1, state: "new" }, PLAIN);
    const finish = beginIndex(messages, FIRST.epoch, 3, preview);
    answer();
    const latest = [
      { says: "Updated latest", row: "assistant:turn-message-send-900" },
    ];
    await waitFor(() => expect(lines()).not.toEqual([]));
    await settleLegendList();
    expect(lines()).toEqual(latest);
    act(finish);
    await settleLegendList();
    expect(lines()).toEqual(latest);
  },
);

it.each([true, false])(
  "keeps a change below the last reply while a silent turn runs and ends (rebuilding %s)",
  async (rebuilding) => {
    const answer = shell.hold("worker-changes");
    shell.workerChanges = [workerChange("notes", 210)];
    await openTile({ version: 1, state: "new" }, PLAIN);
    await publish(FIRST.messages, FIRST.epoch);
    const finish = rebuilding
      ? beginIndex(FIRST.messages, FIRST.epoch + 1, 2, false)
      : null;
    await settleLegendList();
    const turn = startSilentTurn(200, 2, 2);
    answer();
    await waitFor(() => expect(lines()).not.toEqual([]));
    const check = async () => {
      await settleLegendList();
      expect(lines().map((line) => line.says)).toEqual(["Updated notes"]);
    };
    await check();
    if (!finish) {
      act(turn.list);
      await check();
    }
    act(turn.end);
    await check();
    act(finish ?? turn.hide);
    await settleLegendList();
    expect(lines()).toEqual([
      { says: "Updated notes", row: "assistant:turn-message-send" },
    ]);
  },
);

it("keeps a worker change after the second prompt when a silent turn ends during a same-epoch rebuild", async () => {
  // The five drawn rows fit on one screen.
  setLegendListScrollContainerScrollHeightOverride(700);
  const answer = shell.hold("worker-changes");
  shell.workerChanges = [workerChange("during", 310)];
  await openTile({ version: 1, state: "new" }, PLAIN);
  const before = [
    ...FIRST.messages,
    personMessage("first-user", 190),
    assistantRecord("silent-200", 200, []),
    personMessage("second-user", 290),
  ];
  const messages = [...before, assistantRecord("silent-300", 300, [])];
  const entries = skeletonOf(messages).map((entry, i) => {
    if (i === 3) return { ...entry, focusedClass: "none" as const };
    if (i === 5) return { ...entry, focusedClass: "pending" as const };
    return { ...entry, focusedClass: "drawn" as const };
  });
  const epoch = FIRST.epoch;
  const callbacks = chatHarness.callbacks();
  emitPaged(
    { callbacks, rangeRequests: [] },
    { messages: before, skeleton: entries.slice(0, 5), epoch, focused: true },
    0,
    [],
  );
  await settleLegendList();
  const turn = startSilentTurn(300, 5, 5);
  act(turn.list);
  const finish = beginIndex(messages, epoch, 0, {
    activeTurn: turn.activeTurn,
    entries,
    revision: 6,
  });
  answer();
  await waitFor(() => expect(lines()).toHaveLength(1));
  // The turn ends during the stream. Its auxiliary snapshot follows the
  // last chunk and names the now empty row before the class update.
  const empty = () =>
    emitPaged(
      {
        callbacks: {
          ...callbacks,
          onWindowedSnapshot(frame) {
            callbacks.onWindowedSnapshot({
              ...frame,
              snapshot: {
                ...frame.snapshot,
                indexRevision: 6,
                tail: {
                  fromOrdinal: 5,
                  rowIds: [entries[5].rowId],
                  messages: [],
                  events: [],
                },
              },
            });
          },
          onSkeletonChunk: () => undefined,
        },
        rangeRequests: [],
      },
      { messages, skeleton: entries, epoch, focused: true },
      5,
      [],
    );
  function update(ordinal: number, indexRevision: number) {
    const entry =
      ordinal === 5
        ? { ...entries[5], focusedClass: "none" as const }
        : entries[0];
    callbacks.onIndexChanged({
      ...CHAT,
      kind: "indexChanged",
      epoch,
      rowCount: 6,
      indexRevision,
      changes: [{ type: "updated", entries: [{ ordinal, entry }] }],
    });
  }
  const running = [
    { says: "Updated during", row: "assistant:turn-silent-300" },
  ];
  const settled = [
    { says: "Updated during", row: "worker-skills:second-user" },
  ];
  expect(lines()).toEqual(running);
  for (const [event, expected] of [
    [turn.end, running],
    [finish, running],
    [empty, settled],
    [() => update(0, 7), settled],
    [() => update(5, 8), settled],
  ] as const) {
    act(event);
    for (let frame = 0; frame < 12; frame++) {
      await advanceLegendListFrames(1);
      expect(lines()).toEqual(expected);
    }
  }
});

it.each([true, false])(
  "keeps older worker lines out of a held screen while a second piece arrives after a steer (Focused index %s)",
  async (focused) => {
    setLegendListScrollContainerScrollHeightOverride(700);
    const callbacksAfterOpen = shell.hold("worker-changes");
    const prompts = Array.from({ length: focused ? 8 : 4 }, (_, i) =>
      personMessage("q" + String(i), i * 3),
    );
    shell.workerChanges = [
      ...prompts
        .slice(0, 3)
        .map((_, i) => workerChange("old-" + String(i), i * 3 + 1)),
      workerChange("latest", 16),
      workerChange("during", 133),
    ];
    await openTile({ version: 1, state: "new" }, PLAIN);

    const steer = steeredTurn();
    const epoch = FIRST.epoch;
    function send(append: boolean) {
      const receiver = chatHarness.callbacks();
      if (steer.role !== "assistant")
        throw new Error("Expected a steered turn");
      const turn = assistantRecord("message-steered", 130, [
        readBlock("before", 130),
        steer.blocks[1],
        ...(append ? [steer.blocks[2]] : []),
      ]);
      const messages = [...prompts, turn, personMessage("message-steer", 131)];
      const entries = !focused
        ? skeletonOf(messages)
        : skeletonOf(messages).map((e) => ({
            ...e,
            focusedClass:
              e.createdAt === 130 ? ("pending" as const) : ("drawn" as const),
          }));
      emitPaged(
        {
          callbacks: {
            ...receiver,
            onWindowedSnapshot(frame) {
              receiver.onWindowedSnapshot({
                ...frame,
                snapshot: {
                  ...frame.snapshot,
                  indexRevision: 0,
                  tail: {
                    ...frame.snapshot.tail,
                    rowIds: entries.map((e) => e.rowId),
                  },
                },
              });
            },
            onSkeletonChunk(frame) {
              if (!append) receiver.onSkeletonChunk(frame);
            },
          },
          rangeRequests: [],
        },
        { messages, skeleton: entries, epoch, focused },
        0,
        [],
      );
      return entries;
    }
    send(false);
    callbacksAfterOpen();
    await settleLegendList();
    const during = () =>
      lines()
        .filter((line) => line.says === "Updated during")
        .map((line) => line.row);
    expect(during()).toEqual(["worker-skills:message-steer"]);
    if (!focused) {
      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
      await settleLegendList();
      send(false);
      await settleLegendList();
      await waitFor(() =>
        expect(rowNaming("during")).toBe(
          "assistant:turn-message-steered:part:0",
        ),
      );
      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));
      await settleLegendList();
      send(false);
      await settleLegendList();
      expect(during()).toEqual(["worker-skills:message-steer"]);
    }
    const entries = send(true);
    expect(entries.at(-1)?.rowId).toBe("assistant:turn-message-steered:part:1");
    await settleLegendList();
    expect(during()).toEqual(["assistant:turn-message-steered:part:1"]);
    act(() =>
      chatHarness.callbacks().onIndexChanged({
        ...CHAT,
        kind: "indexChanged",
        epoch,
        rowCount: entries.length,
        indexRevision: 1,
        changes: [{ type: "appended", entries: entries.slice(-1) }],
      }),
    );
    await settleLegendList();
    expect(during()).toEqual(["assistant:turn-message-steered:part:1"]);
  },
);
