/**
 * A throwing stream factory returns no handle to dispose. Roll back the
 * chat-window registration during construction or a leaked holder with
 * touchedAt zero can be evicted first and read uninitialized store state.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { CHAT_WINDOWS_SOFT_LIMIT_BYTES } from "@/stores/replica-memory/budget-limits";
import {
  createProcessMemoryRuntime,
  resetProcessMemoryRuntimeForTests,
  setProcessMemoryRuntimeForTests,
  type ProcessMemoryRuntime,
} from "@/stores/replica-memory/process-memory-accountant";
import {
  answer,
  fakeStreams,
  inIndex,
  oneRow,
  storeOptions,
  streamAt,
} from "./chat-transcript-views-harness";

const HOST_ID = "host-construction-failure";
const EPIC_ID = "epic-construction-failure";
const CHAT_ID = "chat-construction-failure";

function constructWithThrowingFactory(): void {
  expect(() => {
    createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: HOST_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      userId: "user-1",
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: () => {
        throw new Error("transport failed to construct");
      },
    });
  }).toThrow("transport failed to construct");
}

describe("a chat session store whose construction failed", () => {
  // Use the same runtime as the store to observe its registrations.
  let runtime: ProcessMemoryRuntime;

  beforeEach(() => {
    // Isolate session counts and memory charges per test.
    runtime = createProcessMemoryRuntime(CHAT_STORE_TEST_ENVIRONMENT);
    setProcessMemoryRuntimeForTests(runtime);
  });

  afterEach(() => {
    resetProcessMemoryRuntimeForTests();
  });

  it("THE REDDENING ONE - leaves no holder that can crash a later reconcile", () => {
    constructWithThrowingFactory();

    // Force eviction even without a successfully constructed store.
    runtime.accountant.settle(
      BUDGET_PLANE_IDS.chatWindows,
      "phantom-well-behaved-holder",
      CHAT_WINDOWS_SOFT_LIMIT_BYTES + 1_000,
    );

    expect(() => {
      runtime.accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);
    }).not.toThrow();
  });

  it("leaves the peers usable when the window beside it cannot be built", () => {
    const session = fakeStreams(true, null);
    const failing = vi.fn(() => {
      throw new Error("transport failed to construct");
    });
    const handle = createChatSessionStore({
      ...storeOptions(session),
      transcriptViews: { opensIn: "focused", streamClientFactory: failing },
    });
    onTestFinished(handle.dispose);
    answer(streamAt(session, 0), inIndex("focused", oneRow("mine", 1)));
    handle.transcripts?.open("detailed");
    expect(failing).toHaveBeenCalledOnce();

    const peers = new Set(["agent-worker"]);
    expect(() => {
      handle.setExchangePeers?.(peers);
    }).not.toThrow();
    expect(handle.store.getState().transcriptWindow.exchangePeers).toBe(peers);
  });

  it("the book has no holder for the failed construction's id", () => {
    expect(runtime.chatWindows.sessionCount()).toBe(0);

    constructWithThrowingFactory();

    expect(runtime.chatWindows.sessionCount()).toBe(0);
  });
});
