import { describe, expect, it } from "vitest";
import { chatMigrationRunKey } from "@/components/epic-canvas/use-chat-migration-run";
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
