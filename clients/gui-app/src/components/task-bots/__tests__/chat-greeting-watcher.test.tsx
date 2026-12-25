import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatRecordWatermark,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import { ChatGreetingWatcher } from "@/components/task-bots/chat-greeting-watcher";
import { SnapshotLoadingContext } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  forgetChatGreeting,
  readChatGreeting,
  recordChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const TASK_ID = "task-greeting";
const GRACE_MS = 10 * 60_000;

/** What a stream row always states and a list row may leave out. */
type StatedOnStream = {
  readonly ownerEpoch: ChatRecordWatermark;
  readonly publicId: null;
};

function record(chatId: string): CompatibleChatRecordSummary & StatedOnStream {
  return {
    chatId,
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    ownerEpoch: 0,
    publicId: null,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
  };
}

const CHAT_IDS = ["old-chat", "held-chat"];

let session: OpenedStoreForTest;

function greet(chatId: string): void {
  recordChatGreeting({
    chatId,
    taskId: TASK_ID,
    script: "bot",
    mode: "fixed",
    at: Date.now(),
  });
}

function mountWatcher(): void {
  render(
    <EpicSessionContext.Provider value={session}>
      <SnapshotLoadingContext.Provider
        value={{ snapshotLoaded: true, snapshotFetchError: null }}
      >
        <ChatGreetingWatcher epicId={TASK_ID} />
      </SnapshotLoadingContext.Provider>
    </EpicSessionContext.Provider>,
  );
}

function holdFacts(patch: Partial<OpenEpicState>): void {
  act(() => {
    session.store.setState(patch);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  session = openStoreForTest({
    epicId: TASK_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  for (const chatId of CHAT_IDS) {
    greet(chatId);
  }
  vi.setSystemTime(Date.now() + GRACE_MS + 1);
});

afterEach(() => {
  cleanup();
  for (const chatId of [...CHAT_IDS, "late-chat"]) forgetChatGreeting(chatId);
  session.dispose();
  vi.useRealTimers();
});

describe("ChatGreetingWatcher forgetting the greeting of a removed chat", () => {
  describe("under whole coverage", () => {
    it("keeps the greeting of a chat the task does not hold until the chat list has answered, then forgets it", () => {
      holdFacts({ chatRecordListAuthoritative: false });
      mountWatcher();
      expect(readChatGreeting("old-chat")).not.toBeNull();

      holdFacts({ chatRecordListAuthoritative: true });

      expect(readChatGreeting("old-chat")).toBeNull();
    });

    it("keeps the greeting of a chat the answered list holds", () => {
      session.store.getState().applyChatRecords([record("held-chat")], null);
      holdFacts({ chatRecordListAuthoritative: true });

      mountWatcher();

      expect(readChatGreeting("held-chat")).not.toBeNull();
      expect(readChatGreeting("old-chat")).toBeNull();
    });
  });

  describe("under whole coverage, once mounted", () => {
    it("does not re-check greetings when a held chat is renamed, and does when a chat arrives", () => {
      session.store.getState().applyChatRecords([record("held-chat")], null);
      holdFacts({ chatRecordListAuthoritative: true });
      mountWatcher();
      // A greeting that is past its grace and whose chat is not held, recorded
      // after the watcher's last check.
      const now = Date.now();
      vi.setSystemTime(now - GRACE_MS - 1);
      greet("late-chat");
      vi.setSystemTime(now);
      expect(readChatGreeting("late-chat")).not.toBeNull();

      act(() => {
        session.store.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: TASK_ID,
            record: { ...record("held-chat"), title: "Renamed", revision: 2 },
          },
        ]);
      });
      expect(session.store.getState().chats.byId["held-chat"].title).toBe(
        "Renamed",
      );
      expect(readChatGreeting("late-chat")).not.toBeNull();

      act(() => {
        session.store
          .getState()
          .applyChatRecords(
            [record("held-chat"), record("arrived-chat")],
            null,
          );
      });

      expect(readChatGreeting("late-chat")).toBeNull();
    });
  });

  describe("under whole coverage, when only a retraction changes", () => {
    it("does not re-check greetings for a retraction of a chat that was never held", () => {
      session.store.getState().applyChatRecords([record("held-chat")], null);
      holdFacts({ chatRecordListAuthoritative: true });
      mountWatcher();
      const now = Date.now();
      vi.setSystemTime(now - GRACE_MS - 1);
      greet("late-chat");
      vi.setSystemTime(now);

      holdFacts({
        chatRetractions: {
          "never-held": { "host-1": { "user-a": "deleted" } },
        },
      });

      expect(readChatGreeting("late-chat")).not.toBeNull();
    });
  });

  describe("under unarchived coverage", () => {
    it("keeps the greeting of a chat with no removal fact, and forgets it once the session holds the chat as absent", () => {
      holdFacts({
        chatListCoverage: "unarchived",
        chatRecordListAuthoritative: true,
      });
      mountWatcher();
      expect(readChatGreeting("old-chat")).not.toBeNull();

      holdFacts({ absentIds: new Set(["old-chat"]) });

      expect(readChatGreeting("old-chat")).toBeNull();
      expect(readChatGreeting("held-chat")).not.toBeNull();
    });

    it("keeps a greeting on a retraction of its id, and forgets it once the session also holds the id as absent", () => {
      holdFacts({
        chatListCoverage: "unarchived",
        chatRecordListAuthoritative: true,
      });
      mountWatcher();
      const now = Date.now();
      vi.setSystemTime(now - GRACE_MS - 1);
      greet("late-chat");
      vi.setSystemTime(now);

      holdFacts({
        chatRetractions: { "late-chat": { "host-1": { "user-a": "deleted" } } },
      });
      expect(readChatGreeting("late-chat")).not.toBeNull();

      holdFacts({ absentIds: new Set(["late-chat"]) });

      expect(readChatGreeting("late-chat")).toBeNull();
    });

    it("does not re-check greetings for a retraction of another chat, and does for a change to the absent ids", () => {
      holdFacts({
        chatListCoverage: "unarchived",
        chatRecordListAuthoritative: true,
        absentIds: new Set(["late-chat"]),
      });
      greet("late-chat");
      mountWatcher();
      expect(readChatGreeting("late-chat")).not.toBeNull();
      vi.setSystemTime(Date.now() + GRACE_MS + 1);

      holdFacts({
        chatRetractions: {
          "unrelated-chat": { "host-1": { "user-a": "deleted" } },
        },
      });
      expect(readChatGreeting("late-chat")).not.toBeNull();

      holdFacts({ absentIds: new Set(["late-chat", "another-chat"]) });
      expect(readChatGreeting("late-chat")).toBeNull();
    });
  });
});
