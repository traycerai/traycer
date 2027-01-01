import { settledFocusedRows } from "@traycer/protocol/persistence/chat-transcript/focused-parts";
import { chatEventSchema } from "@traycer/protocol/persistence/epic/chat-events";
import {
  assistant,
  call,
  completed,
  doc,
  personMessage,
  renderedRows,
  sendToPerson,
  steerBlock,
} from "@/components/courier/__tests__/support/focused-turn-fixtures";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  BOT,
  FOLDED,
  OLD_ROWS,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  sendTool,
  settle,
  shellOf,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { advanceLegendListFrames } from "@/components/chat/__tests__/legend-list-test-environment";
import { transientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  applyIndexChange,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  planTranscriptHydration,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const DAY = new Date(2026, 11, 21, 7, 0).getTime();

/** The bot's send `text`, as the row `rowId`. */
function send(
  index: number,
  rowId: string,
  text: string,
  running: boolean,
): ChatMessage {
  return {
    ...bubbleRow(index, text, DAY + index * 10_000, running),
    id: rowId,
  };
}

function entryFor(row: ChatMessage): RowSkeletonEntry {
  return {
    ...skeletonEntry(row.id),
    role: row.role,
    createdAt: row.createdAt,
  };
}

function focusedWindow(
  rows: readonly ChatMessage[],
  loaded: readonly ChatMessage[],
  skeleton: readonly RowSkeletonEntry[],
): TranscriptWindow {
  return {
    ...windowOf({
      rowCount: rows.length,
      spans: loaded.map((row) => span(rows.indexOf(row), [row.id])),
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
    focused: { ruleVersion: 1 },
  };
}

/** The frame that reclasses the rows at `ordinals` to `none`. */
function leaveOut(
  window: TranscriptWindow,
  ordinals: readonly number[],
  activeTurnId: string | null,
): TranscriptWindow {
  return applyIndexChange(window, {
    epoch: window.epoch,
    rowCount: window.rowCount,
    indexRevision: window.indexRevision + 1,
    changes: [
      {
        type: "updated",
        entries: ordinals.map((ordinal) => {
          const entry = window.skeleton[ordinal];
          if (entry === undefined) throw new Error("no entry to reclass");
          return { ordinal, entry: { ...entry, focusedClass: "none" } };
        }),
      },
    ],
    activeTurnId,
  });
}

function placeholders(): readonly (string | undefined)[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-testid="chat-transcript-placeholder-row"]',
    ),
    (node) => node.dataset.ordinal,
  );
}

/** Mounts, settles, and watches the list's scroll writes and range report. */
async function drawn(
  messages: readonly ChatMessage[],
  window: TranscriptWindow,
) {
  let visible: OrdinalRange | null = null;
  const mounted = mount({
    ...scene(null, messages),
    transcriptWindow: window,
    onVisibleOrdinalRangeChange: (range) => {
      visible = range;
    },
  });
  await settle();
  const scrollTo = vi.spyOn(HTMLElement.prototype, "scrollTo");
  scrollTo.mockClear();
  const scroller = screen.getByTestId("chat-messages-scroll");
  const top = scroller.scrollTop;
  return {
    mounted,
    /*
     * The list re-writes its own position every frame, changed or not, so a
     * scroll is a write that would move the reader.
     */
    expectUnmoved: () => {
      expect(scroller.scrollTop).toBe(top);
      for (const call of scrollTo.mock.calls) {
        expect(call).toEqual([expect.objectContaining({ top })]);
      }
    },
    /** What the store would ask for, given what the list last reported. */
    request: (held: TranscriptWindow) =>
      planTranscriptHydration(held, visible, []),
  };
}

describe("rows that leave a Focused index", () => {
  it("removes a loaded row and a live row at once, moving nothing else", async () => {
    const prompt = userRow(0, "Ship it", DAY);
    const ended = send(1, "assistant:ended", "Looking now.", false);
    const kept = send(2, "assistant:kept", "All checks passed.", false);
    const live = send(3, "assistant:live", "Waiting on workers.", true);
    const rows = [prompt, ended, kept, live];
    const window = focusedWindow(
      rows,
      [prompt, ended, kept],
      rows.map(entryFor),
    );
    const list = await drawn(rows, window);
    expect(screen.getByText("Looking now.")).toBeTruthy();
    expect(screen.getByText("Waiting on workers.")).toBeTruthy();
    const promptShell = shellOf(prompt.id);
    const keptShell = shellOf(kept.id);
    expect(promptShell).not.toBeNull();
    expect(keptShell).not.toBeNull();

    const next = leaveOut(window, [1, 3], null);
    act(() => {
      list.mounted.update({ transcriptWindow: next });
    });

    expect(screen.queryByText("Looking now.")).toBeNull();
    expect(screen.queryByText("Waiting on workers.")).toBeNull();
    expect(placeholders()).toEqual([]);
    await settle();
    expect(placeholders()).toEqual([]);
    expect(shellOf(prompt.id)).toBe(promptShell);
    expect(shellOf(kept.id)).toBe(keptShell);
    list.expectUnmoved();
    expect(list.request(next)).toBeNull();
  });

  it("removes a transient live copy at once", async () => {
    const prompt = userRow(0, "Ship it", DAY);
    const kept = send(1, "assistant:kept", "All checks passed.", false);
    const live: ChatMessage = {
      ...send(2, "assistant:run", "Waiting on workers.", true),
      persistentMessageId: transientLiveAssistantMessageId("run"),
    };
    const rows = [prompt, kept, live];
    const window = focusedWindow(rows, [prompt, kept], rows.map(entryFor));
    const list = await drawn(rows, window);
    expect(screen.getByText("Waiting on workers.")).toBeTruthy();

    act(() => {
      list.mounted.update({ transcriptWindow: leaveOut(window, [2], null) });
    });

    expect(screen.queryByText("Waiting on workers.")).toBeNull();
    expect(placeholders()).toEqual([]);
    await settle();
    expect(placeholders()).toEqual([]);
  });

  it("removes a settled part of the turn that is still running", async () => {
    const prompt = userRow(0, "Ship it", DAY);
    const settled = send(1, "assistant:run", "Looking now.", false);
    const running = send(2, "assistant:run:part:1", "Still working.", true);
    const rows = [prompt, settled, running];
    const window = focusedWindow(rows, rows, rows.map(entryFor));
    const list = await drawn(rows, window);
    expect(screen.getByText("Looking now.")).toBeTruthy();
    const runningShell = shellOf(running.id);
    expect(runningShell).not.toBeNull();

    const next = leaveOut(window, [1], "run");
    act(() => {
      list.mounted.update({ transcriptWindow: next });
    });

    expect(screen.queryByText("Looking now.")).toBeNull();
    expect(screen.getByText("Still working.")).toBeTruthy();
    expect(placeholders()).toEqual([]);
    await settle();
    expect(shellOf(running.id)).toBe(runningShell);
    list.expectUnmoved();
    expect(list.request(next)).toBeNull();
  });

  it("leaves no gap for a silent first slice and shows its connector card once when the start arrives", async () => {
    const prompt = userRow(0, "Start now", DAY);
    const steer = userRow(2, "Keep going", DAY + 20_000);
    const last = send(3, "assistant:run:part:1", "Still working.", true);
    const first = assistant(
      "run",
      [
        call("read", DAY + 10_000, {}),
        steerBlock({
          blockId: "s",
          at: DAY + 20_000,
          messageId: steer.id,
          senderAgentId: null,
          words: "Keep going",
        }),
      ],
      DAY + 20_000,
    );
    const tail = assistant(
      "run",
      [sendToPerson("sent", DAY + 30_000, {})],
      DAY + 30_000,
    );
    const user = personMessage(steer.id, doc("Keep going"), steer.createdAt);
    if (
      first.role !== "assistant" ||
      tail.role !== "assistant" ||
      user.role !== "user"
    )
      throw new Error("missing turn records");
    const records = [first, { ...tail, messageId: "m-run:cont:2" }];
    const rowId = "assistant:run:part:0";
    const classes = settledFocusedRows({
      turnKey: "run",
      records,
      settledMessageIds: new Set([first.messageId]),
      steeredUsers: new Map([[user.messageId, user]]),
    });
    const silent = classes.get(rowId);
    if (!silent) throw new Error("expected a closed first slice");
    const loaded = [prompt, steer, last];
    const rows = [prompt, send(1, rowId, "", false), steer, last];
    const skeleton = rows.map(entryFor);
    skeleton[1] = { ...skeleton[1], focusedClass: silent.focusedClass };
    const window = focusedWindow(rows, loaded, skeleton);
    const list = await drawn(loaded, window);
    const shell = shellOf(last.id);
    expect(shell).not.toBeNull();
    expect(placeholders()).toEqual([]);
    expect(list.request(window)).toBeNull();

    list.expectUnmoved();
    const before = shell?.getBoundingClientRect().top;

    const start = chatEventSchema.parse({
      ...completed("run", DAY),
      type: "turn.started",
      metadata: { connectorOmissions: [{ reason: "name", keys: ["traycer"] }] },
    });
    const card = renderedRows([user, ...records], [start]).find(
      (row) => row.id === rowId,
    );
    if (!card) throw new Error("missing first slice");
    const marked = [prompt, card, steer, last];
    const markedIndex = skeleton.map((entry) =>
      entry.rowId === rowId
        ? { ...entry, focusedClass: "drawn" as const }
        : entry,
    );
    act(() =>
      list.mounted.update({
        messages: marked,
        transcriptWindow: {
          ...focusedWindow(marked, loaded, markedIndex),
          liveMessages: records,
          liveEvents: [start],
        },
      }),
    );
    await settle();
    expect(screen.getAllByText(/The connector "traycer"/)).toHaveLength(1);
    expect(placeholders()).toEqual([]);
    const cardBox = shellOf(rowId)?.getBoundingClientRect();
    if (!cardBox || before === undefined)
      throw new Error("missing first slice or answer");
    const after = before + cardBox.height;
    expect(shell?.getBoundingClientRect().top).toBe(after);
    act(() =>
      list.mounted.update({
        transcriptWindow: focusedWindow(marked, marked, markedIndex),
      }),
    );
    await settle();
    expect(screen.getAllByText(/The connector "traycer"/)).toHaveLength(1);
    expect(placeholders()).toEqual([]);
    expect(shellOf(last.id)).toBe(shell);
    expect(shell?.getBoundingClientRect().top).toBe(after);
  });

  it("draws no placeholder for an unloaded row it does not draw", async () => {
    const prompt = userRow(0, "Ship it", DAY);
    const unloaded = send(1, "assistant:unloaded", "Looking now.", false);
    const kept = send(2, "assistant:kept", "All checks passed.", false);
    const rows = [prompt, unloaded, kept];
    const skeleton = rows.map(entryFor);
    const window = focusedWindow(
      rows,
      [prompt, kept],
      [skeleton[0], { ...skeleton[1], focusedClass: "none" }, skeleton[2]],
    );
    const list = await drawn([prompt, kept], window);

    expect(screen.getByText("All checks passed.")).toBeTruthy();
    expect(placeholders()).toEqual([]);
    expect(list.request(window)).toBeNull();
  });

  it("keeps a scrolled reader's row in place when a row above it leaves", async () => {
    const rows = Array.from({ length: 24 }, (_, at) =>
      send(at, `assistant:turn-${at}`, `Reply ${at}.`, false),
    );
    const window = focusedWindow(rows, rows, rows.map(entryFor));
    const mounted = mount({ ...scene(null, rows), transcriptWindow: window });
    await settle();
    const scroller = screen.getByTestId("chat-messages-scroll");
    const scrollTo = async (top: number) => {
      await act(async () => {
        fireEvent.wheel(scroller, { deltaY: -120 });
        scroller.scrollTop = top;
        fireEvent.scroll(scroller);
        await advanceLegendListFrames(1);
        fireEvent(scroller, new Event("scrollend"));
      });
      await settle();
    };
    const rowTop = (text: string) => {
      const row = screen.getByText(text).closest("[data-row-key]");
      if (row === null) throw new Error(`no row holds ${text}`);
      return row.getBoundingClientRect().top;
    };
    await scrollTo(600);
    await scrollTo(Math.round(scroller.scrollTop + rowTop("Reply 10.") + 20));
    expect(scroller.dataset.scrollMode).toBe("free-scrolling");
    expect(screen.getByText("Reply 8.")).toBeTruthy();
    const before = rowTop("Reply 10.");
    const scrolled = scroller.scrollTop;

    act(() => {
      mounted.update({ transcriptWindow: leaveOut(window, [8], null) });
    });
    await settle();

    expect(screen.queryByText("Reply 8.")).toBeNull();
    expect(rowTop("Reply 10.")).toBe(before);
    // The row kept its place by scrolling back over the height that left.
    expect(scroller.scrollTop).toBeLessThan(scrolled);
  });
});

describe("a row counted before the index names it", () => {
  const prompt = userRow(0, "Ship it", DAY);
  const kept = send(1, "assistant:kept", "All checks passed.", false);
  const rows = [prompt, kept];
  const inFocused: TranscriptWindow = {
    ...focusedWindow(rows, rows, rows.map(entryFor)),
    outsideView: "focused",
  };

  /** The snapshot that counts new rows, too large to carry any of them. */
  function count(
    window: TranscriptWindow,
    rowCount: number,
    indexRevision: number | null,
  ): TranscriptWindow {
    const counted = applyWindowedSnapshot(
      window,
      {
        epoch: window.epoch,
        rowCount,
        indexRevision,
        tail: { fromOrdinal: rowCount, rowIds: [], messages: [], events: [] },
      },
      null,
      null,
    );
    expect(counted.invalidated).toBe(false);
    expect(counted.skeletonComplete).toBe(false);
    expect(counted.skeleton[rowCount - 1]).toBeUndefined();
    return counted;
  }

  /** The frame behind that snapshot, which names its last row. */
  function name(
    window: TranscriptWindow,
    rowId: string,
    focusedClass: RowSkeletonEntry["focusedClass"],
  ): TranscriptWindow {
    const named = applyIndexChange(window, {
      epoch: window.epoch,
      rowCount: window.rowCount,
      indexRevision: window.indexRevision + 1,
      changes: [
        {
          type: "appended",
          entries: [{ ...skeletonEntry(rowId), focusedClass }],
        },
      ],
      activeTurnId: null,
    });
    expect(named.skeletonComplete).toBe(true);
    return named;
  }

  it.each(["decoration", "pending", "none"] as const)(
    "draws no placeholder for a `%s` row, before or after its name",
    async (focusedClass) => {
      const list = await drawn(rows, inFocused);
      const keptShell = shellOf(kept.id);
      expect(keptShell).not.toBeNull();

      const counted = count(inFocused, 3, inFocused.indexRevision);
      const named = name(counted, "assistant:new", focusedClass);
      for (const transcriptWindow of [counted, named]) {
        act(() => {
          list.mounted.update({ transcriptWindow });
        });
        expect(placeholders()).toEqual([]);
        await settle();
        expect(placeholders()).toEqual([]);
        expect(shellOf(kept.id)).toBe(keptShell);
        list.expectUnmoved();
      }
    },
  );

  it("keeps a row that is still loading hidden when the next one is counted", async () => {
    const list = await drawn(rows, inFocused);
    const loading = name(
      count(inFocused, 3, inFocused.indexRevision),
      "assistant:loading",
      "pending",
    );
    act(() => {
      list.mounted.update({ transcriptWindow: loading });
    });
    await settle();
    expect(list.request(loading)?.toOrdinal).toBe(3);

    act(() => {
      list.mounted.update({
        transcriptWindow: count(loading, 4, loading.indexRevision),
      });
    });

    expect(placeholders()).toEqual([]);
    await settle();
    expect(placeholders()).toEqual([]);
    list.expectUnmoved();
  });

  it("keeps the placeholders of a chat that is still opening", async () => {
    const live = send(3, "assistant:live", "Still working.", true);
    const opening: TranscriptWindow = {
      ...emptyTranscriptWindow(),
      focused: { ruleVersion: 1 },
      outsideView: "focused",
    };
    const list = await drawn([live], opening);
    expect(screen.getByText("Still working.")).toBeTruthy();

    act(() => {
      list.mounted.update({ transcriptWindow: count(opening, 3, null) });
    });
    await settle();

    expect(placeholders()).toEqual(["0", "1", "2"]);
  });
});

describe("telling the tile the rows are on the page", () => {
  it("shows the first message header only when the start of the chat is loaded", async () => {
    const prompt = userRow(0, "Ship it", DAY);
    const reply = send(1, "assistant:reply", "All checks passed.", false);
    const rows = [prompt, reply];
    const skeleton = rows.map(entryFor);
    const list = mount({
      ...scene(null, [reply]),
      transcriptWindow: focusedWindow(rows, [reply], skeleton),
      firstMessageHeader: <span>Sandbox ready</span>,
    });
    await settle();
    expect(screen.getByText("All checks passed.")).toBeTruthy();
    expect(screen.queryByText("Sandbox ready")).toBeNull();

    list.update({
      messages: rows,
      transcriptWindow: focusedWindow(rows, rows, skeleton),
    });
    await settle();
    expect(
      screen
        .getByText("Sandbox ready")
        .compareDocumentPosition(screen.getByText("Ship it")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("says so once the first row is drawn", async () => {
    let rowOnPage: boolean | null = null;
    mount({
      ...scene(null, [userRow(0, "Ship it", DAY)]),
      onRowsDrawn: () => {
        rowOnPage ??= screen.queryByText("Ship it") !== null;
      },
    });
    await settle();
    expect(rowOnPage).toBe(true);
  });

  it("says so for a chat with no rows", async () => {
    const onRowsDrawn = vi.fn();
    mount({ ...scene(null, []), onRowsDrawn });
    await settle();
    expect(onRowsDrawn).toHaveBeenCalled();
  });

  it("says so for a chat whose only row is the closed fold of its old history", async () => {
    const onRowsDrawn = vi.fn();
    mount({ ...scene(FOLDED, OLD_ROWS), onRowsDrawn });
    await settle();
    expect(screen.getByTestId("old-history-fold")).toBeTruthy();
    expect(screen.queryByText("Old question")).toBeNull();
    expect(onRowsDrawn).toHaveBeenCalled();
  });
});

describe("the row that ends a new bot's greeting turn", () => {
  /** Another agent's message, as the Focused index names it: no body, no peer. */
  function agentNote(row: ChatMessage): RowSkeletonEntry {
    return {
      ...entryFor(row),
      sentByAgent: true,
      focusedClass: "exchange",
      focusedExchangeAgentIds: [TRAYCER_SYSTEM_SENDER_AGENT_ID],
    };
  }

  const greeting: ChatMessage = {
    ...userRow(0, "Greet them", DAY),
    id: botGreetingMessageId(BOT),
    agentSenderInfo: {
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: null,
      expectReply: false,
      responseId: null,
    },
  };
  const hello = send(1, "assistant:hello", "Hi there.", false);
  const ending = userRow(2, "First note", DAY + 20_000);
  const reply = send(3, "assistant:reply", "Noted.", false);
  const later = userRow(4, "Second note", DAY + 40_000);
  const last = send(5, "assistant:last", "All done.", false);
  const rows = [greeting, hello, ending, reply, later, last];
  const loaded = [greeting, hello, reply, last];
  const skeleton: RowSkeletonEntry[] = rows.map((row) => {
    if (row === ending || row === later) return agentNote(row);
    return {
      ...entryFor(row),
      focusedClass: row === greeting ? "full" : "drawn",
    };
  });
  const inFocused = focusedWindow(rows, loaded, skeleton);

  it.each([
    ["a Focused index", inFocused],
    ["the index of every row", { ...inFocused, focused: null }],
  ])(
    "keeps its placeholder and is asked for over %s",
    async (_index, window) => {
      const list = await drawn(loaded, window);

      expect(screen.getByText("All done.")).toBeTruthy();
      expect(placeholders()).toEqual(["2"]);
      expect(list.request(window)).toEqual({ fromOrdinal: 2, toOrdinal: 3 });
    },
  );
});

describe("sandboxes made on both sides of a row the list does not draw", () => {
  /** A turn that only created one sandbox. */
  function sandboxTurn(index: number, id: string): ChatMessage {
    return {
      ...send(index, `assistant:${id}`, "", false),
      segments: [
        {
          ...sendTool(id, ""),
          toolName: "traycer_sandbox_create",
          agentMessageSend: null,
          sandbox: {
            sandboxId: id,
            hostId: `host-${id}`,
            name: id,
            os: "linux",
            cpus: 2,
            memoryMb: 4096,
          },
        },
      ],
    };
  }

  it("draws one line, over an unloaded `none` row", async () => {
    const prompt = userRow(0, "Get it done tonight", DAY);
    const first = sandboxTurn(1, "sbx-first");
    const between = send(2, "assistant:between", "Looking now.", false);
    const second = sandboxTurn(3, "sbx-second");
    const rows = [prompt, first, between, second];
    const loaded = [prompt, first, second];
    const window = focusedWindow(
      rows,
      loaded,
      rows.map((row) =>
        row === between
          ? { ...entryFor(row), focusedClass: "none" }
          : entryFor(row),
      ),
    );
    await drawn(loaded, window);

    const lines = screen.getAllByTestId("sandbox-group-card");
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toContain("2 sandboxes");
    expect(shellOf(first.id)?.contains(lines[0])).toBe(true);
    expect(shellOf(second.id)).toBeNull();
    expect(placeholders()).toEqual([]);
  });
});
