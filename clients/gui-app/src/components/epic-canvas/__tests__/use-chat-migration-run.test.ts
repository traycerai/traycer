import { describe, expect, it } from "vitest";
import {
  chatMigrationResultKey,
  chatMigrationRunKey,
} from "@/components/epic-canvas/use-chat-migration-run";
import type {
  ChatMigrationResult,
  ChatMigrationSlice,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";

// Which run, if any, the row and the progress window may say is under way:
// one key per run, across host processes, and none for a run that is quiet or
// a host that never sorts its chats.

const RUNNING: ChatMigrationResult = {
  runId: 4,
  quiet: false,
  outcome: "updating",
  reason: null,
  kindlessAreUpdating: true,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

function slice(
  overrides: Partial<ChatMigrationSlice> & {
    readonly running?: ChatMigrationResult | null;
  },
): ChatMigrationSlice {
  return {
    generation: "generation-1",
    seq: 1,
    result: RUNNING,
    lastFinished: null,
    running: RUNNING,
    ...overrides,
  };
}

describe("chatMigrationRunKey", () => {
  it("is a key for a run under way on a host that sorts its chats", () => {
    expect(chatMigrationRunKey("host-a", slice({}))).not.toBeNull();
    expect(
      chatMigrationRunKey(
        "host-a",
        slice({ running: { ...RUNNING, sortsChats: true } }),
      ),
    ).not.toBeNull();
  });

  it("is null when no run is under way", () => {
    expect(chatMigrationRunKey("host-a", slice({ running: null }))).toBeNull();
    // A slice built without the field, as a test slice or an older one is.
    const bare: ChatMigrationSlice = {
      generation: "generation-1",
      seq: null,
      result: null,
      lastFinished: null,
    };
    expect(chatMigrationRunKey("host-a", bare)).toBeNull();
  });

  it("is null for a quiet recheck", () => {
    expect(
      chatMigrationRunKey(
        "host-a",
        slice({ running: { ...RUNNING, quiet: true } }),
      ),
    ).toBeNull();
  });

  it("is null for a host that never sorts its chats", () => {
    expect(
      chatMigrationRunKey(
        "host-a",
        slice({ running: { ...RUNNING, sortsChats: false } }),
      ),
    ).toBeNull();
  });

  it("is null without a lane host or without a generation", () => {
    expect(chatMigrationRunKey(null, slice({}))).toBeNull();
    expect(
      chatMigrationRunKey("host-a", slice({ generation: null })),
    ).toBeNull();
  });

  it("is the same for the same run, and differs per run, per generation and per host", () => {
    const key = chatMigrationRunKey("host-a", slice({}));

    expect(chatMigrationRunKey("host-a", slice({}))).toBe(key);
    expect(
      chatMigrationRunKey(
        "host-a",
        slice({ running: { ...RUNNING, runId: 5 } }),
      ),
    ).not.toBe(key);
    expect(
      chatMigrationRunKey("host-a", slice({ generation: "generation-2" })),
    ).not.toBe(key);
    expect(chatMigrationRunKey("host-b", slice({}))).not.toBe(key);
  });

  it("does not run two different triples into one key", () => {
    expect(
      chatMigrationRunKey(
        "host-a",
        slice({ generation: "g", running: { ...RUNNING, runId: 11 } }),
      ),
    ).not.toBe(
      chatMigrationRunKey(
        "host-a",
        slice({ generation: "g1", running: { ...RUNNING, runId: 1 } }),
      ),
    );
  });
});

describe("chatMigrationResultKey", () => {
  const FINISHED: ChatMigrationResult = {
    runId: 4,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    exemptChatIds: [],
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 12, unchecked: 0, setAside: 0, waiting: 0 },
    progress: { done: 12, total: 12 },
  };

  function finishedSlice(
    overrides: Partial<ChatMigrationSlice>,
  ): ChatMigrationSlice {
    return {
      generation: "generation-1",
      seq: 9,
      result: FINISHED,
      lastFinished: FINISHED,
      running: null,
      seenRunning: new Set([4]),
      ...overrides,
    };
  }

  it("is a key for a run this binding saw under way that ended done with chats updated", () => {
    const key = chatMigrationResultKey("host-a", finishedSlice({}));

    expect(key).not.toBeNull();
    // One key per run, across host processes.
    expect(chatMigrationResultKey("host-a", finishedSlice({}))).toBe(key);
    expect(
      chatMigrationResultKey("host-a", finishedSlice({ generation: "g-2" })),
    ).not.toBe(key);
    expect(chatMigrationResultKey("host-b", finishedSlice({}))).not.toBe(key);
  });

  it("is null for a result restated on a later binding: the run was not seen under way", () => {
    expect(
      chatMigrationResultKey(
        "host-a",
        finishedSlice({ seenRunning: new Set() }),
      ),
    ).toBeNull();
    expect(
      chatMigrationResultKey(
        "host-a",
        finishedSlice({ seenRunning: new Set([3]) }),
      ),
    ).toBeNull();
    // A slice built without the field reads as none seen.
    const { seenRunning: _seen, ...bare } = finishedSlice({});
    expect(chatMigrationResultKey("host-a", bare)).toBeNull();
  });

  it.each([
    ["not done", { ...FINISHED, outcome: "could-not-finish" as const }],
    ["a quiet recheck", { ...FINISHED, quiet: true }],
    [
      "a run that updated nothing",
      { ...FINISHED, progress: { done: 0, total: 3 } },
    ],
    ["a host that sent no count", { ...FINISHED, progress: undefined }],
  ])("is null for a run that ended %s", (_name, ended) => {
    expect(
      chatMigrationResultKey("host-a", finishedSlice({ lastFinished: ended })),
    ).toBeNull();
  });

  it("is null for a run that updated no chat itself: the task's count did not grow from when the run was first seen", () => {
    expect(
      chatMigrationResultKey(
        "host-a",
        finishedSlice({ doneWhenSeen: new Map([[4, 12]]) }),
      ),
    ).toBeNull();
    expect(
      chatMigrationResultKey(
        "host-a",
        finishedSlice({ doneWhenSeen: new Map([[4, 14]]) }),
      ),
    ).toBeNull();
  });

  it("is a key for a run that updated a chat itself, though the task's count was above none when it was first seen", () => {
    expect(
      chatMigrationResultKey(
        "host-a",
        finishedSlice({
          lastFinished: { ...FINISHED, progress: { done: 15, total: 15 } },
          doneWhenSeen: new Map([[4, 12]]),
        }),
      ),
    ).not.toBeNull();
    expect(
      chatMigrationResultKey(
        "host-a",
        finishedSlice({ doneWhenSeen: new Map([[4, 11]]) }),
      ),
    ).not.toBeNull();
  });

  it("reads another run's count as none for this one", () => {
    expect(
      chatMigrationResultKey(
        "host-a",
        finishedSlice({ doneWhenSeen: new Map([[3, 12]]) }),
      ),
    ).not.toBeNull();
  });

  it("is null without a lane host, a generation or a finished run", () => {
    expect(chatMigrationResultKey(null, finishedSlice({}))).toBeNull();
    expect(
      chatMigrationResultKey("host-a", finishedSlice({ generation: null })),
    ).toBeNull();
    expect(
      chatMigrationResultKey("host-a", finishedSlice({ lastFinished: null })),
    ).toBeNull();
  });
});
